import {executeManagementClaim,ManagementCommandRejection} from '@/lib/projects/organization';
import {ProviderAvailabilityError} from '@/lib/orchestration/routing';
import {createHash} from 'node:crypto';
import {EXECUTIVE_SOURCE_MARKER,sourceReportsForMission,executiveSourceGroups,executiveSourceManifest} from '@/lib/executive/source-handoff';
import {repositoryInspection,workflowInspection,readOnlyRepositoryObjective,INSPECTION_RECORD_CHARS} from './inspection';
import {assessmentRequestEvidence,developmentRequestEvidence,gameAssessmentCapacity} from '@/lib/projects/game-evidence';
import {GAME_RULE_CATEGORIES} from '../../scripts/project-game-rules.mjs';
import {COMPACT_GAME_INSTRUCTION,validateGameSpecificationResponse,compactValidatedGameSpecification,specificationTextHash} from '@/lib/projects/game-specification-transport';
import {GAME_SPECIFICATION_FORMAT} from '@/lib/projects/game-specification-format';
import {gameCoverageRepair} from '@/lib/projects/game-coverage-repair.mjs';
import {validateProjectPlan,planProblems,requireDefinition,statementsOf,projectPlanSchema,specificationView,canonical,digest,singleIncrement,type ProjectPlan} from '@/lib/projects/contract';
import {StartCapacityUnavailable,planCapacityOfProject,startCapacityDetail,startCapacityFeedback,START_CAPACITY_PREFIX,type StartCapacity} from '@/lib/projects/start-capacity';
import {getSupabaseAdminClient} from '@/lib/data/supabase/admin';
import {approvedPlan,getDevelopmentProjectContext,acceptanceBinding,projectRpc,projectRuns} from '@/lib/projects/store';
import {projectId} from '@/lib/projects/contract';
import {gameProjectIntent} from '@/lib/projects/chat';
import { agentRpc } from '@/lib/agents/store';
import { dispatchDevelopment,reconcileDevelopment,developmentEvidence } from '@/lib/agents/development';
import type { AgentTask } from '@/lib/agents/policy';
import { missionModel,MissionModelFailure } from './model';
import {composedInputLimit,fitsMissionEnvelope,missionInputLimit,isPlanRevision} from './request-budget';
import {specificationCandidateEvidence} from '@/lib/projects/specification-recovery';
import { rpc,readMission } from './store';
import {orderRequest,ORDER_RULE,type OrderMaterial} from './ordered-work';
import {planLineage,ownerQuestion,planValidation,isPlanVersion,previousVersion,rejectedVersion,fittedPlanRequest,IDENTICAL_PLAN} from './plan-revision';
import {applySpecificationEdits,currentSpecification,SPECIFICATION_EDIT_INSTRUCTION} from './specification-edits';
import {checkedPlan,simulationEvidence,SIMULATION_RULE,type SimulationRecord} from './simulation';
import {encodeOperationalEvidence} from './operational-evidence';
import {encodeDevelopmentPackageEvidence,gameFailedChecks,gameRevisionRequest} from './development-package-evidence';
import {applyMissionRevisionPatch,recoverMissionRevisionPatch,recoverMissionRevisionPrefix} from './revision-patch';
import { ASSESSMENT_INSTRUCTION,REVIEW_INSTRUCTION } from './review-instructions';
import { validateAssessment,validateAnswerReview,acceptanceIds } from '@/lib/collaboration/review-contract';
import { researchRecoveryEvidence,movedPlanningEvidence,WORKFLOW_EVIDENCE } from './research-evidence';
import {retainedSpecificationRepairRequest,specificationPhaseRule,FINAL_DELIVERABLE_INSTRUCTION} from './specification-repair-request';
import {withRepositoryReading} from './specification-reading';
import {requestWithReading,type RepositoryReading} from './source-selection';
import {piece} from './text-room';
import {initialResearchReviewRequest,staticResearchReviewEvidence,SAME_REPORT,WORKER_BASE,RESEARCH_PHASE_RULE,REVIEW_TIMING} from './initial-review-request';
import {initialSpecificationReviewRequest,initialSpecificationReviewFormat,GAME_REVIEW_REPRESENTATION} from './initial-specification-review-request';
import {specificationFollowupStage} from './specification-followup-request';
import {recoverSavedResearchCompose} from './saved-compose-recovery';
import { measureDeliverable,measureResult } from './review-length';
import { getObjectiveFirstInstruction } from '@/lib/chat/deliverable-standard';
import { projectReviewAssessment, PRODUCTION_EVIDENCE_RULE, PROJECT_ACCEPTANCE_IDS, PROJECT_REVIEW_INSTRUCTION } from '@/lib/projects/completion';
import { parseJSON,validatePlan,reviewSchema,type Claim } from './types';
// An implementation is reviewed before its preview and production exist.
export function deliveryReviewPhase(kind:unknown){
 if(kind!=='development'&&kind!=='assessment')return '';
 const scope=kind==='development'?'Review this implementation and its tests. Preview and release verification follow development.':
  'Review the integrated candidate and actual deployed preview evidence. Require the complete preview contract now.';
 return '\n'+scope+' Require every check due at this stage. '+PRODUCTION_EVIDENCE_RULE+' Never count a future check as passed or infer a production result from a draft. Checks are evidence of the outcome, never the outcome: code, an element, a text or a style that exists only so that a check finds it, or a test that replaces the behaviour it claims to prove, is a defect also when every check passes. An element that the approved requirements themselves name is allowed, in its least intrusive form, and proves nothing about the function: judge that by the code path its users take and its tests. The receipts of the run establish which commit passed the complete verification (verification.testedHeadSha: typecheck, build, the complete test suite and browser acceptance) and the independent review of its complete diff (verification.reviewedHeadSha). A patch or log left out of this evidence for its size is no missing test, result or review, and findings of an earlier attempt are judged against this commit. A file cannot name the commit that holds it: a revision, verdict or status that a document of the change states is neither evidence nor a defect, and the receipts decide. Preserve all independent findings. Only verified live results establish delivery.';
}

const BASE=WORKER_BASE;
const simulationInput=(text:unknown)=>{try{return parseJSON(String(text));}catch{return undefined;}};
// The excerpts, the record around them and the CI history of an ordered repository review, beside its order.
const INSPECTION_ROOM=30000;
const RESEARCH_REPORT='report';
/** Who writes the one report of a research phase, and who reviews it. Null: the team has no researcher, or nobody else to review. */
const singleReport=(team:Claim['mission']['team'])=>{
 const pairs=team.filter(a=>a.config.research).flatMap(a=>team.filter(b=>b.id!==a.id).map(b=>({researcher:a.id,reviewer:b.id,developers:Number(Boolean(b.config.development))*2+Number(Boolean(a.config.development))})));
 return pairs.sort((a,b)=>a.developers-b.developers)[0]??null;
};
type Child={key:string;role:string;agent_id:string;instruction:string;dependencies:string[];payload?:Record<string,unknown>};
export async function executeClaim(claim:Claim,model=missionModel){
 const {mission,job}=claim;
 if(mission.project_kind==='management'){await executeManagementClaim(claim,model);return;}
 if(mission.project_kind==='organization_work'){
   const capability=String(job.payload.capability);
   if(!['analysis','research','writing','repository_review'].includes(capability))throw Error('Unapproved organization work capability');
   const limit=missionInputLimit(claim);
   // Null where usage is a limit: the lead sized such an order without what the application would add to it.
   const material=mission.project_id?await rpc<OrderMaterial|null>('project_ordered_work_material',{p_job:job.id,p_lease:job.lease}):null;
   const request=material?orderRequest(material,{instruction:job.instruction,evidence:mission.project_evidence},limit-(capability==='repository_review'?INSPECTION_ROOM:0))
    :{objective:mission.objective,instruction:job.instruction,evidence:mission.project_evidence};
   // The files are chosen for the order with the texts it names. The excerpts take the room the request leaves; a second
   // choice of files follows where usage is only recorded.
   const inspection=capability==='repository_review'?await repositoryInspection(mission,material?JSON.stringify(request):job.instruction,async input=>(await model(claim,BASE+' Select paths for read-only repository inspection.',input,'none','source_selection')).text,
    limit-JSON.stringify(request).length-INSPECTION_RECORD_CHARS,material?2:1):null;
   const input=requestWithReading(inspection??undefined,limit,part=>JSON.stringify({...request,inspection:part??null}));
   const response=await model(claim,BASE+'\nComplete only this manager-assigned work package. Do not delegate or change your authority.'+(material?ORDER_RULE:''),input,capability==='research'?'research':'none');
   await rpc('project_org_finish_work',{p_job:job.id,p_lease:job.lease,p_result:response});
   return;
 }

 const saved=await readMission(mission.id);
 const agent=mission.team.find(a=>a.id===job.agent_id);
 if(!agent)throw Error('Saved worker definition missing');
 if(!['running','awaiting_approval'].includes(saved.mission.status))return;
 // A specification is written and reviewed against the source of its repository, not against what research supposed.
 const source=mission.project_kind==='specification'?await withRepositoryReading(claim,saved.jobs,model):null;
 if(source)mission.project_evidence=source.mission.project_evidence;
 const reading=(mission.project_evidence as {repositoryReading?:RepositoryReading}|null)?.repositoryReading;
 const readingRoom=reading?JSON.stringify({repositoryReading:reading}).length:0;
 const evidenceWith=(evidence:unknown,part:RepositoryReading|undefined)=>{
  if(!reading)return evidence;
  const rest={...(evidence as Record<string,unknown>)};delete rest.repositoryReading;
  return part?{...rest,repositoryReading:part}:rest;
 };
 const phaseRule=mission.project_kind==='specification'?specificationPhaseRule(mission.project_evidence):mission.project_kind==='research'?RESEARCH_PHASE_RULE:mission.project_kind==='assessment'?'\nSERVER-ASSIGNED PROJECT PHASE: assessment. Independently assess the ENTIRE original user outcome using the supplied integrated source, immutable commit, test, review and deployed-browser evidence in projectEvidence. This is verification of prior implementation, not a new coding assignment. The lack of a repository write binding on this read-only assessment does not mean the project has no connected repository. Do not invent execution or waive any missing requirement, source evidence or actual deployed-browser proof. A partial milestone or a passing subset of scenarios is not whole-project completion.':'';
 const frame=BASE+phaseRule+(mission.project_id?deliveryReviewPhase(mission.project_kind):'')+(mission.project_kind==='specification'&&(mission.project_evidence as {projectProfile?:string}|null)?.projectProfile==='game'?'\n'+GAME_SPECIFICATION_FORMAT:'');
 // A worker's observations are point-in-time evidence. Reuse the fenced
 // checkpoint on retries; later reviewers must not silently replace it with a
 // different live state and call an earlier true observation false.
 const operationalEvidence=job.payload.operationalEvidenceSnapshot??await workflowInspection(mission);
 if(operationalEvidence&&!job.payload.operationalEvidenceSnapshot){
  if(!await rpc<boolean>('checkpoint_mission_operational_evidence',{p_id:job.id,p_lease:job.lease,p_evidence:operationalEvidence}))throw Error('Worker no longer authorized to checkpoint its operational evidence');
 }
 if(operationalEvidence)mission.project_evidence={...((mission.project_evidence??{}) as Record<string,unknown>),operationalEvidence};
 const sourceReports=mission.objective.includes(EXECUTIVE_SOURCE_MARKER)?await sourceReportsForMission(mission.id):null;
 const sourceGroups=sourceReports?executiveSourceGroups(sourceReports):[];
 if(sourceReports)mission.project_evidence={...((mission.project_evidence??{}) as Record<string,unknown>),executiveSources:executiveSourceManifest(sourceReports)};
 // A coding assignment sends no request of its own, so it needs no cited record.
 const requestEvidence=mission.project_kind==='assessment'
  ?await assessmentRequestEvidence(mission.project_evidence,mission.project_id,projectRuns)
  :mission.project_kind==='development'&&job.role!=='development'
   ?await developmentRequestEvidence(mission.project_evidence,mission.project_id,approvedPlan):mission.project_evidence;
 const gameDelivery=Boolean(mission.project_id)&&((mission.project_kind==='development'&&Boolean((requestEvidence as {gameContract?:unknown}|null)?.gameContract))||
   (mission.project_kind==='assessment'&&Boolean((requestEvidence as {gameRules?:unknown}|null)?.gameRules)));
 const completed=saved.jobs.filter(j=>j.status==='completed');
 const gamePlan=mission.project_kind==='specification'&&(mission.project_evidence as {projectProfile?:string}|null)?.projectProfile==='game';
 // A covered project's plan is corrected from its saved versions: its missions know every earlier version and review.
 const lineage=isPlanRevision(mission)?await planLineage(mission,saved.jobs):null;
 const specificationV2=mission.project_kind==='specification'&&(mission.project_evidence as {specificationBudget?:{version?:number};projectProfile?:string}|null)?.specificationBudget?.version===2&&(mission.project_evidence as {projectProfile?:string})?.projectProfile==='game';
 // Every draft of a plan, new or saved, is read, measured and committed in one way.
 const validatedDraft=(draft:string)=>{
  const plan=specificationV2?validateGameSpecificationResponse(draft):validateProjectPlan(parseJSON(draft));
  if(gamePlan&&!plan.game)throw Error('Game specification requires source-grounded rules, a pure engine and registered acceptance');
  requireDefinition(plan,statementsOf(mission.project_evidence));
  // The plan of a covered project has one increment. Its reviewer reads it in the form in which it is saved.
  return lineage?singleIncrement(plan):plan;
 };
 // The starts a plan leads to, measured before it can advance. A mission without a project starts nothing from its plan.
 // An unknown size is no finding for the writer: the draft is kept and measured again.
 const draftCapacity=async(draft:string,plan:ProjectPlan):Promise<StartCapacity|null>=>{
  if(!mission.project_id)return null;
  try{return await planCapacityOfProject(getSupabaseAdminClient(),mission.project_id,plan);}
  catch(error){
   throw new MissionModelFailure((error instanceof StartCapacityUnavailable?error:new StartCapacityUnavailable(error)).message,{
    rejectedSpecification:draft,specificationCharacters:draft.length,startCapacityUnavailable:true});
  }
 };
 // A draft that lacks only room is returned with its numbers.
 const oversizedDraft=(draft:string,capacity:StartCapacity,more:Record<string,unknown>={})=>new MissionModelFailure(
  'Specification draft does not fit its start: '+startCapacityDetail(capacity).slice(START_CAPACITY_PREFIX.length),{
   specificationValidationFeedback:startCapacityFeedback(capacity),startCapacity:capacity,rejectedSpecification:draft,specificationCharacters:draft.length,
   ...more});
 const acceptedDraft=(draft:string,plan:ProjectPlan)=>{
  if(!gamePlan&&!lineage)return {text:draft};
  const text=JSON.stringify(plan);
  return {text,specificationNormalization:{candidateHash:specificationTextHash(draft),expandedHash:specificationTextHash(text),operation:'canonical-validation-and-contract-expansion' as const,independentReviewRequired:true as const}};
 };
 const draftSizes=()=>(job.result?.startCapacity as StartCapacity|undefined)?.checks;
 const ownDraft=typeof job.result?.rejectedSpecification==='string';
 // Its writer starts from the last version. An answer of this assignment that is no version at all does not take its place.
 if(job.role==='compose'&&lineage?.previous&&!isPlanVersion(job.result?.rejectedSpecification)){
  const {rejectedSpecification:_answer,...rest}=job.result??{};let validation=planValidation(lineage.previous,gamePlan,statementsOf(mission.project_evidence)),capacity:StartCapacity|null=null;
  void _answer;
  // A valid version may lack only room. Then its writer starts from the measured numbers.
  if(!validation){capacity=await draftCapacity(lineage.previous,validateProjectPlan(parseJSON(lineage.previous)));if(capacity&&!capacity.fits)validation=startCapacityFeedback(capacity);}
  job.result=validation?{...rest,rejectedSpecification:lineage.previous,specificationValidationFeedback:[rest.specificationValidationFeedback,validation].filter(Boolean).join('\n'),...(capacity?{startCapacity:capacity}:{})}:rest;
 }
 // The program its writer last checked the scenarios with. It is saved beside the plan and is never a part of it.
 const programIn=(result:unknown)=>{const program=((result as Record<string,unknown>|null|undefined)?.simulation as {program?:unknown}|undefined)?.program;return typeof program==='string'?program:undefined;};
 const savedProgram=programIn(job.result)??programIn(job.role==='revise'?completed.find(j=>j.job_key==='compose')?.result:undefined)??lineage?.simulationProgram;
 const recoveredReviews=lineage?.reviews??(mission.project_evidence as {specificationRecovery?:{priorReviews?:Array<Record<string,unknown>>}}|null)?.specificationRecovery?.priorReviews??[];
 const priorReviews=completed.filter(j=>j.role==='review').map(j=>({recovered:false,key:j.job_key,verdict:j.result?.verdict,findings:j.result?.findings??j.result?.summary,checks:j.result?.checks,clarification:j.result?.clarification})).concat(recoveredReviews.map(r=>({recovered:true,key:String(r.sourceJobId),verdict:r.verdict,findings:r.findings??r.summary,...(r.findings&&r.summary?{summary:r.summary}:{}),checks:r.failedChecks,clarification:r.clarification})));
 const revisionFindings=priorReviews.map(({checks,...rest})=>({...rest,checkCount:Array.isArray(checks)?checks.length:0,
   failedChecks:gameDelivery||lineage?gameFailedChecks(checks,rest.findings):Array.isArray(checks)?checks.filter((c:Record<string,unknown>)=>c.passed===false).map((c:Record<string,unknown>)=>({id:c.id,evidence:typeof c.evidence==='string'?piece(c.evidence,0,500):undefined})):[]}));
 const candidateEvidence=(result:Record<string,unknown>|null|undefined)=>{
  if(mission.project_kind!=='specification'||(mission.project_evidence as {projectProfile?:string}|null)?.projectProfile!=='game'||typeof result?.text!=='string'){
   if(!result)return result;
   const evidence={...result};delete evidence.routingReason;delete evidence.attemptedModels;delete evidence.composerNotes;delete evidence.revisionPatch;delete evidence.specificationEdits;delete evidence.recoveredPatch;delete evidence.simulationProgram;
   if(evidence.simulation)evidence.simulation=simulationEvidence(evidence.simulation);
   return evidence; // Transport diagnostics remain saved; all substantive evidence stays verbatim.
  }
  return specificationCandidateEvidence(result);
 };
 const repair=()=>{
  if(mission.project_kind!=='specification'||lineage&&!gamePlan||typeof job.result?.rejectedSpecification!=='string')return undefined;
  try{const plan=projectPlanSchema.parse(parseJSON(job.result.rejectedSpecification));let currentValidation='';try{validateProjectPlan(plan);}catch(error){currentValidation=error instanceof Error?error.message:String(error);}
   if(!gamePlan)return {currentValidation,status:'REJECTED, not approved evidence',specification:specificationView(plan),instruction:'Repair this saved draft against validation feedback and the original requirements. Return the complete corrected specification JSON. A contractRef in this draft stands for the identical finalContract; write every contract out.'};
   const covered=new Set(plan.game?.acceptance?.scenarios?.flatMap((s:Record<string,unknown>)=>Array.isArray(s.ruleIds)?s.ruleIds:[])??[]);const missingRuleCoverage=plan.game?.rules?.rules?.filter((r:Record<string,unknown>)=>r.status!=='unresolved'&&!covered.has(r.id)).map((r:Record<string,unknown>)=>r.id)??[];
   return {currentValidation,assessmentCapacity:gameAssessmentCapacity(plan),allowedRuleCategories:GAME_RULE_CATEGORIES,missingRuleCoverage,uniqueCharacters:canonical(specificationView(plan)).length,uniqueCharacterLimit:40000,status:'REJECTED, not approved evidence',specification:specificationView(plan),instruction:'Repair this saved draft against validation feedback and the original requirements. Server-generated contractRef/stepsRef resolve to the identical finalContract content. Return fully expanded JSON, never references. Prefer one complete milestone when the original brief permits it. Keep at most 100 total browser steps per contract; consolidate repeated setup while retaining all requirements. Also keep unique specification content below 40,000 characters.'};}catch{return undefined;}
 };
 const priorSpecification=completed.find(j=>j.job_key==='compose')?.result?.text;
 const specificationPatchBase=specificationV2&&['compose','revise'].includes(job.role)?(typeof job.result?.rejectedSpecification==='string'?job.result.rejectedSpecification:job.role==='revise'&&typeof priorSpecification==='string'?compactValidatedGameSpecification(priorSpecification):undefined):undefined;
 if(specificationPatchBase)job.payload={...job.payload,specificationPatchBaseHash:specificationTextHash(specificationPatchBase)};
 // A covered project's writer corrects the version there is, and the application applies its corrections. Without a version
 // that has the form of a plan the whole text is written.
 const correctionBase=lineage&&!specificationV2&&['compose','revise'].includes(job.role)?[job.result?.rejectedSpecification,job.role==='revise'?priorSpecification:lineage.previous].find(isPlanVersion) as string|undefined:undefined;
 // A draft of this assignment that only the validation returned needs no other look at the source: its problems are in the text itself.
 const validationOnly=ownDraft&&!priorReviews.length;
 const rejectedDraft=repair(),rejectedText=lineage&&!rejectedDraft&&typeof job.result?.rejectedSpecification==='string'?rejectedVersion(job.result.rejectedSpecification,gamePlan,statementsOf(mission.project_evidence)):undefined;
 // The writer of a covered project's plan computes its scenarios (simulation.ts). Any other plan keeps its limited calls.
 const simulated=Boolean(lineage)&&!specificationV2&&['compose','revise'].includes(job.role);
 const coverageRepair=rejectedDraft?.specification&&typeof job.result?.rejectedSpecification==='string'?gameCoverageRepair(projectPlanSchema.parse(parseJSON(job.result.rejectedSpecification))):null;
 const originalPatchBase=completed.find(j=>j.job_key==='compose')?.result?.text;
 let patchContinuation:ReturnType<typeof recoverMissionRevisionPrefix>|undefined;
 const patchBase=()=>patchContinuation?.text??originalPatchBase;
 const patchHash=()=>patchContinuation?.revisionPatch.resultHash??String(job.payload.revisionPatchBaseHash);
 const remainingPatchCharacters=()=>typeof originalPatchBase==='string'?Math.min(6000,Math.ceil(originalPatchBase.length*0.35))-(patchContinuation?.changedCharacters??0):0;
 // Research composer retries preserve the already paid text. Repair only JSON
 // control-character encoding, without accepting a draft past word limits/review.
 const savedResearchDraft=job.role==='compose'&&mission.project_kind==='research'?recoverSavedResearchCompose(job.result?.rejectedDeliverableResponse):null;
 const savedResearchMeasure=savedResearchDraft?measureDeliverable(mission.objective,savedResearchDraft.deliverable):null;
 const phaseEvidence=()=>evidenceWith(job.role==='compose'&&!lineage
     ?researchRecoveryEvidence(requestEvidence,true)
     :(()=>{const raw=researchRecoveryEvidence(requestEvidence,false);
       if(!raw||typeof raw!=='object'||Array.isArray(raw))return raw;
       return Object.fromEntries(Object.entries(raw as Record<string,unknown>)
         .filter(([key])=>!WORKFLOW_EVIDENCE.includes(key)));})(),undefined);
 // The version, what is wrong with it and where, the findings of its reviews, and the evidence to correct it with.
 const correctionRequest=(base:string)=>{
  const current=currentSpecification(base,gamePlan,statementsOf(mission.project_evidence)),limit=missionInputLimit(claim);
  const request={objective:mission.objective,projectPhase:mission.project_kind,projectEvidence:phaseEvidence(),assignment:job.instruction,currentSpecification:current,
   specificationEditProblem:job.result?.specificationEditProblem,lastAttempt:ownDraft?undefined:lineage?.lastAttempt,startCapacity:draftSizes(),
   validationFeedback:current.validationProblems.length?undefined:job.result?.specificationValidationFeedback,priorReviewFindings:revisionFindings.length?revisionFindings:undefined,savedSimulation:savedProgram};
  const encoded=(value:typeof request)=>JSON.stringify(encodeOperationalEvidence(value)),source=validationOnly?undefined:reading;
  const fitted=fittedPlanRequest(request,(value,reserved)=>encoded(value).length+reserved<=limit,source?readingRoom:0);
  const text=requestWithReading(source,limit,part=>encoded(part?{...fitted,projectEvidence:evidenceWith(fitted.projectEvidence,part)}:fitted));
  return text.length<=limit?{input:text,edits:true}:null;
 };
 const context=(part?:RepositoryReading)=>{
  if(specificationPatchBase)return JSON.stringify({objective:mission.objective,assignment:job.instruction,candidate:{text:specificationPatchBase,sha256:specificationTextHash(specificationPatchBase)},validation:job.result?.specificationValidationFeedback,startCapacity:draftSizes(),patchValidation:job.result?.specificationPatchFeedback,independentReviewFindings:priorReviews,instruction:'Return only exact before/after edits resolving these actual diagnostics. Preserve all other requirements, states and test steps. At most eight unique nonoverlapping edits, at most 6000 original characters and 35% of the original candidate. The complete patched candidate must pass unchanged validation and fresh independent review.'});
  if(patchContinuation?.unfinishedSpan)return JSON.stringify({objective:'Finish the one unfinished edit by shortening its actual source span, preserving every fact, source ID, qualification and coverage limitation. All preceding completed edits are already applied. Return only exact before/after edits within editableSpan; no other text can change.',measuredWholeCandidate:measureDeliverable(mission.objective,patchContinuation.text),remainingPatchCharacters:remainingPatchCharacters(),candidateHash:patchHash(),editableSpan:patchContinuation.unfinishedSpan,scope:'Only this remaining span is assigned to this editor. The entire candidate, all source artifacts and prior findings remain saved for full independent review.'});
  if(job.role==='revise'&&typeof job.payload.revisionPatchBaseHash==='string')return JSON.stringify({objective:mission.objective,assignment:patchContinuation?'Preserve the complete edits already recovered in this candidate. Resolve only remaining actual findings and the measured word excess with at most two small edits within remainingPatchCharacters. Do not repeat edits already applied.':job.instruction,completedEditRecovery:patchContinuation?{...patchContinuation.recoveredPatch,remainingPatchCharacters:remainingPatchCharacters()}:undefined,revisionPatchFeedback:job.result?.revisionPatchFeedback,measuredLength:measureDeliverable(mission.objective,String(patchBase()??'')),deliverableLengthFeedback:job.result?.deliverableLengthFeedback,rejectedRevisionPatch:job.result?.rejectedRevisionPatch,priorReviewFindings:revisionFindings,candidate:{text:patchBase(),sha256:patchHash()},scope:'Apply only factual/length corrections established by the actual saved review. The independent reviewer receives the complete original source artifacts and the complete patched candidate.'});
  const request={objective:mission.objective,projectPhase:mission.project_kind,projectEvidence:rejectedDraft&&!lineage?undefined:phaseEvidence(),assignedSourceGroup:typeof job.payload.executiveSourceGroup==='number'?sourceGroups[job.payload.executiveSourceGroup]:undefined,rejectedDraft:rejectedDraft??rejectedText,coverageRepair,
   previousPlan:job.role==='compose'&&lineage?.previous&&!rejectedDraft&&!rejectedText?previousVersion(lineage.previous,lineage.lastAttempt):undefined,
   assignment:gameDelivery&&job.role==='revise'?gameRevisionRequest(job.instruction,revisionFindings):job.instruction,
   ...(savedResearchDraft?{savedResearchComposition:{text:savedResearchDraft.deliverable,sourceSha256:savedResearchDraft.sourceSha256,measuredWords:savedResearchMeasure?.wordCount,wordLimit:savedResearchMeasure?.wordLimit,instruction:'This was generated and billed previously. Do not redo research. Preserve factual statements and references, correct the prior JSON format, reduce length if needed, and submit the complete deliverable for normal independent review.'}}:{}),
   deliverableLengthFeedback:job.result?.deliverableLengthFeedback,rejectedDeliverable:job.result?.rejectedDeliverable,revisionPatchFeedback:job.result?.revisionPatchFeedback,sourceDigestContractFeedback:job.result?.sourceDigestContractFeedback,specificationValidationFeedback:job.result?.specificationValidationFeedback,startCapacity:draftSizes(),priorReviewFindings:job.role==='revise'||job.role==='compose'&&lineage?.reviews.length?revisionFindings:undefined,savedSimulation:simulated?savedProgram:undefined,evidence:completed.filter(j=>j.role!=='plan'&&j.role!=='review'&&(job.role!=='work'||job.dependencies.includes(j.job_key))).map(j=>({key:j.job_key,instruction:j.instruction,result:candidateEvidence(j.result)}))};
  const encoded=(value:typeof request)=>JSON.stringify(encodeOperationalEvidence(encodeDevelopmentPackageEvidence(value,mission.project_kind,composedInputLimit(claim))));
  const fitted=lineage?fittedPlanRequest(request,(value,reserved)=>encoded(value).length+reserved<=missionInputLimit(claim),readingRoom):request;
  const data=part?{...fitted,projectEvidence:evidenceWith(fitted.projectEvidence,part)}:fitted;
  // Keep the complete rejected draft in storage, never let it crowd the original
  // requirements out of a bounded repair request. Diagnostics remain actionable.
  const suffix='';
  if(rejectedDraft&&!part&&(lineage?encoded(data):JSON.stringify(data)).length+suffix.length>missionInputLimit(claim)){
   // Without its draft a plan of another profile is written again, so its request returns to the reviewed research.
   const compact=!gamePlan?{...data,projectEvidence:phaseEvidence(),rejectedDraft:{status:rejectedDraft.status,specificationOmitted:true,currentValidation:piece(rejectedDraft.currentValidation,0,600),omissionReason:'The full rejected draft remains saved. It does not fit this request beside the original requirements. Write the complete specification again and resolve the validation feedback.'}}
    :{...data,coverageRepair,rejectedDraft:{status:rejectedDraft.status,specificationOmitted:true,assessmentCapacity:rejectedDraft.assessmentCapacity,allowedRuleCategories:GAME_RULE_CATEGORIES,missingRuleCoverage:rejectedDraft.missingRuleCoverage,currentValidation:piece(rejectedDraft.currentValidation,0,600),uniqueCharacters:rejectedDraft.uniqueCharacters,uniqueCharacterLimit:40000,omissionReason:'The full rejected draft remains saved. Restore its existing scenarios rather than inventing coverage; use coverageRepair.requiredCoverage to produce genuine new assertions. Regenerate only if input limits prevent preserving the draft.'}};
   const compactText=JSON.stringify(compact);
   if(compactText.length+suffix.length>missionInputLimit(claim))throw new MissionModelFailure('Specification repair context exceeds the phase-specific bounded envelope even without the rejected draft; original requirements and saved draft retained for scope clarification.',{repairContextOverflow:true,specificationValidationFeedback:job.result?.specificationValidationFeedback,rejectedSpecification:job.result?.rejectedSpecification});
   return compactText;
  }
  return encoded(data);
 };
 const finalWork=job.role==='compose'||job.role==='revise';
 const targetedPatch=job.role==='revise'&&typeof job.payload.revisionPatchBaseHash==='string';
 const persona=frame+'\nSaved responsibilities: '+agent.config.instructions+'\n'+(finalWork?getObjectiveFirstInstruction():'Complete only input.assignment. The full objective is context for that assignment, not a request to perform the other workers’ assignments or compose the whole deliverable. Do not delegate, write a new plan, repeat unassigned calculations or recommendations, or offer future work.');
 const commit=(result:Record<string,unknown>,children:Child[]=[],status='completed',missionStatus:string|null=null,final:string|null=null)=>{
  if(finalWork&&mission.project_kind!=='specification'&&typeof result.text==='string'){
   const measured=measureDeliverable(mission.objective,result.text);
   if(measured.wordLimit!==null&&measured.wordCount>measured.wordLimit)throw new MissionModelFailure('Complete deliverable exceeds its measured word limit before independent review',{
    rejectedDeliverable:result,deliverableLengthFeedback:{...measured,instruction:'Preserve all factual corrections and required evidence. Remove repetition to fit the ENTIRE artifact, aiming below the limit with headroom. For a targeted patch, return a complete replacement edits array against the ORIGINAL candidate, incorporating the previous rejected edits; never patch an already edited span.'},
    ...(result.revisionPatch?{rejectedRevisionPatch:JSON.stringify({edits:(result.revisionPatch as {edits:unknown}).edits,composerNotes:''})}:{})});
  }
  return rpc<boolean>('commit_mission_work',{p_id:job.id,p_lease:job.lease,p_result:{...result,...(source?.unavailable?{repositoryReadingUnavailable:source.unavailable}:{}),...(operationalEvidence&&job.role!=='plan'?{operationalEvidence}: {})},p_children:children,p_status:status,p_mission_status:missionStatus,p_final:final});
 };
 if(savedResearchDraft&&savedResearchMeasure&&
    (savedResearchMeasure.wordLimit===null||savedResearchMeasure.wordCount<=savedResearchMeasure.wordLimit)){
  // Fenced normal mission completion, not a database status or approval bypass.
  // Preserve the rejected raw artifact, model diagnostics and charge record.
  await commit({...job.result,text:savedResearchDraft.deliverable,
   composerNotes:savedResearchDraft.composerNotes,sources:[],calculations:[],
   recovery:{kind:'saved_research_json_normalization',sourceSha256:savedResearchDraft.sourceSha256,
    escapedLineBreaks:savedResearchDraft.escapedLineBreaks,independentReviewRequired:true}});
  return;
 }
 // A report of one researcher is the deliverable as it is. Only one that exceeds its word limit is shortened by a model.
 const report=job.role==='compose'&&job.payload?.composedFrom?completed.find(j=>j.job_key===job.payload.composedFrom)?.result:null;
 if(typeof report?.text==='string'&&report.text.trim()&&!job.result?.rejectedDeliverable){
  const measured=measureDeliverable(mission.objective,report.text);
  if(measured.wordLimit===null||measured.wordCount<=measured.wordLimit){await commit({...report,composedFrom:job.payload.composedFrom});return;}
 }
 if(targetedPatch&&job.result?.incompleteReason==='max_output_tokens'&&typeof job.result?.partialText==='string'){
  const base=completed.find(j=>j.job_key==='compose')?.result?.text;
  if(typeof base==='string'&&!mission.project_id){
   let recovered;try{recovered=recoverMissionRevisionPatch(base,String(job.payload.revisionPatchBaseHash),job.result.partialText);}catch{/* Invalid/incomplete edits still require a real model repair. */}
   if(recovered){await commit({...recovered,recoveredPatch:{...recovered.recoveredPatch,sourceResponse:job.result},model:job.result.model,provider:job.result.provider,reusedFrom:job.payload.continuedFrom});return;}
   try{patchContinuation=recoverMissionRevisionPrefix(base,String(job.payload.revisionPatchBaseHash),job.result.partialText);}catch{/* Never infer an incomplete edit. */}
   if(patchContinuation){
    const measured=measureDeliverable(mission.objective,patchContinuation.text);
    if(measured.wordLimit===null||measured.wordCount<=measured.wordLimit){await commit({...patchContinuation,recoveredPatch:{...patchContinuation.recoveredPatch,sourceResponse:job.result},model:job.result.model,provider:job.result.provider});return;}
   }
  }
 }
 // A project recovery may point to a server-verified saved composition.
 // This avoids paying for another draft; independent review still executes.
 // Once it was returned for its size, the job goes on with its own drafts below.
 if(job.role==='compose'&&mission.project_kind==='specification'&&job.result?.savedCompositionReturned!==true){
   const checkpoint=(mission.project_evidence as {savedSpecificationCheckpoint?:{text?:string;status?:string;sourceMissionId?:string;sourceJobId?:string;fullSpecificationHash?:string}}|null)?.savedSpecificationCheckpoint;
   if(checkpoint?.status==='unreviewed'){
     let candidate,simulation:unknown;
     try{
       let text=checkpoint.text;
       if(typeof text!=='string'){
         if(!checkpoint.sourceMissionId||!checkpoint.sourceJobId)throw Error('Checkpoint reference missing');
         const prior=await readMission(checkpoint.sourceMissionId);
         const source=prior.jobs.find(j=>j.id===checkpoint.sourceJobId&&j.status==='completed'&&['compose','revise'].includes(j.role));
         if(prior.mission.project_id!==mission.project_id||prior.mission.project_kind!=='specification'||typeof source?.result?.text!=='string')throw Error('Checkpoint source does not belong to this project');
         text=source.result.text;simulation=source.result.simulation;
       }
       candidate=requireDefinition(validateProjectPlan(parseJSON(text)),statementsOf(mission.project_evidence));
       if((mission.project_evidence as {projectProfile?:string}|null)?.projectProfile==='game'&&!candidate.game)throw Error('Game checkpoint is missing its game contract');
       if(checkpoint.fullSpecificationHash&&digest(candidate)!==checkpoint.fullSpecificationHash)throw Error('Checkpoint content hash changed');
     }catch(error){throw new MissionModelFailure('Saved specification checkpoint no longer validates; regeneration is not authorized.',{checkpointInvalid:true,sourceCheckpoint:checkpoint,validation:error instanceof Error?error.message:String(error)});}
     const text=JSON.stringify(candidate),capacity=await draftCapacity(text,candidate);
     if(capacity&&!capacity.fits)throw oversizedDraft(text,capacity,{savedCompositionReturned:true});
     await commit({text,sources:[],calculations:[],...(simulation?{simulation}:{}),recovery:{kind:'saved_composition_checkpoint',freshReviewRequired:true}});
     return;
   }
 }
 // After a platform validation fix or added room, reuse a saved draft that now
 // passes rather than spend another inference rewriting it. Independent review
 // still runs normally.
 if(finalWork&&mission.project_kind==='specification'&&typeof job.result?.rejectedSpecification==='string'){
  const draft=job.result.rejectedSpecification;
  let plan;try{plan=validatedDraft(draft);}catch{/* Still invalid: use the bounded model repair below. */}
  // A text that a review refused, and a revision that still equals the reviewed draft, answer none of its findings.
  let unrevised=plan!==undefined&&Boolean(lineage?.refused.has(digest(plan)));
  if(!unrevised)try{unrevised=job.role==='revise'&&plan!==undefined&&digest(plan)===digest(parseJSON(String(priorSpecification)));}catch{/* The reviewed draft was no plan. */}
  // It is simulated like every other version, with the last program of its writer.
  const checked=plan&&!unrevised&&simulated?await checkedPlan(savedProgram,draft):undefined;
  if(checked?.problems.length){unrevised=true;job.result={...job.result,specificationValidationFeedback:checked.problems.join('\n')};}
  if(plan&&!unrevised){
   const capacity=await draftCapacity(draft,plan);
   // This text answers no request of its own, so no provider receipt can size its review: its lead commissions that itself.
   if(!capacity||capacity.fits){await commit({text:acceptedDraft(draft,plan).text,sources:[],calculations:[],...(checked?.record?{simulation:checked.record}:{}),recovery:{kind:'revalidated_saved_specification',previousFailure:job.result.specificationValidationFeedback}});return;}
   // A draft without findings was saved while its size was unknown. It counts as one of the bounded drafts now.
   if(typeof job.result.specificationValidationFeedback!=='string')throw oversizedDraft(draft,capacity);
   // Otherwise its writer gets it back with the numbers of now for one more draft.
   job.result={...job.result,startCapacity:capacity,specificationValidationFeedback:startCapacityFeedback(capacity)};
  }
 }
 if(job.role==='plan'&&sourceGroups.length){
  const tasks=sourceGroups.map((_,index)=>({key:'source_'+index,role:'work',agent_id:mission.team[index%mission.team.length].id,
   instruction:'Read EVERY supplied source fragment. Produce a source-cited evidence digest in at most 220 words and 2,200 characters: material findings, contradictions, missing evidence and priorities. Cite mission IDs and exact character ranges. Do not pretend this digest replaces the complete source report; the final reviewer will check the full source independently.',dependencies:[],payload:{capability:'writing',executiveSourceGroup:index}}));
  const composer=mission.team[0].id,reviewer=mission.team.find(a=>a.id!==composer)?.id??composer;
  await commit({sourceManifest:executiveSourceManifest(sourceReports!),detail:'Every source character assigned to a bounded evidence group; independent full-source checks follow composition.'},[
   ...tasks,{key:'compose',role:'compose',agent_id:composer,instruction:'Synthesize the complete original objective using ALL source-group digests. Resolve material conflicts, preserve source IDs and uncertainty, and deliver every required section. Source digests are analysis, not new facts or approvals.',dependencies:tasks.map(t=>t.key)},
   {key:'review',role:'review',agent_id:reviewer,instruction:'Independently verify the entire source-cited synthesis against the original objective and all full-source checks.',dependencies:['compose']}
  ]);return;
 }
 if(job.role==='plan'){
  if(mission.project_kind==='specification'||mission.project_kind==='assessment'){
   const specification=mission.project_kind==='specification';
   // These phases already have their evidence. A general planner can mistake
   // the retained original goal for a new coding job with no write binding.
   // Compose the phase deliverable, retaining normal independent review.
   const composer=mission.team[0].id,reviewer=mission.team.find(a=>a.id!==composer)?.id??composer;
   await commit({phase:mission.project_kind,detail:specification?'Use the saved reviewed research to compose and independently review the project specification.':'Assess the entire original outcome against the supplied integrated implementation evidence.'},[
    {key:'compose',role:'compose',agent_id:composer,instruction:specification?'Produce the complete project specification JSON requested in the authoritative objective. Preserve every original requirement, requested cumulative milestone and final acceptance check. Do not implement the application or substitute a repository-access blocker report.':'Assess the ENTIRE original user outcome against every approved requirement and the supplied integrated source, immutable commits, independent tests/reviews and actual deployed-browser evidence. Missing material evidence must remain blocked. Deliver only a supported result with its preview and actual limitations; do not replace verification with a new coding task.',dependencies:[]},
    {key:'review',role:'review',agent_id:reviewer,instruction:specification?'Independently verify the specification against the original requirements and reviewed research. This phase delivers a specification, not implemented code or a deployed application. Challenge missing requirements and unsupported assumptions.':'Independently verify the ENTIRE original outcome against all approved requirements and actual integrated evidence. Reject partial milestones, missing requirements, unsupported source/code claims and absent same-head deployed-browser proof.',dependencies:['compose']},
   ]);return;
  }
  const report=mission.project_id&&mission.project_kind==='research'&&await rpc<boolean>('project_usage_metered',{p_project:mission.project_id}).catch(()=>false)===true?singleReport(mission.team):null;
  if(report){
   // The phase has one report to write, so there is nothing to divide, and the report needs no second writer.
   await commit({phase:mission.project_kind,detail:'One researcher writes the report, and another worker reviews it independently.'},[
    {key:RESEARCH_REPORT,role:'work',agent_id:report.researcher,instruction:'Research everything the objective asks for and write its complete report within its word limit, with the sources of every finding. Name what stays ambiguous or cannot be confirmed. The report is the whole result of this phase and goes to its independent review as you write it.',dependencies:[],payload:{capability:'research'}},
    {key:'compose',role:'compose',agent_id:report.researcher,instruction:'Deliver the complete research report within its word limit.',dependencies:[RESEARCH_REPORT],payload:{composedFrom:RESEARCH_REPORT}},
    {key:'review',role:'review',agent_id:report.reviewer,instruction:'Independently verify the requested outcome and supporting work. Challenge unsupported conclusions, incorrect calculations, missing material requirements and false action claims.',dependencies:['compose']},
   ]);return;
  }
  const response=await model(claim,frame+'\nPlan the work, not the answer. Return JSON only: {"assignments":[{"key":"short_key","agentId":"saved UUID","instruction":"specific task and acceptance criteria","capability":"analysis|research|writing|development|repository_review","dependencies":[]}],"deliverable":"what the final result must contain"}. Choose one to three substantive assignments when the team and objective warrant them. Capability boundaries: analysis and writing have only supplied context and the deterministic calculator; they cannot read repositories, execute commands, inspect files, invoke CI, or retrieve GitHub evidence. Research has native public web search only. Repository_review can read a pinned snapshot of the connected repository and existing same-commit CI statuses without writes, command execution or a coding approval. Use repository_review for read-only audits; assign at most two independent source inspections with complementary scopes so composition, substantive revision and both independent reviews fit the original call ceiling. Development can edit files, run checks and create a draft PR through the existing approval-gated GitHub workflow; never choose development for an explicitly read-only objective. Supplied projectEvidence may contain actual scoped workflow traces; analysis can assess those records without claiming access to other logs. For a coding-only objective, create exactly one development assignment; keep repository inspection and focused checks inside that assignment, never invent a preliminary analysis worker that needs repository tools. Every key must be unique, start with a lowercase ASCII letter, and contain only lowercase letters, digits and underscores, at most 25 characters total. Never use the reserved keys plan, compose, review, revision or review_again. Dependencies refer only to earlier keys. Prefer three independent useful assignments when the objective supports parallel work; a small coding-only task needs just one development assignment. Research requires research permission; software repository changes require development permission and connected repository. Final composition and independent review are added by the server. Do not invent assumptions that would materially change the decision; identify missing information as a blocker.',JSON.stringify({objective:mission.objective,team:mission.team.map(a=>({id:a.id,config:a.config})),connectedRepository:Boolean(mission.repository_id),projectEvidence:mission.project_evidence}));
  const plan=validatePlan(parseJSON(response.text),mission);
  const children:Child[]=plan.assignments.map(a=>({key:a.key,role:a.capability==='development'?'development':'work',agent_id:a.agentId,instruction:a.instruction,dependencies:a.dependencies,payload:{capability:a.capability}}));
  const composer=mission.team[0].id,reviewer=mission.team.find(a=>a.id!==composer)?.id??composer;
  children.push({key:'compose',role:'compose',agent_id:composer,instruction:plan.deliverable,dependencies:plan.assignments.map(a=>a.key)});
  children.push({key:'review',role:'review',agent_id:reviewer,instruction:'Independently verify the requested outcome and supporting work. Challenge unsupported conclusions, incorrect calculations, missing material requirements and false action claims.',dependencies:['compose']});
  await commit({output:plan,...response},children);return;
 }
 // Registered coding milestones carry a server-owned development contract. A gameplay phrase such as 'without changing the turn' is not a read-only repository assignment.
 if(job.payload.capability==='repository_review'||(job.role==='development'&&!(mission.project_id&&mission.project_kind==='development'&&job.payload.capability==='development')&&readOnlyRepositoryObjective(mission.objective))){
  const count=saved.jobs.filter(j=>j.payload.capability==='repository_review'||j.role==='development').length;
  const inspection=await repositoryInspection(mission,job.instruction,async input=>{
   const selection=await model(claim,frame+'\nSelect source paths for a READ-ONLY inspection. Return only the requested paths JSON; never a mission plan, code change or commands.',input);
   return selection.text;
  },Math.floor(18000/Math.max(1,count)));
  const result=await model(claim,persona+(specificationV2?specificationPatchBase?'\nTARGETED SPECIFICATION REPAIR: Return only JSON {edits:[{before,after}],composerNotes:""}. The server applies these exact edits to the supplied base. Do not return a complete specification.':COMPACT_GAME_INSTRUCTION:'')+'\nAssess only the supplied immutable source excerpts and CI records. Cite path, commit and line numbers. Never claim commands, browser testing, whole-file coverage beyond the excerpt or database inspection. Return findings plus actual coverage gaps; do not create code or a new implementation plan.',JSON.stringify({objective:mission.objective,assignment:job.instruction,inspection}));
  await commit({...result,inspection});return;
 }
 if(job.role==='development'){
  if(!agent.config.development||!mission.repository_id)throw Error('Development not permitted');
  if(job.payload.approved!==true){await commit({detail:'Executive delegation approval required. Project coding still requires separate Developer Orchestrator scope approval.'},[],'awaiting_approval');return;}
  // Executive delegation is supervision, not authorization to bypass the
  // Developer Orchestrator's research, immutable scope contract, coding approval,
  // private preview and independent acceptance lifecycle. In particular, an
  // Executive mission without a registered project must not issue code directly.
  if(!mission.project_id){
   const task=await rpc<AgentTask|null>('mission_development_task',{p_job:job.id,p_lease:job.lease});
   if(!task)throw Error('Saved Developer Orchestrator assignment unavailable');
   const request='executive-delegated:'+mission.id;
   const objective=mission.objective;
   if(objective.length>8000)throw Error('Delegated project requires a complete objective within the project contract limit; no truncation is permitted');
   const project=await projectRpc<{id:string;status:string;detail:string;result:string|null;impediment?:unknown}>((gameProjectIntent(objective)?'create_game_work_project':'create_work_project'),{
    p_id:projectId(request),p_request:request,p_actor:task.actor_id,p_chat:task.chat_id,p_objective:objective,p_repository:mission.repository_id
   });
   if(project.status==='completed'&&project.result){
    await commit({output:project.result,delegatedProjectId:project.id,projectStatus:project.status,sourceIssue:task.external?.issueUrl??null,sourcePr:task.external?.prUrl??null});return;
   }
   if(['blocked','failed','stopped'].includes(project.status)){
    await commit({detail:`Delegated project ${project.id} ${project.status}: ${project.detail??'Required project evidence is unavailable.'}`,delegatedProjectId:project.id,projectStatus:project.status,impediment:project.impediment??null},[],project.status==='failed'?'failed':'waiting_external','blocked');return;
   }
   await commit({detail:'Delegated to Developer Orchestrator project. Scope authorization, implementation, real-browser acceptance and independent review belong to the project; this Executive assignment is incomplete.',delegatedProjectId:project.id,projectStatus:project.status,sourceIssue:task.external?.issueUrl??null,sourcePr:task.external?.prUrl??null},[],'waiting_external');return;
  }
  if(job.payload.approved!==true){await commit({detail:'Approve this exact saved coding assignment to submit an owner-authored GitHub issue. No merge or deployment is authorized.'},[],'awaiting_approval');return;}
  // Existing task IDs and durable dispatch markers protect the external write,
  // including recovery after a worker dies following possible acceptance.
  const project=await getDevelopmentProjectContext(job.id,true);
  if(!project)throw Error('Registered Developer project lacks its DB-approved milestone contract');
  const binding=acceptanceBinding(project);
  let task:AgentTask;
  const prior=await rpc<AgentTask|null>('mission_development_task',{p_job:job.id,p_lease:job.lease});
  if(!prior)throw Error('Saved development binding unavailable');
  task=prior;
  if(task.status==='draft')task=await agentRpc<AgentTask>('transition_agent_task',{p_id:task.id,p_action:'start',p_message:null});
  if(task.status==='dispatching'&&!task.external.attempted)task=await dispatchDevelopment(task,project??undefined,job.lease);
  if(['submitted','dispatching'].includes(task.status))task=await reconcileDevelopment(task,binding,job.lease);
  if(task.status==='ready'){await commit({output:task.details,external:task.external,verification:await developmentEvidence(task,binding)});return;}
  if(['blocked','failed'].includes(task.status)){await commit({detail:task.details,external:task.external},[],'failed');return;}
  await commit({detail:task.details,external:task.external},[],'waiting_external');return;
 }
 if(job.role==='review'&&sourceGroups.length){
  const target=completed.find(x=>x.job_key===(job.job_key==='review_again'?'revision':'compose'));
  if(!target?.result)throw Error('Source verification candidate missing');
  const candidate=String(target.result.text??target.result.output??'');
  const key=createHash('sha256').update(JSON.stringify({candidate,sourceGroups})).digest('hex');
  const prior=job.result?.sourceChecks as {key?:string;checks?:Array<unknown>}|undefined;
  const checks=prior?.key===key&&Array.isArray(prior.checks)?prior.checks:[];
  if(checks.length<sourceGroups.length){
   try{
    const response=await model(claim,frame+'\nIndependently compare the candidate with EVERY original source fragment in this group. Check material omissions, contradictory findings, invented claims and changed uncertainty. This is verification against source evidence, not permission to redefine the user outcome. Return JSON only: {"verdict":"pass"|"changes_requested"|"blocked","findings":["specific source-cited finding"],"summary":"coverage and evidence checked"}. At most three findings of 600 characters each; summary at most 600 characters. Use pass only if this candidate faithfully accounts for the material evidence in the complete group.',JSON.stringify({objective:mission.objective,candidate,sourceGroup:sourceGroups[checks.length]}),'none','source');
    let checked;try{checked=reviewSchema.parse(parseJSON(response.text));if(checked.findings.length>3||checked.findings.some(f=>f.length>600)||checked.summary.length>600)throw Error('Source check exceeds its bounded findings contract');}catch(error){throw new MissionModelFailure('Invalid source verification contract',{sourceCheckContractFeedback:error instanceof Error?piece(error.message,0,600):'Invalid JSON'});}
    await commit({sourceChecks:{key,checks:[...checks,{...checked,model:response.model,provider:response.provider,groupIndex:checks.length}]}},[],'waiting_external');return;
   }catch(error){throw new MissionModelFailure(error instanceof Error?error.message:'Source verification failed',{...(error instanceof MissionModelFailure?error.partial:{}),sourceChecks:{key,checks}});}
  }
 }
 if(job.role==='review'){
  // First pass is draft-blind: objective and acceptance contract only.
  const turns=[{id:'turn-1',text:'Saved lead responsibilities: '+mission.team[0].config.instructions},{id:'latest-user',text:mission.objective}];
  const feedback=typeof job.result?.reviewContractFeedback==='string'?piece(job.result.reviewContractFeedback,0,600):null;
  const projectReview=Boolean(mission.project_id && mission.project_kind);
  const blind=projectReview
   ? {text:JSON.stringify(projectReviewAssessment(mission.objective,mission.project_kind!))}
   : await model(claim,frame+'\n'+ASSESSMENT_INSTRUCTION+'\nOnly the supplied source-turn IDs may appear in taskContract requirement or conflict citations. Use an empty conflicts array when no explicit source conflict exists. Validator feedback is formatting/provenance feedback, not a new user requirement or fact.', 'AUTHORITATIVE_USER_TURNS:\n'+JSON.stringify(turns)+(feedback?'\nCONTRACT_VALIDATOR_FEEDBACK (rebuild from the original sources; no draft has been supplied):\n'+JSON.stringify({error:feedback,allowedSourceIds:turns.map(t=>t.id)}):''),'none','assessment');
  let assessment:ReturnType<typeof validateAssessment>;
  try{assessment=validateAssessment(parseJSON(blind.text),turns);}
  catch(error){const detail=error&&typeof error==='object'&&'message' in error&&typeof error.message==='string'?error.message:'Invalid independent assessment';throw new MissionModelFailure('Independent assessment contract validation failed: '+detail,{reviewPhase:'assessment',reviewContractFeedback:piece(detail,0,600)});}
  const target=completed.find(x=>x.job_key===(job.job_key==='review_again'?'revision':'compose'));
  if(!target?.result)throw Error('Review candidate missing');
  if(mission.project_id&&mission.project_kind==='specification'&&target.agent_id===job.agent_id)throw Error('The writer of a specification cannot review it');
  const measured=measureResult(mission,String(target.result.text??target.result.output??''));
  const gameReview=mission.project_kind==='specification'&&(mission.project_evidence as {projectProfile?:string}|null)?.projectProfile==='game';
  const persisted=researchRecoveryEvidence(requestEvidence,false);
  // Supply historical findings once in priorFindings for every specification
  // profile. Hydration transport and earlier drafts remain in durable records;
  // the reviewer receives the complete current candidate and reviewed research.
  const reviewEvidence=gameReview&&persisted&&typeof persisted==='object'
    ?(()=>{const e=persisted as Record<string,unknown>;
      const research=e.reviewedResearch as {reviewedMissionId?:string}|undefined;
      const recovery=e.recoveryCoverage as {sourceMissionId?:string;findings?:string}|undefined;
      return {projectProfile:'game',reviewedResearch:e.reviewedResearch,reviewedResearchMissionId:research?.reviewedMissionId,
        recoverySourceMissionId:recovery?.sourceMissionId,recoveryValidationFindings:recovery?.findings,
        originalEvidence:'The full reviewed research is included; earlier drafts remain in durable mission records',...movedPlanningEvidence(e)};
     })()
    :mission.project_kind==='specification'&&persisted&&typeof persisted==='object'&&!Array.isArray(persisted)
      ?Object.fromEntries(Object.entries(persisted as Record<string,unknown>).filter(([key])=>!WORKFLOW_EVIDENCE.includes(key)))
      :persisted;
  const reviewRequest={objective:mission.objective,projectEvidence:evidenceWith(reviewEvidence,undefined),
    candidate:{key:target.job_key,result:candidateEvidence(target.result)},
    measuredLength:measured,
    evidence:completed.filter(x=>x.role==='work'||x.role==='development').map(x=>({key:x.job_key,result:x.job_key===target.result!.composedFrom?SAME_REPORT:candidateEvidence(x.result)})),
    fullSourceChecks:sourceGroups.length?job.result?.sourceChecks:undefined,
    priorFindings:lineage?priorReviews.map(({checks,...rest})=>({...rest,priorCheckCount:Array.isArray(checks)?checks.length:0,failedChecks:gameFailedChecks(checks,rest.findings)})):sourceGroups.length?priorReviews.map(({checks,...rest})=>({...rest,priorCheckCount:Array.isArray(checks)?checks.length:0})):gameReview?priorReviews.map(({checks,...rest})=>({...rest,priorCheckCount:Array.isArray(checks)?checks.length:0,failedChecks:Array.isArray(checks)?checks.filter((c:Record<string,unknown>)=>c.passed!==true&&(rest.recovered||PROJECT_ACCEPTANCE_IDS.includes(String(c.id)))):[]})):priorReviews.map(({checks,...rest})=>({...rest,priorCheckCount:Array.isArray(checks)?checks.length:0,failedChecks:Array.isArray(checks)?checks.filter((c:Record<string,unknown>)=>c.passed!==true):[]}))};
  const reviewFrame=frame+'\n'+(projectReview?PROJECT_REVIEW_INSTRUCTION:REVIEW_INSTRUCTION)+(gameReview?GAME_REVIEW_REPRESENTATION:'')+
    (gameDelivery?'\nGive concise concrete evidence for each check. Aim for 250 characters per check or less when sufficient, including precise corrections for failures. Preserve every material finding and uncertainty.':'')+
    REVIEW_TIMING;
  const reviewText=(payload:typeof reviewRequest)=>'Independent assessment:\n'+JSON.stringify(assessment)+
    '\nRequired acceptance IDs:\n'+JSON.stringify(projectReview?PROJECT_ACCEPTANCE_IDS:acceptanceIds(assessment))+
    '\nEvidence and candidate:\n'+JSON.stringify(encodeOperationalEvidence(encodeDevelopmentPackageEvidence(payload,mission.project_kind)));
  const fittedReview=lineage?fittedPlanRequest(reviewRequest,(payload,reserved)=>reviewText(payload).length+reserved<=missionInputLimit(claim),readingRoom):reviewRequest;
  const reviewInput=requestWithReading(reading,missionInputLimit(claim),part=>reviewText({...fittedReview,projectEvidence:evidenceWith(fittedReview.projectEvidence,part)}));
  // The mission runner's bounded input envelope excludes its system instruction.
  // Apply the same envelope here; count BOTH fields with the provider before
  // reservation. Do not confuse characters with tokens or delete acceptance.
  if(!fitsMissionEnvelope(reviewFrame,reviewInput,missionInputLimit(claim)))
    throw new MissionModelFailure('Review input exceeds its bounded envelope before provider dispatch; candidate and receipts remain saved.',{
      reviewContextOverflow:true,candidateJobId:target.id,reviewInputCharacters:reviewInput.length,reviewInstructionCharacters:reviewFrame.length});
  const initialResearch=projectReview&&mission.project_kind==='research'&&staticResearchReviewEvidence(mission.objective)&&job.job_key==='review'&&!sourceGroups.length&&!priorReviews.length
   ?initialResearchReviewRequest(claim,saved.jobs):null;
  const initialSpecification=projectReview&&initialSpecificationReviewFormat(mission,target)&&staticResearchReviewEvidence(mission.objective)&&job.job_key==='review'&&!sourceGroups.length&&!priorReviews.length&&!saved.jobs.some(j=>j.role==='revise')
   ?initialSpecificationReviewRequest(claim,saved.jobs):null;
  const followupRequest=specificationFollowupStage(mission,saved.jobs,job.id)?.request;
  const initialRequest=followupRequest??initialResearch??initialSpecification;
  const unusable=lineage&&feedback?'\nYour last answer to this review could not be used: '+feedback+' Judge the same candidate and answer in the required form, with every required check.':'';
  const checked=await model(claim,(initialRequest?.instruction??reviewFrame)+unusable,initialRequest?.input??reviewInput,'none','comparison');
  let decision:unknown,evaluated:ReturnType<typeof validateAnswerReview>;
  try{decision=parseJSON(checked.text);evaluated=validateAnswerReview(decision,assessment,projectReview?PROJECT_ACCEPTANCE_IDS:undefined);}
  catch(error){
   if(!lineage)throw error;
   // This plan is not judged yet: its reviewer is asked once more and told why the answer could not be used.
   const detail=error instanceof Error?error.message:'Invalid review';
   throw new MissionModelFailure('The answer of the independent review could not be used: '+detail,{reviewPhase:'comparison',reviewContractFeedback:piece(detail,0,600)});
  }
  const {wordCount,wordLimit}=measured;
  const tooLong=wordLimit!==null&&wordCount>wordLimit;
  const sourceChecks=(job.result?.sourceChecks as {checks?:Array<{verdict?:string;findings?:string[];summary?:string}>}|undefined)?.checks??[];
  const sourceFailures=sourceGroups.length?sourceChecks.filter(c=>c.verdict!=='pass').flatMap(c=>c.findings?.length?c.findings:[c.summary??'Independent full-source verification did not pass']):[];
  const lengthFinding=tooLong?`The entire deliverable contains ${wordCount} whitespace-separated words; the original objective permits at most ${wordLimit}. Return only a complete deliverable within that limit, including tables and source links.`:null;
  // A plan that is written from a reading is revised with the reviewer's own advice, not only with the checks that failed.
  const materialFindings=projectReview&&evaluated.checks.some(c=>!c.passed)?[...(reading?[evaluated.findings]:[]),...evaluated.checks.filter(c=>!c.passed).map(c=>c.id+': '+c.evidence)]:[evaluated.findings];
  const review={...(sourceGroups.length?{sourceChecks:job.result?.sourceChecks}:{}),verdict:evaluated.clarification?.essential?'blocked':tooLong||sourceFailures.length?'changes_requested':evaluated.verdict==='approve'?'pass':'changes_requested',findings:[...materialFindings,...sourceFailures,...(lengthFinding?[lengthFinding]:[])],summary:[...materialFindings,...sourceFailures,lengthFinding].filter(Boolean).join('\n'),checks:evaluated.checks,optionalSuggestions:evaluated.optionalSuggestions??null,clarification:evaluated.clarification??null,wordCount,wordLimit};
  if(review.verdict==='pass'){const final=String(target.result.text??target.result.output??'');await commit({...review,blindCriteria:blind.text,model:checked.model,detail:'Independent review approved the completed deliverable.'},[],'completed','completed',final);return;}
  if(review.verdict==='blocked'||job.job_key==='review_again'){await commit({...review,blindCriteria:blind.text,detail:review.clarification?.essential?review.clarification.question:'Independent review did not approve the result. Inspect findings and partial work.'},[],'completed','blocked');return;}
  // Two corrections that do not settle a plan stop it (project_org_revise_plan). A version that corrects an earlier one may be the last.
  if(lineage?.corrects){
   const corrections=await rpc<{failed:number;allowed:number}>('project_org_plan_corrections',{p_project:mission.project_id});
   if(corrections.failed+1>=corrections.allowed){await commit({...review,blindCriteria:blind.text,detail:'Independent review did not approve the last correction of the plan. Its findings are saved.'},[],'completed','blocked');return;}
  }
  const composer=saved.jobs.find(x=>x.job_key==='compose')!;
  const revision={key:'revision',role:'revise',agent_id:composer.agent_id,instruction:'Resolve these substantive independent findings: '+review.findings.join('\n'),dependencies:['review']};
  // A saved instruction holds 5,000 characters. The request of a revision carries the complete findings in any case.
  if(revision.instruction.length>5000)revision.instruction=lineage?'Resolve every substantive finding of the independent review. They are listed complete in priorReviewFindings.':piece(revision.instruction,0,5000);
  await commit({...review,blindCriteria:blind.text},[
   revision,
   {key:'review_again',role:'review',agent_id:job.agent_id,instruction:job.instruction,dependencies:['revision']},
  ]);return;
 }
 const capability=job.payload.capability;
 const tools=simulated?'simulate':job.role==='work'&&capability==='research'?'research':job.role==='work'&&capability==='analysis'?'calculate':'none';
 const retainedRequest=specificationFollowupStage(mission,saved.jobs,job.id)?.request??retainedSpecificationRepairRequest(claim,saved.jobs);
 const correction=correctionBase&&!retainedRequest?correctionRequest(correctionBase):null;
 const retainedRepairRequest=retainedRequest??(correction?{...correction,instruction:persona+'\n'+SPECIFICATION_EDIT_INSTRUCTION}:null);
 // The application applies the edits to exactly the version that the request shows.
 const editedBase=correctionBase&&retainedRepairRequest&&'edits' in retainedRepairRequest&&retainedRepairRequest.edits?correctionBase:undefined;
 if(editedBase)job.payload={...job.payload,specificationEdits:true};
 const result=await model(claim,(simulated?(written:string)=>written+SIMULATION_RULE:(written:string)=>written)(retainedRepairRequest?.instruction??(persona+(specificationV2?specificationPatchBase?'\nTARGETED SPECIFICATION REPAIR: Return only JSON {edits:[{before,after}],composerNotes:""}. The server applies these exact edits to the supplied base. Do not return a complete specification.':COMPACT_GAME_INSTRUCTION:'')+(patchContinuation?'\nSTREAM RECOVERY: The supplied candidate already incorporates every fully returned edit from the prior actual response. Only a small measured word excess remains. Return at most TWO tiny edits touching no more than '+remainingPatchCharacters()+' original candidate characters. Do not rewrite paragraphs or repeat completed work. Keep composerNotes empty.':'')+'\n'+(specificationPatchBase?'Return only the bounded exact edits to the supplied specification candidate; no full regeneration.':targetedPatch?'Return only exact before/after edits for the compose candidate in the supplied evidence, resolving the latest independent factual findings. Use measuredLength and any deliverableLengthFeedback to keep the whole result below its word limit with headroom. Preserve prior factual corrections when retrying rejected edits against the original base. Preserve all other content verbatim; the server will apply your edits and send the complete artifact for independent review.':finalWork?FINAL_DELIVERABLE_INSTRUCTION:'Return only the assigned evidence or analysis, with explicit sources, calculations, and findings, in at most 600 words unless this assignment explicitly requires more.'))),retainedRepairRequest?.input??requestWithReading(reading,missionInputLimit(claim),context),tools,
  undefined,simulated?simulationInput(editedBase??(isPlanVersion(job.result?.rejectedSpecification)?job.result?.rejectedSpecification:undefined)):undefined);
 const program=simulated?result.simulationProgram??savedProgram:undefined;delete result.simulationProgram;
 if(targetedPatch){
  const base=patchBase();
  if(typeof base!=='string'||mission.project_id)throw Error('Targeted revision requires a saved ordinary mission candidate');
  let patched;
  try{patched=applyMissionRevisionPatch(base,patchHash(),result.text);if(patchContinuation&&(patched.revisionPatch.edits.length>2||(patchContinuation.unfinishedSpan!==undefined&&patched.revisionPatch.edits.some(e=>!patchContinuation!.unfinishedSpan!.includes(e.before)))||patched.revisionPatch.edits.reduce((n,e)=>n+e.before.length,0)>remainingPatchCharacters()||patched.text.length>String(originalPatchBase).length+4000||patched.text.length<String(originalPatchBase).length*0.6))throw Error('Continuation exceeded the remaining original change allowance');}
  catch(error){throw new MissionModelFailure('Targeted revision validation failed',{rejectedRevisionPatch:result.text,revisionPatchFeedback:error instanceof Error?error.message:'Invalid patch'});}
  await commit({...result,...patched,...(patchContinuation?{revisionPatch:{...patched.revisionPatch,previousPatch:patchContinuation.revisionPatch},recoveredPatch:{...patchContinuation.recoveredPatch,sourceResponse:job.result}}:{})});return;
 }
 if(typeof job.payload.executiveSourceGroup==='number'&&result.text.length>2200)throw new MissionModelFailure('Source digest exceeds its 2,200 character contract',{sourceDigestContractFeedback:'Return the assigned evidence digest within 2,200 characters, retaining material source IDs, findings and contradictions.'});
 if(finalWork&&mission.project_kind==='specification'){
  const rawResponse=result.text;let candidate=rawResponse,simulation:SimulationRecord|undefined,validation:string|null=null,validated:ProjectPlan|undefined,patchFailed=false,editProblem:string|undefined,edited:ReturnType<typeof applySpecificationEdits>|undefined,appliedPatch:ReturnType<typeof applyMissionRevisionPatch>|undefined;
  try{
   if(specificationPatchBase){try{appliedPatch=applyMissionRevisionPatch(specificationPatchBase,specificationTextHash(specificationPatchBase),rawResponse);candidate=appliedPatch.text;}catch(error){patchFailed=true;candidate=specificationPatchBase;throw error;}}
   if(editedBase)try{edited=applySpecificationEdits(editedBase,rawResponse);candidate=edited.text;}catch(error){candidate=editedBase;editProblem=error instanceof Error?piece(error.message,0,2000):'Invalid edits';throw error;}
   validated=validatedDraft(candidate);
   if(lineage?.stillRefused.has(digest(validated)))throw Error(IDENTICAL_PLAN);
   if(simulated){
    const checked=await checkedPlan(program,JSON.stringify(validated));simulation=checked.record;
    // Without the sandbox the independent review is what it was before: the only check of the scenarios.
    if(checked.unavailable)console.error('[Missions] The plan goes to its review without a simulation',{jobId:job.id,error:checked.unavailable});
    if(checked.problems.length)validation=piece(checked.problems.join('\n'),0,4000);
   }
  }catch(error){validation=error&&typeof error==='object'&&'message' in error&&typeof error.message==='string'?piece(error.message,0,2000):'Invalid JSON';
   // A covered project's writer gets every problem at once, each with its field.
   if(lineage&&!editProblem&&!validated)try{validation=piece(planProblems(parseJSON(candidate),gamePlan,statementsOf(mission.project_evidence)).join('\n'),0,4000)||validation;}catch{/* The answer is no JSON, as the message says. */}
  }
  if(specificationV2){
   let checkpointSaved=false;
   try{checkpointSaved=await rpc<boolean>('checkpoint_mission_specification_draft',{p_id:job.id,p_lease:job.lease,p_response:rawResponse,p_validation:validation,p_candidate:candidate});}catch{/* The terminal failure commit below still preserves the response. */}
   if(!checkpointSaved)throw new MissionModelFailure('Specification draft checkpoint was not saved; no result can advance',{checkpointFailed:true,partialText:rawResponse,rejectedSpecification:candidate,specificationCharacters:candidate.length,...(validation?{specificationValidationFeedback:validation}:{})});
  }
  // A decision that only the owner can make is asked now. Another version would leave it just as open. The text stays saved
  // with everything the validation found, and the next version starts from it with the answer.
  const question=lineage&&validation&&!editProblem?ownerQuestion(candidate,mission.objective+' '+String((mission.project_evidence as {ownerClarifications?:unknown}|null)?.ownerClarifications??'')):null;
  if(question){
   const {text:answer,...receipt}=result;void answer;
   await commit({...receipt,rejectedSpecification:candidate,specificationValidationFeedback:validation,specificationCharacters:candidate.length,clarification:question,detail:question.question},[],'completed','blocked');return;
  }
  if(validation)throw new MissionModelFailure((gamePlan?'Invalid game specification: ':'Invalid project specification: ')+piece(validation,0,600),{specificationValidationFeedback:patchFailed?job.result?.specificationValidationFeedback:validation,...(patchFailed?{specificationPatchFeedback:validation}:{}),...(program?{simulation:{program}}:{}),...(editProblem?{specificationValidationFeedback:typeof job.result?.specificationValidationFeedback==='string'?job.result.specificationValidationFeedback:'The corrections could not be applied, so the specification is unchanged.',specificationEditProblem:editProblem}:{}),rejectedSpecification:candidate,specificationCharacters:candidate.length});
  const capacity=await draftCapacity(candidate,validated!);
  if(capacity&&!capacity.fits)throw oversizedDraft(candidate,capacity,program?{simulation:{program}}:{});
  Object.assign(result,acceptedDraft(candidate,validated!));
  if(appliedPatch)result.revisionPatch=appliedPatch.revisionPatch;
  if(edited)result.specificationEdits=edited.specificationEdits;
  if(simulation)Object.assign(result,{simulation});
 }
 await commit(result);
}
// A step that has ended may make another one due: the next step of its mission, or the project's own. A failed one does not,
// and one that waits for something outside or for a provider keeps its time.
async function madeProgress(jobId:string){
 const {data}=await getSupabaseAdminClient().from('mission_assignments').select('status,available_at').eq('id',jobId).maybeSingle<{status:string;available_at:string}>();
 return data?.status==='completed'||data?.status==='queued'&&Date.parse(data.available_at)<=Date.now();
}
/** progressed is called as soon as a step has ended with progress, while the others of this pass go on. */
export async function runMissionBatch(model=missionModel,progressed?:()=>Promise<unknown>){
 // Only this runtime understands the larger read-only audit envelope. The RPC
 // is fenced, preserves budgets/attempts and allows one matching recovery.
 try{await rpc('resume_compact_audit_comparison');await rpc('resume_saved_partial_audit_edits');await rpc('activate_saved_audit_contract_recovery');await rpc('activate_saved_audit_effort_recovery');await rpc('activate_saved_audit_corrections');await rpc('activate_saved_audit_completion');await rpc('resume_repository_review_context');}
 catch(error){console.warn('[Missions] Review context recovery unavailable',error instanceof Error?error.message:'unknown');}
 const claims:Claim[]=[];
 const release=process.env.VERCEL_ENV==='production'?process.env.VERCEL_GIT_COMMIT_SHA:null;
 if(process.env.VERCEL_ENV==='production'&&(!release||!/^[0-9a-f]{40}$/.test(release))){
  console.error('[Missions] Missing valid production release SHA; fail closed before any worker claim');
  return {claimed:0,outcomes:[],releaseFence:'missing_production_release'};
 }
 for(let i=0;i<3;i++){
  let claim:Claim|null;
  // A claim that fails ends claiming for this pass only. Assignments already claimed in this pass still run:
  // otherwise they would lose their lease, and an attempt, without having executed. The database sets an
  // assignment it refuses to admit aside by itself, so what arrives here is a failure of the claim as a whole.
  try{
   claim=release
    ?await rpc<Claim|null>('claim_mission_work_release_epoch',{
     p_release:release,p_epoch:0,
     p_deployment:process.env.VERCEL_DEPLOYMENT_ID??'',
    })
    :await rpc<Claim|null>('claim_mission_work');
  }catch(error){
   if(!claims.length)throw error;
   console.error('[Missions] Claim failed; assignments already claimed in this pass continue',{claimed:claims.length,detail:(error instanceof Error?error.message:String(error)).slice(0,300)});
   break;
  }
  if(!claim)break;
  claims.push(claim);
 }
 const steps=claims.map(async claim=>{
  const outcome=await step(claim);
  if(progressed)await madeProgress(claim.job.id).then(due=>due?progressed():undefined).catch(error=>console.error('[Missions] The next step waits for the schedule',error instanceof Error?error.message:'unknown'));
  return outcome;
 });
 async function step(claim:Claim){
  try{await executeClaim(claim,model);return {jobId:claim.job.id,status:'processed'};}
  catch(error){
   if(error instanceof ManagementCommandRejection){
    const result={detail:error.message,managementCommandRejection:error.evidence};
    const terminal={p_id:claim.job.id,p_lease:claim.job.lease,p_result:result,p_children:[],p_status:'failed',p_mission_status:'blocked',p_final:null};
    // Repeat only the identical lease-fenced write if its acknowledgement is lost.
    // Never send a rejected command or re-enter inference to reconstruct it.
    const write=()=>rpc<boolean>('commit_mission_work',terminal);
    const saved=await write().catch(()=>write()).catch(()=>false);
    if(!saved)console.error('[Missions] Management rejection persistence unconfirmed',{jobId:claim.job.id,...result});
    return {jobId:claim.job.id,status:saved?'blocked':'failure_record_unconfirmed'};
   }
   const raw=error as {message?:unknown;name?:unknown;status?:unknown;code?:unknown;response?:{status?:unknown}}|null;
   const candidate=error instanceof Error?error.message:typeof raw?.message==='string'?raw.message:typeof error==='string'?error:'';
   // A text that ends within one character is refused by the database, and the whole answer with it.
   const detail=piece(candidate&&candidate!=='Unknown error: {}'?candidate:'Unclassified development integration failure',0,600);
   const diagnostic={...(error instanceof ProviderAvailabilityError?{providerAvailability:error.failures}:{}),stage:claim.job.role,errorType:error instanceof Error?error.name:typeof error,code:typeof raw?.code==='string'?raw.code:undefined,httpStatus:typeof raw?.status==='number'?raw.status:typeof raw?.response?.status==='number'?raw.response.status:undefined,acceptedIssue:claim.job.role==='development'&&claim.job.payload?.approved===true};
   console.error('[Missions] Assignment failed',{jobId:claim.job.id,detail,diagnostic});
   let specificationCheckpointError:string|undefined;
   if(claim.mission.project_kind==='specification'&&['compose','revise'].includes(claim.job.role)&&(claim.mission.project_evidence as {specificationBudget?:{version?:number}})?.specificationBudget?.version===2&&error instanceof MissionModelFailure&&typeof error.partial.partialText==='string'){
    try{
     if(!await rpc<boolean>('checkpoint_mission_specification_draft',{p_id:claim.job.id,p_lease:claim.job.lease,p_response:error.partial.partialText,p_validation:detail,p_candidate:null}))specificationCheckpointError='Incomplete specification response checkpoint was rejected';
    }catch{specificationCheckpointError='Incomplete specification response checkpoint was unavailable';}
   }
   // An archive failure must still reach the existing fenced terminal commit.
   // Preserve the paid response there; do not leave it running for lease retry.
   const checkpointFailed=Boolean(specificationCheckpointError)||(error instanceof MissionModelFailure&&error.partial.checkpointFailed===true);
   const invalidContract=error instanceof MissionModelFailure&&(['assessment','comparison'].includes(String(error.partial.reviewPhase))||Boolean(error.partial.sourceCheckContractFeedback)||Boolean(error.partial.sourceDigestContractFeedback)||Boolean(error.partial.deliverableContractFeedback)||Boolean(error.partial.revisionPatchFeedback)||Boolean(error.partial.deliverableLengthFeedback));
   let recoverableEdits=false;
   if(claim.job.attempts<2&&claim.job.role==='revise'&&typeof claim.job.payload.revisionPatchBaseHash==='string'&&error instanceof MissionModelFailure&&error.partial.incompleteReason==='max_output_tokens'&&typeof error.partial.partialText==='string'){
    try{const source=await readMission(claim.mission.id);const base=source.jobs.find(j=>j.job_key==='compose'&&j.status==='completed')?.result?.text;
     if(typeof base==='string'){try{recoverMissionRevisionPatch(base,claim.job.payload.revisionPatchBaseHash,error.partial.partialText);}catch{recoverMissionRevisionPrefix(base,claim.job.payload.revisionPatchBaseHash,error.partial.partialText);}recoverableEdits=true;}
    }catch{/* No fully validated completed edits: retain the failure, do not guess. */}
   }
   const truncatedGameSpecification=error instanceof MissionModelFailure&&error.partial.incompleteReason==='max_output_tokens'&&claim.mission.project_kind==='specification'&&(claim.mission.project_evidence as {projectProfile?:string}|null)?.projectProfile==='game'&&['compose','revise'].includes(claim.job.role);
   const transientProvider=error instanceof MissionModelFailure&&['server_error','rate_limit_exceeded'].includes(String(error.partial.providerErrorCode));
   // HTTP clients may expose a transient status with only a generic message.
   // A real denial status must not become retryable because of response text.
   // A refusal raised in PostgreSQL is an answer too, whatever words it quotes: only the way to it can fail.
   const transientTransport=diagnostic.httpStatus!==undefined
    ?[429,500,502,503,504].includes(diagnostic.httpStatus)
    :!detail.startsWith('Mission state operation failed: {"code":"P0001"')&&/timeout|timed out|connection|fetch failed|429|rate limit|500|502|503|504/i.test(detail);
   const invalidSpecification=error instanceof MissionModelFailure&&!error.partial.repairContextOverflow&&typeof error.partial.specificationValidationFeedback==='string';
   const reconcileAcceptedDevelopment=claim.job.role==='development'&&claim.job.attempts<2;
   // A coding run that was accepted goes on by itself. In a covered project a failed look at it is no failed attempt: the
   // assignment waits for that run again, and the next poll looks once more. The project's stall clock still sees a run
   // that brings nothing. Every other project keeps its earlier rule.
   const acceptedRun=claim.job.role==='development'&&(await rpc<AgentTask|null>('mission_development_task',{p_job:claim.job.id,p_lease:claim.job.lease}).catch(()=>null))?.status==='submitted'
    &&await rpc<boolean>('project_usage_metered',{p_project:claim.mission.project_id}).catch(()=>false)===true;
   const unresolvedProvider=error instanceof MissionModelFailure&&error.partial.providerOutcomeUnresolved===true;
   const partial=error instanceof MissionModelFailure?error.partial:{};
   // The reading of the repository is saved before the text is written, so the next attempt has the whole time for the text.
   const readingTookTheTime=/execution time window exhausted/i.test(detail)&&['compose','revise'].includes(claim.job.role)&&Boolean((claim.mission.project_evidence as {repositoryReading?:unknown}|null)?.repositoryReading);
   const retry=!checkpointFailed&&!unresolvedProvider&&(reconcileAcceptedDevelopment||(invalidSpecification&&claim.job.attempts<3)||(claim.job.attempts<(claim.job.result?.startCapacity?3:2)&&(recoverableEdits||invalidContract||truncatedGameSpecification||transientProvider||transientTransport||readingTookTheTime)));
   // The spending ceiling of the project refused the call. The assignment waits with its work, and the project stands still
   // until its owner raises the ceiling (project_spending_hold).
   const ceiling=claim.mission.project_id?/PROJECT_SPENDING_CEILING needed=(\d+)/.exec(detail):null;
   // Nothing is decided while the size of a saved draft is unknown. The assignment waits without using an attempt.
   const status=acceptedRun||ceiling||partial.startCapacityUnavailable===true?'waiting_external':retry?'queued':'failed';
   // Findings and numbers belong to the draft they were made for. Another draft does not inherit them, and a draft that waits keeps all of its record.
   const sameDraft=partial.rejectedSpecification===undefined||partial.rejectedSpecification===claim.job.result?.rejectedSpecification;
   // The answer itself was wrong, not the way to it: its correction starts at once. Everything else is tried again after a while.
   const correction=status==='queued'&&!transientProvider&&!transientTransport&&(invalidSpecification||invalidContract||recoverableEdits||truncatedGameSpecification);
   const saved:Record<string,unknown>={...(correction?{correctAtOnce:true}:{}),...(sameDraft&&claim.mission.project_kind==='specification'&&['compose','revise'].includes(claim.job.role)?Object.fromEntries(Object.entries(claim.job.result??{}).filter(([key])=>status==='waiting_external'||['rejectedSpecification','specificationValidationFeedback','specificationCharacters','startCapacity','simulation'].includes(key))):{}),...(claim.job.role==='review'&&claim.job.result?.sourceChecks?{sourceChecks:claim.job.result.sourceChecks}:{}),...(claim.job.result?.savedCompositionReturned===true?{savedCompositionReturned:true}:{}),...partial,...(checkpointFailed?{checkpointFailed:true,specificationCheckpointError:specificationCheckpointError??'Provider response archival failed before settlement'}:{})};
   // The last saved draft lacks only room. The stop names that first, with its numbers, and another cause after them. The
   // next version of a covered project's plan starts from that draft, whichever of the two ended this attempt.
   if(invalidSpecification)saved.refusedForms=Number(claim.job.result?.refusedForms??0)+1;
   else if(claim.job.result?.refusedForms)saved.refusedForms=claim.job.result.refusedForms;
   const capacity=status==='failed'?saved.startCapacity as StartCapacity|undefined:undefined,stopped=capacity!==undefined&&!capacity.fits;
   const stopDetail=stopped?piece(startCapacityDetail(capacity)+(partial.startCapacity===undefined?' Last attempt: '+detail:''),0,600):detail;
   await rpc('commit_mission_work',{p_id:claim.job.id,p_lease:claim.job.lease,p_result:{...saved,detail:stopDetail,diagnostic},p_children:[],p_status:status,p_mission_status:status==='failed'?'blocked':null,p_final:null});
   if(ceiling)await rpc('project_spending_hold',{p_project:claim.mission.project_id,p_needed:Number(ceiling[1])});
   return {jobId:claim.job.id,status:status==='queued'?'retrying':status==='failed'?'blocked':'waiting'};}
 }
 // The pass ends when every step has ended, also when the failure of one of them could not be saved.
 await Promise.allSettled(steps);
 const outcomes=await Promise.all(steps);
 return{claimed:claims.length,outcomes};
}
