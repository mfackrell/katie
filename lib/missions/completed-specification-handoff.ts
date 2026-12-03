import {createHash} from 'node:crypto';
import {validateProjectPlan} from '@/lib/projects/contract';
import {PROJECT_ACCEPTANCE_IDS} from '@/lib/projects/completion';
import {initialSpecificationReviewFormat} from './initial-specification-review-request';
import {readMission,rpc} from './store';
import {parseJSON,type Assignment,type Mission} from './types';

/** This is phase handoff, not scope approval, exception resolution or delivery.
 * The established controller still verifies the repository and prepares the
 * exact coding-scope approval after the existing ready command restores it. */
export function completedSpecificationEvidence(mission:Mission,jobs:Assignment[]){
 if(mission.status!=='completed'||typeof mission.result!=='string'||!mission.result.trim()
  ||jobs.some(j=>j.status!=='completed'||j.lease!=null||j.lease_until!=null))return null;
 const compose=jobs.find(j=>j.job_key==='compose'&&j.role==='compose');
 if(!initialSpecificationReviewFormat(mission,compose))return null;
 const revisions=jobs.filter(j=>j.job_key==='revision'&&j.role==='revise');
 const candidate=revisions.length===1?revisions[0]:revisions.length===0?compose:null;
 const reviewKey=revisions.length?'review_again':'review';
 const reviews=jobs.filter(j=>j.job_key===reviewKey&&j.role==='review');
 if(!candidate||reviews.length!==1||typeof candidate.result?.text!=='string'
  ||candidate.result.text!==mission.result)return null;
 const review=reviews[0],checks=review.result?.checks;
 const normalization=candidate.result.specificationNormalization as {expandedHash?:unknown;operation?:unknown;independentReviewRequired?:unknown}|undefined;
 const candidateHash=createHash('sha256').update(candidate.result.text).digest('hex');
 if(review.agent_id===candidate.agent_id||review.dependencies.length!==1||review.dependencies[0]!==candidate.job_key
  ||review.result?.verdict!=='pass'||(review.result.clarification as {essential?:unknown}|null)?.essential===true
  ||!Array.isArray(checks)||checks.length!==PROJECT_ACCEPTANCE_IDS.length
  ||PROJECT_ACCEPTANCE_IDS.some(id=>checks.filter(c=>c?.id===id&&c.passed===true&&typeof c.evidence==='string'&&c.evidence.trim()).length!==1)
  ||normalization?.operation!=='canonical-validation-and-contract-expansion'||normalization.independentReviewRequired!==true
  ||normalization.expandedHash!==candidateHash)return null;
 const plan=validateProjectPlan(parseJSON(candidate.result.text));if(!plan.game)return null;
 return {candidate,review,candidateHash};
}

export async function completedSpecificationHandoff(projectId:string,managerMissionId:string,previousMissionId:unknown){
 if(typeof previousMissionId!=='string')return false;
 const saved=await readMission(previousMissionId);
 if(saved.mission.project_id!==projectId)return false;
 const evidence=completedSpecificationEvidence(saved.mission,saved.jobs);if(!evidence)return false;
 const proof=await rpc<{projectId:string;managerMissionId:string;checkpointMissionId:string;candidateAssignmentId:string;reviewAssignmentId:string;candidateHash:string}|null>(
  'project_org_completed_specification_handoff',{p_project:projectId,p_manager:managerMissionId});
 return Boolean(proof&&proof.projectId===projectId&&proof.managerMissionId===managerMissionId
  &&proof.checkpointMissionId===saved.mission.id&&proof.candidateAssignmentId===evidence.candidate.id
  &&proof.reviewAssignmentId===evidence.review.id&&proof.candidateHash===evidence.candidateHash);
}
