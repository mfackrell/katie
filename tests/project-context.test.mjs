import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { canonicalJSON, contractHash, parseProjectContext, projectMarker, projectMarkerBytes, validateContract, PROJECT_MARKER_MAX_BYTES, PROJECT_MARKER_MAX_ENCODED } from '../scripts/project-context.mjs';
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
