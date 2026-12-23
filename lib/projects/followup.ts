import {z} from 'zod';
import {projectPlanSchema,browserContract,digest,specificationView,type ProjectPlan} from './contract';
import {projectRpc,type Project} from './store';
import {getSupabaseAdminClient} from '@/lib/data/supabase/admin';
import {readTask} from '@/lib/agents/store';
import {parseCompletionReceipt,projectAcceptanceSchema} from '@/lib/agents/development';
import {loadRetainedReviewSettlement} from '@/lib/agents/retained-review';
import {priorTechnicalEvidence} from '@/lib/missions/research-evidence';
import {stepsNotShown} from '@/lib/missions/development-package-evidence';

const sha=z.string().regex(/^[a-f0-9]{40}$/);
const sourceSchema=z.object({
    status:z.enum(['completed','failed','stopped','blocked']), phase:z.string().optional(), activeMissionId:z.string().uuid().nullable().optional(),
    objective:z.string().min(1),clarifications:z.string(),profile:z.enum(['software','game']),
    repositoryId:z.string().uuid().nullable(),repositoryFullName:z.string().nullable(),
    baselineSha:sha.nullable(),verifiedSha:sha.nullable(),preview:z.unknown(),
    approvalHash:z.string().nullable().optional(),approvedScopeHash:z.string().nullable(),
    spec:projectPlanSchema.nullable(),
});
const followupSchema=z.object({sourceProjectId:z.string().uuid(),requestedChange:z.string().min(1).max(8000),
    verifiedSource:z.boolean(),acceptedOriginal:z.boolean(),source:sourceSchema});
type PriorSource=z.infer<typeof followupSchema>;
export type ProjectFollowupSource=PriorSource&{technicalHistory?:Awaited<ReturnType<typeof priorTechnicalHistory>>};
const runSchema=z.object({mission_id:z.string().uuid(),project_id:z.string().uuid(),kind:z.literal('development'),
    binding:z.object({version:z.literal(1),projectId:z.string().uuid(),baseSha:sha,baselineSha:sha,
        scopeHash:z.string().regex(/^[a-f0-9]{64}$/),contractHash:z.string().regex(/^[a-f0-9]{64}$/),
        allowedPaths:z.array(z.string()).min(1),cumulativePaths:z.array(z.string()).min(1).optional(),contract:browserContract}),
    outcome:z.object({head:sha,taskId:z.string().uuid(),verification:z.record(z.unknown())}),
});

/** Historical evidence only. No provider, GitHub operation, grant or mutable task flag establishes a new acceptance. */
async function priorTechnicalHistory(value:PriorSource){
    const head=value.source.verifiedSha;if(!head)return null;
    const db=getSupabaseAdminClient();
    const {data,error}=await db.from('project_runs').select('project_id,mission_id,kind,binding,outcome')
        .eq('project_id',value.sourceProjectId).eq('kind','development').eq('outcome->>head',head)
        .order('ordinal',{ascending:false}).limit(1).maybeSingle();
    if(error)throw Error('Prior technical verification history unavailable');
    if(!data)return null;
    const r=runSchema.parse(data),b=r.binding,v=r.outcome.verification;
    const acceptance=projectAcceptanceSchema.parse(v.projectAcceptance);
    if(r.project_id!==value.sourceProjectId || b.projectId!==value.sourceProjectId || r.outcome.head!==head
        || digest(b.contract)!==b.contractHash || [v.observedHeadSha,v.testedHeadSha,v.reviewedHeadSha].some(h=>h!==head)
        || !acceptance.passed || acceptance.projectId!==b.projectId || acceptance.headSha!==head || acceptance.contractHash!==b.contractHash
        || acceptance.checks.length!==b.contract.scenarios.length || acceptance.checks.some((c,i)=>!c.passed||c.name!==b.contract.scenarios[i].name))
        throw Error('Prior technical verification source binding changed');
    const [mission,job,task]=await Promise.all([
        db.from('agent_missions').select('id,project_id,project_kind,status').eq('id',r.mission_id).maybeSingle<{id:string;project_id:string;project_kind:string;status:string}>(),
        db.from('mission_assignments').select('id,mission_id,role,status,result').eq('id',r.outcome.taskId).maybeSingle<{id:string;mission_id:string;role:string;status:string;result:{verification?:unknown}|null}>(),
        readTask(r.outcome.taskId),
    ]);
    if(mission.error||job.error||mission.data?.id!==r.mission_id||job.data?.id!==r.outcome.taskId||mission.data?.project_id!==value.sourceProjectId||mission.data?.project_kind!=='development'
        ||mission.data?.status!=='completed'||job.data?.mission_id!==r.mission_id||job.data?.role!=='development'||job.data?.status!=='completed'
        ||digest(job.data.result?.verification??null)!==digest(v)||task.id!==r.outcome.taskId
        ||task.repository_id!==value.source.repositoryId||task.repository_full_name!==value.source.repositoryFullName)
        throw Error('Prior technical verification task association changed');
    const project={projectId:b.projectId,contractHash:b.contractHash,scenarioNames:b.contract.scenarios.map(s=>s.name),
        ...(b.cumulativePaths?{packageScope:{baseSha:b.baseSha,paths:b.allowedPaths}}:{})};
    let review:Record<string,unknown>,workflowReceipt:unknown;
    if(v.reviewSettlement){
        const s=await loadRetainedReviewSettlement(task,project),reference=v.reviewSettlement as Record<string,unknown>;
        if(!s||s.candidateSha!==head||s.missionId!==r.mission_id||s.scopeHash!==b.scopeHash||s.sourceTreeSha!==v.sourceTreeSha
            ||s.receiptId!==reference.receiptId||s.authorizationId!==reference.authorizationId
            ||!s.consumed||digest(s.consumed.verification)!==digest(v))throw Error('Prior retained technical review is not the consumed source receipt');
        review={kind:'retained-final-review-settlement',receiptId:s.receiptId,authorizationId:s.authorizationId,qualification:s.qualification};
        workflowReceipt=s.workflowReceipt;
    }else{
        if(task.status!=='ready')throw Error('Prior successful workflow receipt unavailable');
        const raw=task.external.receipt as Record<string,unknown>|undefined;
        const receipt=parseCompletionReceipt(raw,task.repository_full_name!,Number(task.external.issueNumber),Number(raw?.run_id),'success',project);
        if(receipt.outcome!=='READY'||receipt.tested_head_sha!==head||receipt.reviewed_head_sha!==head
            ||receipt.pr_url!==v.pullRequest||digest(receipt.projectAcceptance)!==digest(acceptance))throw Error('Prior workflow review does not identify the retained source');
        workflowReceipt=receipt;review={kind:'successful-native-workflow',runId:receipt.run_id,checks:receipt.checks};
    }
    return {kind:'prior-source-technical-history' as const,sourceProjectId:value.sourceProjectId,developmentMissionId:r.mission_id,
        taskId:r.outcome.taskId,headSha:head,reviewedScopeHash:b.scopeHash,reviewedContractHash:b.contractHash,
        currentSourceScopeMatchesReview:value.source.approvedScopeHash===b.scopeHash,
        verificationDigest:digest(v),verification:{observedHeadSha:v.observedHeadSha,testedHeadSha:v.testedHeadSha,reviewedHeadSha:v.reviewedHeadSha,
            baseSha:v.baseSha,sourceTreeSha:v.sourceTreeSha,projectAcceptance:acceptance,validation:v.validation},
        review,workflowReceipt,acceptsChangedCode:false as const,authorizesChild:false as const,
        note:'Retained successful technical verification/review applies only to this exact historical commit and recorded scope. Do not purchase a repeat review of that unchanged original. Preserve its receipt, including any BLOCKED outer workflow. This is not whole-project, visual, or child acceptance. Independently test and review all new changes against the new approved scope; a different candidate cannot reuse this verdict as its own.'};
}

/** Read only the immutable, owner/chat/repository-bound server checkpoint. */
export async function loadProjectFollowupSource(p:Project):Promise<ProjectFollowupSource|null>{
    const raw=await projectRpc<unknown>('project_followup_source',{p_project:p.id});
    if(raw==null)return null;
    const value=followupSchema.parse(raw),s=value.source;
    if(value.sourceProjectId===p.id || s.repositoryId!==p.repository_id || p.repository_full_name!==null && s.repositoryFullName!==p.repository_full_name || s.profile!==(p.profile??'software'))
        throw Error('Follow-up source does not match the saved project repository/profile');
    if(value.acceptedOriginal && (!value.verifiedSource || s.status!=='completed')) throw Error('Follow-up acceptance evidence is inconsistent');
    return {...value,technicalHistory:await priorTechnicalHistory(value)};
}

/** Retain a legitimate partial increment even when final delivery was not accepted. */
export function projectFollowupBaseline(value:ProjectFollowupSource):string {
    const head=value.source.verifiedSha??value.source.baselineSha;
    if(!head)throw Error('Follow-up source has no exact retained commit; main cannot replace it');
    return head;
}

type Row=Record<string,unknown>;
const row=(value:unknown):Row|null=>value&&typeof value==='object'&&!Array.isArray(value)?value as Row:null;
/** The same record without the checks and screens that passed. */
const unpassed=(value:unknown):unknown=>Array.isArray(value)?value.filter(item=>row(item)?.passed!==true).map(unpassed)
    :row(value)?Object.fromEntries(Object.entries(value as Row).map(([key,item])=>[key,unpassed(item)])):value;
/** Shorter forms of the complete evidence, the longest first: without what this mission or the plan itself states as
 * well, then without the steps of the engine scenarios, at last without those of the browser scenarios. */
function shorterEvidence(complete:Row,plan:ProjectPlan|null,ownObjective:string):Row[]{
    const stated=['objective','clarifications','requestedChange'].filter(key=>complete[key]&&ownObjective.includes(String(complete[key])));
    const short:Row={...Object.fromEntries(Object.entries(complete).filter(([key])=>!stated.includes(key))),
        preview:unpassed(complete.preview),technicalHistory:unpassed(row(priorTechnicalEvidence({priorProject:complete}).priorProject)?.technicalHistory),
        shorterForm:'This start has no room for the complete record of the prior project, which stays saved there. This form leaves out what this mission states itself and every check and screen that passed, and says how many steps a scenario has where it does not show them. Every requirement, rule, path and scenario name is complete.'};
    if(!plan)return [short];
    const view=specificationView(plan),without=(kinds:string[]):Row=>{
        const bare=<T>(kind:string,scenario:T):T=>kinds.includes(kind)&&Array.isArray(row(scenario)?.steps)?stepsNotShown(scenario as T&{steps:unknown[]}) as T:scenario;
        return {...short,savedSpecification:{...row(complete.savedSpecification),finalContract:{...plan.finalContract,scenarios:plan.finalContract.scenarios.map(scenario=>bare('browser',scenario))},
            ...(view.game?{game:{...view.game,acceptance:{...view.game.acceptance,scenarios:view.game.acceptance.scenarios.map((scenario:Row)=>bare(String(scenario.kind),scenario))}}}:{})}};
    };
    return [without([]),...(plan.game?[without(['model'])]:[]),without(['model','browser'])];
}
/** The evidence of the predecessor in every form that a start may take from it, the longest first. */
export function projectFollowupPlanningEvidence(value:ProjectFollowupSource,ownObjective:string){
    const s=value.source, spec=s.spec;
    const evidence={
        sourceProjectId:value.sourceProjectId,requestedChange:value.requestedChange,
        sourceStatus:s.status,acceptedOriginal:value.acceptedOriginal,verifiedSource:value.verifiedSource,
        objective:s.objective,clarifications:s.clarifications,
        repository:{id:s.repositoryId,fullName:s.repositoryFullName},
        source:{baselineSha:s.baselineSha,verifiedSha:s.verifiedSha,startingCommit:projectFollowupBaseline(value)},
        approvedScopeHash:s.approvedScopeHash,preview:s.preview,
        technicalHistory:value.technicalHistory??null,
        ...(spec?{savedSpecification:{scopeApproved:Boolean(s.approvedScopeHash&&s.approvalHash===s.approvedScopeHash),name:spec.name,summary:spec.summary,requirements:spec.requirements,
            allowedPaths:spec.allowedPaths,finalContractHash:digest(spec.finalContract),finalContract:spec.finalContract,
            ...(spec.game?{game:spec.game}:{})}}:{}),
        note:'Prior project source and requirements are planning evidence only. A saved specification is approved only when scopeApproved is true. Preserve its implementation paths and original requirements while applying the requested change. Resolve only material new ambiguities; do not re-research already source-grounded rules. Unaccepted original work remains unaccepted. Historical scope, budget, browser results and acceptance do not authorize or verify this new objective; obtain its own financial and exact scope approval, implementation and independent acceptance.',
    };
    const limit=24000,size=(form:Row)=>JSON.stringify(form).length,forms=[evidence,...shorterEvidence(evidence,spec,ownObjective)],fitting=forms.filter(form=>size(form)<=limit);
    // The stop that follows states both numbers.
    if(!fitting.length)throw Object.assign(Error('Prior project evidence exceeds its bounded planning input; original requirements were not truncated'),{chars:Math.min(...forms.map(size)),limit});
    return fitting;
}
