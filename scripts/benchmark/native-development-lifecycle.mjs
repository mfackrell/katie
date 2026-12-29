import {createHash} from 'node:crypto';
import {task4aVerificationFirstTree} from './native-wip-recovery.mjs';
import {takeNativeRound,emptyNativeRounds,validNativeRounds,nativeStopError} from './native-run-policy.mjs';
import {testChangeQuestion,testChangeFindings} from './native-test-changes.mjs';
import {verificationRepairText,verificationReviewText,verificationFailureIdentity,verificationInconclusive,verificationOpenStages,verificationFacts} from './native-verification-summary.mjs';

// Full text and visual proof remain in the authenticated diagnostics artifact.
// Git checkpoint metadata binds them without repeating six-profile evidence.
export function compactNativeEvidence(value,field){
 if(!value)return value;
 const result={...value,[field]:Buffer.from(String(value[field]??''),'utf8').subarray(0,1600).toString('utf8'),
  [field+'Digest']:createHash('sha256').update(JSON.stringify(value[field]??'')).digest('hex')};
 // The structured verifier result stays in the diagnostics artifact; the checkpoint keeps its digest and small facts.
 if(value.structured!==undefined){
  result.structuredDigest=createHash('sha256').update(JSON.stringify(value.structured)).digest('hex');
  Object.assign(result,verificationFacts(value.structured));
  delete result.structured;
 }
 if(value.visualEvidence!==undefined){
  result.visualEvidenceDigest=createHash('sha256').update(JSON.stringify(value.visualEvidence)).digest('hex');
  delete result.visualEvidence;
 }
 return result;
}
export function compactNativeLifecycle(value){
 return {...value,review:compactNativeEvidence(value.review,'findings'),finalReview:compactNativeEvidence(value.finalReview,'findings')};
}

// What a repair changed, as far as it counts as progress: documentation alone never resolves a failure of the software. Where
// documentation is all that a project may change, it is the work, and every change counts.
const documentation=path=>/\.(?:md|mdx|txt)$/i.test(path);
export function nativeProgressIdentity(listing,tree,allowedPaths=[]){
 if(allowedPaths.length&&allowedPaths.every(path=>documentation(path)||path.startsWith('docs/')))return tree;
 return createHash('sha256').update(listing.split('\n').filter(line=>!documentation(line)).join('\n')).digest('hex');
}

// Shared trusted control path. runPhase owns fresh authority/capacity admission;
// neither this controller nor recovery can grant authority or mutate accounting.
export async function executeNativeDevelopmentLifecycle({recovery,verificationFirstCapability,runPhase,commitCandidate,verifyCandidate,completeVerification=null,qualifiedLifecycle,maxRepairIterations=Infinity,onCompleted=()=>{},candidateIdentity=head=>head,progressIdentity=null,onIteration=()=>{},bounds=null,deadline=null,observations=[],verifyFirst=true,freshAuthority=false,testChanges=async()=>[]}){
 const restoredTree=task4aVerificationFirstTree(recovery,verificationFirstCapability);
 const visualFindings=review=>review?.visualEvidence?.passed===false?review.visualEvidence.profiles.filter(p=>!p.passed||p.comparison?.regression).flatMap(p=>[
  'Visual '+p.id+': '+(p.passed?'pass: ':'changes requested: ')+p.findings,
  ...(p.comparison?['Visual comparison '+p.id+': '+(p.comparison.regression?'regression: ':'no regression: ')+p.comparison.findings]:[])
 ]):[];
 const findingsFor=review=>[String(review?.findings??''),...visualFindings(review)].join('\n');
 const findingsOf=review=>review?.verdict==='changes_requested'?[...visualFindings(review),...String(review.findings).split('\n')].map(s=>s.trim()).filter(Boolean).slice(0,32).map(s=>s.slice(0,240)):[];
 // What "the same rejection" means. A reviewer words every review anew, so its text measures nothing: a candidate that passes
 // the verifier and is rejected again has made no measurable progress, unless other screenshots fail than before.
 const rejection=review=>!review||review.verdict==='pass'?'':{rejected:(review.visualEvidence?.profiles??[]).filter(p=>!p.passed||p.comparison?.regression).map(p=>p.id).sort()};
 const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
 if(recovery?.phase==='do_completion')return recovery.lastCompleted.lifecycle;
 const saved=recovery?.lastCompleted??{};
 let candidateHead=recovery?.completedCheckpointSha,verification=saved.verification,first=saved.initialReview??saved.review;
 let decision=saved.review,repairPerformed=saved.repairPerformed===true,repairVerification=saved.repairVerification??null;
 let iteration=saved.adaptiveRepair?.iteration??0,seen=saved.adaptiveRepair?.seen??[],stagnant=saved.adaptiveRepair?.stagnant??0;
 let previousFailure=saved.adaptiveRepair?.failureSignature??null;
 let resumedRepair=recovery?.phase==='repair'&&(saved.adaptiveRepair?.version!==2||saved.adaptiveRepair?.pendingRepair?.iteration===(saved.adaptiveRepair.iteration+1));
 let nextAction=saved.adaptiveRepair?.version===2?saved.adaptiveRepair.nextAction:null;
 // A stop without progress is final for the authority that recorded it: the same authority never
 // repeats it. A run under newly issued authority (`freshAuthority`: an owner decision, or a
 // continuation the database admitted) is a new attempt: the restored candidate is verified again
 // and what counted as "no progress" before is forgotten. Plan rounds stay counted across runs.
 const retried=saved.stopReason==='no_meaningful_progress'&&freshAuthority===true;
 if(saved.stopReason==='no_meaningful_progress'&&!retried)throw Error('NATIVE_REPAIR_NO_PROGRESS: retained terminal repair history');
 if(retried){seen=[];stagnant=0;previousFailure=null;}
 if(nextAction&&!['implementation','verification','review','final-review','repair','complete'].includes(nextAction))throw Error('NATIVE_RECOVERY_ACTION_INVALID');
 if(nextAction&&saved.adaptiveRepair.candidateHead!==candidateHead)throw Error('NATIVE_RECOVERY_CANDIDATE_MISMATCH');
 // `verifyFirst` (the rule for every run under a delivery plan): deterministic verification
 // decides first, so a candidate that fails it is repaired without a paid review, and a
 // restored candidate is verified again before anything paid. A run under the earlier
 // forecast rules passes false and keeps their order, in which every verified candidate is
 // reviewed and every repair follows a review of its candidate.
 if(nextAction&&(verifyFirst?nextAction==='complete'||nextAction==='repair'&&saved.verification?.passed===true:['repair','complete'].includes(nextAction))&&decision?.reviewedHeadSha!==candidateHead)throw Error('NATIVE_REVIEW_CANDIDATE_MISMATCH');
 let reviewRepair=saved.reviewRepair??null,pendingRepair=saved.adaptiveRepair?.pendingRepair??null;
 // Plan rounds are counted across runs: the counters live in the checkpoint record.
 let rounds=bounds?(validNativeRounds(saved.nativeRounds)&&saved.nativeRounds.key===bounds.key?saved.nativeRounds:emptyNativeRounds(bounds.key)):null;
 const state=()=>({version:2,iteration,seen:seen.slice(-16),stagnant,failureSignature:previousFailure,nextAction,candidateHead,pendingRepair});
 const publish=(extra={})=>{
  const full={verification:{...verification,head:candidateHead},review:decision,initialReview:first};
  // Before the implementation produced a candidate nothing is completed. Only the plan's round count is
  // published, so a checkpoint saved at this position carries no verification, review or repair state of a
  // candidate that does not exist, and is restored as an unfinished implementation.
  if(nextAction==='implementation')return onCompleted({...(rounds?{nativeRounds:rounds}:{}),...(retried?{stopReason:null}:{}),...extra},full);
  return onCompleted({phase:'review',verification:compactNativeEvidence(full.verification,'detail'),
   initialReview:compactNativeEvidence(first,'findings'),
   review:compactNativeEvidence(decision,'findings'),repairPerformed,repairVerification,reviewRepair,adaptiveRepair:state(),...(rounds?{nativeRounds:rounds}:{}),
   // The stop recorded by the earlier authority no longer describes this attempt.
   ...(retried?{stopReason:null}:{}),...extra},full);
 };
 // A paid phase starts only inside the run deadline and the plan's rounds; its slot is taken before the call, so an
 // interrupted instance still counts. Once a candidate exists the count is persisted at once; before that, it is
 // persisted with the run's position when the run ends (a process that is killed before that leaves no record).
 const paid=async(phase,findings,extra={})=>{
  if(deadline){
   const gate=deadline.canStart(phase,observations);
   if(!gate.allowed){publish();throw nativeStopError('run_time_exhausted',phase,phase+' needs '+gate.required+'s but '+Math.max(0,gate.remaining)+'s remain before the run deadline');}
  }
  const taken=takeNativeRound(bounds,rounds,phase);
  if(!taken.allowed){publish();throw nativeStopError('plan_exhausted',phase,'the approved plan has no '+phase+' round left');}
  rounds=taken.rounds;if(bounds)publish();
  return runPhase(phase,findings,{...extra,budget:taken.budget,caps:taken.caps});
 };
 // Deterministic verification is not paid but must finish before the deadline; an
 // inconclusive result (verifier infrastructure) is never evidence about the candidate.
 const verify=async head=>{
  if(deadline){
   const gate=deadline.canStart('verification');
   if(!gate.allowed){publish();throw nativeStopError('run_time_exhausted','verification','verification needs '+gate.required+'s but '+Math.max(0,gate.remaining)+'s remain before the run deadline');}
  }
  const result=await verifyCandidate(head);
  if(verificationInconclusive(result,{anyOpenStage:!verifyFirst}))throw nativeStopError('infrastructure','verification','deterministic verification was inconclusive; nothing is concluded about the candidate. '+verificationOpenStages(result));
  return result;
 };
 // During development a candidate is verified with the tests that its change concerns. The rest of the suite runs once, here,
 // when that verification and the final review of the same commit have passed. What it finds is repaired like every other failure.
 const complete=async()=>{
  if(!completeVerification||decision?.verdict!=='pass'||!verification?.passed||verification.complete===true)return;
  nextAction='complete';publish();
  if(deadline){
   const gate=deadline.canStart('verification');
   if(!gate.allowed)throw nativeStopError('run_time_exhausted','verification','the complete verification needs '+gate.required+'s but '+Math.max(0,gate.remaining)+'s remain before the run deadline');
  }
  const result=await completeVerification(candidateHead);
  if(verificationInconclusive(result))throw nativeStopError('infrastructure','verification','the complete verification was inconclusive; nothing is concluded about the candidate. '+verificationOpenStages(result));
  verification=result.passed?{...verification,complete:true}:result;
  nextAction=result.passed?'complete':'repair';publish();
 };
 const review=async phase=>{
  const changedTests=await testChanges(candidateHead);
  const result=await paid(phase,'Previous independent findings: '+(decision?findingsFor(decision):'none')+'\nTrusted deterministic verification:\n'+verificationReviewText(verification)+testChangeQuestion(changedTests),{candidateHead});
  if(!result||!['pass','changes_requested'].includes(result.verdict)||typeof result.findings!=='string'||!result.findings.trim())throw Error('NATIVE_REVIEW_INVALID');
  // Only the trusted read-only reviewer adapter can attest inspected source.
  if(result.reviewedHeadSha!==candidateHead)throw Error('NATIVE_REVIEW_CANDIDATE_MISMATCH');
  // A test that the project started with is changed only with the reviewer's own decision about exactly this change.
  const {approvedTestChanges=[],...stated}=result,open=changedTests.filter(change=>!approvedTestChanges.includes(change.id));
  return {...stated,...(open.length&&stated.verdict==='pass'?{verdict:'changes_requested',findings:testChangeFindings(open)+'\n'+stated.findings}:{}),phase,reviewedHeadSha:candidateHead};
 };
 const finishRepairReview=async()=>{
  if(!pendingRepair)return;
  const {before,source,priorFindings}=pendingRepair;
  const current=decision?.reviewedHeadSha===candidateHead?decision:null;
  const nextFailure=digest({findings:verifyFirst&&!verification.passed?'':rejection(current),verification:verification.passed?null:verificationFailureIdentity(verification)});
  stagnant=nextFailure===previousFailure?stagnant+1:0;
  const sourceHash=await candidateIdentity(candidateHead),outstandingFindings=findingsOf(current);
  await onIteration({iteration,candidateHead,sourceHash,verification,review:current??undefined,outstandingFindings,resolvedFindings:priorFindings.filter(f=>!outstandingFindings.includes(f)),newFindings:outstandingFindings.filter(f=>!priorFindings.includes(f)),reason:current?.verdict==='pass'&&verification.passed?'verified':'repair_required'});
  pendingRepair=null;
  // The saved record names the source tree before the repair, which a recovery checks; what counts as progress is read from both commits.
  const unchanged=progressIdentity?await progressIdentity(candidateHead)===await progressIdentity(before.head):sourceHash===source;
  if(unchanged&&(current?.verdict!=='pass'||!verification.passed)){publish({stopReason:'no_meaningful_progress'});throw Error('NATIVE_REPAIR_NO_PROGRESS: repair left source unchanged and acceptance remains unsatisfied');}
 };
 const retainVerification=()=>{
  const before=pendingRepair?.before;
  if(before&&!before.passed&&verification.passed)repairVerification={before,after:{head:candidateHead,passed:true}};
  else if(repairVerification&&verification.passed)repairVerification={...repairVerification,after:{head:candidateHead,passed:true}};
 };
 if(!nextAction)nextAction=!['repair','review','final-review'].includes(recovery?.phase)?'implementation':saved.verification?.pending?'verification':recovery.phase;
 if(pendingRepair?.iteration===iteration&&['repair','complete'].includes(nextAction)){await finishRepairReview();publish();}
 // Resuming from a checkpoint: stored verification may come from an older verifier, so the
 // restored candidate is verified again, without any model call, before anything paid.
 if(verifyFirst&&recovery&&!restoredTree&&['review','final-review','repair','complete'].includes(nextAction)){
  verification=await verify(candidateHead);retainVerification();
  if(!verification.passed)nextAction='repair';
  publish();
 }
 if(nextAction==='implementation'){
  if(!restoredTree)await paid('implementation','');
  candidateHead=await commitCandidate('native: checkpoint approved implementation');
  if(restoredTree&&await candidateIdentity(candidateHead)!==restoredTree)throw Error('NATIVE_RECOVERY_CANDIDATE_TREE_MISMATCH');
  verification={passed:false,pending:true,head:candidateHead,detail:'Candidate verification pending'};nextAction='verification';publish({phase:'implementation'});
 }
 if(nextAction==='verification'){
  verification=await verify(candidateHead);retainVerification();
  if(restoredTree&&verification?.passed!==true){verification={...verification,pending:true};publish();throw Error('NATIVE_RECOVERY_VERIFICATION_FAILED: restored source remains unverified');}
  nextAction=verifyFirst?verification.passed?'final-review':'repair':repairPerformed?'final-review':'review';publish();
 }
 // One review decides about a verified candidate. A second one of the same commit, against the same request and the same
 // verification, has nothing new to decide. A checkpoint that an earlier version saved before its first review goes on here.
 if(verifyFirst&&nextAction==='review'&&verification?.passed)nextAction='final-review';
 if(nextAction==='review'){
  decision=await review('review');first??=decision;
  nextAction=decision.verdict==='pass'&&verification?.passed?'final-review':'repair';publish();
 }
 if(nextAction==='final-review'){
  decision=await review('final-review');first??=decision;
  nextAction=decision.verdict==='pass'&&verification?.passed?'complete':'repair';publish();await finishRepairReview();publish();
 }
 await complete();
 while(decision?.verdict!=='pass'||!verification?.passed){
  if(verification?.kind==='infrastructure')throw Error('NATIVE_VERIFICATION_INFRASTRUCTURE: trustworthy tests unavailable');
  if(iteration>=maxRepairIterations){publish({stopReason:'management_correction_required'});throw Error('NATIVE_MANAGEMENT_CORRECTION_REQUIRED: independent findings preserved for the responsible manager');}
  const source=await candidateIdentity(candidateHead),progress=progressIdentity?await progressIdentity(candidateHead):source;
  // A review of an older head says nothing about this candidate.
  const current=decision?.reviewedHeadSha===candidateHead?decision:null;
  const failure=digest({findings:verifyFirst&&!verification?.passed?'':rejection(current),verification:verification?.passed?null:verificationFailureIdentity(verification)});
  const signature=digest({source:progress,failure});
  if(stagnant>=3||!resumedRepair&&seen.includes(signature)){publish({stopReason:'no_meaningful_progress'});throw Error('NATIVE_REPAIR_NO_PROGRESS: unresolved findings or deterministic acceptance repeat; source and failure evidence preserved');}
  if(!seen.includes(signature))seen=[...seen,signature].slice(-16);previousFailure=failure;nextAction='repair';
  const priorFindings=findingsOf(current);
  const before={head:candidateHead,passed:verification.passed};
  if(current?.verdict==='changes_requested')reviewRepair={before:{head:candidateHead,verdict:decision.verdict}};
  const findings=recovery?.phase==='repair'&&saved.adaptiveRepair?.version!==2&&iteration===(saved.adaptiveRepair?.iteration??0)?recovery.reviewFindings:
   (current&&current.verdict!=='pass'?'Independent review findings:\n'+findingsFor(current)+'\n':'')+'Trusted deterministic verification:\n'+verificationRepairText(verification);
  pendingRepair={iteration:iteration+1,before,source,priorFindings};publish({continueReason:'actionable_engineering_defects'});
  await paid('repair',findings);resumedRepair=false;iteration++;repairPerformed=true;
  candidateHead=await commitCandidate('native: checkpoint bounded repair');
  // A changed candidate invalidates any earlier approval before verification.
  verification={passed:false,pending:true,head:candidateHead,detail:'Candidate verification pending'};nextAction='verification';publish({phase:'implementation'});
  verification=await verify(candidateHead);
  retainVerification();
  // A candidate that failed deterministic checks gets no paid review: straight to the next repair.
  if(verifyFirst&&!verification.passed){nextAction='repair';publish();await finishRepairReview();publish();continue;}
  nextAction='final-review';publish();
  decision=await review('final-review');
  nextAction=decision.verdict==='pass'&&verification.passed?'complete':'repair';
  publish();await finishRepairReview();publish();
  await complete();
 }
 if(reviewRepair)reviewRepair={...reviewRepair,after:{head:candidateHead,verdict:decision.verdict}};
 const result={candidateHead,review:first,finalReview:decision,repairPerformed,repairVerification,reviewRepair,repairIterations:iteration};
 publish({lastVerifiedCandidate:candidateHead,stopReason:'verified_engineering_completion'});
 return result;
}
