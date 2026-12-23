import {createHash} from 'node:crypto';
import {validateAssessment} from '@/lib/collaboration/review-contract';
import {projectReviewAssessment,PROJECT_ACCEPTANCE_IDS,PROJECT_REVIEW_INSTRUCTION} from '@/lib/projects/completion';
import {GAME_SPECIFICATION_FORMAT} from '@/lib/projects/game-specification-format';
import {specificationCandidateEvidence,SPECIFICATION_STAGE_TOKENS} from '@/lib/projects/specification-recovery';
import {WORKER_BASE,REVIEW_TIMING,staticResearchReviewEvidence} from './initial-review-request';
import {specificationPhaseRule} from './specification-repair-request';
import {requestWithReading,type RepositoryReading} from './source-selection';
import {encodeOperationalEvidence} from './operational-evidence';
import {researchRecoveryEvidence,movedPlanningEvidence} from './research-evidence';
import {measureResult} from './review-length';
import {missionOutputLimit,fitsMissionEnvelope,missionInputLimit,CONTINUATION_SPECIFICATION_TOKENS} from './request-budget';
import type {Assignment,Claim} from './types';

export const GAME_REVIEW_REPRESENTATION='\nGAME REVIEW REPRESENTATION: Review the canonical saved plan supplied in candidate.result.specification, not the composition serialization shape. Its finalContract.scenarios contains the complete browser steps. Before evaluating any contract requirement, resolve milestone.contractRef="finalContract" to that complete contract and game browser stepsRef to the exact named finalContract scenario steps. These references are generated only after canonical equality checks; every unique contract remains inline. Composition serialization instructions are transport rules, not additional game requirements. Evaluate every substantive requirement and retained finding against this CURRENT candidate. Do not request edits solely to duplicate referenced contracts or restore composition format markers. Do not dismiss missing, changed, or contradictory rules, steps, assertions, scope or contracts as formatting. The prior draft, findings and charges remain saved. Compare finalContract.firstscreen and game.acceptance.opponent with the brief: the list names what the brief wants visible at once, and the levels, their strength and their time for a move are the ones the brief states. No finding: sound:false for every level where the state holds something a level must not know (throws to come from a seed, hidden cards or ships); chance that comes only from a seed in the state; and, where the brief gives no number, a beats that leaves room for luck, because the verifier begins every game with two random actions and a draw is no win. Check that every registered position is a state the game can be in, that a finished game is among them and that a browser scenario opens it, and for a sound level that the positions hold one in which the side to act can win at once and one in which it must prevent a loss, as far as the game has such states. That the page starts in a position with ?position=<id> is part of this format and no defect. Check that a route the brief names still leads to the page when finalContract.path is another route. A candidate with acceptance schemaVersion 1 was admitted in the earlier format: missing positions, opponent or firstscreen are no finding there.';

export function initialSpecificationReviewFormat(mission:{project_kind?:unknown;project_evidence?:unknown;objective?:unknown},candidate?:{result?:unknown}){
 const evidence=mission.project_evidence as {projectProfile?:string;specificationBudget?:{version?:number};specificationRecovery?:{priorReviews?:unknown}}|null;
 const priorReviews=evidence?.specificationRecovery?.priorReviews;
 // Automatic commissioning is backed by the native V1 resource plan. Other
 // budget versions retain their established worker and management paths.
 return mission.project_kind==='specification'&&evidence?.projectProfile==='game'&&evidence.specificationBudget?.version===1
  &&typeof mission.objective==='string'&&staticResearchReviewEvidence(mission.objective)
  &&!(Array.isArray(priorReviews)&&priorReviews.length)
  &&(candidate?.result as {specificationNormalization?:unknown}|null)?.specificationNormalization!=null;
}

/** The phase already fixes this first independent review. Share its complete
 * existing request with commissioning; no separate management task is needed. */
export function initialSpecificationReviewRequest(claim:Claim,jobs:Assignment[]){
 const {mission,job}=claim;
 const evidence=mission.project_evidence as {projectProfile?:string;specificationBudget?:{version?:number};specificationRecovery?:{priorReviews?:unknown}}|null;
 const priorReviews=evidence?.specificationRecovery?.priorReviews;
 if(!mission.project_id||mission.project_kind!=='specification'||evidence?.projectProfile!=='game'
  ||![1,2].includes(evidence.specificationBudget?.version??0)||!staticResearchReviewEvidence(mission.objective)
  ||job.role!=='review'||job.job_key!=='review'||!mission.team[0]
  ||jobs.some(j=>j.role==='revise'||j.role==='review'&&j.status==='completed')||Array.isArray(priorReviews)&&priorReviews.length)
  throw Error('Initial project specification review required');
 const completed=jobs.filter(j=>j.status==='completed'),target=completed.find(j=>j.job_key==='compose');
 const normalization=target?.result?.specificationNormalization as {expandedHash?:unknown;independentReviewRequired?:unknown;operation?:unknown}|undefined;
 if(!target?.result||typeof target.result.text!=='string'||target.agent_id===job.agent_id
  ||job.dependencies.length!==1||job.dependencies[0]!=='compose'
  ||normalization?.independentReviewRequired!==true||normalization.operation!=='canonical-validation-and-contract-expansion'
  ||normalization.expandedHash!==createHash('sha256').update(target.result.text).digest('hex'))
  throw Error('Completed validated specification review candidate changed');
 const substantive=(result:Record<string,unknown>|null)=>{
  if(typeof result?.text==='string')return specificationCandidateEvidence(result);
  if(!result)return result;
  const value={...result};
  for(const key of ['routingReason','attemptedModels','composerNotes','revisionPatch','recoveredPatch'])delete value[key];
  return value;
 };
 const assessment=validateAssessment(projectReviewAssessment(mission.objective,'specification'),[
  {id:'turn-1',text:'Saved lead responsibilities: '+mission.team[0].config.instructions},
  {id:'latest-user',text:mission.objective},
 ]);
 const persisted=researchRecoveryEvidence(mission.project_evidence,false) as Record<string,unknown>;
 const research=persisted.reviewedResearch as {reviewedMissionId?:string}|undefined;
 const recovery=persisted.recoveryCoverage as {sourceMissionId?:string;findings?:string}|undefined;
 const projectEvidence={projectProfile:'game',reviewedResearch:persisted.reviewedResearch,reviewedResearchMissionId:research?.reviewedMissionId,
  recoverySourceMissionId:recovery?.sourceMissionId,recoveryValidationFindings:recovery?.findings,
  originalEvidence:'The full reviewed research is included; earlier drafts remain in durable mission records',...movedPlanningEvidence(persisted)};
 const payload={objective:mission.objective,projectEvidence,
  candidate:{key:target.job_key,result:substantive(target.result)},
  measuredLength:measureResult(mission,target.result.text),
  evidence:completed.filter(j=>j.role==='work'||j.role==='development').map(j=>({key:j.job_key,result:substantive(j.result)})),priorFindings:[]};
 const instruction=WORKER_BASE+specificationPhaseRule(mission.project_evidence)+'\n'+GAME_SPECIFICATION_FORMAT+'\n'+PROJECT_REVIEW_INSTRUCTION+GAME_REVIEW_REPRESENTATION+REVIEW_TIMING;
 const input=requestWithReading((mission.project_evidence as {repositoryReading?:RepositoryReading}).repositoryReading,missionInputLimit(claim),repositoryReading=>
  'Independent assessment:\n'+JSON.stringify(assessment)+'\nRequired acceptance IDs:\n'+JSON.stringify(PROJECT_ACCEPTANCE_IDS)
  +'\nEvidence and candidate:\n'+JSON.stringify(encodeOperationalEvidence(repositoryReading?{...payload,projectEvidence:{...projectEvidence,repositoryReading}}:payload)));
 if(!fitsMissionEnvelope(instruction,input,missionInputLimit(claim)))throw Error('Initial specification review evidence exceeds its bounded envelope');
 return {instruction,input,outputTokens:missionOutputLimit(claim,input),
  stageTokens:evidence.specificationBudget?.version===2?CONTINUATION_SPECIFICATION_TOKENS.review:SPECIFICATION_STAGE_TOKENS.review};
}
