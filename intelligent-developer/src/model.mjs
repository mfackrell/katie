// The only way to a model for ID, for every agent it commissions and for its verifier. Each call
// uses the project's one model, is held at its worst case before it is sent and is settled at its
// real cost afterwards, so the project's limit holds however many agents run at once.

// Prices per million tokens, used for the hold and wherever the provider reports no cost.
export const models = {
  'claude-opus-5-6': { gateway: 'anthropic/claude-opus-5.6', price: { input: 4, output: 20, read: 0.2, write: 5, writeHour: 8 } },
  'gpt-6.3-astra': { gateway: 'openai/gpt-6.3-astra', price: { input: 8, output: 40, read: 0.4, write: 10, writeHour: 10, long: { above: 272000, input: 16, output: 60, read: 0.8, write: 20, writeHour: 20 } } },
};
const MAX_OUTPUT = 64000, SEARCH_USD = 0.01;

export function cost(model, usage) {
  const { input = 0, output = 0, read = 0, write = 0, writeHour = 0, searches = 0 } = usage, base = models[model].price;
  const price = base.long && input + read + write + writeHour > base.long.above ? base.long : base;
  return (input * price.input + output * price.output + read * price.read + write * price.write + writeHour * price.writeHour) / 1e6 + searches * SEARCH_USD;
}

// Characters that reach the model as text, and attachments, whose size in characters says little.
function measure(value, seen = { text: 0, attachments: 0 }) {
  if (typeof value === 'string') seen.text += value.length;
  else if (Array.isArray(value)) for (const item of value) measure(item, seen);
  else if (value && typeof value === 'object') {
    if (value.type === 'base64' && typeof value.data === 'string') seen.attachments += Math.max(5000, value.media_type === 'application/pdf' ? value.data.length / 20 : 0);
    else for (const [key, item] of Object.entries(value)) { seen.text += key.length + 4; measure(item, seen); }
  }
  return seen;
}
export function worstCase(model, body) {
  const given = { system: body.system, tools: body.tools, messages: body.messages }, { text, attachments } = measure(given);
  const searches = (body.tools ?? []).reduce((sum, tool) => sum + (/^web_search/.test(tool?.type) ? tool.max_uses ?? 10 : 0), 0);
  // Everything is read anew and kept for as long as the request asks.
  const kept = JSON.stringify(given).includes('"ttl":"1h"') ? 'writeHour' : 'write';
  return cost(model, { [kept]: Math.ceil(text / 3 + attachments), output: body.max_tokens, searches });
}

// Reads the usage out of an answer that passes by, whole or as a stream of events.
export function meter(model) {
  const usage = { input: 0, output: 0, read: 0, write: 0, writeHour: 0, searches: 0 };
  let billed, generation, started = false, text = 0, rest = '';
  const decoder = new TextDecoder();
  const take = (reported, gateway) => {
    if (reported) {
      started = true;
      if (reported.input_tokens != null) usage.input = reported.input_tokens;
      if (reported.output_tokens != null) usage.output = reported.output_tokens;
      if (reported.cache_read_input_tokens != null) usage.read = reported.cache_read_input_tokens;
      if (reported.cache_creation_input_tokens != null) { usage.writeHour = reported.cache_creation?.ephemeral_1h_input_tokens ?? 0; usage.write = reported.cache_creation_input_tokens - usage.writeHour; }
      if (reported.server_tool_use?.web_search_requests != null) usage.searches = reported.server_tool_use.web_search_requests;
    }
    if (gateway) { if (Number(gateway.cost) > 0) billed = Number(gateway.cost); generation = gateway.generationId ?? generation; }
  };
  const answer = (data) => {
    const metadata = data.provider_metadata ?? data.providerMetadata ?? data.delta?.provider_metadata ?? data.message?.provider_metadata;
    take(data.usage ?? data.message?.usage, metadata?.gateway);
    for (const value of [data.delta?.text, data.delta?.thinking, data.delta?.partial_json]) if (typeof value === 'string') text += value.length;
  };
  const line = (value) => { if (value.startsWith('data:')) try { answer(JSON.parse(value.slice(5))); } catch { /* not an event this ledger needs */ } };
  return {
    answer,
    chunk(bytes) { rest += decoder.decode(bytes, { stream: true }); const lines = rest.split('\n'); rest = lines.pop(); lines.forEach(line); },
    // A call that was cut off is charged for what it had produced; one that reported nothing, in full.
    result(complete, held) {
      line(rest); rest = '';
      if (!complete) usage.output = Math.max(usage.output, Math.ceil(text / 3));
      return {
        cost_usd: !started ? held : billed ?? cost(model, usage), assumed: !started || (!complete && billed == null), generation: generation ?? null,
        usage: { input_tokens: usage.input, output_tokens: usage.output, cache_read_tokens: usage.read, cache_write_tokens: usage.write + usage.writeHour },
      };
    },
  };
}

const failure = (status, type, message, headers = {}) => Response.json({ type: 'error', error: { type, message } }, { status, headers });
const refusals = {
  busy: () => failure(429, 'rate_limit_error', 'Other calls of this project are still running. Try again shortly.', { 'retry-after': '15' }),
  limit: () => failure(403, 'permission_error', 'This project has reached its spending limit and waits for the owner.', { 'x-should-retry': 'false' }),
  ended: () => failure(403, 'permission_error', 'This project is not being worked on.', { 'x-should-retry': 'false' }),
};

export function modelEndpoint({ records, credential, gateway = 'https://ai-gateway.vercel.sh/claude-code', after = () => {}, seconds = 770 }) {
  return async function messages(request, access) {
    const body = await request.json().catch(() => null);
    if (!body || !Array.isArray(body.messages)) return failure(400, 'invalid_request_error', 'A request needs messages.');
    body.max_tokens = Math.min(Math.max(1, Number(body.max_tokens) || 32000), MAX_OUTPUT);
    // The records know which model the project has, and hold what the call can cost with that one.
    const holds = Object.fromEntries(Object.keys(models).map((model) => [model, Number(worstCase(model, body).toFixed(6))]));
    const permit = await records('reserve', { access, hold_usd: holds, agent: request.headers.get('x-claude-code-agent-id') ?? undefined });
    if (!permit.allowed) return refusals[permit.reason]();

    const metered = meter(permit.model), hold = holds[permit.model];
    let settled;
    const settle = (complete, status, free = false) => settled ??= (async () => {
      const result = free ? { cost_usd: 0, usage: {}, generation: null, assumed: false } : metered.result(complete, hold);
      await records('settle', { call: permit.call, ...result, cost_usd: Number(result.cost_usd.toFixed(6)), http_status: status });
    })().catch((error) => console.error('settle', permit.call, error.message));

    const stop = new AbortController(), timer = setTimeout(() => stop.abort(new Error('The call took too long')), seconds * 1000);
    request.signal?.addEventListener('abort', () => stop.abort(new Error('The caller left')));
    let upstream;
    try {
      const headers = { 'content-type': 'application/json', 'accept-encoding': 'identity', authorization: `Bearer ${await credential()}` };
      for (const [name, value] of request.headers) if (/^(anthropic-(version|beta)|accept|user-agent|x-claude-code-.+)$/.test(name)) headers[name] = value;
      upstream = await fetch(`${gateway}/v1/messages`, { method: 'POST', headers, body: JSON.stringify({ ...body, model: models[permit.model].gateway }), signal: stop.signal });
    } catch (error) {
      clearTimeout(timer); await settle(false, 0, !stop.signal.aborted);
      return failure(502, 'api_error', `The model could not be reached: ${error.message}`);
    }
    const headers = {};
    for (const name of ['content-type', 'retry-after', 'x-should-retry', 'request-id']) if (upstream.headers.has(name)) headers[name] = upstream.headers.get(name);
    if (!upstream.ok || !/event-stream/.test(headers['content-type'] ?? '')) {
      const text = await upstream.text().catch(() => '');
      clearTimeout(timer);
      if (upstream.ok) try { metered.answer(JSON.parse(text)); } catch { /* settled in full */ }
      await settle(true, upstream.status, !upstream.ok);
      return new Response(text, { status: upstream.status, headers });
    }
    const reader = upstream.body.getReader();
    return new Response(new ReadableStream({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (!done) { metered.chunk(value); controller.enqueue(value); return; }
          clearTimeout(timer); await settle(true, upstream.status); controller.close();
        } catch (error) { clearTimeout(timer); await settle(false, upstream.status); controller.error(error); }
      },
      cancel() { clearTimeout(timer); stop.abort(new Error('The caller left')); const last = settle(false, upstream.status); after(last); return last; },
    }), { status: upstream.status, headers: { ...headers, 'cache-control': 'no-store', 'x-accel-buffering': 'no' } });
  };
}
