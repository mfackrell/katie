import {createHash} from 'node:crypto';
import {task4aVerificationFirstTree} from './native-wip-recovery.mjs';

// Full text and visual proof remain in the authenticated diagnostics artifact.
// Git checkpoint metadata binds them without repeating six-profile evidence.
export function compactNativeEvidence(value,field){
 if(!value)return value;
 const result={...value,[field]:Buffer.from(String(value[field]??''),'utf8').subarray(0,1600).toString('utf8'),
  [field+'Digest']:createHash('sha256').update(JSON.stringify(value[field]??'')).digest('hex')};
 if(value.visualEvidence!==undefined){
  result.visualEvidenceDigest=createHash('sha256').update(JSON.stringify(value.visualEvidence)).digest('hex');
  delete result.visualEvidence;
 }
 return result;
}
export function compactNativeLifecycle(value){
 return {...value,review:compactNativeEvidence(value.review,'findings'),finalReview:compactNativeEvidence(value.finalReview,'findings')};
}

// Shared trusted control path. runPhase owns fresh authority/capacity admission;
// neither this controller nor recovery can grant authority or mutate accounting.
export async function executeNativeDevelopmentLifecycle({recovery,verificationFirstCapability,runPhase,commitCandidate,verifyCandidate,qualifiedLifecycle,maxRepairIterations=Infinity,onCompleted=()=>{},candidateIdentity=head=>head,onIteration=()=>{}}){
 const restoredTree=task4aVerificationFirstTree(recovery,verificationFirstCapability);
 const visualFindings=review=>review?.visualEvidence?.passed===false?review.visualEvidence.profiles.filter(p=>!p.passed||p.comparison?.regression).flatMap(p=>[
  'Visual '+p.id+': '+(p.passed?'pass: ':'changes requested: ')+p.findings,
  ...(p.comparison?['Visual comparison '+p.id+': '+(p.comparison.regression?'regression: ':'no regression: ')+p.comparison.findings]:[])
 ]):[];
 const findingsFor=review=>[String(review?.findings??''),...visualFindings(review)].join('\n');
 const findingsOf=review=>review?.verdict==='changes_requested'?[...visualFindings(review),...String(review.findings).split('\n')].map(s=>s.trim()).filter(Boolean).slice(0,32).map(s=>s.slice(0,240)):[];
 const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
 if(recovery?.phase==='do_completion')return recovery.lastCompleted.lifecycle;
 const saved=recovery?.lastCompleted??{};
 let candidateHead=recovery?.completedCheckpointSha,verification=saved.verification,first=saved.initialReview??saved.review;
 let decision=saved.review,repairPerformed=saved.repairPerformed===true,repairVerification=saved.repairVerification??null;
 let iteration=saved.adaptiveRepair?.iteration??0,seen=saved.adaptiveRepair?.seen??[],stagnant=saved.adaptiveRepair?.stagnant??0;
 let previousFailure=saved.adaptiveRepair?.failureSignature??null;
 let resumedRepair=recovery?.phase==='repair'&&(saved.adaptiveRepair?.version!==2||saved.adaptiveRepair?.pendingRepair?.iteration===(saved.adaptiveRepair.iteration+1));
 let nextAction=saved.adaptiveRepair?.version===2?saved.adaptiveRepair.nextAction:null;
 if(saved.stopReason==='no_meaningful_progress')throw Error('NATIVE_REPAIR_NO_PROGRESS: retained terminal repair history');
 if(nextAction&&!['implementation','verification','review','final-review','repair','complete'].includes(nextAction))throw Error('NATIVE_RECOVERY_ACTION_INVALID');
 if(nextAction&&saved.adaptiveRepair.candidateHead!==candidateHead)throw Error('NATIVE_RECOVERY_CANDIDATE_MISMATCH');
 if(nextAction&&['repair','complete'].includes(nextAction)&&decision?.reviewedHeadSha!==candidateHead)throw Error('NATIVE_REVIEW_CANDIDATE_MISMATCH');
 let reviewRepair=saved.reviewRepair??null,pendingRepair=saved.adaptiveRepair?.pendingRepair??null;
 const state=()=>({version:2,iteration,seen:seen.slice(-16),stagnant,failureSignature:previousFailure,nextAction,candidateHead,pendingRepair});
 const publish=(extra={})=>{
  const full={verification:{...verification,head:candidateHead},review:decision,initialReview:first};
  return onCompleted({phase:'review',verification:compactNativeEvidence(full.verification,'detail'),
   initialReview:compactNativeEvidence(first,'findings'),
   review:compactNativeEvidence(decision,'findings'),repairPerformed,repairVerification,reviewRepair,adaptiveRepair:state(),...extra},full);
 };
 const review=async phase=>{
  const result=await runPhase(phase,'Previous independent findings: '+(decision?findingsFor(decision):'none')+'\nTrusted deterministic verification: '+JSON.stringify(verification),{candidateHead});
  if(!result||!['pass','changes_requested'].includes(result.verdict)||typeof result.findings!=='string'||!result.findings.trim())throw Error('NATIVE_REVIEW_INVALID');
  // Only the trusted read-only reviewer adapter can attest inspected source.
  if(result.reviewedHeadSha!==candidateHead)throw Error('NATIVE_REVIEW_CANDIDATE_MISMATCH');
  return {...result,phase,reviewedHeadSha:candidateHead};
 };
 const finishRepairReview=async()=>{
  if(!pendingRepair)return;
  const {before,source,priorFindings}=pendingRepair;
  const nextFailure=digest({findings:decision.verdict==='pass'?'':findingsFor(decision),verification:verification.passed?null:verification.detail});
  stagnant=nextFailure===previousFailure?stagnant+1:0;
  const sourceHash=await candidateIdentity(candidateHead),outstandingFindings=findingsOf(decision);
  await onIteration({iteration,candidateHead,sourceHash,verification,review:decision,outstandingFindings,resolvedFindings:priorFindings.filter(f=>!outstandingFindings.includes(f)),newFindings:outstandingFindings.filter(f=>!priorFindings.includes(f)),reason:decision.verdict==='pass'&&verification.passed?'verified':'repair_required'});
  pendingRepair=null;
  if(sourceHash===source&&(decision.verdict!=='pass'||!verification.passed)){publish({stopReason:'no_meaningful_progress'});throw Error('NATIVE_REPAIR_NO_PROGRESS: repair left source unchanged and acceptance remains unsatisfied');}
 };
 const retainVerification=()=>{
  const before=pendingRepair?.before;
  if(before&&!before.passed&&verification.passed)repairVerification={before,after:{head:candidateHead,passed:true}};
  else if(repairVerification&&verification.passed)repairVerification={...repairVerification,after:{head:candidateHead,passed:true}};
 };
 if(!nextAction)nextAction=!['repair','review','final-review'].includes(recovery?.phase)?'implementation':saved.verification?.pending?'verification':recovery.phase;
 if(pendingRepair?.iteration===iteration&&['repair','complete'].includes(nextAction)){await finishRepairReview();publish();}
 if(nextAction==='implementation'){
  if(!restoredTree)await runPhase('implementation');
  candidateHead=await commitCandidate('native: checkpoint approved implementation');
  if(restoredTree&&await candidateIdentity(candidateHead)!==restoredTree)throw Error('NATIVE_RECOVERY_CANDIDATE_TREE_MISMATCH');
  verification={passed:false,pending:true,head:candidateHead,detail:'Candidate verification pending'};nextAction='verification';publish({phase:'implementation'});
 }
 if(nextAction==='verification'){
  verification=await verifyCandidate(candidateHead);retainVerification();
  if(restoredTree&&verification?.passed!==true){verification={...verification,pending:true};publish();throw Error('NATIVE_RECOVERY_VERIFICATION_FAILED: restored source remains unverified');}
  nextAction=repairPerformed?'final-review':'review';publish();
 }
 if(nextAction==='review'){
  decision=await review('review');first??=decision;
  nextAction=decision.verdict==='pass'&&verification?.passed?'final-review':'repair';publish();
 }
 if(nextAction==='final-review'){
  decision=await review('final-review');first??=decision;
  nextAction=decision.verdict==='pass'&&verification?.passed?'complete':'repair';publish();await finishRepairReview();publish();
 }
 while(decision?.verdict!=='pass'||!verification?.passed){
  if(verification?.kind==='infrastructure')throw Error('NATIVE_VERIFICATION_INFRASTRUCTURE: trustworthy tests unavailable');
  if(iteration>=maxRepairIterations){publish({stopReason:'management_correction_required'});throw Error('NATIVE_MANAGEMENT_CORRECTION_REQUIRED: independent findings preserved for the responsible manager');}
  const source=await candidateIdentity(candidateHead);
  const failure=digest({findings:decision?.verdict==='pass'?'':findingsFor(decision),verification:verification?.passed?null:verification?.detail});
  const signature=digest({source,failure});
  if(stagnant>=3||!resumedRepair&&seen.includes(signature)){publish({stopReason:'no_meaningful_progress'});throw Error('NATIVE_REPAIR_NO_PROGRESS: unresolved findings or deterministic acceptance repeat; source and failure evidence preserved');}
  if(!seen.includes(signature))seen=[...seen,signature].slice(-16);previousFailure=failure;nextAction='repair';
  const priorFindings=findingsOf(decision);
  const before={head:candidateHead,passed:verification.passed};
  if(decision.verdict==='changes_requested')reviewRepair={before:{head:candidateHead,verdict:decision.verdict}};
  const findings=recovery?.phase==='repair'&&saved.adaptiveRepair?.version!==2&&iteration===(saved.adaptiveRepair?.iteration??0)?recovery.reviewFindings:
   findingsFor(decision)+'\nTrusted deterministic verification: '+JSON.stringify(verification);
  pendingRepair={iteration:iteration+1,before,source,priorFindings};publish({continueReason:'actionable_engineering_defects'});
  await runPhase('repair',findings);resumedRepair=false;iteration++;repairPerformed=true;
  candidateHead=await commitCandidate('native: checkpoint bounded repair');
  // A changed candidate invalidates any earlier approval before verification.
  verification={passed:false,pending:true,head:candidateHead,detail:'Candidate verification pending'};nextAction='verification';publish({phase:'implementation'});
  verification=await verifyCandidate(candidateHead);
  retainVerification();nextAction='final-review';publish();
  decision=await review('final-review');
  nextAction=decision.verdict==='pass'&&verification.passed?'complete':'repair';
  publish();await finishRepairReview();publish();
 }
 if(reviewRepair)reviewRepair={...reviewRepair,after:{head:candidateHead,verdict:decision.verdict}};
 const result={candidateHead,review:first,finalReview:decision,repairPerformed,repairVerification,reviewRepair,repairIterations:iteration};
 publish({lastVerifiedCandidate:candidateHead,stopReason:'verified_engineering_completion'});
 return result;
}
