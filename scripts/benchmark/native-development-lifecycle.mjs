import {createHash} from 'node:crypto';
import {NATIVE_RUN_POLICY,takeNativeRound,emptyNativeRounds,validNativeRounds,nativeStopError,unsolvedStopDetail} from './native-run-policy.mjs';
import {testChangeQuestion,testChangeFindings} from './native-test-changes.mjs';
import {verificationRepairText,verificationReviewText,candidateCauses,repairsInVain,earlierRepairsText,plainWords,verificationInconclusive,verificationOpenStages,verificationFacts} from './native-verification-summary.mjs';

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
// `repairHistory`: every recorded repair of the project, from earlier runs, plans, assignments and missions. A problem that
// `repairsPerCause` repairs did not solve ends the run. `furtherAttempt`: the recorded change of the failed part, or the
// owner's "continue", that is good for exactly one more repair of such a problem; its repairs carry its name in the record.
export async function executeNativeDevelopmentLifecycle({recovery,runPhase,commitCandidate,verifyCandidate,completeVerification=null,maxRepairIterations=Infinity,onCompleted=()=>{},candidateIdentity=head=>head,progressIdentity=null,onIteration=()=>{},bounds=null,deadline=null,observations=[],freshAuthority=false,repairHistory=[],furtherAttempt=null,describeChange=async()=>'',testChanges=async()=>[]}){
 const visualFindings=review=>review?.visualEvidence?.passed===false?review.visualEvidence.profiles.filter(p=>!p.passed||p.comparison?.regression).flatMap(p=>[
  'Visual '+p.id+': '+(p.passed?'pass: ':'changes requested: ')+p.findings,
  ...(p.comparison?['Visual comparison '+p.id+': '+(p.comparison.regression?'regression: ':'no regression: ')+p.comparison.findings]:[])
 ]):[];
 const findingsFor=review=>[String(review?.findings??''),...visualFindings(review)].join('\n');
 const findingsOf=review=>review?.verdict==='changes_requested'?[...visualFindings(review),...String(review.findings).split('\n')].map(s=>s.trim()).filter(Boolean).slice(0,32).map(s=>s.slice(0,240)):[];
 if(recovery?.phase==='do_completion')return recovery.lastCompleted.lifecycle;
 const saved=recovery?.lastCompleted??{};
 let candidateHead=recovery?.completedCheckpointSha,verification=saved.verification,first=saved.initialReview??saved.review;
 let decision=saved.review,repairPerformed=saved.repairPerformed===true,repairVerification=saved.repairVerification??null;
 let iteration=saved.adaptiveRepair?.iteration??0;
 const history=[...repairHistory];
 let resumedRepair=recovery?.phase==='repair'&&(saved.adaptiveRepair?.version!==2||saved.adaptiveRepair?.pendingRepair?.iteration===(saved.adaptiveRepair.iteration+1));
 let nextAction=saved.adaptiveRepair?.version===2?saved.adaptiveRepair.nextAction:null;
 // A stop without progress is final for the authority that recorded it: the same authority never
 // repeats it. A run under newly issued authority (`freshAuthority`) verifies the restored candidate again, without any
 // model call. The repairs that did not solve a problem stay counted: no authority, plan or restart clears them.
 const retried=saved.stopReason==='no_meaningful_progress'&&freshAuthority===true;
 if(saved.stopReason==='no_meaningful_progress'&&!retried)throw Error('NATIVE_REPAIR_NO_PROGRESS: retained terminal repair history');
 if(nextAction&&!['implementation','verification','review','final-review','repair','complete'].includes(nextAction))throw Error('NATIVE_RECOVERY_ACTION_INVALID');
 if(nextAction&&saved.adaptiveRepair.candidateHead!==candidateHead)throw Error('NATIVE_RECOVERY_CANDIDATE_MISMATCH');
 // Deterministic verification decides first, so a candidate that fails it is repaired without a paid review, and a
 // restored candidate is verified again before anything paid.
 if(nextAction&&(nextAction==='complete'||nextAction==='repair'&&saved.verification?.passed===true)&&decision?.reviewedHeadSha!==candidateHead)throw Error('NATIVE_REVIEW_CANDIDATE_MISMATCH');
 let reviewRepair=saved.reviewRepair??null,pendingRepair=saved.adaptiveRepair?.pendingRepair??null;
 // Plan rounds are counted across runs: the counters live in the checkpoint record.
 let rounds=bounds?(validNativeRounds(saved.nativeRounds)&&saved.nativeRounds.key===bounds.key?saved.nativeRounds:emptyNativeRounds(bounds.key)):null;
 const state=()=>({version:2,iteration,nextAction,candidateHead,pendingRepair});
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
  if(verificationInconclusive(result,{anyOpenStage:false}))throw nativeStopError('infrastructure','verification','deterministic verification was inconclusive; nothing is concluded about the candidate. '+verificationOpenStages(result));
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
 const currentReview=()=>decision?.reviewedHeadSha===candidateHead?decision:null;
 const stop=(stopReason,defect,text)=>{publish({stopReason});throw nativeStopError('no_progress','repair',unsolvedStopDetail(defect,text));};
 let report='';
 const finishRepairReview=async()=>{
  if(!pendingRepair)return;
  const {before,source,priorFindings,causes:told}=pendingRepair;
  const current=currentReview(),causes=candidateCauses(verification,current);
  const sourceHash=await candidateIdentity(candidateHead),outstandingFindings=findingsOf(current);
  const evidence={iteration,candidateHead,sourceHash,...(furtherAttempt?{furtherAttempt}:{}),verification,review:current??undefined,before:{head:before.head,...(told?{causes:told}:{})},causes,
   approach:report.slice(0,NATIVE_RUN_POLICY.stopSummaryLimit/2),change:before.head===candidateHead?'':await describeChange(before.head,candidateHead),
   outstandingFindings,resolvedFindings:priorFindings.filter(f=>!outstandingFindings.includes(f)),newFindings:outstandingFindings.filter(f=>!priorFindings.includes(f)),reason:current?.verdict==='pass'&&verification.passed?'verified':'repair_required'};
  // A record that an interrupted run had already made is not made twice.
  if(!history.some(old=>old.iteration===iteration&&old.candidateHead===candidateHead))history.push(evidence);
  await onIteration(evidence);
  pendingRepair=null;
  // A worker that measured the application as correct says which check is wrong. When nothing else fails, no repair of the
  // application can help. The claim passes nothing: the run ends, and the check is examined outside of the project.
  const claims=verification.passed?'':report.split('CHECK_DEFECT:').slice(1).join(' ').replace(/\s+/g,' ').trim();
  if(claims&&causes.every(({subject})=>plainWords(claims).includes(subject)))stop('no_meaningful_progress','verification',claims.slice(0,300));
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
 if(pendingRepair?.iteration===iteration&&nextAction==='repair'){await finishRepairReview();publish();}
 // Resuming from a checkpoint: stored verification may come from an older verifier, so the
 // restored candidate is verified again, without any model call, before anything paid. Not where the checkout already
 // holds an unfinished repair of it: that is neither the candidate nor a new one, so the repair is finished first.
 if(recovery&&!(nextAction==='repair'&&recovery.unfinishedSource)&&['review','final-review','repair','complete'].includes(nextAction)){
  verification=await verify(candidateHead);retainVerification();
  if(!verification.passed)nextAction='repair';
  // What the candidate failed is gone, because the check itself was corrected meanwhile: it needs its review, not a repair.
  else if(nextAction==='repair'&&currentReview()?.verdict!=='changes_requested'){nextAction='final-review';pendingRepair=null;resumedRepair=false;}
  publish();
 }
 if(nextAction==='implementation'){
  await paid('implementation','');
  candidateHead=await commitCandidate('native: checkpoint approved implementation');
  verification={passed:false,pending:true,head:candidateHead,detail:'Candidate verification pending'};nextAction='verification';publish({phase:'implementation'});
 }
 if(nextAction==='verification'){
  verification=await verify(candidateHead);retainVerification();
  nextAction=verification.passed?'final-review':'repair';publish();
 }
 // One review decides about a verified candidate. A second one of the same commit, against the same request and the same
 // verification, has nothing new to decide. A checkpoint that an earlier version saved before its first review goes on here.
 if(nextAction==='review'&&verification?.passed)nextAction='final-review';
 if(nextAction==='review'){
  decision=await review('review');first??=decision;
  nextAction=decision.verdict==='pass'&&verification?.passed?'final-review':'repair';publish();
 }
 if(nextAction==='final-review'){
  decision=await review('final-review');first??=decision;
  nextAction=decision.verdict==='pass'&&verification?.passed?'complete':'repair';publish();
 }
 // What the complete suite finds belongs to the repair that it follows, so the record of that repair is made after it.
 await complete();
 if(pendingRepair?.iteration===iteration){await finishRepairReview();publish();}
 while(decision?.verdict!=='pass'||!verification?.passed){
  if(verification?.kind==='infrastructure')throw Error('NATIVE_VERIFICATION_INFRASTRUCTURE: trustworthy tests unavailable');
  if(iteration>=maxRepairIterations){publish({stopReason:'management_correction_required'});throw Error('NATIVE_MANAGEMENT_CORRECTION_REQUIRED: independent findings preserved for the responsible manager');}
  // A review of an older head says nothing about this candidate.
  const source=await candidateIdentity(candidateHead),current=currentReview(),causes=candidateCauses(verification,current),inVain=repairsInVain(history);
  // An interrupted repair is finished first: it is already counted as the repair that it is.
  const further=id=>Boolean(furtherAttempt)&&!history.some(entry=>entry.furtherAttempt===furtherAttempt&&entry.before?.causes?.some(cause=>cause.id===id));
  const spent=resumedRepair?null:causes.find(({id})=>(inVain.get(id)?.failed??0)>=NATIVE_RUN_POLICY.repairsPerCause&&!further(id));
  if(spent)stop('no_meaningful_progress','application',spent.label+(spent.said?' ('+spent.said+')':''));
  nextAction='repair';
  const priorFindings=findingsOf(current);
  const before={head:candidateHead,passed:verification.passed};
  if(current?.verdict==='changes_requested')reviewRepair={before:{head:candidateHead,verdict:decision.verdict}};
  const earlier=earlierRepairsText(causes,inVain);
  const findings=recovery?.phase==='repair'&&saved.adaptiveRepair?.version!==2&&iteration===(saved.adaptiveRepair?.iteration??0)?recovery.reviewFindings:
   (current&&current.verdict!=='pass'?'Independent review findings:\n'+findingsFor(current)+'\n':'')+'Trusted deterministic verification:\n'+verificationRepairText(verification)+(earlier?'\n\n'+earlier:'');
  pendingRepair={iteration:iteration+1,before,source,priorFindings,causes:causes.slice(0,32).map(({id,size})=>({id,size}))};publish({continueReason:'actionable_engineering_defects'});
  // A problem that an earlier repair did not solve is worth more thought than one that nobody has looked at yet.
  report=String((await paid('repair',findings,{escalated:Boolean(earlier)}))?.report??'');resumedRepair=false;iteration++;repairPerformed=true;
  candidateHead=await commitCandidate('native: checkpoint bounded repair');
  // A changed candidate invalidates any earlier approval before verification.
  verification={passed:false,pending:true,head:candidateHead,detail:'Candidate verification pending'};nextAction='verification';publish({phase:'implementation'});
  verification=await verify(candidateHead);
  retainVerification();
  // A candidate that failed deterministic checks gets no paid review: straight to the next repair.
  if(!verification.passed){nextAction='repair';publish();await finishRepairReview();publish();continue;}
  nextAction='final-review';publish();
  decision=await review('final-review');
  nextAction=decision.verdict==='pass'&&verification.passed?'complete':'repair';
  publish();await complete();await finishRepairReview();publish();
 }
 if(reviewRepair)reviewRepair={...reviewRepair,after:{head:candidateHead,verdict:decision.verdict}};
 const result={candidateHead,review:first,finalReview:decision,repairPerformed,repairVerification,reviewRepair,repairIterations:iteration};
 publish({lastVerifiedCandidate:candidateHead,stopReason:'verified_engineering_completion'});
 return result;
}
