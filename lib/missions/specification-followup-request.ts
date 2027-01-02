import {createHash} from 'node:crypto';
import {validateAssessment} from '@/lib/collaboration/review-contract';
import {projectReviewAssessment,PROJECT_ACCEPTANCE_IDS,PROJECT_REVIEW_INSTRUCTION} from '@/lib/projects/completion';
import {GAME_SPECIFICATION_FORMAT} from '@/lib/projects/game-specification-format';
import {specificationCandidateEvidence,SPECIFICATION_STAGE_TOKENS} from '@/lib/projects/specification-recovery';
import {getObjectiveFirstInstruction} from '@/lib/chat/deliverable-standard';
import {initialSpecificationReviewFormat,GAME_REVIEW_REPRESENTATION} from './initial-specification-review-request';
import {WORKER_BASE,REVIEW_TIMING} from './initial-review-request';
import {specificationPhaseRule,FINAL_DELIVERABLE_INSTRUCTION} from './specification-repair-request';
import {requestWithReading,type RepositoryReading} from './source-selection';
import {encodeOperationalEvidence} from './operational-evidence';
import {researchRecoveryEvidence,movedPlanningEvidence} from './research-evidence';
import {measureResult} from './review-length';
import {gameFailedChecks} from './development-package-evidence';
import {fittedPlanRequest} from './plan-revision';
import {currentSpecification,SPECIFICATION_EDIT_INSTRUCTION} from './specification-edits';
import {statementsOf} from '@/lib/projects/contract';
import {missionOutputLimit,fitsMissionEnvelope,missionInputLimit,isPlanRevision} from './request-budget';
import type {Assignment,Mission} from './types';

/** The normal first-review result already created this bounded correction and
 * its independent reviewer. Commission those exact jobs, never another plan. */
export function specificationFollowupStage(mission:Mission,jobs:Assignment[],executingTargetId?:string){
 const compose=jobs.find(j=>j.job_key==='compose'&&j.role==='compose'&&j.status==='completed');
 if(!mission.project_id||mission.status!=='running'||!initialSpecificationReviewFormat(mission,compose))return null;
 const review=jobs.find(j=>j.job_key==='review'&&j.role==='review'&&j.status==='completed');
 const revision=jobs.find(j=>j.job_key==='revision'&&j.role==='revise');
 const again=jobs.find(j=>j.job_key==='review_again'&&j.role==='review');
 if(!compose||!review||!revision||!again||review.result?.verdict!=='changes_requested'
  ||review.result.clarification&&typeof review.result.clarification==='object'&&(review.result.clarification as {essential?:unknown}).essential===true
  ||compose.agent_id===review.agent_id||revision.agent_id!==compose.agent_id||again.agent_id!==review.agent_id
  ||review.dependencies.length!==1||review.dependencies[0]!=='compose'
  ||revision.dependencies.length!==1||revision.dependencies[0]!=='review'
  ||again.dependencies.length!==1||again.dependencies[0]!=='revision'
  ||jobs.filter(j=>['compose','review','revision','review_again'].includes(j.job_key)).length!==4)return null;
 const checks=review.result.checks;
 if(!Array.isArray(checks)||checks.length!==PROJECT_ACCEPTANCE_IDS.length
  ||PROJECT_ACCEPTANCE_IDS.some(id=>checks.filter(c=>c&&c.id===id&&typeof c.passed==='boolean'&&typeof c.evidence==='string').length!==1)
  ||!checks.some(c=>c.passed===false)||!Array.isArray(review.result.findings)||!review.result.findings.length)return null;
 const target=executingTargetId?jobs.find(j=>j.id===executingTargetId):revision.status==='queued'?revision:revision.status==='completed'&&again.status==='queued'?again:undefined;
 if(!target||![revision.id,again.id].includes(target.id)||target.result!=null
  ||(executingTargetId?!['queued','running'].includes(target.status):target.status!=='queued'||target.attempts!==0||target.lease!=null||target.lease_until!=null))return null;
 if(target.id===again.id&&revision.status!=='completed')return null;
 const candidate=target.id===revision.id?compose:revision;
 for(const job of [compose,candidate]){
  const normalization=job.result?.specificationNormalization as {expandedHash?:unknown;independentReviewRequired?:unknown;operation?:unknown}|undefined;
  if(typeof job.result?.text!=='string'||normalization?.independentReviewRequired!==true
   ||normalization.operation!=='canonical-validation-and-contract-expansion'
   ||normalization.expandedHash!==createHash('sha256').update(job.result.text).digest('hex'))return null;
 }
 const persisted=researchRecoveryEvidence(mission.project_evidence,false) as Record<string,unknown>;
 const research=persisted.reviewedResearch as {reviewedMissionId?:string}|undefined;
 const recovery=persisted.recoveryCoverage as {sourceMissionId?:string;findings?:string}|undefined;
 const projectEvidence={projectProfile:'game',reviewedResearch:persisted.reviewedResearch,reviewedResearchMissionId:research?.reviewedMissionId,
  recoverySourceMissionId:recovery?.sourceMissionId,recoveryValidationFindings:recovery?.findings,
  originalEvidence:'The full reviewed research is included; earlier drafts remain in durable mission records',...movedPlanningEvidence(persisted)};
 const priorFindings=[{key:review.job_key,verdict:review.result.verdict,findings:review.result.findings,
  // The findings repeat the evidence of the failed checks. Where every version is reviewed again they are sent once.
  ...(isPlanRevision(mission)?{priorCheckCount:checks.length,failedChecks:gameFailedChecks(checks,review.result.findings)}:{checks}),
  clarification:review.result.clarification}];
 const candidateEvidence={key:candidate.job_key,result:specificationCandidateEvidence(candidate.result!)};
 const claim={mission,job:target};
 const reading=(mission.project_evidence as {repositoryReading?:RepositoryReading}).repositoryReading,limit=missionInputLimit(claim);
 let instruction:string,input:string,edits=false;
 // A covered project's plan is corrected from its saved versions, so its request is fitted and never refused for its size.
 // The source of the repository gets the room that is left.
 const request=<T extends {projectEvidence:object}>(data:T,encoded:(value:T)=>string)=>{
  const fitted=isPlanRevision(mission)?fittedPlanRequest(data,(value,reserved)=>fitsMissionEnvelope(instruction,encoded(value),limit-reserved),reading?JSON.stringify({repositoryReading:reading}).length:0):data;
  return requestWithReading(reading,limit,repositoryReading=>encoded(repositoryReading?{...fitted,projectEvidence:{...fitted.projectEvidence,repositoryReading}}:fitted));
 };
 if(target.role==='revise'){
  const agent=mission.team.find(a=>a.id===target.agent_id);if(!agent)throw Error('Saved specification correction worker unavailable');
  instruction=WORKER_BASE+specificationPhaseRule(mission.project_evidence)+'\n'+GAME_SPECIFICATION_FORMAT+'\nSaved responsibilities: '+agent.config.instructions
   +'\n'+getObjectiveFirstInstruction()+'\n'+FINAL_DELIVERABLE_INSTRUCTION
   +'\nPreserve the complete saved candidate and resolve only actual independent findings against its original requirements. Resolve contractRef and stepsRef to their supplied full finalContract content. Return the complete expanded specification JSON, with every final and milestone contract, never reference-only serialization. Do not assert independent review passed; the existing reviewer evaluates the resulting full candidate.';
  input=request({objective:mission.objective,projectPhase:'specification',projectEvidence,
   assignment:target.instruction,candidate:candidateEvidence,priorReviewFindings:priorFindings},value=>JSON.stringify(encodeOperationalEvidence(value)));
  // A covered project's writer returns the corrections of the reviewed version, never the whole text again.
  if(isPlanRevision(mission)){
   const corrected=request({objective:mission.objective,projectPhase:'specification',projectEvidence,assignment:target.instruction,
    currentSpecification:currentSpecification(String(candidate.result!.text),true,statementsOf(mission.project_evidence)),priorReviewFindings:priorFindings,
    savedSimulation:(candidate.result!.simulation as {program?:string}|undefined)?.program},value=>JSON.stringify(encodeOperationalEvidence(value)));
   const correcting=WORKER_BASE+specificationPhaseRule(mission.project_evidence)+'\n'+GAME_SPECIFICATION_FORMAT+'\nSaved responsibilities: '+agent.config.instructions
    +'\n'+getObjectiveFirstInstruction()+'\n'+SPECIFICATION_EDIT_INSTRUCTION;
   if(fitsMissionEnvelope(correcting,corrected,limit)){instruction=correcting;input=corrected;edits=true;}
  }
 }else{
  const assessment=validateAssessment(projectReviewAssessment(mission.objective,'specification'),[
   {id:'turn-1',text:'Saved lead responsibilities: '+mission.team[0].config.instructions},{id:'latest-user',text:mission.objective}]);
  instruction=WORKER_BASE+specificationPhaseRule(mission.project_evidence)+'\n'+GAME_SPECIFICATION_FORMAT+'\n'+PROJECT_REVIEW_INSTRUCTION+GAME_REVIEW_REPRESENTATION+REVIEW_TIMING;
  input=request({objective:mission.objective,projectEvidence,candidate:candidateEvidence,
    measuredLength:measureResult(mission,candidate.result!.text as string),evidence:[],priorFindings},value=>
   'Independent assessment:\n'+JSON.stringify(assessment)+'\nRequired acceptance IDs:\n'+JSON.stringify(PROJECT_ACCEPTANCE_IDS)
   +'\nEvidence and candidate:\n'+JSON.stringify(encodeOperationalEvidence(value)));
 }
 if(!fitsMissionEnvelope(instruction,input,limit))throw Error('Saved specification correction evidence exceeds its existing envelope');
 return {target,candidate,review,request:{instruction,input,...(edits?{edits:true}:{}),outputTokens:missionOutputLimit(claim,input),
  stageTokens:target.role==='revise'?SPECIFICATION_STAGE_TOKENS.revision:SPECIFICATION_STAGE_TOKENS.review_again}};
}
