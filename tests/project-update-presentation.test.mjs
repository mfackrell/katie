import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
const exports = {};
runInNewContext(ts.transpileModule(readFileSync('lib/ui/project-update.ts','utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, { exports, URL });
const { projectUpdate } = exports;
const id='12345678-1234-4234-8234-123456789abc', sha='a'.repeat(40), hash='b'.repeat(64);
const wrap=(status,body)=>`<!-- katie-project-status:${id}:${status} -->\n\n${body}`;

test('only explicit known project envelopes receive compact presentation',()=>{
  for(const content of ['Completed: ordinary answer',`Discuss commit ${sha}.`,`User quoted: ${wrap('blocked','Problem')}`,wrap('unknown_state','Problem'),wrap('__proto__','Problem'),wrap('constructor','Problem'),wrap('running','')]) assert.equal(projectUpdate(content),null);
});
test('canonical completion retains exact claim and usable URL without exposing diagnostic SHA',()=>{
  const raw=wrap('completed',`Completed: Example application.\n\nVerified commit: ${sha}. Independent implementation review and all 6 approved deployed acceptance checks passed.\n\nVerified preview: https://fixture-preview.example/app?ref=original`);
  const p=projectUpdate(raw);
  assert.equal(p.title,'Completed: Example application');
  assert.equal(p.summary,'Independent implementation review and all 6 approved deployed acceptance checks passed.');
  assert.equal(p.previewUrl,'https://fixture-preview.example/app?ref=original');
  assert.equal(p.projectId,id);assert.equal(p.raw,raw);assert.ok(!p.summary.includes(sha));
  for(const url of ['javascript:alert(1)','https://user:pass@example.com','not-a-url']) assert.equal(projectUpdate(raw.replace('https://fixture-preview.example/app?ref=original',url)).previewUrl,undefined);
});
test('only a completed project is presented as completed',()=>{
  for(const [status,title] of [['verifying','Not complete yet: release and live verification'],['blocked','Project is blocked'],['completed','Project completed']])
    assert.equal(projectUpdate(wrap(status,'Release of Example application: merged.')).title,title);
  const ready=projectUpdate(wrap('verifying',`Ready for deployment: Example application.\n\nVerified commit: ${sha}. Independent implementation review and all 6 approved deployed acceptance checks passed.\n\nVerified preview: https://fixture-preview.example/app`));
  assert.equal(ready.title,'Ready for deployment: Example application');
});
test('technical blockers keep exact evidence under details and the required owner action prominent',()=>{
  const raw=wrap('blocked',`Blocked at development: provider_retry_pending task ${id} commit ${sha} at 2026-11-28T12:00:00Z\n\nAttempted: Verified saved receipts.\nRequired: Choose the target repository before continuing. No additional spending is authorized.`);
  const p=projectUpdate(raw);
  assert.equal(p.title,'Project is blocked');assert.match(p.summary,/not complete/);
  assert.equal(p.action,'Choose the target repository before continuing. No additional spending is authorized.');assert.equal(p.raw,raw);
  for(const token of [id,sha,'2026-11-28T12:00:00Z','provider_retry_pending']) assert.ok(!p.summary.includes(token));
  assert.equal(projectUpdate(wrap('blocked','The approved allowance is exhausted. This project is not complete.')).summary,'The approved allowance is exhausted. This project is not complete.');
});
test('approval terms and exact clarification questions retain their original presentation',()=>{
  const action=`Reply **approve project ${hash.slice(0,12)}** to authorize this saved scope once.`;
  const raw=wrap('awaiting_approval',`<!-- katie-project-approval:${hash} -->\n\nExact saved scope and limits\n${action}`);
  assert.equal(projectUpdate(raw),null,'Approval scope and limits remain fully rendered beside the exact command');
  assert.equal(projectUpdate(wrap('awaiting_approval','A different exact consent flow.')),null);
  const question='Which repository should receive the approved change?';
  assert.equal(projectUpdate(wrap('awaiting_input',question)).action,question);
});
