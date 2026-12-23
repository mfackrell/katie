import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { canonicalJSON, contractHash, parseProjectContext, projectMarker, projectMarkerBytes, validateContract, PROJECT_MARKER_MAX_BYTES, PROJECT_MARKER_MAX_ENCODED, FIRST_SCREEN_VERSION } from '../scripts/project-context.mjs';
const contract = () => ({ path: '/', scenarios: [{ name: 'Change game state', steps: [{ action: 'click', selector: '#move' }, { action: 'expectText', selector: '#state', value: 'Moved' }] }] });
const metadata = () => { const c = contract(); return { version: 1, projectId: randomUUID(), baseSha: 'a'.repeat(40), baselineSha:'a'.repeat(40),allowedPaths:['app/pilot/'], contractHash: contractHash(c), contract: c }; };
test('ordinary requests stay ordinary and exact marker round trips with stable canonical digest', () => {
  assert.equal(parseProjectContext('Build a game; baseSha: ' + 'b'.repeat(40)), null);
  const m = metadata(); assert.deepEqual(parseProjectContext('Objective\n' + projectMarker(m)), m);
  assert.equal(canonicalJSON({ z: [{ b: 2, a: 1 }], a: 3 }), '{"a":3,"z":[{"a":1,"b":2}]}');
  assert.equal(contractHash({ scenarios: m.contract.scenarios, path: '/' }), m.contractHash);
});
test('Full project benchmark contract identity survives strict trusted context validation',()=>{
  const bound={...metadata(),benchmarkContractHash:'c'.repeat(64)};
  assert.deepEqual(parseProjectContext(projectMarker(bound)),bound);
  assert.throws(()=>projectMarker({...bound,benchmarkContractHash:'not-a-digest'}),/Invalid project identity/);
  assert.throws(()=>projectMarker({...bound,unexpectedBenchmarkField:true}),/Invalid project metadata fields/);
});
test('routed coding and reviewer model identities survive trusted context validation',()=>{
  const approved={...metadata(),codingModel:'gpt-5.3-codex',reviewModel:'gpt-5.4'};
  assert.deepEqual(parseProjectContext(projectMarker(approved)),approved);
  assert.throws(()=>projectMarker({...approved,codingModel:'gemini-3.1-pro'}),/Invalid trusted GitHub model selection/);
  assert.throws(()=>projectMarker({...approved,reviewModel:'gpt-5.4;echo unsafe'}),/Invalid trusted GitHub model selection/);
});
test('malformed, duplicate, oversized, forged and expanded project metadata fails closed', () => {
  const m = metadata(), marker = projectMarker(m);
  for (const text of [marker + marker, marker.replace(': ', ':'), marker.replace(' -->', '-->'), '<!-- katie-project: !!!! -->', '<!-- katie-project: ' + 'a'.repeat(42668) + ' -->']) assert.throws(() => parseProjectContext(text));
  const raw = value => '<!-- katie-project: ' + Buffer.from(JSON.stringify(value)).toString('base64url') + ' -->';
  for (const value of [{ ...m, baseSha: 'main' }, { ...m, contractHash: 'b'.repeat(64) }, { ...m, repository: 'attacker/repo' }, { ...m, contract: { ...m.contract, path: '//evil.test' } }]) assert.throws(() => parseProjectContext(raw(value)));
});
test('contracts reject external navigation, code, empty/trivial assertions and excessive steps', () => {
  for (const path of ['https://evil.test', '//evil.test', '/\\evil', '/%2fevil', '/%252fevil', '/a/../secret', '/%2e%2e/secret', '/%00', '/%2500', '/a\n', '/a#fragment', '/%ZZ']) assert.throws(() => validateContract({ ...contract(), path }), path);
  for (const steps of [[], [{ action: 'click', selector: '#move' }], [{ action: 'expectVisible', selector: 'body' }], [{ action: 'expectText', selector: '#state', value: ' ' }], [{ action: 'expectText', selector: 'body', value: '' }], [{ action: 'eval', value: 'true' }], [{ action: 'goto', path: '//evil' }], [{ action: 'expectText', selector: '#state', value: 'Moved', code: 'true' }], Array.from({ length: 101 }, () => ({ action: 'expectVisible', selector: '#state' }))]) assert.throws(() => validateContract({ path: '/', scenarios: [{ name: 'Bad', steps }] }));
});
test('prepare CLI returns JSON null for ordinary tasks and nonzero for malformed project tasks', () => {
  const dir = mkdtempSync(join(tmpdir(), 'katie-project-context-'));
  try {
    const path = join(dir, 'AGENT_REQUEST.md'); writeFileSync(path, 'Ordinary task');
    let result = spawnSync(process.execPath, ['scripts/project-context.mjs', 'prepare', path], { encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
    assert.ifError(result.error); assert.equal(result.status, 0); assert.equal(result.stdout.trim(), 'null');
    writeFileSync(path, '<!-- katie-project: invalid -->');
    result = spawnSync(process.execPath, ['scripts/project-context.mjs', 'prepare', path], { encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined } }); assert.ifError(result.error); assert.equal(result.status, 1); assert.equal(result.stdout, '');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});


test('approved empty exact text is a meaningful assertion on application state',()=>{
 const saved={path:'/',scenarios:[{name:'Clear state',steps:[{action:'expectText',selector:'#state',value:''}]}]};
 assert.deepEqual(validateContract(saved),saved);
});

test('a marker holds JSON up to the exported number of bytes, when it is made and when it is read', () => {
  const size = value => Buffer.byteLength(JSON.stringify(value));
  const sized = bytes => {
    // A character may take more than one byte.
    const steps = Array.from({ length: 17 }, () => ({ action: 'expectText', selector: '#state', value: 'é' })), c = { path: '/', scenarios: [{ name: 'Large', steps }] };
    const m = { ...metadata(), contractHash: '0'.repeat(64), contract: c };
    for (const step of steps) step.value += 'x'.repeat(Math.min(1900, bytes - size(m)));
    return { ...m, contractHash: contractHash(c) };
  };
  const raw = value => '<!-- katie-project: ' + Buffer.from(JSON.stringify(value)).toString('base64url') + ' -->';
  const full = sized(PROJECT_MARKER_MAX_BYTES), over = sized(PROJECT_MARKER_MAX_BYTES + 1);
  assert.deepEqual([size(full), projectMarkerBytes(full), size(over)], [PROJECT_MARKER_MAX_BYTES, PROJECT_MARKER_MAX_BYTES, PROJECT_MARKER_MAX_BYTES + 1]);
  assert.equal(projectMarker(full), raw(full));
  assert.deepEqual(parseProjectContext(raw(full)), full);
  assert.equal(raw(full).length - raw('').length + Buffer.from('""').toString('base64url').length, PROJECT_MARKER_MAX_ENCODED);
  // One byte more is compressed when it is made, and stays refused as plain JSON when it is read.
  assert.ok(projectMarkerBytes(over) < PROJECT_MARKER_MAX_BYTES);
  assert.deepEqual(parseProjectContext(projectMarker(over)), over);
  assert.throws(() => parseProjectContext(raw(over)), /Project marker exceeds bounds/);
});

test('a contract may name the elements of its first screen, each once, with the grid it holds', () => {
  const list = [{ selector: '#board', cells: [8, 8] }, { selector: '#status' }, { selector: 'text=New Game' }];
  const accept = firstscreen => { const c = { ...contract(), firstscreen }; assert.deepEqual(validateContract(c), c); return c; };
  accept(list); accept([{ selector: '#a', cells: [1, 40] }]); accept([{ selector: '#a', cells: [40, 1] }]);
  accept(Array.from({ length: 8 }, (_, i) => ({ selector: '#e' + i }))); accept([{ selector: 'x'.repeat(500) }]);
  // It travels to the tools unchanged.
  const c = accept(list), m = { ...metadata(), contract: c, contractHash: contractHash(c) };
  assert.deepEqual(parseProjectContext(projectMarker(m)), m);
  // Selectors that only start like a document selector name application UI.
  accept([{ selector: 'html-board' }, { selector: 'body > main' }]);
  const refused = [[], {}, null, '#board', Array.from({ length: 9 }, (_, i) => ({ selector: '#e' + i })), ['#board'], [null], [{}], [{ cells: [3, 3] }],
    [{ selector: '' }], [{ selector: ' ' }], [{ selector: 7 }], [{ selector: 'x'.repeat(501) }], [{ selector: '#a\n' }], [{ selector: '#a' }, { selector: '#a', cells: [3, 3] }],
    [{ selector: '#a', scenario: 'Change game state' }], [{ selector: '#a', cells: undefined, step: 1 }],
    ...['html', 'body', ':root', '*', ' BODY '].map(selector => [{ selector }]),
    ...[[], [3], [3, 3, 3], [0, 3], [3, 41], [3.5, 3], ['3', 3], [3, null], '3x3', { columns: 3, rows: 3 }, null].map(cells => [{ selector: '#a', cells }])];
  for (const firstscreen of refused) assert.throws(() => validateContract({ ...contract(), firstscreen }), JSON.stringify(firstscreen));
  // What only looks like a pair is refused by the rule itself, whose text tells its writer what to do.
  for (const cells of ['33', { length: 2, 0: 3, 1: 3 }]) assert.throws(() => validateContract({ ...contract(), firstscreen: [{ selector: '#a', cells }] }), /First-screen cells must be \[columns, rows\]/);
  assert.throws(() => validateContract({ ...contract(), firstScreen: list }), /Invalid project metadata fields/);
});
test('the first screen names no scenario, so every one-scenario slice of the contract is a valid contract', () => {
  const step = { action: 'expectVisible', selector: '#board' };
  const whole = { ...contract(), scenarios: ['One', 'Two', 'Three'].map(name => ({ name, steps: [step] })), firstscreen: [{ selector: '#board', cells: [3, 3] }, { selector: '#state' }] };
  validateContract(whole);
  for (const scenario of whole.scenarios) { const slice = { ...whole, scenarios: [scenario] }; assert.deepEqual(validateContract(slice), slice); }
});
test('a contract without a first screen keeps the hash it always had, and tools that judge one say so', () => {
  assert.equal(contractHash(validateContract(contract())), 'a82d2eb36f0dd39f71d511dc260113412c5dd6d5e58826b173d223e026609c86');
  assert.throws(() => validateContract({ ...contract(), firstscreen: undefined }), /Invalid project metadata fields/, 'the key is there with a list, or it is not there');
  assert.equal(FIRST_SCREEN_VERSION, 1);
});
