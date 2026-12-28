import { wireEffort } from "../router/answer-effort";
import { DEFAULT_OUTPUT_TOKENS } from "./output-limits";
import { createAccountingFetch } from "@/lib/standalone-accounting/dispatch";
import { claudeCachedSystem, claudeInputUsage } from "./claude-cache";
import { openAiCacheSettings } from "./openai-cache";
import type { ToolTurnParams, ToolTurn } from '@/lib/tools/types';
import type { LlmProvider } from './types';

/** Native function calling, using the router-selected model with no hidden fallback or SDK retries. */
export async function nativeToolTurn(provider: LlmProvider['name'], apiKey: string, p: ToolTurnParams): Promise<ToolTurn> {
  let url: string, body: unknown;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const effort = wireEffort(provider, p.modelId, p);
  const responsesApi = provider === 'openai' && (effort || /^(?:gpt-5|o[1-4])/.test(p.modelId)) && !/chat-latest/i.test(p.modelId);
  if (responsesApi) {
    url = 'https://api.openai.com/v1/responses';
    headers.Authorization = `Bearer ${apiKey}`;
    body = { ...(effort ? {reasoning:{effort}} : {}), ...openAiCacheSettings(p.modelId, p.promptCacheKey), model: p.modelId, max_output_tokens: DEFAULT_OUTPUT_TOKENS, instructions: p.system, store: false,
      tools: p.tools.map(t => ({ type: 'function', ...t, strict: false })),
      input: p.messages.flatMap(m => m.role === 'tool'
        ? [{ type: 'function_call_output', call_id: m.callId, output: m.text }]
        : m.nativeParts ?? [...(m.text ? [{ role: m.role, content: m.text }] : []), ...(m.calls ?? []).map(c => ({ type: 'function_call', call_id: c.id, name: c.name, arguments: JSON.stringify(c.arguments) }))]) };
  } else if (provider === 'anthropic') {
    url = 'https://api.anthropic.com/v1/messages';
    headers['x-api-key'] = apiKey; headers['anthropic-version'] = '2023-06-01';
    body = { ...(effort ? {output_config:{effort}} : {}), model: p.modelId, max_tokens: DEFAULT_OUTPUT_TOKENS, system: claudeCachedSystem(p.system, p.cacheablePersona),
      tools: p.tools.map(t => ({ name: t.name, description: t.description, input_schema: t.parameters })),
      messages: p.messages.map(m => m.role === 'tool'
        ? { role: 'user', content: [{ type: 'tool_result', tool_use_id: m.callId, content: m.text }] }
        : { role: m.role, content: [ ...(m.text ? [{ type: 'text', text: m.text }] : []),
          ...(m.calls ?? []).map(c => ({ type: 'tool_use', id: c.id, name: c.name, input: c.arguments })) ] }) };
  } else if (provider === 'google') {
    url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(p.modelId)}:generateContent`;
    headers['x-goog-api-key'] = apiKey;
    body = { systemInstruction: { parts: [{ text: p.system }] }, generationConfig: { ...(effort ? {thinkingConfig:{thinkingLevel:effort.toUpperCase()}} : {}), maxOutputTokens: DEFAULT_OUTPUT_TOKENS },
      tools: [{ functionDeclarations: p.tools.map(t => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters })) }],
      contents: p.messages.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: m.role === 'tool'
        ? [{ functionResponse: { name: m.callId, response: { result: m.text } } }]
        : m.nativeParts ?? [...(m.text ? [{ text: m.text }] : []), ...(m.calls ?? []).map(c => ({ functionCall: { name: c.name, args: c.arguments } }))] })) };
  } else {
    url = provider === 'grok' ? 'https://api.x.ai/v1/chat/completions' : 'https://api.openai.com/v1/chat/completions';
    headers.Authorization = `Bearer ${apiKey}`;
    body = { ...(effort ? {reasoning_effort:effort} : {}), ...(provider === "openai" ? openAiCacheSettings(p.modelId, p.promptCacheKey, "chat-completions") : {}), model: p.modelId, max_completion_tokens: DEFAULT_OUTPUT_TOKENS,
      tools: p.tools.map(t => ({ type: 'function', function: t })),
      messages: [{ role: 'system', content: p.system }, ...p.messages.map(m => m.role === 'tool'
        ? { role: 'tool', tool_call_id: m.callId, content: m.text }
        : { role: m.role, content: m.text || null, ...(m.calls?.length ? { tool_calls: m.calls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments) } })) } : {}) })] };
  }
  // Anthropic and Gemini require parallel results grouped into a single user turn.
  if (provider === 'anthropic' || provider === 'google') {
    type NativeMessage = { role: string; parts: unknown[]; content: unknown[] };
    const b = body as Record<string, NativeMessage[]>; const key = provider === 'google' ? 'contents' : 'messages';
    const content = provider === 'google' ? 'parts' : 'content';
    b[key] = b[key].reduce((all: NativeMessage[], message: NativeMessage) => {
      const previous = all.at(-1);
      if (previous?.role === message.role) previous[content].push(...message[content]);
      else all.push(message);
      return all;
    }, []);
  }
  const endpoint = provider === 'google' ? 'generateContent' : provider === 'anthropic' ? 'messages' : responsesApi ? 'responses' : 'chat-completions';
  let phase = 'request';
  let httpStatus: number | null = null;
  try {
  const res = await createAccountingFetch(provider)(url, { method: 'POST', headers, body: JSON.stringify(body), signal: p.signal, cache: 'no-store' });
  httpStatus = res.status;
  // Never propagate a credential-bearing upstream error body into model context or audit.
  if (!res.ok) {
    await res.body?.cancel();
    // Keep upstream payloads and credentials out of logs, but preserve diagnostic status.
    const error = new Error(`Tool model request failed (${provider}, HTTP ${res.status})`) as Error & { status: number; code: string };
    error.status = res.status;
    error.code = res.status === 429 ? 'upstream_rate_limited' : res.status === 401 || res.status === 403
      ? 'upstream_auth_or_access_denied' : res.status === 404 ? 'upstream_model_or_endpoint_not_found' : 'upstream_http_error';
    throw error;
  }
  phase = 'response-read';
  const reader = res.body?.getReader();
  if (!reader) throw Object.assign(new Error('Tool model response missing'), { code: 'native_response_missing_body' });
  const chunks: Uint8Array[] = []; let size = 0;
  try { for (;;) { const {done, value} = await reader.read(); if (done) break; size += value.length;
    if (size > 2_000_000) throw Object.assign(new Error('Tool model response exceeded bounds'), { code: 'native_response_too_large' }); chunks.push(value); }
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  phase = 'response-parse';
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  let text = ''; let calls: ToolTurn['calls'] = [];
  if (responsesApi) {
    for (const item of data.output ?? []) {
      if (item.type === 'function_call') calls.push({ id: item.call_id, name: item.name, arguments: JSON.parse(item.arguments) });
      if (item.type === 'message') for (const part of item.content ?? []) if (part.type === 'output_text') text += part.text;
    }
  } else if (provider === 'anthropic') {
    for (const item of data.content ?? []) {
      if (item.type === 'text') text += item.text;
      if (item.type === 'tool_use') calls.push({ id: item.id, name: item.name, arguments: item.input });
    }
  } else if (provider === 'google') {
    for (const item of data.candidates?.[0]?.content?.parts ?? []) {
      if (item.text && item.thought !== true) text += item.text;
      if (item.functionCall) calls.push({ id: item.functionCall.name, name: item.functionCall.name, arguments: item.functionCall.args });
    }
  } else {
    const message = data.choices?.[0]?.message; text = message?.content ?? '';
    calls = (message?.tool_calls ?? []).map((c: { id: string; function: { name: string; arguments: string } }) => ({
      id: c.id, name: c.function.name, arguments: JSON.parse(c.function.arguments),
    }));
  }
  if (!text && !calls.length) throw Object.assign(new Error('Tool model returned no text or calls'), { code: 'native_response_empty' });
  if (calls.length > 8 || calls.some(c => typeof c.id !== 'string' || typeof c.name !== 'string')) throw new Error('Invalid tool calls');
  return { response: { ...(provider === "anthropic" ? { usage: { ...claudeInputUsage(data.usage), outputTokens: data.usage?.output_tokens } } : {}), text, model: data.model ?? data.modelVersion ?? p.modelId, provider, truncated: data.status === 'incomplete' || data.stop_reason === 'max_tokens' || data.choices?.[0]?.finish_reason === 'length' || data.candidates?.[0]?.finishReason === 'MAX_TOKENS' }, calls, ...(provider === 'google' ? { nativeParts: data.candidates?.[0]?.content?.parts } : responsesApi ? { nativeParts: data.output } : {}) };
  } catch (error) {
    const status = error && typeof error === 'object' && 'status' in error && typeof (error as {status?:unknown}).status === 'number'
      ? (error as {status:number}).status : httpStatus;
    const errCode = error && typeof error === 'object' && 'code' in error && typeof (error as {code?:unknown}).code === 'string'
      ? (error as {code:string}).code : null;
    const aborted = p.signal.aborted || (error instanceof Error && error.name === 'AbortError');
    const timeout = error instanceof Error && (error.name === 'TimeoutError' || /timed out/i.test(error.message));
    const classification = aborted ? 'aborted' : timeout ? 'timeout'
      : status === 429 ? 'rate_limited' : status === 401 || status === 403 ? 'auth_or_access'
      : status === 404 ? 'model_or_endpoint_not_found' : status !== null && status >= 500 ? 'upstream_server_error'
      : errCode === 'native_response_too_large' ? 'response_size_limit' : errCode === 'native_response_empty' ? 'empty_response' : errCode === 'native_response_missing_body' ? 'missing_response_body' 
      : phase === 'response-parse' ? 'invalid_response' : status === null ? 'transport_error' : 'response_read_error';
    // No body, URL query, raw exception string, prompts or secrets are logged.
    console.warn('[NativeTool] provider_attempt_failed', {
      requestId:p.requestId ?? 'unknown', turn:p.turn ?? null, provider, modelId:p.modelId,
      endpoint, phase, status, code:errCode && /^[a-zA-Z0-9_.-]{1,80}$/.test(errCode) ? errCode : null,
      classification,
    });
    throw error;
  }
}
