import {z} from 'zod';
import {projectPlanSchema,digest} from './contract';
import {projectRpc,type Project} from './store';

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
export type ProjectFollowupSource=z.infer<typeof followupSchema>;

/** Read only the immutable, owner/chat/repository-bound server checkpoint. */
export async function loadProjectFollowupSource(p:Project):Promise<ProjectFollowupSource|null>{
    const raw=await projectRpc<unknown>('project_followup_source',{p_project:p.id});
    if(raw==null)return null;
    const value=followupSchema.parse(raw),s=value.source;
    if(value.sourceProjectId===p.id || s.repositoryId!==p.repository_id || p.repository_full_name!==null && s.repositoryFullName!==p.repository_full_name || s.profile!==(p.profile??'software'))
        throw Error('Follow-up source does not match the saved project repository/profile');
    if(value.acceptedOriginal && (!value.verifiedSource || s.status!=='completed')) throw Error('Follow-up acceptance evidence is inconsistent');
    return value;
}

/** Retain a legitimate partial increment even when final delivery was not accepted. */
export function projectFollowupBaseline(value:ProjectFollowupSource):string {
    const head=value.source.verifiedSha??value.source.baselineSha;
    if(!head)throw Error('Follow-up source has no exact retained commit; main cannot replace it');
    return head;
}

export function projectFollowupPlanningEvidence(value:ProjectFollowupSource){
    const s=value.source, spec=s.spec;
    const evidence={
        sourceProjectId:value.sourceProjectId,requestedChange:value.requestedChange,
        sourceStatus:s.status,acceptedOriginal:value.acceptedOriginal,verifiedSource:value.verifiedSource,
        objective:s.objective,clarifications:s.clarifications,
        repository:{id:s.repositoryId,fullName:s.repositoryFullName},
        source:{baselineSha:s.baselineSha,verifiedSha:s.verifiedSha,startingCommit:projectFollowupBaseline(value)},
        approvedScopeHash:s.approvedScopeHash,preview:s.preview,
        ...(spec?{savedSpecification:{scopeApproved:Boolean(s.approvedScopeHash&&s.approvalHash===s.approvedScopeHash),name:spec.name,summary:spec.summary,requirements:spec.requirements,
            allowedPaths:spec.allowedPaths,finalContractHash:digest(spec.finalContract),finalContract:spec.finalContract,
            ...(spec.game?{game:spec.game}:{})}}:{}),
        note:'Prior project source and requirements are planning evidence only. A saved specification is approved only when scopeApproved is true. Preserve its implementation paths and original requirements while applying the requested change. Resolve only material new ambiguities; do not re-research already source-grounded rules. Unaccepted original work remains unaccepted. Historical scope, budget, browser results and acceptance do not authorize or verify this new objective; obtain its own financial and exact scope approval, implementation and independent acceptance.',
    };
    if(JSON.stringify(evidence).length>24000)throw Error('Prior project evidence exceeds its bounded planning input; original requirements were not truncated');
    return evidence;
}
