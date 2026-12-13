import {rpc} from '@/lib/missions/store';
import {ORIGINAL_TTT_PROJECT,ORIGINAL_TTT_SCOPE} from './management-activation';
import {preflightManagementContext} from './management-context-preflight';
export const ORIGINAL_PACKAGE='f88d4d10-dfe4-479e-a2cf-41b3e8209e47';
export type PackageExecutionTerms={historicalMissions:104;additionalMissions:8;maxMissions:112;developmentAttempts:3;codingDispatches:3;nativeInferencePerDispatch:12;nativeInferenceLimit:36;compositionLimit:3;reviewLimit:3;managerEvaluationLimit:3;managerRepairLimit:2;paidInferenceLimit:47;automaticRetries:0;nativeAutomaticRepairs:0;tokenAllowance:600000;additionalTokens:0;spendMode:'provider-account';dollarCeilingMicrousd:null;stopAt:'package-acceptance'};
export const PACKAGE_TERMS:PackageExecutionTerms={historicalMissions:104,additionalMissions:8,maxMissions:112,developmentAttempts:3,codingDispatches:3,nativeInferencePerDispatch:12,nativeInferenceLimit:36,compositionLimit:3,reviewLimit:3,managerEvaluationLimit:3,managerRepairLimit:2,paidInferenceLimit:47,automaticRetries:0,nativeAutomaticRepairs:0,tokenAllowance:600000,additionalTokens:0,spendMode:'provider-account',dollarCeilingMicrousd:null,stopAt:'package-acceptance'};
export const CORRECTIVE_TERMS={maxCorrectiveReleases:6,preProviderRetestsOnly:true,additionalPaidRetries:0,qualifiedReleasesOnly:true,samePackageOnly:true} as const;
export type CorrectiveTerms=typeof CORRECTIVE_TERMS;
export function matchesCorrectiveTerms(value:unknown):boolean{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const v=value as Record<string,unknown>,entries=Object.entries(CORRECTIVE_TERMS);
 return Object.keys(v).length===entries.length&&entries.every(([k,x])=>v[k]===x);
}
export const COMPLETION_TERMS={maxMissions:118,developmentAttempts:5,codingDispatches:5,managerMissions:9,nativeInferencePerDispatch:12,nativeInferenceLimit:60,compositionLimit:5,reviewLimit:5,paidInferenceLimit:80,additionalPaidRetries:1,automaticRetries:0,nativeAutomaticRepairs:0,tokenAllowance:600000,additionalTokens:0,spendMode:'provider-account',dollarCeilingMicrousd:null,stopAt:'package-acceptance'} as const;
export type CompletionTerms=typeof COMPLETION_TERMS;
export function matchesCompletionTerms(value:unknown):boolean{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const v=value as Record<string,unknown>,entries=Object.entries(COMPLETION_TERMS);
 return Object.keys(v).length===entries.length&&entries.every(([k,x])=>v[k]===x);
}
export const INVALID_RETRY_TERMS={maxMissions:118,developmentAttempts:5,paidInferenceLimit:80,maxRetriesPerAssignment:2,maxAdditionalRetries:6,tokenAllowance:600000,retryOnly:'invalid-settled-management-response',unresolvedProviderRetries:0,automaticDevelopmentRepairs:0,additionalTokens:0,dollarCeilingMicrousd:null,stopAt:'package-acceptance'} as const;
export type InvalidRetryTerms=typeof INVALID_RETRY_TERMS;
export function matchesInvalidRetryTerms(value:unknown):boolean{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const v=value as Record<string,unknown>,entries=Object.entries(INVALID_RETRY_TERMS);
 return Object.keys(v).length===entries.length&&entries.every(([k,x])=>v[k]===x);
}
export const CHECKPOINT_TERMS={maxMissions:124,developmentAttempts:5,codingDispatches:5,managerMissions:10,nativeInferencePerDispatch:12,nativeInferenceLimit:60,compositionLimit:5,reviewLimit:5,paidInferenceLimit:80,finalReviewDispatches:1,finalReviewInferenceLimit:12,additionalPaidRetries:0,automaticRetries:0,nativeAutomaticRepairs:0,tokenAllowance:600000,additionalTokens:0,spendMode:'provider-account',dollarCeilingMicrousd:null,stopAt:'verified-protected-preview'} as const;
export type CheckpointTerms=typeof CHECKPOINT_TERMS;
export function matchesCheckpointTerms(value:unknown):boolean{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const v=value as Record<string,unknown>,entries=Object.entries(CHECKPOINT_TERMS);
 return Object.keys(v).length===entries.length&&entries.every(([k,x])=>v[k]===x);
}
export const ACCEPTED_ASSESSMENT_TERMS={checkpointTerms:CHECKPOINT_TERMS,mode:'accepted-first-assessment',assessmentMissions:1,compositionInferences:1,independentReviewInferences:1,visualProfiles:6,codingDispatches:0,technicalReviewDispatches:0,additionalTokens:0,additionalPaidRetries:0,automaticRetries:0,preserveAcceptedPackage:true,stopAt:'verified-protected-preview'} as const;
export type AcceptedAssessmentTerms=typeof ACCEPTED_ASSESSMENT_TERMS;
export function matchesAcceptedAssessmentTerms(value:unknown):boolean{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const v=value as Record<string,unknown>,entries=Object.entries(ACCEPTED_ASSESSMENT_TERMS);
 return Object.keys(v).length===entries.length&&entries.every(([k,x])=>k==='checkpointTerms'?matchesCheckpointTerms(v[k]):v[k]===x);
}
export const VISUAL_CORRECTION_TERMS={checkpointTerms:CHECKPOINT_TERMS,mode:'accepted-package-visual-correction',developmentAttempt:5,codingDispatches:1,nativeInferencePerDispatch:12,packageCompositionInferences:1,packageReviewInferences:1,assessmentCompositionInferences:1,assessmentReviewInferences:1,additionalPaidInferences:16,managerInferences:0,additionalTokens:0,additionalPaidRetries:0,automaticRetries:0,preserveAcceptedPackage:true,stopAt:'verified-protected-preview'} as const;
export const visualCorrectionTerms=(renewalHours:48|72)=>({...VISUAL_CORRECTION_TERMS,renewalHours});
export type VisualCorrectionTerms=ReturnType<typeof visualCorrectionTerms>;
export function matchesVisualCorrectionTerms(value:unknown):boolean{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const v=value as Record<string,unknown>;
 if(v.renewalHours!==48&&v.renewalHours!==72)return false;
 const entries=Object.entries(visualCorrectionTerms(v.renewalHours));
 return Object.keys(v).length===entries.length&&entries.every(([k,x])=>k==='checkpointTerms'?matchesCheckpointTerms(v[k]):v[k]===x);
}
export type VisualCorrectionRecovery={priorCutoff:string;checkpointAuthorizationId:string;settlementId:string;candidateSha:string;usedMissions:116;usedAttempts:4;paidInferences:number;nativeInferences:number;renewalHours:48|72;waitForProjectId:'5af9f23a-4746-475b-a7f4-87f19fb9e20a';terms:VisualCorrectionTerms};
export type AcceptedAssessmentRecovery={priorCutoff:string;checkpointAuthorizationId:string;settlementId:string;candidateSha:string;usedMissions:116;usedAttempts:4;paidInferences:number;terms:AcceptedAssessmentTerms};
export type CheckpointRecovery={priorCutoff:string;missionId:string;assignmentId:string;priorRunId:string;candidateSha:string;checkpointSha:string;sourceTreeSha:string;usedMissions:116;usedAttempts:4;paidInferences:22;nativeInferences:12;terms:CheckpointTerms};
export type PackageExecutionOffer={stage:'authorize';projectId:string;packageId:string;priorAuthorizationId:string;releaseSha:string;releaseGeneration:number;deploymentId:string;scopeHash:string;cutoff:string;stateHash:string;contractFingerprint:string;managerId:string;coderId:string;writerId:string;reviewerId:string;paths:string[];developmentPaths:string[];terms:PackageExecutionTerms;checkpointRecovery?:CheckpointRecovery;acceptedAssessment?:AcceptedAssessmentRecovery;visualCorrection?:VisualCorrectionRecovery;continuation?:{failedMissionId:string;failedAssignmentId:string;usedMissions:105|106;remainingMissions:7|6;usedAttempts:1;remainingAttempts:2;recordedProviderRequests:0};correctiveTerms?:CorrectiveTerms;contextHash?:string;contextChars?:number;completionTerms?:CompletionTerms;completionCheckpoint?:{missionId:string;assignmentId:string;usedMissions:109;usedAttempts:2;paidInferences:3;priorRequestId:string;priorProviderReceipt:string;correctiveReleasesUsed:number};invalidRetryTerms?:InvalidRetryTerms;invalidRetryCheckpoint?:{missionId:string;assignmentId:string;sourceRequestId:string;responseHash:string;invalidReason:string;usedMissions:109;usedAttempts:2;paidInferences:4;correctiveReleasesUsed:number}};
export function matchesPackageTerms(value:unknown):boolean{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const v=value as Record<string,unknown>,expected=Object.entries(PACKAGE_TERMS);
 return Object.keys(v).length===expected.length&&expected.every(([k,x])=>v[k]===x);
}
export async function packageExecutionOffer(projectId:string,hours?:48|72,scope:'all'|'assessment'='all'):Promise<PackageExecutionOffer>{
 if(hours!==undefined&&hours!==48&&hours!==72)throw Error('Select the explicit 48-hour or 72-hour window');
 const sha=process.env.VERCEL_GIT_COMMIT_SHA;
 if(projectId!==ORIGINAL_TTT_PROJECT||process.env.VERCEL_ENV!=='production'||!sha||!/^[a-f0-9]{40}$/.test(sha))throw Error('Current original production release required');
 const args={p_owner:process.env.KATIE_OWNER_AUTH_USER_ID,p_project:projectId,p_release:sha};
 let o:PackageExecutionOffer,visualOffer:PackageExecutionOffer|null=null;
 // Discovery follows the already signed child window. No caller clock chooses
 // a fresh deadline and the native helper admits only the matching duration.
 for(const candidateHours of hours===undefined?[48,72]:[hours]){
  try{visualOffer=await rpc<PackageExecutionOffer|null>('project_org_package_visual_correction_offer',{...args,p_hours:candidateHours});if(visualOffer)break;}catch{ /* Unavailable signed window; preserve existing native offer guards. */ }
 }
 if(visualOffer)o=visualOffer;
 else{try{o=await rpc<PackageExecutionOffer>('project_org_package_checkpoint_offer',args);}
 catch(error){
  // The checkpoint RPC includes the accepted-assessment offer. None of the
  // five earlier development stages can produce either assessment action.
  if(scope==='assessment')throw error;
  try{o=await rpc<PackageExecutionOffer>('project_org_package_execution_offer',args);}
 catch{try{o=await rpc<PackageExecutionOffer>('project_org_package_release_offer',args);}catch{try{o=await rpc<PackageExecutionOffer>('project_org_package_corrective_offer',args);}catch{try{o=await rpc<PackageExecutionOffer>('project_org_package_completion_offer',args);}catch{o=await rpc<PackageExecutionOffer>('project_org_package_invalid_retry_offer',args);}}}}}}
 if(!o||o.stage!=='authorize'||o.projectId!==projectId||o.packageId!==ORIGINAL_PACKAGE||o.releaseSha!==sha||o.deploymentId!==process.env.VERCEL_DEPLOYMENT_ID||o.scopeHash!==ORIGINAL_TTT_SCOPE
 ||!Number.isSafeInteger(o.releaseGeneration)||o.releaseGeneration<1||!Number.isFinite(Date.parse(o.cutoff))||Date.now()>=Date.parse(o.cutoff)-300000
 ||!/^[a-f0-9]{64}$/.test(o.stateHash)||!/^[a-f0-9]{64}$/.test(o.contractFingerprint)||o.coderId!==o.writerId||o.coderId===o.reviewerId||!matchesPackageTerms(o.terms))throw Error('Exact Mission 104 package offer required');
 if(o.visualCorrection){
  const c=o.visualCorrection;
  if(!matchesVisualCorrectionTerms(c.terms)||![48,72].includes(c.renewalHours)||(hours!==undefined&&c.renewalHours!==hours)||c.terms.renewalHours!==c.renewalHours
   ||!Number.isFinite(Date.parse(c.priorCutoff))||Date.parse(c.priorCutoff)>=Date.now()
   ||!/^[a-f0-9-]{36}$/.test(c.checkpointAuthorizationId)||!/^[a-f0-9-]{36}$/.test(c.settlementId)
   ||c.checkpointAuthorizationId!==o.priorAuthorizationId||c.candidateSha!=='7b0a415189ffd849bbaa645ce1bea499693bee94'
   ||c.waitForProjectId!=='5af9f23a-4746-475b-a7f4-87f19fb9e20a'||c.usedMissions!==116||c.usedAttempts!==4
   ||!Number.isSafeInteger(c.paidInferences)||c.paidInferences<0||c.paidInferences>CHECKPOINT_TERMS.paidInferenceLimit-VISUAL_CORRECTION_TERMS.additionalPaidInferences
   ||!Number.isSafeInteger(c.nativeInferences)||c.nativeInferences<0||c.nativeInferences>CHECKPOINT_TERMS.nativeInferenceLimit-VISUAL_CORRECTION_TERMS.nativeInferencePerDispatch
   ||o.acceptedAssessment||o.checkpointRecovery||o.correctiveTerms||o.completionTerms||o.invalidRetryTerms||o.continuation)throw Error('Exact fifth visual correction and unchanged cumulative authority required');
 }else if(o.acceptedAssessment){
  const c=o.acceptedAssessment;
  if(!matchesAcceptedAssessmentTerms(c.terms)||!Number.isFinite(Date.parse(c.priorCutoff))||Date.parse(c.priorCutoff)>=Date.now()
   ||!/^[a-f0-9-]{36}$/.test(c.checkpointAuthorizationId)||!/^[a-f0-9-]{36}$/.test(c.settlementId)
   ||c.checkpointAuthorizationId!==o.priorAuthorizationId||c.candidateSha!=='7b0a415189ffd849bbaa645ce1bea499693bee94'
   ||c.usedMissions!==116||c.usedAttempts!==4||!Number.isSafeInteger(c.paidInferences)||c.paidInferences<0||c.paidInferences>CHECKPOINT_TERMS.paidInferenceLimit-2
   ||o.checkpointRecovery||o.correctiveTerms||o.completionTerms||o.invalidRetryTerms||o.continuation)throw Error('Exact accepted package and unstarted final assessment required');
 }else if(o.checkpointRecovery){
  const c=o.checkpointRecovery;
  if(!matchesCheckpointTerms(c.terms)||c.priorCutoff===o.cutoff||Date.parse(c.priorCutoff)>=Date.now()||!Number.isFinite(Date.parse(c.priorCutoff))
   ||c.missionId!=='aeffa160-d240-46d1-b240-dc0ac7f488d5'||c.assignmentId!=='1c940466-c034-4e21-8dc5-d2ecf1212098'||c.priorRunId!=='45863524946'
   ||c.candidateSha!=='7b0a415189ffd849bbaa645ce1bea499693bee94'||c.checkpointSha!=='a3a853e00278d719a14f843c4abdbae04b7ab141'||c.sourceTreeSha!=='ae1fb9b658acb4bf3445464d3a37e62aeb457123'
   ||c.usedMissions!==116||c.usedAttempts!==4||c.paidInferences!==22||c.nativeInferences!==12||o.releaseGeneration!==71||o.correctiveTerms||o.completionTerms||o.invalidRetryTerms||o.continuation)throw Error('Exact retained final-review checkpoint required');
 }else if(o.invalidRetryTerms){
  const c=o.invalidRetryCheckpoint;
  if(!matchesInvalidRetryTerms(o.invalidRetryTerms)||!c||c.missionId!=='d7e48722-01a0-47ed-81ef-d045a5b09c89'||c.assignmentId!=='ed9182b7-7e95-4678-afb2-b75832c5aeea'||c.usedMissions!==109||c.usedAttempts!==2||c.paidInferences!==4||c.invalidReason!=='invalid_lifecycle_action'||!/^[a-f0-9]{64}$/.test(c.responseHash)||!matchesCorrectiveTerms(o.correctiveTerms))throw Error('Exact Mission109 invalid-response offer required');
  const context=await preflightManagementContext(projectId,o.managerId,false,false,96000);
  if(context.principalId!==o.managerId||context.inputLimit!==96000||context.chars<1||context.chars>96000||!/^[a-f0-9]{64}$/.test(context.sha256))throw Error('Complete current management context required');
  o={...o,contextHash:context.sha256,contextChars:context.chars};
 }else if(o.completionTerms){
  const c=o.completionCheckpoint;
  if(!matchesCompletionTerms(o.completionTerms)||!c||c.missionId!=='d7e48722-01a0-47ed-81ef-d045a5b09c89'||c.assignmentId!=='ed9182b7-7e95-4678-afb2-b75832c5aeea'||c.usedMissions!==109||c.usedAttempts!==2||c.paidInferences!==3||!matchesCorrectiveTerms(o.correctiveTerms))throw Error('Exact Mission109 completion offer required');
  const context=await preflightManagementContext(projectId,o.managerId,false,false,96000);
  if(context.principalId!==o.managerId||context.inputLimit!==96000||context.chars<1||context.chars>96000||!/^[a-f0-9]{64}$/.test(context.sha256))throw Error('Complete current management context required');
  o={...o,contextHash:context.sha256,contextChars:context.chars};
 }else if(o.correctiveTerms){
  const c=o.continuation;
  if(!matchesCorrectiveTerms(o.correctiveTerms)||!c||c.failedMissionId!=='06908731-09d0-4832-a53c-3f1065214c80'||c.failedAssignmentId!=='9afc323a-07cc-4ebf-9562-be1c208675cf'||c.usedMissions!==106||c.remainingMissions!==6||c.usedAttempts!==1||c.remainingAttempts!==2||c.recordedProviderRequests!==0)throw Error('Exact Mission106 corrective continuation changed');
  const context=await preflightManagementContext(projectId,o.managerId,false,false,96000);
  if(context.principalId!==o.managerId||context.inputLimit!==96000||context.chars<1||context.chars>96000||!/^[a-f0-9]{64}$/.test(context.sha256))throw Error('Complete corrected package context not qualified');
  o={...o,contextHash:context.sha256,contextChars:context.chars};
 }else if(o.continuation&&(o.continuation.failedMissionId!=='a6cf216a-6ef6-46fb-968c-1bac950c916b'||o.continuation.failedAssignmentId!=='4c15dddd-5a3f-481e-87cb-7607902bbd06'||o.continuation.usedMissions!==105||o.continuation.remainingMissions!==7||o.continuation.usedAttempts!==1||o.continuation.remainingAttempts!==2||o.continuation.recordedProviderRequests!==0))throw Error('Exact failed package continuation changed');
 // PostgreSQL owner deadlines include microseconds. Date serialization would
 // discard signed precision and make an otherwise valid native receipt fail.
 return o;
}
