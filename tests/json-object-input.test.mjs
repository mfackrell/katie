import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {modules} from './helpers/load-project-modules.mjs';

// A provider accepts the JSON-object output mode only when the request's input messages mention JSON; the
// output contract in `instructions` does not count. A management request whose evidence happened not to
// contain the word was refused before inference and stopped a project. These tests pin the guarantee and
// that every mission request which selects that mode is built through it.
const {jsonObjectInput, JSON_OBJECT_INPUT_NOTICE} = modules()('@/lib/missions/json-object-input');
const jsonMode = {format: {type: 'json_object'}};
const plain = value => JSON.parse(JSON.stringify(value));

test('the transport is restated in an input that does not name it', () => {
  const request = {model: 'm', instructions: 'Return only {"commands":[...]} JSON.', input: [{role: 'user', content: 'Evidence about the package.'}], text: jsonMode};
  const built = jsonObjectInput(request);
  assert.match(JSON_OBJECT_INPUT_NOTICE, /\bJSON\b/);
  assert.deepEqual(plain(built.input), [{role: 'user', content: 'Evidence about the package.\n\n' + JSON_OBJECT_INPUT_NOTICE}]);
  assert.equal(built.instructions, request.instructions); assert.deepEqual(built.text, jsonMode);
  assert.deepEqual(request.input, [{role: 'user', content: 'Evidence about the package.'}], 'the caller\'s request is not mutated');
  assert.deepEqual(plain(jsonObjectInput(built)), plain(built), 'building twice adds nothing');
});

test('an input that already names JSON, in any case or form, is sent unchanged', () => {
  for (const content of ['Return JSON.', 'see package.json', '{"kind":"Json"}', 'a jsonb column']) {
    const request = {input: [{role: 'user', content}], text: jsonMode};
    assert.equal(jsonObjectInput(request), request);
  }
  const parts = {input: [{role: 'user', content: [{type: 'input_text', text: 'Reply in json'}, {type: 'input_image', image_url: 'data:image/png;base64,AA=='}]}], text: jsonMode};
  assert.equal(jsonObjectInput(parts), parts);
});

test('only the JSON-object mode is touched; every other request passes through as it is', () => {
  for (const request of [
    {input: [{role: 'user', content: 'Evidence'}]},
    {input: [{role: 'user', content: 'Evidence'}], text: {format: {type: 'json_schema', name: 'mission_plan', schema: {}}}},
    {input: 'Evidence', text: jsonMode},
  ]) assert.equal(jsonObjectInput(request), request);
});

test('the notice joins the last user text, also in multi-part and multi-message inputs', () => {
  const image = {type: 'input_image', image_url: 'data:image/png;base64,AA=='};
  const parts = jsonObjectInput({input: [{role: 'user', content: [{type: 'input_text', text: 'First'}, image, {type: 'input_text', text: 'Last'}]}], text: jsonMode});
  assert.deepEqual(plain(parts.input[0].content), [{type: 'input_text', text: 'First'}, image, {type: 'input_text', text: 'Last\n\n' + JSON_OBJECT_INPUT_NOTICE}]);
  const turns = jsonObjectInput({input: [{role: 'user', content: 'One'}, {role: 'assistant', content: 'Two'}, {role: 'user', content: 'Three'}, {type: 'function_call_output', call_id: 'c', output: '4'}], text: jsonMode});
  assert.deepEqual(plain(turns.input.map(entry => entry.content ?? null)), ['One', 'Two', 'Three\n\n' + JSON_OBJECT_INPUT_NOTICE, null]);
  const none = jsonObjectInput({input: [{type: 'function_call_output', call_id: 'c', output: '4'}], text: jsonMode});
  assert.deepEqual(plain(none.input.at(-1)), {role: 'user', content: JSON_OBJECT_INPUT_NOTICE}, 'an input without user text gains one user message');
});

test('every mission request that selects the JSON-object mode is built through the guarantee', () => {
  const dir = new URL('../lib/missions/', import.meta.url);
  const selecting = readdirSync(dir).filter(file => file.endsWith('.ts') && file !== 'json-object-input.ts')
    .filter(file => /type:'json_object'/.test(readFileSync(new URL(file, dir), 'utf8')));
  assert.deepEqual(selecting.sort(), ['model.ts', 'specification-repair-request.ts'], 'a new JSON-object request must be added to this test and built through jsonObjectInput');
  const model = readFileSync(new URL('model.ts', dir), 'utf8');
  const start = model.indexOf('const request=jsonObjectInput({');
  assert.ok(start > 0, 'the mission request is built through jsonObjectInput');
  const end = model.indexOf('\n  });\n', start);
  const built = model.slice(start, end);
  assert.equal(model.split("type:'json_object'").length - 1, built.split("type:'json_object'").length - 1, 'no JSON-object request is built outside it');
  assert.ok(model.indexOf('const countInput:Record<string,unknown>={...request};') > end, 'token counting and inference share the built request');
  const repair = readFileSync(new URL('specification-repair-request.ts', dir), 'utf8');
  assert.match(repair, /return jsonObjectInput\(\{model,instructions:[^;]*text:\{format:\{type:'json_object'\}\}\}\);/);
});
