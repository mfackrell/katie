import { getSupabaseAdminClient } from '@/lib/data/supabase/admin';
import { rpc, readMission } from '@/lib/missions/store';
import type { ProjectPlan } from './contract';
import { ownerChange, type StoredDefinition } from './definition-of-done';
export type BrowserContract = ProjectPlan['finalContract'];
export type Context = {
    organizationVersion?:number;
    /** Authoritative owner-authored outcome, not model-generated expansion. */
    originalUserOutcome?: string;
    approvedMilestone?: {title:string;summary?:string;instruction:string;requirements:unknown;allowedPaths:string[];unresolvedFindings?:string;definitionOfDone?:Record<string,unknown>};
    game?: ProjectPlan['game'];
    gameFinal?: boolean;
    version: 1;
    projectId: string;
    baseSha: string;
    baselineSha: string;
    allowedPaths: string[];
    cumulativePaths?: string[];
    contractHash: string;
    contract: BrowserContract;
    scopeHash: string;
};
export type Project = {
    profile?: 'software'|'game';
    organization_version?:number;
    id: string;
    actor_id: string;
    chat_id: string;
    objective: string;
    clarifications: string;
    repository_id: string | null;
    repository_full_name: string | null;
    status: string;
    phase: string;
    spec: ProjectPlan | null;
    approval_hash: string | null;
    approved_hash: string | null;
    baseline_sha: string | null;
    verified_sha: string | null;
    preview: {
        url: string;
        headSha: string;
        deploymentId:number;
        statusId:number;
        browserAcceptance?:{passed:boolean;headSha:string;deploymentId:number;contractHash:string;url:string};
    } | null;
    milestone_index: number;
    cycles: number;
    max_cycles: number;
    max_missions: number;
    token_allowance: number; // Enforced authorization, not the resource forecast
    estimated_tokens?: number | null;
    estimate_rationale?: string | null;
    estimate_updated_at?: string | null;
    budget_authorization_source?: 'legacy_default'|'user_approved'|'policy';
    deadline: string;
    active_mission_id: string | null;
    lease: string;
    detail: string | null;
    result: string | null;
    completion_contract?: { version: number; ownerAgentId: string; outcome: string; scopeHash: string | null; stoppingCondition: string };
    impediment?: { kind: 'failed' | 'blocked'; step: string; impediment: string; attempted: string[]; minimumAction: string; heldFailure?: boolean } | null;
};
export type Run = {
    created_at: string;
    mission_id: string;
    kind: string;
    ordinal: number;
    milestone_index: number;
    binding: Context | null;
    outcome: Record<string, unknown> | null;
};
export const projectRpc = rpc;
export async function projectForChat(actor: string, chat: string) { const { data, error } = await getSupabaseAdminClient().from('work_projects').select('*').eq('actor_id', actor).eq('chat_id', chat).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1); if (error)
    throw Error('Project history unavailable'); return (data?.[0] ?? null) as Project | null; }
export async function projectRuns(id: string) { const { data, error } = await getSupabaseAdminClient().from('project_runs').select('*').eq('project_id', id).order('ordinal', { ascending: true }); if (error)
    throw Error('Project milestones unavailable'); return (data ?? []) as Run[]; }
/** The approved plan of a project, for a development that cites it. The cause stays in the text: it decides about a retry. */
export async function approvedPlan(id: string): Promise<ProjectPlan | null> { const { data, error } = await getSupabaseAdminClient().from('work_projects').select('spec').eq('id', id).maybeSingle<{ spec: ProjectPlan | null }>(); if (error)
    throw Error('Approved plan unavailable: ' + error.message); return data?.spec ?? null; }
/** The findings a repair started with. A start that an earlier version saved holds the last detail of its project there, whatever it was. */
async function unresolvedFindings(missionId: string): Promise<string | null> { const { data, error } = await getSupabaseAdminClient().from('agent_missions').select('project_evidence').eq('id', missionId).maybeSingle<{ project_evidence: { approvedMilestone?: { unresolvedFindings?: unknown } } | null }>(); if (error)
    throw Error('Saved development evidence unavailable'); const findings = data?.project_evidence?.approvedMilestone?.unresolvedFindings; return typeof findings === 'string' && /^(?:TARGETED REPAIR ONLY|Actual deployed browser acceptance failed)\./.test(findings) ? findings : null; }
/**
 * The frozen definition of done, for the coder and the reviewer of the run. Production is judged by it, so a repair that
 * reads only what failed can break what passed. The criteria and the live checks are given as they are, never shortened.
 */
async function definitionForCoding(projectId: string): Promise<Record<string, unknown> | null> { const { data, error } = await getSupabaseAdminClient().from('project_definitions').select('definition,source,owner_message').eq('project_id', projectId).order('version', { ascending: false }).limit(1).maybeSingle<StoredDefinition>(); if (error)
    throw Error('Definition of done unavailable: ' + error.message); if (!data)
    return null; const changed = ownerChange(data); return { rule: 'Frozen. After the release every criterion and every live check here must hold on production, also those that pass today. No change may break, weaken or work around one; a check that reads an answer of the server fixes the shape of that answer.', ...(changed ? { ownerChange: changed } : {}), outcomes: data.definition.outcomes.map(o => o.criteria), live: data.definition.live }; }
export async function getDevelopmentProjectContext(jobId: string, forDispatch = false): Promise<Context | null> { const db = getSupabaseAdminClient(); const { data: j, error: e } = await db.from('mission_assignments').select('mission_id').eq('id', jobId).maybeSingle<{
    mission_id: string;
}>(); if (e)
    throw Error('Project assignment binding unavailable'); if (!j)
    return null; const { data: r, error: re } = await db.from('project_runs').select('*').eq('mission_id', j.mission_id).maybeSingle<Run>(); if (re)
    throw Error('Project cycle binding unavailable'); if (!r?.binding)
    return null; const { data: p, error: pe } = await db.from('work_projects').select('*').eq('id', r.binding.projectId).maybeSingle<Project>(); if (pe || !p || forDispatch && (!p.approved_hash || p.approved_hash !== p.approval_hash || p.approved_hash !== r.binding.scopeHash || p.status !== 'running' || p.active_mission_id !== r.mission_id))
    throw Error('Approved project scope is unavailable or changed');
    if(forDispatch&&p.profile==='game'&&!await projectRpc<boolean>('game_project_specialist_valid',{p_id:p.id}))throw Error('Pinned game specialist changed before dispatch');
    // The objective of a coding assignment names the approved milestone and the findings of a repair. The coder reads both here.
    const spec=p.spec,stage=spec&&p.approved_hash===p.approval_hash?spec.milestones[r.milestone_index]:undefined,findings=stage?await unresolvedFindings(j.mission_id):null,definitionOfDone=stage?await definitionForCoding(p.id):null;
    return {...r.binding,...(p.organization_version===1?{organizationVersion:1}:{}),...(spec&&stage?{originalUserOutcome:`ORIGINAL USER OUTCOME (authoritative):\n${p.objective}\n${p.clarifications}`,approvedMilestone:{title:stage.title,...(p.profile==='game'?{}:{summary:spec.summary}),instruction:stage.instruction,requirements:spec.requirements,allowedPaths:spec.allowedPaths,...(findings?{unresolvedFindings:findings}:{}),...(definitionOfDone?{definitionOfDone}:{})}}:{}),...(p.profile==='game'&&spec?.game?{game:spec.game,gameFinal:r.milestone_index===spec.milestones.length-1}:{})}; }
export const acceptanceBinding = (c: Context) => ({ projectId: c.projectId, contractHash: c.contractHash, scenarioNames: c.contract.scenarios.map(s => s.name),...(c.cumulativePaths?{packageScope:{baseSha:c.baseSha,paths:c.allowedPaths}}:{}) });
export async function milestoneEvidence(runs: Run[]) { const result = []; for (const r of runs.filter(r => r.outcome)) {
    const { mission } = await readMission(r.mission_id);
    result.push({ phase: r.kind, index: r.milestone_index, result: mission.result, missionStatus:mission.status,evidence: r.outcome });
} return result; }
