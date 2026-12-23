import {createHash} from 'node:crypto';

type EvidenceRow=Record<string,unknown>;
const row=(value:unknown):EvidenceRow|null=>value&&typeof value==='object'&&!Array.isArray(value)?value as EvidenceRow:null;
const fields=(value:EvidenceRow,keys:string[])=>Object.fromEntries(keys.filter(key=>Object.hasOwn(value,key)).map(key=>[key,value[key]]));

// A follow-up's research needs the historical source identity and its actual
// acceptance boundary, not the old workflow's stdout or repeated review essay.
// The complete receipt remains in the saved mission; this is only transport.
function priorTechnicalEvidence(evidence:EvidenceRow):EvidenceRow{
 const prior=row(evidence.priorProject),history=row(prior?.technicalHistory);
 const verification=row(history?.verification),acceptance=row(verification?.projectAcceptance);
 const review=row(history?.review),qualification=row(review?.qualification),workflow=row(history?.workflowReceipt);
 if(!prior||!history||!verification||!acceptance||!review||!workflow||
  history.kind!=='prior-source-technical-history'||history.sourceProjectId!==prior.sourceProjectId||
  history.authorizesChild!==false||history.acceptsChangedCode!==false||typeof history.headSha!=='string'||
  !['observedHeadSha','testedHeadSha','reviewedHeadSha'].every(key=>verification[key]===history.headSha)||
  acceptance.passed!==true||acceptance.projectId!==history.sourceProjectId||acceptance.headSha!==history.headSha||
  acceptance.contractHash!==history.reviewedContractHash||!Array.isArray(acceptance.checks)||
  !acceptance.checks.every(check=>row(check)?.passed===true&&typeof row(check)?.name==='string')||
  !['retained-final-review-settlement','successful-native-workflow'].includes(String(review.kind)))return evidence;
 if(review.kind==='retained-final-review-settlement'&&(!qualification||qualification.candidateSha!==history.headSha||
  qualification.scopeHash!==history.reviewedScopeHash||qualification.contractHash!==history.reviewedContractHash||
  qualification.sourceTreeSha!==verification.sourceTreeSha||qualification.exitCode!==0))return evidence;
 const execution=row(workflow.providerExecutionEvidence);
 const compact={...history,
  verification:{...fields(verification,['baseSha','sourceTreeSha']),
   headBinding:'Observed, tested and reviewed heads equal headSha.',
   projectAcceptance:{version:acceptance.version,passed:acceptance.passed,
    identityBinding:'sourceProjectId, headSha and reviewedContractHash identify this historical acceptance only.',
    checks:acceptance.checks.map(check=>fields(row(check)!,['name','passed']))}},
  review:{...fields(review,['kind','receiptId','authorizationId','runId','checks']),
   ...(qualification?{qualification:{...fields(qualification,['kind','phase','runId','runAttempt','artifactId','artifactSha256',
    'checkpointSha','priorCheckpointSha','diagnosticsSha256','verificationDigest','initialReviewDigest','exitCode','terminalEvent','workflowConclusion','providerUsage']),
    identityBinding:'Candidate, source tree, scope and contract equal the historical source identities above.'}}:{})},
  workflowReceipt:{...fields(workflow,['version','repository','issue_number','run_id','outcome','checks','pr_url','tested_head_sha','reviewed_head_sha']),
   ...(execution?{providerExecutionEvidence:fields(execution,['failure','candidateHead','responses','unknownUsage','observedTokens'])}:{})},
  transportSummary:{version:1,completeHistorySha256:createHash('sha256').update(JSON.stringify(history)).digest('hex'),
   note:'Historical source receipt summary. Full stdout, snapshots and prior review prose remain in this mission’s saved project evidence. This summary does not establish current, visual or whole-project acceptance.'},
 };
 return {...evidence,priorProject:{...prior,technicalHistory:compact}};
}

// Review receipts remain complete in storage. Models need substantive findings,
// not the previous reviewer's draft-blind assessment or duplicate passing checks.
export function researchRecoveryEvidence(value:unknown,includeCandidate:boolean):unknown{
 if(!value||typeof value!=='object'||Array.isArray(value))return value;
 const evidence=priorTechnicalEvidence(value as Record<string,unknown>),recovery=evidence.researchRecovery;
 if(!recovery||typeof recovery!=='object'||Array.isArray(recovery))return evidence;
 const r=recovery as Record<string,unknown>,raw=r.independentFindings;
 const review=raw&&typeof raw==='object'&&!Array.isArray(raw)?raw as Record<string,unknown>:{};
 return {...evidence,researchRecovery:{sourceMissionId:r.sourceMissionId,...(includeCandidate?{lastCandidate:r.lastCandidate}:{}),independentFindings:{verdict:review.verdict,findings:review.findings,clarification:review.clarification,checks:Array.isArray(review.checks)?review.checks.filter(c=>c&&typeof c==='object'&&(c as Record<string,unknown>).passed===false):[]}}};
}
/** The specification mission of a covered project (lib/projects/worker.ts marks it): its plan is revised until the independent review approves it. */
export const isPlanRevision=(mission:{project_kind?:string|null;project_evidence?:unknown})=>
 mission.project_kind==='specification'&&(mission.project_evidence as {planRevision?:unknown}|null)?.planRevision===true;
/** Evidence that steers the workflow and is no evidence for a model. */
export const WORKFLOW_EVIDENCE=['savedSpecificationCheckpoint','specificationRecovery','planRevision'];
/** What a long instruction of a covered project hands over in the evidence instead (planningEvidence, lib/projects/worker.ts). */
export function movedPlanningEvidence(evidence:Record<string,unknown>){
 return Object.fromEntries(['organization','ownerClarifications'].filter(key=>evidence[key]!==undefined).map(key=>[key,evidence[key]]));
}
