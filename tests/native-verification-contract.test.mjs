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

// The checks of a game measure times. They are shown, but a repair that changed nothing must still be recognised.
test('what was measured is shown and never makes the same failure another one',()=>{
 const failure=(change={})=>({code:'opponent-too-slow',element:'level hard',scenario:'position late, playout 1',step:0,action:'{"type":"place"}',detail:'The move takes more processor time than the declared movems of 1000.',evidence:'processor time of three runs: 1204, 1188, 1190 ms',...change});
 const verification=(...failures)=>({head,passed:false,structured:boundVerificationResult({...produced([]),stages:[{id:'game-model',status:'failed',seconds:9,detail:'Registered game checks failed: opponent-too-slow.',failureCount:failures.length,failures}]})});
 const first=verification(failure()),later=verification(failure({evidence:'processor time of three runs: 1301, 1299, 1310 ms'}));
 assert.equal(first.structured.stages[0].failures[0].evidence,'processor time of three runs: 1204, 1188, 1190 ms');
 assert.equal(verificationFailureIdentity(first),verificationFailureIdentity(later));
 for(const change of [{detail:'Another sentence.'},{step:1},{action:'{"type":"pass"}'},{element:'level medium'}])assert.notEqual(verificationFailureIdentity(first),verificationFailureIdentity(verification(failure(change))),JSON.stringify(change));
 // An older result without the field keeps the identity it had.
 const {evidence,...plain}=failure();assert.ok(evidence);assert.equal(verificationFailureIdentity(verification(plain)),verificationFailureIdentity(first));
 // Findings that differ only in what was measured are one line, and that line ends with the first measurement.
 const lines=verificationRepairText(verification(failure({profiles:['a']}),failure({profiles:['b'],evidence:'processor time of three runs: 1301, 1299, 1310 ms'}),failure({detail:'Another sentence.'}))).split('\n').filter(line=>line.startsWith(' - '));
 assert.equal(lines.length,2);
 assert.ok(lines[0].endsWith('The move takes more processor time than the declared movems of 1000. — (profiles: a, b) — evidence: processor time of three runs: 1204, 1188, 1190 ms'),lines[0]);
});

test('when every check passes and the review of this candidate still refuses, the stop shows what the review demands',()=>{
 const structured=boundVerificationResult(produced([['typecheck','passed','ok'],['browser','passed','ok'],['visual','passed','ok']])),passed={head,passed:true,detail:'',structured};
 const refuses={verdict:'changes_requested',reviewedHeadSha:head,findings:'The board has no turn sign.',visualEvidence:{profiles:[{id:'mobile-390-light',passed:false,findings:'The board is cut off.'},{id:'desktop-light',passed:true,findings:'fine'}]}};
 const shown=(verification,review)=>verificationStopSummary(verification,undefined,review).summary;
 assert.equal(shown(passed,refuses),'Independent review: The board has no turn sign.\nVisual mobile-390-light: The board is cut off.');
 for(const other of [undefined,null,{...refuses,verdict:'pass'},{...refuses,reviewedHeadSha:'b'.repeat(40)}])assert.equal(shown(passed,other),verificationStopSummary(passed).summary);
 const failed={head,passed:false,structured:boundVerificationResult(produced([['typecheck','failed',typeDetail]]))};
 assert.equal(shown(failed,refuses),verificationStopSummary(failed).summary,'a failed check is what a run has shown first');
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

test('no stage hides another one from the repair: each has its share of the text, and what has no room is counted',()=>{
 const limit=NATIVE_RUN_POLICY.repairFindingsLimit,many=(id,n,size)=>({id,status:'failed',detail:id+' says why',failureCount:n,
  failures:Array.from({length:n},(_,i)=>({file:id+'/'+i,message:'x'.repeat(size)}))});
 const text=(...stages)=>verificationRepairText({head,passed:false,structured:boundVerificationResult({...produced([]),stages:[...stages,{id:'model',status:'skipped',detail:'not registered'},{id:'pictures',status:'inconclusive',detail:'no browser'}]})});
 const count=(value,id)=>[...value.matchAll(new RegExp('^ - '+id+'/','gm'))].length;
 for(const n of [1,3,12,25,40]){
  const value=text(many('gate',n,560),many('browser',n,560),many('visual',2,120));
  assert.ok(value.length<=limit);assert.equal(count(value,'visual'),2);assert.ok(Math.min(count(value,'gate'),count(value,'browser'))>=Math.min(n,8),n+' failures');
  for(const id of ['gate','browser','visual'])assert.ok(value.includes('Stage '+id+' FAILED: '+id+' says why'));
  for(const stage of ['gate','browser']){const shown=count(value,stage),left=Math.min(n,NATIVE_RUN_POLICY.structuredFailuresPerStage)-shown;assert.equal(value.includes(` - and ${left} more of stage ${stage} that this text has no room for`),left>0);}
  assert.ok(value.endsWith('They are checked again after the repair.'));assert.match(value,/Stages not run: model \(not registered\)/);assert.match(value,/Stages without a result[^\n]+pictures \(no browser\)/);
 }
 // What the short stages do not need belongs to the long one.
 const alone=text(many('gate',25,560),many('visual',1,20));assert.equal(count(alone,'gate'),25);assert.ok(alone.length<=limit);
});
