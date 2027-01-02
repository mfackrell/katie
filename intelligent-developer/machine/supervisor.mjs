// Runs on ID's machine and keeps it working: starts the agent, hands it the owner's messages, tells
// Katie what it is doing and steps in when a run goes nowhere. What ID does next is never decided here.
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir, totalmem } from 'node:os';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import * as say from './instructions.mjs';

const { ID_URL, ID_HOME = '/vercel/id', ID_WORK = '/vercel/work', ID_HARNESS = 'claude', ID_SPEED = '1', ID_BROWSER = 'install' } = process.env;
const BROWSER_TOOL = '@playwright/mcp@0.0.88';
const seconds = (n) => n * 1000 / Number(ID_SPEED);
const run = promisify(execFile);
const log = (...text) => console.log(new Date().toISOString(), ...text);
const short = (text, length = 280) => { const line = String(text ?? '').replace(/\s+/g, ' ').trim(); return line.length > length ? `${line.slice(0, length - 1)}…` : line; };

// The heartbeat waits for its time, or for something that is worth telling at once.
let news = false, hurry = null;
const wake = () => { news = true; hurry?.(); };
const pause = (ms) => news ? undefined : new Promise((done) => { const timer = setTimeout(done, ms); hurry = () => { clearTimeout(timer); done(); }; });

// ---------------------------------------------------------------------------
// Katie. The machine's network adds the access; nothing on the machine holds it.
// ---------------------------------------------------------------------------

async function call(path, body = {}) {
  const response = await fetch(ID_URL + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer added-by-the-network' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  if (response.status === 401) { log('This access has ended.'); end(); process.exit(0); }
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return response.json();
}

// Processor seconds since the machine started: everything but idle and waiting.
const processor = () => { try { return readFileSync('/proc/stat', 'utf8').split('\n')[0].trim().split(/\s+/).slice(1).reduce((sum, value, i) => [0, 1, 2, 5, 6, 7].includes(i) ? sum + Number(value) : sum, 0) / 100; } catch { return 0; } };
const reported = { at: Date.now(), cpu: processor() };
const activity = [];
let conversation, acknowledged = 0;

async function sync(resting) {
  const sent = activity.splice(0, 100), now = { at: Date.now(), cpu: processor() };
  news = false;
  try {
    const state = await call('/sync', { ack: acknowledged, conversation, activity: sent, resting, seconds: (now.at - reported.at) / 1000, cpu: now.cpu - reported.cpu, memory: Math.round(totalmem() / 2 ** 30) });
    Object.assign(reported, now);
    return { ...state, at: now.at };
  } catch (error) { activity.unshift(...sent); activity.splice(300); log('sync', error.message); return null; }
}

// ---------------------------------------------------------------------------
// The machine: a browser, and ID's name on its commits
// ---------------------------------------------------------------------------

const browserHome = `${ID_HOME}/browser`, playwright = `${browserHome}/node_modules/playwright/cli.js`;
async function prepare(brief) {
  const step = (command, args, options) => run(command, args, { timeout: 600000, maxBuffer: 1 << 26, ...options });
  if (ID_BROWSER === 'install' && !existsSync(`${browserHome}/ready`)) {
    try {
      await step('npm', ['install', '--prefix', browserHome, '--no-audit', '--no-fund', BROWSER_TOOL]);
      await step('sudo', [process.execPath, playwright, 'install-deps', 'chromium']);
      await step(process.execPath, [playwright, 'install', 'chromium']);
      const { stdout } = await step(process.execPath, ['-e', "process.stdout.write(require('playwright').chromium.executablePath())"], { cwd: browserHome });
      writeFileSync(`${browserHome}/ready`, stdout);
    } catch (error) { log('browser', error.message); }
  }
  // The sandbox firewall signs intercepted traffic with its system CA. Chromium on
  // this image uses a separate NSS database. Refresh trust on resume as well.
  const ca = '/usr/local/share/ca-certificates/vercel-proxy-ca.crt';
  if (ID_BROWSER === 'install' && existsSync(ca) && existsSync(`${browserHome}/ready`)) {
    const dir = `${homedir()}/.local/share/pki/nssdb`;
    mkdirSync(dir, { recursive: true });
    if (!existsSync('/usr/bin/certutil')) await step('sudo', ['apt-get', 'install', '-y', '--no-install-recommends', 'libnss3-tools']);
    const db = ['-d', 'sql:' + dir];
    if (!existsSync(dir + '/cert9.db')) await step('certutil', ['-N', ...db, '--empty-password']);
    const nickname = 'ID sandbox proxy';
    const old = await step('certutil', ['-L', ...db, '-n', nickname, '-a']).catch(() => null);
    if (old?.stdout.trim() !== readFileSync(ca, 'utf8').trim()) {
      if (old) await step('certutil', ['-D', ...db, '-n', nickname]);
      await step('certutil', ['-A', ...db, '-n', nickname, '-t', 'C,,', '-i', ca]);
    }
  }
  if (brief.connections.some(({ service }) => service === 'github')) {
    try {
      // Commits carry ID's name and belong to the account whose access it uses.
      const { stdout } = await step('gh', ['api', 'user', '--jq', '"\\(.id)+\\(.login)@users.noreply.github.com"'], { env: { ...process.env, GH_TOKEN: 'added-by-the-network' }, timeout: 30000 });
      await step('git', ['config', '--global', 'user.email', stdout.trim()]);
      await step('git', ['config', '--global', 'user.name', 'Intelligent Developer']);
    } catch (error) { log('git identity', error.message); }
  }
}

// ---------------------------------------------------------------------------
// The agent
// ---------------------------------------------------------------------------

let brief, agent = null, busy = false, heard = Date.now(), background = [], lost = null;
// What the protection below looks at: the last turn's failure, its tool calls, and troubles in a row.
let failure = null, tools = 0, troubles = 0;
const sent = new Map(), uses = new Map();

const transcript = (id) => { const root = `${homedir()}/.claude/projects`; return existsSync(root) && readdirSync(root).some((folder) => existsSync(`${root}/${folder}/${id}.jsonl`)); };

function environment({ model, effort }) {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('ID_'))),
    // One model, for ID and for every agent it commissions, reached only through ID's own ledger.
    ANTHROPIC_BASE_URL: ID_URL, ANTHROPIC_AUTH_TOKEN: 'added-by-the-network', ANTHROPIC_API_KEY: '',
    ANTHROPIC_MODEL: model, ANTHROPIC_DEFAULT_OPUS_MODEL: model, ANTHROPIC_DEFAULT_SONNET_MODEL: model, ANTHROPIC_DEFAULT_HAIKU_MODEL: model, ANTHROPIC_DEFAULT_FABLE_MODEL: model,
    CLAUDE_CODE_SUBAGENT_MODEL: model, CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1', CLAUDE_CODE_EFFORT_LEVEL: effort, CLAUDE_CODE_ALWAYS_ENABLE_EFFORT: '1',
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: '1000000', CLAUDE_CODE_AUTO_COMPACT_WINDOW: '180000', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '20000',
    CLAUDE_CODE_PROMPT_CACHE_TTL: '5m', CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: '5m', CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '10',
    CLAUDE_CODE_RETRY_WATCHDOG: '1', CLAUDE_CODE_RETRY_WATCHDOG_MAX_WAIT_MS: '1800000', API_TIMEOUT_MS: '800000',
    CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_ATTRIBUTION_HEADER: '0',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_CRON: '1', CLAUDE_CODE_DISABLE_WORKFLOWS: '1', ENABLE_TOOL_SEARCH: 'false',
    // The command line tools want a value here; the real credentials are added on the way out.
    GH_TOKEN: 'added-by-the-network', VERCEL_TOKEN: 'addedbythenetwork', SUPABASE_ACCESS_TOKEN: `sbp_${'0'.repeat(40)}`,
  };
}

// Starts the agent, in its earlier conversation if that is still here. Says whether it was.
function start() {
  const file = (name, content) => { writeFileSync(`${ID_HOME}/${name}`, typeof content === 'string' ? content : JSON.stringify(content)); return `${ID_HOME}/${name}`; };
  const servers = { katie: { type: 'http', url: `${ID_URL}/tools/${brief.role}`, headers: { Authorization: 'Bearer added-by-the-network' }, timeout: 120000 } };
  if (existsSync(`${browserHome}/ready`)) {
    servers.browser = { command: process.execPath, args: [`${browserHome}/node_modules/@playwright/mcp/cli.js`, '--headless', '--isolated', '--no-sandbox', '--executable-path', readFileSync(`${browserHome}/ready`, 'utf8'), '--output-dir', `${ID_HOME}/browser-output`] };
  }
  const earlier = conversation && conversation !== lost && transcript(conversation) ? conversation : null;
  const child = spawn(ID_HARNESS, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--replay-user-messages', '--dangerously-skip-permissions',
    '--system-prompt-file', file('instructions.txt', brief.role === 'developer' ? say.DEVELOPER : say.VERIFIER), '--append-subagent-system-prompt-file', file('commissioned.txt', say.COMMISSIONED),
    '--settings', file('settings.json', { attribution: { commit: '', pr: '' }, skipWebFetchPreflight: true }), '--strict-mcp-config', '--mcp-config', file('tools.json', { mcpServers: servers }),
    '--disable-slash-commands', '--disallowedTools', 'ReportFindings,ListAgents,ScheduleWakeup', ...(earlier ? ['--resume', earlier] : [])],
  { cwd: ID_WORK, env: environment(brief), stdio: ['pipe', 'pipe', 'inherit'] });
  agent = child; busy = true; heard = Date.now(); background = []; failure = null; tools = 0;
  sent.clear(); uses.clear();
  let begun = false;
  createInterface({ input: child.stdout }).on('line', (line) => {
    let event; try { event = JSON.parse(line); } catch { return; }
    if (agent !== child) return;
    begun = true; heard = Date.now(); hear(event);
  });
  child.stdin.on('error', () => {});
  child.on('error', (error) => log('agent', error.message));
  child.on('close', (code, signal) => {
    if (agent !== child) return;
    log('The agent ended', code ?? signal);
    if (earlier && !begun) lost = earlier;
    agent = null; busy = false; troubles++; wake();
  });
  log(earlier ? 'The agent continues' : 'The agent starts', brief.role, brief.model);
  return !!earlier;
}

function end() {
  const child = agent;
  if (!child) return;
  agent = null; busy = false;
  child.kill('SIGTERM');
  setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 10000).unref();
}

// A message without a turn is read together with the next one.
function tell(content, { id, turn = true } = {}) {
  const uuid = randomUUID();
  if (id) sent.set(uuid, id);
  if (turn) busy = true;
  heard = Date.now();
  agent?.stdin.write(`${JSON.stringify({ type: 'user', uuid, message: { role: 'user', content }, parent_tool_use_id: null, client_composed: true, ...(turn ? {} : { shouldQuery: false }) })}\n`);
}

// What the agent reports while it works.
function hear(event) {
  const kind = `${event.type}/${event.subtype ?? ''}`, by = event.parent_tool_use_id, content = Array.isArray(event.message?.content) ? event.message.content : [];
  if (kind === 'system/init') conversation = event.session_id;
  else if (kind === 'system/session_state_changed') { busy = event.state !== 'idle'; if (!busy) wake(); }
  else if (kind === 'system/background_tasks_changed') background = (event.tasks ?? []).filter((task) => !task.ambient);
  else if (event.type === 'result') { failure = event.is_error ? { status: event.api_error_status, text: event.result ?? event.errors?.join(' ') } : null; if (!failure) troubles = 0; }
  else if (event.type === 'user' && event.isReplay) { const id = sent.get(event.uuid); if (id) { acknowledged = Math.max(acknowledged, id); wake(); } }
  else if (event.type === 'user') for (const block of content) { if (block.type === 'tool_result') repeated(uses.get(block.tool_use_id), block, by ?? ''); uses.delete(block.tool_use_id); }
  else if (event.type === 'assistant') {
    for (const block of content) {
      if (block.type === 'text' && block.text.trim()) activity.push({ kind: by ? 'agent' : 'note', summary: short(block.text, 500) });
      if (block.type !== 'tool_use') continue;
      tools++; uses.set(block.id, block);
      const input = block.input ?? {}, detail = ['description', 'file_path', 'query', 'url', 'title', 'message', 'question', 'report', 'name', 'element', 'command'].map((key) => input[key]).find((value) => typeof value === 'string' && value);
      activity.push({ kind: by ? 'agent' : 'tool', summary: short(`${block.name.replace(/^mcp__/, '').replaceAll('_', ' ')}${detail ? `: ${detail}` : ''}`) });
    }
  }
}

// ---------------------------------------------------------------------------
// Protection against a run that goes nowhere
// ---------------------------------------------------------------------------

let halted = null;
function halt(reason) {
  if (halted) return;
  log('halt', reason); end(); wake();
  halted = { at: 0, reason: `ID paused this project because ${reason} Everything it has done is saved. Reply to let it continue, with any direction you want to give.` };
}

// The same step failing the same way again and again, or repeated without a break to no effect.
const failures = new Map(), steps = new Map();
function repeated(use, result, by) {
  if (!use) return;
  const signature = createHash('sha256').update(JSON.stringify([use.name, use.input, result.content])).digest('hex');
  let times;
  if (result.is_error) { times = (failures.get(signature) ?? 0) + 1; failures.set(signature, times); }
  else { const last = steps.get(by); times = last?.signature === signature ? last.times + 1 : 1; steps.set(by, { signature, times }); }
  if (times >= (result.is_error ? 12 : 40)) halt(`it repeated the same step ${times} times with the same result.`);
  else if (times % (result.is_error ? 3 : 10) === 0) tell(say.repeating(times));
}

// The agent ended its turn although the project is open: ask it to go on, less and less eagerly,
// and stop when its turns stay without work or the model service keeps refusing.
let idle = 0, next = null;
function carryOn(asked) {
  if (busy || !agent || asked < heard || (background.length && Date.now() - heard < seconds(600))) return;
  if (!next && failure) {
    troubles++;
    if (troubles >= ([400, 401, 402, 403, 404].includes(failure.status) ? 3 : 8)) return halt(`the model service does not accept its requests (${short(failure.text, 200) || `status ${failure.status}`}).`);
    next = { at: Date.now() + seconds(Math.min(900, 15 * 2 ** troubles)), text: say.recovered };
  } else if (!next) {
    idle = tools ? (tools < 5 ? idle + 1 : 0) : idle + 7;
    if (idle >= 21) return halt('it kept ending its work without finishing the project or asking for anything.');
    next = { at: Date.now() + seconds(idle > 1 ? 15 * idle : 0), text: brief.role === 'developer' ? say.unfinished : say.unjudged };
  }
  if (Date.now() < next.at) return;
  const { text } = next;
  next = null; tools = 0; tell(text);
}
const afresh = () => { idle = troubles = 0; next = null; failures.clear(); steps.clear(); };

// ---------------------------------------------------------------------------
// The heartbeat
// ---------------------------------------------------------------------------

async function main() {
  const read = async () => { for (;;) try { return await call('/brief'); } catch (error) { log('brief', error.message); await new Promise((done) => setTimeout(done, seconds(5))); } };
  brief = await read();
  conversation = brief.conversation ?? undefined;
  let ready = false, delivered = 0, since = null, startAt = 0;
  prepare(brief).catch((error) => log('prepare', error.message)).then(() => { ready = true; wake(); });

  for (;;) {
    if (halted && !halted.at) await call('/halt', halted).then(() => { halted.at = Date.now(); }, (error) => log('halt', error.message));
    const state = await sync(!!since && !busy);
    if (state?.ended) { end(); log('The project has ended.'); return; }
    if (state && !state.run) {
      // ID asked, delivered or was paused: it may finish its sentence, then the machine rests.
      since ??= Date.now();
      if (busy && Date.now() - since > seconds(150)) end();
    } else if (state) {
      // The owner replied, or the pause is over.
      if (since || (halted?.at && state.at > halted.at)) { since = halted = null; afresh(); }
      if (troubles >= 6 && !agent) halt('its agent stopped unexpectedly several times in a row.');
      if (ready && !agent && !halted && Date.now() >= startAt) {
        startAt = Date.now() + seconds(Math.min(300, 5 * 2 ** troubles));
        brief = await read(); delivered = 0;
        // A message that is waiting is read together with the first one.
        const known = conversation, turn = !state.messages.length;
        if (start()) tell(say.resumed(brief), { turn });
        else if (brief.role === 'verifier') tell(say.verification(brief));
        else tell([{ type: 'text', text: brief.assignment }, { type: 'text', text: (known ? say.restored : say.opening)(brief) }], { turn });
      }
      if (agent) {
        for (const message of state.messages.filter(({ id }) => id > delivered && id > acknowledged)) { delivered = message.id; afresh(); tell(say.incoming(message), { id: message.id }); }
        if (busy && Date.now() - heard > seconds(2700)) { log('The agent hangs.'); end(); troubles++; } else carryOn(state.at);
      }
    }
    await pause(seconds(next ? 2 : 10));
  }
}

process.on('SIGTERM', () => { end(); process.exit(0); });
for (const folder of [ID_HOME, ID_WORK]) mkdirSync(folder, { recursive: true });
main().catch((error) => { log(error.stack); process.exitCode = 1; end(); });
