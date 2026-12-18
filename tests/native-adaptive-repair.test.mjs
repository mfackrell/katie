import test from 'node:test';
import {createHash} from 'node:crypto';
import {recoveryCompletedEvidence} from '../scripts/benchmark/native-wip-recovery.mjs';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {executeNativeDevelopmentLifecycle,compactNativeEvidence} from '../scripts/benchmark/native-development-lifecycle.mjs';
import {syntheticVisualReview} from './helpers/synthetic-visual-transport.mjs';

// Frozen synthetic assignment: aggregate integer-cent, non-void transactions.
// Independent subprocesses evaluate real candidate modules. No model requests,
// database credentials, manufactured verdicts, or owner-consent records exist.
const correct=[
 'export const total = rows => rows.filter(r => !r.void).reduce((n,r) => n+r.cents,0);',
 'export const count = rows => rows.filter(r => !r.void).length;',
 'export const largest = rows => rows.filter(r => !r.void).reduce((n,r) => Math.max(n,r.cents),0);'
];
const broken=[
 'export const total = rows => rows.filter(r => !r.void).reduce((n,r) => n+r.cents,1);',
 'export const count = rows => rows.length;',
 'export const largest = rows => rows.reduce((n,r) => Math.max(n,r.cents),0);'
];
const acceptance=`
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
const api=await import(pathToFileURL(process.argv[2]).href);
const rows=[{cents:120},{cents:80},{cents:999,void:true}];
const checks=[
 ['total',()=>{assert.equal(api.total(rows),200);assert.equal(api.total([]),0);}],
 ['count',()=>{assert.equal(api.count(rows),2);assert.equal(api.count([]),0);}],
 ['largest',()=>{assert.equal(api.largest(rows),120);assert.equal(api.largest([]),0);}]
];
const failures=[];for(const [id,run]of checks){try{run();}catch(error){failures.push(id+': '+error.message);}}
console.log(JSON.stringify({pid:process.pid,failures}));
`;
async function fixture({defects=[0,1,2],repair,denyRepair,reviewMismatch=false,verifierOnly=[],initialReviewOnly=[]}={}){
 const root=mkdtempSync(join(tmpdir(),'native-adaptive-'));
 const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 const phases=[],reviews=[],verifications=[],trace=[],checkpoints=[];let repairs=0,lastCompleted={};
 const source=join(root,'candidate.mjs'),contract=join(root,'frozen-acceptance.mjs');
 let lines=correct.map((line,i)=>defects.includes(i)?broken[i]:line);
 const save=()=>writeFileSync(source,lines.join('\n')+'\n');
 const evaluate=()=>JSON.parse(execFileSync(process.execPath,[contract,source],{encoding:'utf8'}));
 const accounting=Object.freeze({spent:900,reserved:20,task:'same-task',grant:'existing-grant'});
 const initialAccounting=JSON.stringify(accounting);
 try{
  git('init','-q');git('config','user.name','Synthetic qualification');git('config','user.email','qualification@example.invalid');
  writeFileSync(contract,acceptance);git('add','.');git('commit','-qm','Frozen original acceptance criteria');
  const contractBlob=git('hash-object','frozen-acceptance.mjs');
  let result,error;
  try{result=await executeNativeDevelopmentLifecycle({qualifiedLifecycle:true,
   runPhase:async(phase,findings)=>{
    phases.push(phase);
    assert.equal(git('hash-object','frozen-acceptance.mjs'),contractBlob,'Approved acceptance criteria remain immutable');
    assert.equal(JSON.stringify(accounting),initialAccounting,'Control decisions do not reset historical accounting');
    if(phase==='implementation'){save();return;}
    if(phase==='repair'){
     if(denyRepair?.(repairs))throw Error(denyRepair.reason??'NATIVE_OWNER_APPROVAL_REQUIRED: existing resource authority exhausted');
     repairs++;
     if(repair)lines=repair({lines:[...lines],repairs,findings,correct,broken});
     else{const i=lines.findIndex((line,j)=>line!==correct[j]);if(i>=0)lines[i]=correct[i];}
     save();return;
    }
    const checked=evaluate();assert.notEqual(checked.pid,process.pid,'Reviewer uses a separate process');
    const head=git('rev-parse','HEAD');
    const failures=phase==='review'&&initialReviewOnly.length?checked.failures.filter(f=>initialReviewOnly.some(id=>f.startsWith(id+':'))):checked.failures;
    const decision={phase,verdict:failures.length?'changes_requested':'pass',findings:failures.join('\n')||(phase==='review'&&initialReviewOnly.length?'Initial independent checks passed; final reviewer must inspect remaining frozen criteria.':'All frozen acceptance assertions passed.'),reviewedHeadSha:reviewMismatch?'f'.repeat(40):head};
    reviews.push({head,...decision,failures,pid:checked.pid});return decision;
   },
   commitCandidate:()=>{
    git('add','candidate.mjs');
    if(git('diff','--cached','--name-only'))git('commit','-qm','Synthetic candidate '+repairs);
    const head=git('rev-parse','HEAD');checkpoints.push(head);return head;
   },
   candidateIdentity:head=>git('rev-parse',head+'^{tree}'),
   verifyCandidate:async head=>{
    const checked=evaluate(),failures=checked.failures.filter(f=>!verifierOnly.length||verifierOnly.some(id=>f.startsWith(id+':')));
    const result={passed:failures.length===0,detail:failures.join('\n'),head};verifications.push(result);return result;
   },onCompleted:e=>{lastCompleted={...lastCompleted,...e};},onIteration:e=>trace.push(structuredClone(e))
  });}catch(e){error=e;}
  return {result,error,phases,reviews,verifications,trace,checkpoints,repairs,lastCompleted,source:readFileSync(source,'utf8'),accounting,initialAccounting};
 }finally{rmSync(root,{recursive:true,force:true});}
}

test('actual lifecycle completes three distinct legitimate repairs against immutable acceptance',async t=>{
 const f=await fixture();assert.ifError(f.error);assert.equal(f.result.repairIterations,3);
 assert.deepEqual(f.trace.map(x=>x.verification.passed),[false,false,true]);
 // Changed deliberately (this test and the next): candidates that fail deterministic verification are repaired without a paid review,
 // so only the verified head is reviewed.
 assert.deepEqual(f.reviews.map(x=>x.failures.length),[0]);
 assert.equal(new Set(f.checkpoints).size,4);assert.equal(new Set(f.trace.map(x=>x.sourceHash)).size,3);
 for(const cycle of f.trace){if(cycle.review)assert.equal(cycle.review.reviewedHeadSha,cycle.candidateHead);assert.equal(cycle.verification.head,cycle.candidateHead);}
 assert.equal(f.result.finalReview.verdict,'pass');assert.equal(f.result.candidateHead,f.checkpoints.at(-1));
 assert.equal(f.phases.filter(p=>p==='implementation').length,1);
 if(process.env.KATIE_ADAPTIVE_TRACE_FILE)writeFileSync(process.env.KATIE_ADAPTIVE_TRACE_FILE,JSON.stringify({qualification:'nonbillable-real-source-three-repairs',baseline:'43345347f6ea2b55c42d36fda9356db8f102a32d',frozenAcceptance:acceptance,finalSource:f.source,checkpoints:f.checkpoints,reviews:f.reviews,verifications:f.verifications,trace:f.trace,paidInferenceCalls:0},null,2)+'\n');
 t.diagnostic(JSON.stringify({qualification:'nonbillable-real-source-three-repairs',trace:f.trace.map(x=>({iteration:x.iteration,candidateHead:x.candidateHead,sourceHash:x.sourceHash,verification:x.verification.passed,verdict:x.review?.verdict??null}))}));
});
test('first-pass candidate has no unnecessary repairs',async()=>{
 const f=await fixture({defects:[]});assert.ifError(f.error);assert.equal(f.repairs,0);assert.equal(f.verifications.length,1);assert.deepEqual(f.phases,['implementation','review','final-review']);
});
test('one source correction resolves all remaining findings',async()=>{
 const f=await fixture({defects:[1]});assert.ifError(f.error);assert.equal(f.repairs,1);assert.equal(f.result.finalReview.verdict,'pass');
});
test('passing deterministic subset cannot conceal independent failing acceptance',async()=>{
 const f=await fixture({defects:[1,2],verifierOnly:['total']});assert.ifError(f.error);assert.equal(f.repairs,2);assert.ok(f.verifications.every(v=>v.passed));assert.equal(f.reviews[0].verdict,'changes_requested');
});
test('previously resolved source defect reopens and is corrected',async()=>{
 const f=await fixture({repair:({lines,repairs,correct,broken})=>{
  if(repairs===1)lines[0]=correct[0];
  else if(repairs===2){lines[1]=correct[1];lines[0]=broken[0];}
  else {const i=lines.findIndex((line,j)=>line!==correct[j]);if(i>=0)lines[i]=correct[i];}
  return lines;
 }});
 assert.ifError(f.error);assert.equal(f.repairs,4);
 assert.ok(!f.verifications[1].detail.includes('total:'));
 assert.ok(f.verifications[2].detail.includes('total:'));
 assert.equal(f.result.finalReview.verdict,'pass');
});
test('unchanged candidate and unresolved findings stop ineffective repairs',async()=>{
 const f=await fixture({repair:({lines})=>lines});assert.match(f.error.message,/NO_PROGRESS/);assert.equal(f.repairs,1);assert.equal(f.checkpoints[0],f.checkpoints[1]);assert.equal(f.lastCompleted.stopReason,'no_meaningful_progress');
});
test('independent reviewer cannot approve a different source candidate',async()=>{
 const f=await fixture({defects:[],reviewMismatch:true});assert.match(f.error.message,/CANDIDATE_MISMATCH/);assert.equal(f.repairs,0);assert.equal(f.result,undefined);
});
test('resource admission denial preserves current source and does not repeat implementation',async()=>{
 const f=await fixture({denyRepair:n=>n===1});assert.match(f.error.message,/OWNER_APPROVAL_REQUIRED/);assert.equal(f.repairs,1);assert.equal(f.checkpoints.length,2);assert.equal(f.lastCompleted.adaptiveRepair.iteration,1);assert.ok(f.source.includes(correct[0]));assert.ok(f.source.includes(broken[1]));assert.equal(JSON.stringify(f.accounting),f.initialAccounting);assert.equal(f.phases.filter(p=>p==='implementation').length,1);
});

test('final independent review exposes real omitted defect and starts another repair cycle',async()=>{
 const f=await fixture({defects:[1],verifierOnly:['total'],initialReviewOnly:['total']});
 assert.ifError(f.error);assert.deepEqual(f.reviews.map(r=>r.verdict),['pass','changes_requested','pass']);
 assert.deepEqual(f.phases,['implementation','review','final-review','repair','final-review']);
 assert.equal(f.repairs,1);assert.equal(f.result.finalReview.reviewedHeadSha,f.result.candidateHead);
 // Execute the exact workflow predicate, not a rewritten test approximation.
 const workflow=readFileSync('.github/workflows/autonomous-development.yml','utf8');
 const marker=`jq -e --arg head "$TEST_HEAD" --arg project "$PROJECT_ID" --arg mode "$PROVIDER_EXECUTION" '`;
 const start=workflow.indexOf(marker)+marker.length,end=workflow.indexOf(`' "$evidence"`,start);
 assert.ok(start>=marker.length&&end>start,'Real native completion gate must exist');
 const predicate=workflow.slice(start,end),head=f.result.candidateHead;
 const receipt={...f.result,version:1,metered:true,completed:true,projectId:'frozen-project',reviewedHeadSha:head,
  finalReview:{...f.result.finalReview,visualEvidence:syntheticVisualReview({projectId:'frozen-project',headSha:head})}};
 const accepted=value=>spawnSync('jq',['-e','--arg','head',head,'--arg','project','frozen-project','--arg','mode','false',predicate],{input:JSON.stringify(value),encoding:'utf8'}).status===0;
 assert.equal(receipt.review.verdict,'pass','Initial independent verdict is retained');
 assert.equal(receipt.repairVerification,null,'This is a review-only defect, not failed deterministic evidence');
 assert.equal(accepted(receipt),true);
 for(const mutate of [
  value=>{delete value.finalReview.visualEvidence;},
  value=>{value.finalReview.visualEvidence.passed=false;},
  value=>{value.finalReview.visualEvidence.headSha='f'.repeat(40);},
  value=>{value.finalReview.visualEvidence.projectId='different-project';},
  value=>{value.finalReview.visualEvidence.profiles.pop();},
  value=>{delete value.reviewRepair;},
  value=>{delete value.reviewRepair.before;},
  value=>{delete value.reviewRepair.after;},
  value=>{value.reviewRepair.before.head=head;},
  value=>{value.reviewRepair.before.head='invalid';},
  value=>{value.reviewRepair.before.verdict='pass';},
  value=>{value.reviewRepair.after.head='f'.repeat(40);},
  value=>{value.finalReview.reviewedHeadSha='f'.repeat(40);}
 ]){const altered=structuredClone(receipt);mutate(altered);assert.equal(accepted(altered),false,'Malformed or cross-candidate repair evidence must not complete');}
});

test('capacity-paused repair resumes the same pending repair without a false no-progress denial',async()=>{
 let saved={},head='a'.repeat(40),denied=false;const phases=[];
 const options={qualifiedLifecycle:true,candidateIdentity:()=>head,
  commitCandidate:()=>head,verifyCandidate:async()=>({passed:head==='b'.repeat(40),detail:head==='a'.repeat(40)?'real failed check':''}),
  onCompleted:e=>{saved={...saved,...e};},runPhase:async phase=>{
   phases.push(phase);
   if(phase==='implementation')return;
   if(phase==='repair'){if(!denied){denied=true;throw Error('capacity pause');}head='b'.repeat(40);return;}
   return {phase,reviewedHeadSha:head,verdict:head==='a'.repeat(40)?'changes_requested':'pass',findings:head==='a'.repeat(40)?'Correct failing check':'Corrected check verified'};
  }};
 await assert.rejects(executeNativeDevelopmentLifecycle(options),/capacity pause/);
 const restored=structuredClone(saved),completedHead=head;
 const result=await executeNativeDevelopmentLifecycle({...options,recovery:{phase:'repair',completedCheckpointSha:completedHead,lastCompleted:restored,reviewFindings:'Correct failing check'}});
 assert.equal(result.finalReview.verdict,'pass');assert.equal(result.repairIterations,1);
 // Changed deliberately: the failed candidate is repaired without a paid initial review.
 assert.deepEqual(phases,['implementation','repair','repair','final-review']);
});
test('interrupted repaired candidate verification reruns tests before source re-review',async()=>{
 let saved={},head='a'.repeat(40),verificationCalls=0,interrupted=false;const events=[];
 const options={qualifiedLifecycle:true,candidateIdentity:()=>head,commitCandidate:()=>head,
  onCompleted:e=>{saved={...saved,...e};},
  verifyCandidate:async()=>{events.push('verify:'+head);verificationCalls++;if(verificationCalls===2&&!interrupted){interrupted=true;throw Error('verifier interruption');}return {passed:head==='b'.repeat(40),detail:head==='a'.repeat(40)?'failing assertion':''};},
  runPhase:async phase=>{events.push(phase);if(phase==='implementation')return;if(phase==='repair'){head='b'.repeat(40);return;}return {phase,reviewedHeadSha:head,verdict:head==='a'.repeat(40)?'changes_requested':'pass',findings:head==='a'.repeat(40)?'Correct assertion':'Verified'};}
 };
 await assert.rejects(executeNativeDevelopmentLifecycle(options),/verifier interruption/);
 assert.equal(saved.verification.pending,true);
 const boundary=events.length;
 const result=await executeNativeDevelopmentLifecycle({...options,recovery:{phase:'final-review',completedCheckpointSha:head,lastCompleted:structuredClone(saved)}});
 assert.equal(result.finalReview.verdict,'pass');assert.deepEqual(events.slice(boundary),['verify:'+'b'.repeat(40),'final-review']);assert.equal(result.repairIterations,1);
});

test('completed candidate-bound final review is reused after interruption without any paid phase',async()=>{
 const head='a'.repeat(40),events=[],rechecked=[];
 const result=await executeNativeDevelopmentLifecycle({recovery:{phase:'final-review',completedCheckpointSha:head,lastCompleted:{
  verification:{head,passed:true},review:{phase:'final-review',reviewedHeadSha:head,verdict:'pass',findings:'All frozen assertions passed'},
  initialReview:{phase:'review',reviewedHeadSha:'b'.repeat(40),verdict:'changes_requested',findings:'Original retained defect'},
  repairPerformed:true,adaptiveRepair:{version:2,nextAction:'complete',candidateHead:head,iteration:3,seen:[],stagnant:0}
 }},runPhase:async p=>{events.push(p);throw Error('Completed phase replayed');},verifyCandidate:async h=>{rechecked.push(h);return {head:h,passed:true};}});
 // Changed deliberately: the resumed candidate is verified again (no model call); no paid phase is replayed.
 assert.deepEqual(rechecked,[head]);
 assert.equal(result.candidateHead,head);assert.equal(result.repairIterations,3);assert.deepEqual(events,[]);
 assert.equal(result.review.findings,'Original retained defect');
});
test('retained no-progress terminal decision cannot be cleared by runner restart',async()=>{
 await assert.rejects(executeNativeDevelopmentLifecycle({recovery:{phase:'repair',lastCompleted:{stopReason:'no_meaningful_progress'}},runPhase:()=>{throw Error('must not dispatch');}}),/NO_PROGRESS/);
});
test('a recorded stop without progress is retried only under newly issued authority, and stays protected there',async()=>{
 const head='a'.repeat(40),fixed='b'.repeat(40);
 // The checkpoint of a run that stopped because its repair changed nothing after a failed verification.
 const saved=()=>({phase:'repair',completedCheckpointSha:head,lastCompleted:{phase:'review',verification:{head,passed:false,detail:'stage detail: missing import'},repairPerformed:true,
  adaptiveRepair:{version:2,iteration:1,seen:['e'.repeat(64)],stagnant:1,failureSignature:'d'.repeat(64),nextAction:'repair',candidateHead:head,pendingRepair:null},stopReason:'no_meaningful_progress'}});
 // The authority that recorded the stop never repeats it.
 await assert.rejects(executeNativeDevelopmentLifecycle({recovery:saved(),runPhase:()=>{throw Error('must not dispatch');},verifyCandidate:()=>{throw Error('must not verify');}}),/retained terminal repair history/);
 // Newly issued authority: the candidate is verified again, repaired from that result, and can complete.
 const phases=[],published=[];let current=head;
 const result=await executeNativeDevelopmentLifecycle({recovery:saved(),freshAuthority:true,
  runPhase:async(phase,findings,binding)=>{phases.push(phase);
   if(phase==='repair'){assert.match(findings,/^Trusted deterministic verification:/);assert.match(findings,/stage detail: missing import/);current=fixed;return;}
   return {phase,reviewedHeadSha:binding?.candidateHead,verdict:'pass',findings:'independently verified'};},
  commitCandidate:()=>current,verifyCandidate:async h=>({head:h,passed:h===fixed,detail:h===fixed?'all stages passed':'stage detail: missing import'}),
  onCompleted:evidence=>published.push(evidence)});
 assert.deepEqual(phases,['repair','final-review']);assert.equal(result.candidateHead,fixed);assert.equal(result.repairIterations,2);
 assert.equal(published[0].stopReason,null,'the earlier stop no longer describes this attempt');
 assert.deepEqual(published[0].adaptiveRepair.seen,[]);assert.equal(published[0].adaptiveRepair.stagnant,0);
 assert.equal(published.at(-1).stopReason,'verified_engineering_completion');
 // A retry that again changes nothing stops again, with the same terminal record.
 const again=[];
 await assert.rejects(executeNativeDevelopmentLifecycle({recovery:saved(),freshAuthority:true,runPhase:async()=>{},commitCandidate:()=>head,
  verifyCandidate:async h=>({head:h,passed:false,detail:'stage detail: missing import'}),onCompleted:evidence=>again.push(evidence)}),/repair left source unchanged/);
 assert.equal(again.at(-1).stopReason,'no_meaningful_progress');
});
test('pending verification preserves repair proof, iteration evidence and findings after interruption',async()=>{
 const head='b'.repeat(40),old='a'.repeat(40),iterations=[],events=[];
 const result=await executeNativeDevelopmentLifecycle({recovery:{phase:'review',completedCheckpointSha:head,lastCompleted:{
  repairPerformed:true,verification:{head,passed:false,pending:true},review:{phase:'final-review',reviewedHeadSha:old,verdict:'changes_requested',findings:'largest'},
  adaptiveRepair:{version:2,nextAction:'verification',candidateHead:head,iteration:3,seen:[],stagnant:1,failureSignature:'prior',pendingRepair:{iteration:3,before:{head:old,passed:false},source:'old-tree',priorFindings:['largest']}}
 }},candidateIdentity:()=> 'new-tree',verifyCandidate:async()=>{events.push('verify');return {passed:true,head};},runPhase:async phase=>{events.push(phase);return {phase,reviewedHeadSha:head,verdict:'pass',findings:'Frozen assertions passed'};},onIteration:e=>iterations.push(e)});
 assert.deepEqual(events,['verify','final-review']);assert.equal(iterations.length,1);assert.deepEqual(iterations[0].resolvedFindings,['largest']);assert.equal(result.repairVerification.before.head,old);assert.equal(result.repairVerification.after.head,head);
});
test('changed candidate cannot reuse a completed review',async()=>{
 await assert.rejects(executeNativeDevelopmentLifecycle({recovery:{phase:'final-review',completedCheckpointSha:'b'.repeat(40),lastCompleted:{verification:{passed:true},review:{reviewedHeadSha:'a'.repeat(40)},adaptiveRepair:{version:2,candidateHead:'b'.repeat(40),nextAction:'complete'}}}}),/CANDIDATE_MISMATCH/);
});
test('interrupted iteration bookkeeping reuses durable review without another model request',async()=>{
 let saved={},head='a'.repeat(40),interrupted=false;const events=[];
 const options={candidateIdentity:()=>head,commitCandidate:()=>head,onCompleted:e=>{saved=structuredClone(e);},
  verifyCandidate:async()=>({passed:head==='b'.repeat(40),detail:'frozen check'}),
  runPhase:async(phase)=>{events.push(phase);if(phase==='implementation')return;if(phase==='repair'){head='b'.repeat(40);return;}return {phase,reviewedHeadSha:head,verdict:head==='b'.repeat(40)?'pass':'changes_requested',findings:'Frozen check'};},
  onIteration:async()=>{if(!interrupted){interrupted=true;throw Error('bookkeeping interruption');}}
 };
 await assert.rejects(executeNativeDevelopmentLifecycle(options),/bookkeeping interruption/);
 assert.equal(saved.adaptiveRepair.nextAction,'complete');const before=events.length;
 const result=await executeNativeDevelopmentLifecycle({...options,recovery:{phase:'final-review',completedCheckpointSha:head,lastCompleted:saved}});
 assert.equal(result.finalReview.verdict,'pass');assert.equal(events.length,before);
});
test('completed stagnation threshold survives repair-phase recovery',async()=>{
 const head='a'.repeat(40);let requests=0;
 await assert.rejects(executeNativeDevelopmentLifecycle({recovery:{phase:'repair',completedCheckpointSha:head,lastCompleted:{verification:{head,passed:false},review:{phase:'final-review',reviewedHeadSha:head,verdict:'changes_requested',findings:'same failure'},adaptiveRepair:{version:2,nextAction:'repair',candidateHead:head,iteration:3,stagnant:3,seen:[]}}},verifyCandidate:async()=>({head,passed:false,detail:'same failure'}),runPhase:()=>{requests++;}}),/NO_PROGRESS/);
 assert.equal(requests,0);
});
test('interruption at each durable transition resumes only pending engineering',async()=>{
 for(let stop=1;stop<=12;stop++){
  let head='a'.repeat(40),saved,publications=0,stopped=false;const events=[];
  const options={candidateIdentity:()=>head,commitCandidate:()=>head,verifyCandidate:async()=>({passed:head==='b'.repeat(40),detail:'frozen assertion'}),
   runPhase:async phase=>{events.push(phase);if(phase==='implementation')return;if(phase==='repair'){head='b'.repeat(40);return;}return {phase,reviewedHeadSha:head,verdict:head==='a'.repeat(40)?'changes_requested':'pass',findings:'frozen assertion'};},
   onCompleted:e=>{saved=structuredClone(e);if(++publications===stop){stopped=true;throw Error('durable transition interruption');}}
  };
  let result;try{result=await executeNativeDevelopmentLifecycle(options);}catch(error){assert.match(error.message,/durable transition interruption/);}
  if(stopped){const action=saved.adaptiveRepair.nextAction;result=await executeNativeDevelopmentLifecycle({...options,onCompleted:()=>{},recovery:{phase:action==='repair'?'repair':action==='verification'?'review':'final-review',completedCheckpointSha:head,lastCompleted:saved,reviewFindings:saved.review?.findings}});}
  assert.equal(result.finalReview.verdict,'pass');assert.equal(events.filter(p=>p==='implementation').length,1);assert.equal(events.filter(p=>p==='repair').length,1);assert.equal(events.filter(p=>p==='review').length,0);// Changed deliberately: the candidate that failed verification gets no paid initial review.
  assert.equal(events.filter(p=>p==='final-review').length,1);
 }
});
test('a checkpoint that compacted a structured verifier result is restored from the authenticated full result',async()=>{
 const head='c'.repeat(40),detail='gate failed',findings='needs work';
 const structured={version:1,kind:'project-verification',headSha:head,outcome:'failed',passed:false,stages:[{id:'typecheck',status:'failed',failureCount:2,failures:['a.ts(1,1): error','b.ts(2,2): error']},{id:'browser',status:'passed'}],platformFindings:[],notes:[]};
 const full={verification:{head,passed:false,detail,structured},review:{phase:'review',reviewedHeadSha:head,verdict:'changes_requested',findings}};
 // The record is exactly what the lifecycle publishes for this evidence.
 const last={verification:compactNativeEvidence(full.verification,'detail'),review:compactNativeEvidence(full.review,'findings'),adaptiveRepair:{version:2,nextAction:'repair',candidateHead:head,iteration:0,stagnant:0,seen:[]}};
 assert.equal(last.verification.structured,undefined);assert.match(last.verification.structuredDigest,/^[a-f0-9]{64}$/);assert.deepEqual(last.verification.failedStages,['typecheck']);
 const record={phase:'repair',completedCheckpointSha:head,lastCompleted:last};
 const recovered=recoveryCompletedEvidence(record,{lifecycleEvidence:full});
 assert.deepEqual(recovered.verification,full.verification,'the repair is driven by the full structured result again');
 for(const structuredChange of [undefined,{...structured,stages:[...structured.stages,{id:'gate',status:'failed'}]},{...structured,outcome:'passed'}])
  assert.throws(()=>recoveryCompletedEvidence(record,{lifecycleEvidence:{...full,verification:{...full.verification,structured:structuredChange}}}),/RECOVERY_DENIED: full lifecycle verification result missing or altered/);
 assert.throws(()=>recoveryCompletedEvidence(record,{lifecycleEvidence:{...full,verification:{...full.verification,passed:true}}}),/RECOVERY_DENIED: full lifecycle candidate or verdict mismatch/);
});
test('full authenticated long findings preserve repair instructions and stagnation across recovery',async()=>{
 for(const changedTail of [false,true]){
  const old='a'.repeat(40),head='b'.repeat(40),detail='deterministic context '.repeat(150)+'LAST FAILED ASSERTION',findings='review context '.repeat(180)+'ACTIONABLE TAIL';
  const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
  const full={verification:{head:old,passed:false,detail},review:{phase:'final-review',reviewedHeadSha:old,verdict:'changes_requested',findings}};
  const last={repairPerformed:true,verification:{...full.verification,detail:detail.slice(0,1600),detailDigest:digest(detail)},review:{...full.review,findings:findings.slice(0,1600),findingsDigest:digest(findings)},adaptiveRepair:{version:2,nextAction:'repair',candidateHead:old,iteration:2,stagnant:2,seen:[],failureSignature:digest({findings:'',verification:detail}),pendingRepair:{iteration:3,before:{head:old,passed:false},source:old,priorFindings:['ACTIONABLE TAIL']}}};
  const record={phase:'repair',lastCompleted:last};
  const recovered=recoveryCompletedEvidence(record,{lifecycleEvidence:full});
  assert.equal(recovered.review.findings,findings);assert.equal(recovered.verification.detail,detail);
  for(const bad of [undefined,{...full,review:{...full.review,findings:findings+' altered'}},{...full,review:{...full.review,reviewedHeadSha:head}}])assert.throws(()=>recoveryCompletedEvidence(record,{lifecycleEvidence:bad}),/RECOVERY_DENIED/);
  let repairs=0,checks=0,lastSaved;const events=[];
  await assert.rejects(executeNativeDevelopmentLifecycle({recovery:{phase:'repair',completedCheckpointSha:old,lastCompleted:recovered,reviewFindings:'summary only'},candidateIdentity:h=>h,commitCandidate:()=>head,verifyCandidate:async()=>({passed:false,detail:changedTail&&++checks>1?detail+' distinct tail':detail}),onCompleted:e=>{lastSaved=e;},runPhase:async(phase,instructions)=>{
   // Changed deliberately: a candidate that failed deterministic verification gets no paid review, so the next
   // repair is driven by the verifier result; stagnation is judged on that result.
   events.push(phase);if(phase==='repair'){repairs++;assert.match(instructions,/LAST FAILED ASSERTION/);if(repairs===1)assert.match(instructions,/ACTIONABLE TAIL/);if(repairs===2)throw Error('next legitimate repair');return;}
   return {...full.review,reviewedHeadSha:head,findings:changedTail?findings+' distinct tail':findings};
  }}),changedTail?/next legitimate repair/:/NO_PROGRESS/);
  assert.equal(repairs,changedTail?2:1);assert.equal(lastSaved.adaptiveRepair.stagnant,changedTail?0:3);
 }
});
