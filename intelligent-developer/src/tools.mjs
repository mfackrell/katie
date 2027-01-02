// The tools that are ID's own: its line to the owner, its memory, its resources and the end of a
// project. Everything else it works with (terminal, files, browser, research, its agents) lives on
// its machine. Spoken over the Model Context Protocol, as plain request and answer.
const text = (description) => ({ type: 'string', description });
const flag = (description) => ({ type: 'boolean', description });
const tool = (name, description, properties = {}, required = []) => ({ name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } });

const tools = {
  developer: [
    tool('report_progress', 'Send the owner a progress report. They read it in Katie, usually on a phone, and are not a programmer: say what works now and what comes next, in a few plain sentences. For moments that matter to them, not for every step. Your work continues.',
      { message: text('The report, in plain language.'), title: text('Optional short name for the project, shown in Katie from now on.') }, ['message']),
    tool('ask_owner', 'Stop and wait for the owner. Only for a genuine blocker that you cannot resolve: a credential only they can provide, a purchase or a new recurring charge, or a decision about their business. Say what you need, why, and exactly what they should do. After this call end your turn: the work continues when they reply, and their reply is your next message.',
      { question: text('What you need from the owner, complete in itself.') }, ['question']),
    tool('request_completion', 'Say that the assignment is fully delivered and working in production. An independent verifier then checks production against the original assignment, without seeing your work. Call it once you have checked every requirement in production yourself. After this call end your turn: if something does not hold you get the findings and continue, otherwise the project is complete.',
      { report: text('The completion report for the owner, in plain language: what was delivered, where it is and how to use it.'),
        urls: { type: 'array', items: { type: 'string' }, description: 'Where the result runs in production.' },
        notes: text('What the verifier needs to find and reach everything: repositories, commits, projects, test sign-ins. No secrets.') }, ['report']),
    tool('resources', 'What this project has used and what remains, as of now: model calls, tokens, spending and machine time, including every agent you commissioned.'),
    tool('remember', 'Keep a note outside this machine, for after an interruption or for later projects. Writing to an existing name replaces that note.',
      { name: text('Short name in lower case, such as decisions or deployment.'), note: text('The note, up to 12,000 characters. No secrets.'), shared: flag('True for a lesson that helps in every later project. Leave out for notes about this project.') }, ['name', 'note']),
    tool('recall', 'Read your notes: those of this project and the lessons shared by all your projects.', { search: text('Optional words the note must contain.') }),
    tool('forget', 'Remove a note that is wrong or no longer needed.', { name: text('The name of the note.'), shared: flag('True if it is a shared lesson.') }, ['name']),
  ],
  verifier: [
    tool('submit_verdict', 'Give your verdict and end the verification. It passes only if every requirement of the original assignment holds in production.',
      { passed: flag('True only if every single check passed.'), summary: text('The verdict in a few plain sentences, for the owner.'),
        checks: { type: 'array', minItems: 1, description: 'One entry for every requirement of the original assignment and of the owner\'s later messages.', items: { type: 'object', additionalProperties: false, required: ['requirement', 'passed', 'evidence'],
          properties: { requirement: text('The requirement, as the owner put it.'), passed: flag('Whether it holds in production.'), evidence: text('What you did and what you saw. For a failure: what is missing or wrong, precisely enough to fix it.') } } } }, ['passed', 'summary', 'checks']),
    tool('resources', 'What this project has used and what remains, as of now.'),
  ],
};

const actions = {
  report_progress: async (records, access, a) => { await records('report', { access, body: a.message, title: a.title }); return 'Sent. Continue.'; },
  ask_owner: async (records, access, a) => { await records('ask', { access, body: a.question }); return 'The owner has been asked. End your turn now; their reply arrives as your next message.'; },
  request_completion: async (records, access, a) => {
    const attempt = await records('request_completion', { access, report: a.report, delivery: { urls: a.urls ?? [], notes: a.notes ?? '' } });
    return `Independent production verification ${attempt} has been requested. End your turn now.`;
  },
  resources: async (records, access) => JSON.stringify(await records('resources', { access }), null, 1),
  remember: async (records, access, a) => { await records('remember', { access, name: a.name, body: a.note, shared: a.shared ?? false }); return 'Kept.'; },
  recall: async (records, access, a) => {
    const notes = await records('recall', { access, query: a.search });
    return notes.map((n) => `## ${n.name}${n.shared ? ' (shared)' : ''}, ${n.updated_at.slice(0, 16)}Z\n${n.body}`).join('\n\n') || 'No notes.';
  },
  forget: async (records, access, a) => (await records('forget', { access, name: a.name, shared: a.shared ?? false }) ? 'Removed.' : 'There is no note of that name.'),
  submit_verdict: async (records, access, a) => { await records('submit_verdict', { access, passed: a.passed, summary: a.summary, checks: a.checks }); return 'The verdict is recorded and the verification is over. End your turn now.'; },
};

const fits = (schema, value) => {
  if (schema.type === 'string') return typeof value === 'string';
  if (schema.type === 'boolean') return typeof value === 'boolean';
  if (schema.type === 'array') return Array.isArray(value) && value.length >= (schema.minItems ?? 0) && value.every((item) => fits(schema.items, item));
  return !!value && typeof value === 'object' && !Array.isArray(value) && schema.required.every((name) => name in value)
    && Object.entries(value).every(([name, item]) => name in schema.properties ? fits(schema.properties[name], item) : false);
};

export function toolsEndpoint({ records }) {
  async function call(role, access, { name, arguments: input = {} } = {}) {
    const known = tools[role].find((item) => item.name === name);
    if (!known) return { isError: true, content: [{ type: 'text', text: `There is no tool named ${name}.` }] };
    if (!fits(known.inputSchema, input)) return { isError: true, content: [{ type: 'text', text: `${name} expects: ${JSON.stringify(known.inputSchema)}` }] };
    if (Object.entries(input).some(([key, value]) => known.inputSchema.required.includes(key) && typeof value === 'string' && !value.trim())) return { isError: true, content: [{ type: 'text', text: `${name} needs every required text.` }] };
    try { return { content: [{ type: 'text', text: await actions[name](records, access, input) }] }; }
    catch (error) { return { isError: true, content: [{ type: 'text', text: error.message }] }; }
  }
  async function answer(role, access, message) {
    const { id, method, params } = message ?? {};
    if (id === undefined || id === null) return null;
    const result = (value) => ({ jsonrpc: '2.0', id, result: value });
    if (method === 'initialize') return result({ protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'katie', version: '1' } });
    if (method === 'ping') return result({});
    if (method === 'tools/list') return result({ tools: tools[role] });
    if (method === 'tools/call') return result(await call(role, access, params));
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method ${method}` } };
  }
  return async function endpoint(request, role, access) {
    if (!tools[role]) return new Response(null, { status: 404 });
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });
    const body = await request.json().catch(() => undefined);
    if (body === undefined) return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Not JSON' } }, { status: 400 });
    const answers = (await Promise.all((Array.isArray(body) ? body : [body]).map((message) => answer(role, access, message)))).filter(Boolean);
    if (!answers.length) return new Response(null, { status: 202 });
    return Response.json(Array.isArray(body) ? answers : answers[0]);
  };
}
