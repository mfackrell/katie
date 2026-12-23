import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {boundVerificationResult,verificationRepairText,verificationStopSummary,verificationFailureIdentity,verificationFacts} from '../scripts/benchmark/native-verification-summary.mjs';
import {NATIVE_RUN_POLICY} from '../scripts/benchmark/native-run-policy.mjs';
import {sanitizeEvidence} from '../scripts/benchmark/native-execution-evidence.mjs';

// The trusted verifier (scripts/project-ci.mjs) and the reader of its result
// (native-verification-summary.mjs) are separate programs. This suite pins the
// contract between them: a stage is described by `detail`, and that description
// must reach the repair worker whole. A result shaped exactly as the verifier
// writes it is used, never a richer shape the verifier does not produce.
const producer=readFileSync(new URL('../scripts/project-ci.mjs',import.meta.url),'utf8');
const head='a'.repeat(40);
const produced=stages=>({version:1,kind:'project-verification',projectId:'p',baseSha:'b'.repeat(40),headSha:head,outcome:'failed',passed:false,exitCode:1,limits:{},
 stages:stages.map(([id,status,detail])=>({id,status,seconds:1.5,detail})),platformFindings:[],notes:[]});
const modelDetail='Registered game model acceptance failed: scenario sample-turn: action 0 {"type":"play","index":0} disagreed with expected state at $.done: expected (absent), actual false';
const typeDetail='npm run typecheck exited with 2. Last output: tests/sample/sample.spec.ts(1,30): error TS2307: Cannot find module \'absent-package\' or its corresponding type declarations.';

test('the verifier writes each stage as {id,status,seconds,detail} inside the bound the reader keeps',()=>{
 assert.match(producer,/stages\.push\(\{id,status,seconds:[^}]*,detail:bounded\(detail\)\}\)/,'stage record shape changed: update the reader with it');
 const limit=Number(producer.match(/const DETAIL_LIMIT=(\d+)/)?.[1]);
 assert.ok(Number.isSafeInteger(limit)&&limit>0,'the verifier declares its stage detail bound');
 assert.ok(NATIVE_RUN_POLICY.structuredStageDetailLimit>=limit,'the reader keeps a whole stage detail');
 for(const id of producer.match(/STAGE_IDS=Object\.freeze\(\[([^\]]+)\]\)/)[1].split(',').map(s=>s.trim().replace(/'/g,'')))assert.match(id,/^[a-z][a-z0-9-]{0,39}$/);
});

test('why a stage failed or was skipped reaches the repair worker, the stop summary and the failure identity',()=>{
 const result=produced([['game-model','failed',modelDetail],['typecheck','failed',typeDetail],
  ['gate','skipped','Skipped: the gate starts with the typecheck that failed.'],['browser','skipped','Skipped: a production build requires a passing typecheck.'],['visual','passed','Rendered captures passed in every capture profile.']]);
 const structured=boundVerificationResult(result);
 assert.deepEqual(structured.stages.map(stage=>stage.reason),[modelDetail,typeDetail,'Skipped: the gate starts with the typecheck that failed.','Skipped: a production build requires a passing typecheck.',undefined]);
 const verification={head,passed:false,detail:'raw log',structured};
 const repair=verificationRepairText(verification);
 assert.ok(repair.includes('Stage game-model FAILED: '+modelDetail));
 assert.ok(repair.includes('Stage typecheck FAILED: '+typeDetail));
 assert.match(repair,/Stages not run: gate \(Skipped: the gate starts with the typecheck that failed\.\); browser \(/);
 assert.doesNotMatch(repair,/gave no detail/);
 assert.deepEqual(verificationFacts(structured),{failedStages:['game-model','typecheck'],failures:2});
 assert.equal(verificationStopSummary(verification).failedStages.length,2);
 // A different failure is a different identity: no-progress detection can tell them apart.
 const other=boundVerificationResult(produced([['game-model','failed',modelDetail],['typecheck','failed',typeDetail.replace('absent-package','other-package')]]));
 assert.notEqual(verificationFailureIdentity(verification),verificationFailureIdentity({head,passed:false,structured:other}));
});

test('a stage detail of the verifier\'s full length is kept whole; a stage without any description says so',()=>{
 const limit=Number(producer.match(/const DETAIL_LIMIT=(\d+)/)[1]);
 const long='x'.repeat(limit);
 const structured=boundVerificationResult(produced([['gate','failed',long],['browser','failed','']]));
 assert.equal(structured.stages[0].reason,long);
 assert.equal(structured.stages[1].reason,undefined);
 const repair=verificationRepairText({head,passed:false,structured});
 assert.ok(repair.includes('Stage gate FAILED: '+long));
 assert.match(repair,/Stage browser FAILED \(the verifier gave no detail for this stage\)/);
 // An explicit reason still wins, and control characters or secrets are removed by the caller's sanitizer.
 const sanitized=boundVerificationResult({...produced([['gate','failed','token=abc']]),stages:[{id:'gate',status:'failed',reason:'stated reason',detail:'ignored'}]},{sanitize:text=>text.replace('stated','clean')});
 assert.equal(sanitized.stages[0].reason,'clean reason');
});

test('the host removes secrets from the words of the verifier without shortening them',()=>{
 const host=readFileSync(new URL('../scripts/benchmark/native-development-host.mjs',import.meta.url),'utf8');
 assert.ok(host.includes('{sanitize:text=>sanitizeEvidence(text,diagnosticSecrets,NATIVE_RUN_POLICY.structuredSummaryLimit)}'));
 const long='first '+'word '.repeat(238)+'last',message='m '.repeat(299)+'e';
 const {stages:[stage]}=boundVerificationResult({...produced([['typecheck','failed',long]]),stages:[{id:'typecheck',status:'failed',detail:long,failures:[{file:'lib/a.ts',message}]}]},
  {sanitize:text=>sanitizeEvidence(text,['hidden'],NATIVE_RUN_POLICY.structuredSummaryLimit)});
 assert.equal(stage.reason,long);assert.equal(stage.failures[0].message,message);
});
