// Everything ID's machines talk to: the model, ID's own tools, its heartbeat, and the minute that
// keeps its machines running. A machine proves itself with an access that exists only while it runs.
import { digest, machineKeeper } from './machines.mjs';
import { modelEndpoint } from './model.mjs';
import { recordsClient } from './records.mjs';
import { toolsEndpoint } from './tools.mjs';

// What a running machine costs per hour: each processor while it computes, and its memory.
const CPU_HOUR = 0.128, GB_HOUR = 0.0212;

export function createRuntime({ url, recordsUrl, identity, Sandbox, closed, after, gateway, version = 'unknown', log = console }) {
  const records = recordsClient({ url: recordsUrl, identity });
  const messages = modelEndpoint({ records, credential: identity, gateway, after });
  const tools = toolsEndpoint({ records });
  const tick = machineKeeper({ records, Sandbox, url, closed, log });
  const body = (request) => request.json().catch(() => ({}));

  const routes = {
    'GET /health': async () => Response.json({ ok: true, version }),
    'GET /tick': async () => Response.json(await tick()),
    'POST /brief': async (_, access) => Response.json(await records('brief', { access })),
    'POST /sync': async (request, access) => {
      const { ack, conversation, activity, resting, seconds = 0, cpu = 0, memory = 0 } = await body(request);
      return Response.json(await records('sync', {
        access, ack: ack ?? 0, conversation, activity: Array.isArray(activity) ? activity : [], resting: resting === true, seconds,
        machine_usd: Number((cpu / 3600 * CPU_HOUR + seconds / 3600 * memory * GB_HOUR).toFixed(6)),
      }));
    },
    'POST /halt': async (request, access) => { await records('halt', { access, body: String((await body(request)).reason || 'ID stopped.') }); return Response.json({ ok: true }); },
    'POST /v1/messages': messages,
  };

  return async function handle(request) {
    const { pathname } = new URL(request.url), access = digest(/^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? '');
    try {
      const role = /^\/tools\/(developer|verifier)$/.exec(pathname)?.[1];
      if (role) return await tools(request, role, access);
      const route = routes[`${request.method} ${pathname}`];
      if (route) return await route(request, access);
      return request.method === 'HEAD' ? new Response(null) : Response.json({ type: 'error', error: { type: 'not_found_error', message: 'Not found' } }, { status: 404 });
    } catch (error) {
      if (error.code === '28000') return Response.json({ type: 'error', error: { type: 'authentication_error', message: error.message } }, { status: 401, headers: { 'x-should-retry': 'false' } });
      log.error(request.method, pathname, error.code ?? '', error.message);
      return Response.json({ type: 'error', error: { type: 'api_error', message: 'Intelligent Developer could not answer. Try again.' } }, { status: 503, headers: { 'retry-after': '5' } });
    }
  };
}
