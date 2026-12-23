import {projectVisualAcceptance,boundAssessmentVisualReview,type AcceptedAssessmentVisualContext} from './visual-acceptance';
import {loadFullBenchmarkBinding} from '../../scripts/benchmark/full-project-gate.mjs';
import {advanceDeployedPreview,verifyDeployedPreview,PreviewAccessUnavailable} from '@/lib/projects/preview';
import {databaseAcceptanceStore} from './deployed-acceptance';
import { Octokit } from '@octokit/rest';
import { getSupabaseAdminClient } from '@/lib/data/supabase/admin';
import { readMission } from '@/lib/missions/store';
import { readTask } from '@/lib/agents/store';
import { developmentPreview, dispatchOwnerRenewedNativeDevelopment, maintainDeliveryAuthorizations, recoverUnusedNativeStartup, projectAcceptanceSchema, reconcileDevelopment, retryImmutableProjectVerification, loadRetainedReviewSettlement, retainedDevelopmentEvidence } from '@/lib/agents/development';
import { parseJSON } from '@/lib/missions/types';
import { validateProjectPlan, digest, projectPlanSchema, singleIncrement } from './contract';
import {projectAssessmentEvidence} from './game-evidence';
import {loadProjectFollowupSource,projectFollowupBaseline,projectFollowupPlanningEvidence} from './followup';
import {loadSpecificationRecovery,specificationProjectAdmission,specificationRecoveryKey} from './specification-recovery';
import {estimateProjectResources} from './resource-forecast.mjs';
import {enrichResourceForecast} from './resource-economics.mjs';
import {provisionalSpecialistPlan} from './specialist-resource-plan.mjs';
import {runSpecialistResourceBatch} from './specialist-dispatch';
import {announceBlockedRecoveryResources} from './recovery-budget';
import {recoverSpecificationRoute} from './specification-route-recovery';
import { projectRpc, projectRuns, milestoneEvidence, acceptanceBinding, getDevelopmentProjectContext, type Project, type Run } from './store';
import {FINDINGS_ROOM,StartCapacityUnavailable,assessmentObjective,developmentStart,measureStart,packFindings,planCapacity,projectSource,researchObjective,savedProject,specificationObjective,startCapacityDetail,startCapacityStatement,withRoom,type StartCapacity,type StartCheck,type StartDb,type StartKind} from './start-capacity';
import { projectClosure, projectImpediment, assertProjectAssessmentBinding } from './completion';
import {runProjectRelease} from './release';
import {resumeStandingProjects,type StandingDb,type StandingStart} from './standing-authorization';
import {preflightManagementContext} from './management-context-preflight';
import {organizationProjectEvidence} from './organization';
// What only the tools of the current format can judge. Older tools refuse such a plan, or pass over what they do not know.
const needsCurrentTools=(plan:NonNullable<Project['spec']>)=>plan.game?.acceptance?.schemaVersion===2||[plan.finalContract,...plan.milestones.map(m=>m.contract)].some(c=>c.firstscreen);
/** `plan` is the plan that is about to be coded: the target must have the tools that verify it. */
export async function baseline(p: Project, providerControlled=false, plan: Project['spec']=null) {
 let fullBaseline:string|null=null;
 if(!providerControlled&&p.profile==='game'){
  const binding=await loadFullBenchmarkBinding(getSupabaseAdminClient(),p.id,process.env);
  if(binding){
   if(!/^[a-f0-9]{40}$/.test(binding.baseline_sha)||!/^[a-f0-9]{64}$/.test(binding.benchmark_contract_hash)||binding.model!=='gpt-5.3-codex')throw Error('Full benchmark frozen project binding is invalid');
   if(p.baseline_sha&&p.baseline_sha!==binding.baseline_sha)throw Error('Full benchmark baseline differs from the saved project baseline');
   fullBaseline=binding.baseline_sha;
  }
 }
 if (!p.repository_id)
    return null; const { data: r, error } = await getSupabaseAdminClient().from('repo_sync_runs').select('repository_full_name').eq('id', p.repository_id).maybeSingle<{
    repository_full_name: string;
}>(); if (error || !r || !/^[-\w.]+\/[-\w.]+$/.test(r.repository_full_name))
    throw Error('Connected target repository unavailable'); if(!(process.env.PROJECT_PREVIEW_REPOSITORIES??'').split(',').map(s=>s.trim().toLowerCase()).includes(r.repository_full_name.toLowerCase()))throw Error('This target needs an explicitly configured credential-free Preview environment before project coding can be approved'); const [owner, repo] = r.repository_full_name.split('/'); const gh = new Octokit({ auth: process.env.GITHUB_TOKEN ?? process.env.GITHUB_PAT ?? process.env.GH_TOKEN, request: { timeout: 15000 } }); const m = await gh.repos.get({ owner, repo }); if (m.data.default_branch !== 'main')
    throw Error('The connected project target must use the existing main-branch autonomous workflow'); const user = await gh.users.getAuthenticated(); if (user.data.type !== 'User' || m.data.owner.type !== 'User' || user.data.login.toLowerCase() !== owner.toLowerCase())
    throw Error('The project target must be owned by the existing authenticated human GitHub owner'); const workflow = await gh.repos.getContent({ owner, repo, path: '.github/workflows/autonomous-development.yml', ref: 'main' }); if (Array.isArray(workflow.data) || !('content' in workflow.data))
    throw Error('Target project workflow is unavailable'); const source = Buffer.from(workflow.data.content, 'base64').toString('utf8'); if (!source.includes('project-browser-check.mjs') || !source.includes('projectAcceptance'))
    throw Error('The target repository needs the versioned project execution integration before coding can be approved');
 const content=(file:Awaited<ReturnType<typeof gh.repos.getContent>>)=>{if(Array.isArray(file.data)||!('content' in file.data))throw Error('Target game verification tools unavailable before coding approval');return Buffer.from(file.data.content,'base64').toString('utf8');};
 const tools:{context?:string;rules?:string}={};
 if(p.profile==='game'){
  if(!source.includes('project-game-check.mjs')||!source.includes('project-game-rules.mjs'))throw Error('The target repository needs the versioned game model/context integration before coding can be approved');
  const [contextTool,ciTool,modelTool,rulesTool]=await Promise.all(['scripts/project-context.mjs','scripts/project-ci.mjs','scripts/project-game-check.mjs','scripts/project-game-rules.mjs'].map(path=>gh.repos.getContent({owner,repo,path,ref:'main'}))).catch(()=>{throw Error('Target requires all versioned game verification tools before coding approval');});
  if(!/export const GAME_PROJECT_CONTEXT_VERSION\s*=\s*1\s*;/.test(content(contextTool))||!content(ciTool).includes('checkGameModel(context,root,dependencies)')||!content(modelTool).includes('runGameModelAcceptance')||!content(rulesTool).includes('export function validateGameAcceptance')||!content(rulesTool).includes('export function runGameModelAcceptance'))throw Error('Target game acceptance tools are incompatible; upgrade the connected target before coding approval');
  Object.assign(tools,{context:content(contextTool),rules:content(rulesTool)});
 }
 if(plan&&needsCurrentTools(plan)){
  // The new tools come to the target in one release, and each part names itself in its own file.
  tools.context??=content(await gh.repos.getContent({owner,repo,path:'scripts/project-context.mjs',ref:'main'}));
  if(!/export const FIRST_SCREEN_VERSION\s*=\s*1\s*;/.test(tools.context)||!source.includes('project-game-probe.mjs')
   ||tools.rules!==undefined&&!/export const GAME_ACCEPTANCE_VERSIONS\s*=\s*Object\.freeze\(\[[^\]]*\b2\b[^\]]*\]\)/.test(tools.rules))
   throw Error('Target verification tools are older than this plan and cannot judge its first screen, game positions or computer player; upgrade the connected target before coding starts');
 }
 const followup=await loadProjectFollowupSource(p);
 if(followup){
  if(followup.source.repositoryFullName?.toLowerCase()!==r.repository_full_name.toLowerCase())throw Error('Follow-up source repository differs from the connected target');
  const pinned=projectFollowupBaseline(followup);
  if(p.baseline_sha&&p.baseline_sha!==pinned || fullBaseline&&fullBaseline!==pinned)throw Error('Follow-up baseline differs from the immutable source');
  const commit=await gh.repos.getCommit({owner,repo,ref:pinned});
  if(commit.data.sha!==pinned)throw Error('Exact follow-up source commit is unavailable');
  return pinned;
 }
 if(p.verified_sha&&p.baseline_sha)return p.baseline_sha;if(fullBaseline)return fullBaseline;const b = await gh.repos.getBranch({ owner, repo, branch: 'main' }); return b.data.commit.sha; }
// The instruction of a mission holds 12,000 characters, and the planning text below needs up to 3,200 of them. When the rest is longer, the direction and
// the accepted results move to the evidence of the mission, and with them the owner's clarifications when these words alone need the room. Evidence is
// limited too: a direction and results that are too long for it are shortened, the owner's words never.
const PLANNING_SOURCE_CHARACTERS=8500;
function planningEvidence(p: Project, organization: Awaited<ReturnType<typeof organizationProjectEvidence>>) {
    const short=(value:unknown,room:number)=>{const text=JSON.stringify(value??null);return text.length<=room?value??null:text.slice(0,room)+'...';};
    const components=(organization.acceptedComponents??[]) as unknown[];
    const outcome=`ORIGINAL USER OUTCOME (must remain authoritative):\n${p.objective}`,strategy='\nDIRECTOR STRATEGY AND ACCEPTED COMPONENT EVIDENCE: supplied in projectEvidence.organization (data, within original scope).';
    const separate=outcome.length+p.clarifications.length+strategy.length+1>PLANNING_SOURCE_CHARACTERS;
    return {source:outcome+(separate?'\nThe later clarifications of the owner are supplied complete in projectEvidence.ownerClarifications. They are as authoritative as this outcome.':'\n'+p.clarifications)+strategy,
        evidence:{organization:{direction:short(organization.direction,6000),acceptedComponents:components.map(c=>short(c,Math.floor(6000/components.length)))},
            ...(separate?{ownerClarifications:p.clarifications}:{})}};
}
// The database verifies a failed final assessment or deployed check against its
// stored result, derives and bounds the findings, and reopens the one accepted
// package that carries the verified head; otherwise it names the limit.
type IndependentFailureReopen = { reopened?: boolean; limit?: unknown; packageId?: string; managerId?: string };
function packageRepairUnavailable(limit: unknown) {
    return 'Final package repair unavailable within its bounded authority: ' + (typeof limit === 'string' && limit ? limit : 'no bounded repair remains')
        + '. Saved work, findings and usage records are retained.';
}

const startDb = () => getSupabaseAdminClient() as unknown as StartDb;

type Continuation={id:string;plan_hash:string;deadline:string;plan:{version?:number;lifecycleProposalId?:string;capacityRenewal?:boolean;cumulativeTokenCap?:number;kind?:string;developmentRemainingTokens?:number;developmentSpentTokens?:number;specificationTokens:number;developmentTokens:number;assessmentTokens:number;additionalTokenCap:number}};
async function activeContinuation(p: Project, providerControlled: boolean): Promise<Continuation | null> {
    if(providerControlled||p.profile!=='game'||process.env.KATIE_FULL_BENCHMARK_ENVIRONMENT!=='production'||!await loadFullBenchmarkBinding(getSupabaseAdminClient(),p.id,process.env))return null;
    return projectRpc<Continuation|null>('benchmark_active_full_continuation',{p_project:p.id});
}
const continuationEvidence = (continuation: Continuation | null) => continuation?{benchmarkContinuationId:continuation.id,benchmarkContinuationPlanHash:continuation.plan_hash}:{};

// The findings of a repair that is due and has not started: the newest start or
// repair event of the project is a repair of this scope and milestone. The text
// of the project detail is no source for them, because a stop replaces it.
async function pendingFindings(p: Project, runs: Run[]): Promise<string[] | null> {
    // Only an attempt at this milestone can have been repaired.
    if (!runs.some(r => r.kind === 'development' && r.milestone_index === p.milestone_index)) return null;
    const {data,error}=await getSupabaseAdminClient().from('project_events').select('event,data').eq('project_id',p.id)
        .in('event',['retry','child']).order('created_at',{ascending:false}).limit(1);
    if(error)throw new StartCapacityUnavailable('the findings of the pending repair could not be read');
    const latest=(data as Array<{event:string;data:{scopeHash?:unknown;milestoneIndex?:unknown;findings?:unknown;detail?:unknown}|null}>|null)?.[0];
    if(latest?.event!=='retry'||latest.data?.scopeHash!==p.approved_hash||latest.data.milestoneIndex!==p.milestone_index)return null;
    const text=(value:unknown)=>(typeof value==='string'?value:JSON.stringify(value)??'').trim();
    const findings=(Array.isArray(latest.data.findings)?latest.data.findings:[latest.data.findings??latest.data.detail]).map(text).filter(Boolean);
    return findings.length?findings:null;
}
// The coding start the project waits for, complete and measured. Its findings
// are packed into the room that the same start leaves for them.
async function pendingDevelopmentStart(p: Project, runs: Run[], source: string, continuation: Continuation | null) {
    const findings=await pendingFindings(p,runs);
    return withRoom(startDb(),p,source,async text=>{
        const compose=(findings:string|null)=>{const start=developmentStart(p,text,findings);return {objective:start.objective,evidence:{...start.evidence,...continuationEvidence(continuation)}};};
        const measure=(start:ReturnType<typeof compose>)=>measureStart(startDb(),p,'development',start.objective,start.evidence);
        const start=compose(findings?packFindings(findings,await measure(compose('x'.repeat(FINDINGS_ROOM)))):null);
        return {...start,capacity:await measure(start)};
    },start=>start.capacity.fits);
}

async function advance(p: Project) {
    const providerControlled=p.organization_version===1
      &&await projectRpc<boolean>('project_provider_mode',{p_project:p.id});
    if(p.organization_version===1){
      const management=await projectRpc<{blocked?:string;detail?:string;handled?:boolean}|null>('project_org_schedule',{p_project:p.id,p_lease:p.lease});
      if(management?.handled)return;
      if(management){
        await projectRpc('finish_work_project',{p_id:p.id,p_lease:p.lease,p_action:management.blocked?'block':'wait',p_data:{detail:management.blocked??management.detail??'Delegated organization management is progressing.'}});
        return;
      }
    }
    const finish = (action: string, data: Record<string, unknown> = {}) => projectRpc<boolean>('finish_work_project', { p_id: p.id, p_lease: p.lease, p_action: action, p_data: ['block','input'].includes(action) ? {...data, impediment: data.impediment ?? projectImpediment(p,String(data.detail??'Required evidence unavailable'))} : data });
    // Where usage is only recorded (project_usage_metered), no figure below stops the project, and its plan is revised until it is approved.
    const isCovered=async()=>!providerControlled&&p.organization_version===1&&await projectRpc<boolean>('project_usage_metered',{p_project:p.id})===true;
    // A start or a plan that does not fit is a named stop with its numbers. It
    // is measured again before it is lifted.
    const tooLarge = (capacity: StartCapacity) => {
        const detail=startCapacityDetail(capacity);
        return finish('block',{detail,capacity,impediment:projectImpediment(p,detail,['Measured the complete start against the limits that the database enforces.'],'Shorten the text that the start carries, or add capacity for it. No requirement is removed to make it fit.')});
    };
    // Two parts of a start are refused by their own builders when they alone are too large: the predecessor of a
    // follow-up project and the receipts of the finished work. That is the same stop. They are never cut to fit.
    const refusedForSize = (error: unknown, name: StartCheck['name']) => {
        const {chars,limit}=error as {chars?:unknown;limit?:unknown};
        if(typeof chars!=='number'||typeof limit!=='number')throw error;
        return tooLarge({version:1,fits:false,checks:[{name,chars,limit}]});
    };
    const runs = await projectRuns(p.id);
    const visualGate=async(verification:unknown,preflight=false)=>{
      const context=preflight&&providerControlled?await projectRpc<AcceptedAssessmentVisualContext|null>('project_org_accepted_assessment_visual_context',{p_project:p.id}):null;
      const checked=await projectVisualAcceptance(p,verification,context,databaseAcceptanceStore(projectRpc));
      // Capture still in progress across ticks (or retrying an infrastructure fault): wait, never block.
      if(checked.waiting){await finish('wait',{detail:checked.detail});return checked;}
      if(!checked.passed&&!checked.pendingAssessmentReview)await finish('block',{detail:checked.detail,visualAcceptance:checked.visualAcceptance,...(checked.infrastructure?{infrastructure:checked.infrastructure}:{}),
        impediment:projectImpediment(p,checked.detail,['Inspected the exact current deployed visual matrix and saved native screenshot-review receipt.'],'Resolve the documented visual failure or missing independent screenshot evidence within existing project authority. Additional scope, retries or budget are not authorized by this check.')});
      return checked;
    };
    let assessmentVisual:Awaited<ReturnType<typeof projectVisualAcceptance>>|null=null;
    const game=p.profile==='game';
    const continuation=await activeContinuation(p,providerControlled);
    let source=await projectSource(p,providerControlled);
    if (p.active_mission_id) {
        const current = await readMission(p.active_mission_id);
        const m = current.mission;
        // A management session that committed its decisions after this pass had claimed the project gave it back to the mission it decided
        // about. Its result is no plan and no report: the next pass reads that mission.
        if (!providerControlled && p.organization_version === 1 && (m.project_kind === 'management' || m.project_kind === 'organization_work')) {
            await finish('wait', { detail: 'Delegated organization management is progressing.' });
            return;
        }
        if (m.status === 'awaiting_approval') {
            // Never try to modify an admitted signed package assignment.
            if(typeof (m.project_evidence as {packageExecutionAuthorizationId?:unknown}|null)?.packageExecutionAuthorizationId==='string')throw Error('Signed package development is stranded in obsolete approval state');
            const r = runs.find(r => r.mission_id === m.id);
            if (!r?.binding || p.approved_hash !== p.approval_hash)
                throw Error('Coding requires the exact approved project scope');
            for (const j of current.jobs.filter(j => j.status === 'awaiting_approval'))
                await projectRpc('control_mission', { p_id: m.id, p_action: 'approve', p_job: j.id });
            await finish('wait', { detail: 'Approved milestone handed to the existing independent GitHub workflow.' });
            return;
        }
        if (m.status === 'blocked' || m.status === 'stopped') {
            const essential = current.jobs.map(j => j.result?.clarification).find(c => c && typeof c === 'object' && (c as {
                essential?: boolean;
            }).essential) as {
                question?: string;
            } | undefined;
            if (essential && !p.approved_hash) {
                const question=essential.question ?? 'A concrete project decision is required before continuing.';
                await finish('input', { detail:question, impediment:projectImpediment(p,question,['Examined the independent review and its essential missing fact.'],question) });
                return;
            }
            // Verification infrastructure failures must not spend another coding
            // cycle. Re-dispatch independent tests/review for the exact saved PR
            // head; keep the original mission and approval.
            if(!providerControlled&&p.phase==='development'&&m.status==='blocked'){
                const failedDevelopment=current.jobs.find(j=>j.role==='development'&&j.status==='failed');
                if(failedDevelopment){
                    try {
                        const task=await readTask(failedDevelopment.id);
                        if(await retryImmutableProjectVerification(task,p))return;
                    } catch(error) {
                        console.error('[Projects] Immutable re-verification unavailable',error instanceof Error?error.message:'Unknown error');
                        // Do not silently create another coding attempt on
                        // verification dispatch failure.
                    }
                }
            }
            const failedCoordinator=current.jobs.find(j=>j.status==='failed'&&j.role!=='development');
            // In organization projects the responsible manager first decides a
            // failed job's one bounded rerun; the project waits for that decision.
            if(failedCoordinator&&p.organization_version===1&&!providerControlled&&await projectRpc<boolean>('project_org_manager_attention',{p_mission:m.id})){
                await finish('wait',{detail:'A failed '+p.phase+' assignment waits for its responsible manager\'s bounded decision.'});return;
            }
            if(failedCoordinator){await finish('block',{detail:'The '+p.phase+' worker failed before its result could be verified: '+String(failedCoordinator.result?.detail??failedCoordinator.detail??'Unknown coordinator failure')+'. Prior work and charges remain saved; this is not evidence that the implementation needs another coding job.'});return;}
            const reviews = current.jobs.filter(j => j.role === 'review');
            const findings = reviews.flatMap(j => {
                const r = j.result as Record<string, unknown> | null | undefined;
                const structured = r?.findings;
                if (Array.isArray(structured)) return structured.map(f => typeof f === 'string' ? f : (f && typeof f === 'object' && typeof (f as Record<string,unknown>).detail === 'string' ? (f as Record<string,unknown>).detail as string : '')).filter(Boolean);
                // Independent reviewer receipts store failed acceptance checks,
                // not necessarily a single summary. Give repairs the exact failed
                // evidence rather than asking the implementer to re-research.
                if (Array.isArray(r?.checks)) {
                    const failed = r.checks.filter(c => c && typeof c === 'object' && (c as Record<string,unknown>).passed === false)
                        .map(c => String((c as Record<string,unknown>).id ?? 'check') + ': ' + String((c as Record<string,unknown>).evidence ?? 'Failed acceptance check'));
                    if (failed.length) return failed;
                }
                return typeof r?.summary === 'string' ? [r.summary] : j.detail ? [j.detail] : [];
            }).map(s => s.trim()).filter(Boolean);
            const notes = findings.join('\n');
            const repairIndex = Math.min(p.milestone_index, (p.spec?.milestones.length ?? 1)-1);
            const currentStage = p.spec?.milestones[repairIndex];
            const attempts = runs.filter(r => r.kind === 'development' && r.milestone_index === repairIndex).length;
            // A completed final assessment can expose an implementation defect
            // after browser acceptance. Reuse the existing final-increment repair,
            // but never interpret a coordinator failure or optional advice as one.
            const finalRun = [...runs].reverse().find(r => r.kind === 'development' &&
                r.milestone_index === repairIndex && r.outcome?.head === p.verified_sha &&
                r.binding?.scopeHash === p.approved_hash);
            const assessmentReview = [...reviews].reverse().find(j => j.status === 'completed');
            const assessmentChecks = assessmentReview?.result?.checks;
            const assessmentFindings = Array.isArray(assessmentChecks) ? assessmentChecks
                .filter(c => c && typeof c === 'object' && (c as Record<string,unknown>).passed === false)
                .map(c => String((c as Record<string,unknown>).id) + ': ' + String((c as Record<string,unknown>).evidence ?? 'Failed acceptance check')) : [];
            const assessmentRepair = p.phase === 'assessment' && Boolean(p.verified_sha && finalRun &&
                p.preview?.browserAcceptance?.passed && p.preview.headSha === p.verified_sha &&
                assessmentReview?.result?.verdict === 'changes_requested' && assessmentFindings.length);
            const repairFindings = assessmentRepair ? assessmentFindings : findings;
            // In organization projects the database verifies the failed final
            // assessment against its recorded review and reopens the package that
            // carries the verified head. Its manager decides the one bounded repair;
            // the reopen itself spends no cycle, attempt or usage.
            if (p.organization_version === 1 && !providerControlled && m.status === 'blocked' && assessmentRepair) {
                const reopened = await projectRpc<IndependentFailureReopen | null>('project_org_reopen_verified_package', { p_project: p.id, p_lease: p.lease, p_source: 'assessment_review' });
                if (reopened?.reopened !== true) { await finish('block', { detail: packageRepairUnavailable(reopened?.limit) }); return; }
                await finish('wait', { detail: 'Final assessment failed; the responsible manager decides the bounded repair of the package that carries the verified head.' });
                return;
            }
            // Never turn a blocked research/specification/review coordination failure
            // into another coding job. Only a failed development deliverable with
            // actionable reviewer findings is eligible for one targeted repair.
            if (!providerControlled && m.status === 'blocked' && p.approved_hash && p.approved_hash === p.approval_hash && currentStage && repairFindings.length &&
                p.cycles < p.max_cycles && attempts < 2 && (assessmentRepair ||
                    p.phase === 'development' && current.jobs.some(j => j.role === 'development' && j.status === 'completed'))) {
                await finish('retry', { detail: 'TARGETED REPAIR ONLY. Preserve approved scope and verified prior milestones. Fix these reviewer findings: ' + repairFindings.join('\n'), findings: repairFindings, failed_mission: m.id });
                return;
            }
            if(!providerControlled&&m.status==='blocked'&&p.phase==='research'&&await projectRpc<boolean>('recover_project_research',{p_id:p.id,p_lease:p.lease}))return;
            // A lifecycle mission stopped only by its own window waits for its
            // manager's governed commissioning, which may reopen it within the
            // project, manager and worker deadlines.
            if(p.organization_version===1&&!providerControlled&&m.status==='blocked'
                &&await projectRpc<boolean>('project_org_mission_reopenable',{p_mission:m.id})
                &&await projectRpc<boolean>('project_org_manager_attention',{p_mission:m.id})){
                await finish('wait',{detail:'The '+p.phase+' window ended; its responsible manager decides whether to reopen it within the project deadline.'});return;
            }
            // The refusal was saved after this pass had asked the scheduler: the plan is revised as at every other pass.
            if (p.phase === 'specification' && m.status === 'blocked' && !providerControlled && await projectRpc<boolean>('project_org_revise_plan',{p_project:p.id,p_lease:p.lease})) return;
            await finish('block', { detail: 'A project milestone is blocked: ' + (notes || m.detail || m.status) });
            return;
        }
        if (m.status !== 'completed') {
            await finish('wait');
            return;
        }
        if (p.phase === 'research') {
            // The database's reviewed-mission completion gate is necessary but
            // research also needs a substantive saved result before progression.
            if (typeof m.result !== 'string' || !m.result.trim()) {
                await finish('block', { detail: 'Research mission reported completion without a reviewed research artifact. No new research job was scheduled; inspect its review evidence.' });
                return;
            }
            await finish('advance', { result: m.result, reviewedMissionId: m.id });
            return;
        }
        if (p.phase === 'specification') {
            let spec: ReturnType<typeof validateProjectPlan>;
            // The same text fails at every pass. A covered project gives it back to its writer with the reason; for any other one nothing changes.
            const revise=(reason:string)=>projectRpc<boolean>('project_org_revise_plan',{p_project:p.id,p_lease:p.lease,p_invalid:reason}).catch(()=>false);
            try {
                spec = validateProjectPlan(parseJSON(m.result ?? ''));
                if(game&&!spec.game)throw Error('Game specification requires source-grounded rules and registered model/browser acceptance');
                if(spec.milestones.length>1&&await isCovered())spec=singleIncrement(spec);
            } catch (error) {
                if (await revise(error instanceof Error?error.message:'The reviewed plan is not a valid specification.')) return;
                throw error;
            }
            // Every start of the plan is measured while the plan can still change. The room that a draft keeps for a
            // longer project text was there to be used: the reviewed plan is measured with the text as it is.
            const capacity = await planCapacity(startDb(),p,spec,{source,projectText:0});
            if(!capacity.fits){if(!await revise(startCapacityDetail(capacity)))await tooLarge(capacity);return;}
            const base = await baseline(p,providerControlled,spec);
            if(providerControlled){
                await finish('spec',{spec,baseline:base,capacity,detail:'Specification independently reviewed. Awaiting approval of the exact coding scope.'});
                return;
            }
            const scopeForecast=estimateProjectResources(spec,p.objective+' '+p.clarifications);
            const db=getSupabaseAdminClient();
            // Missing or unverified costs must never block reviewed requirements.
            const {data:registry,error:registryError}=await db.from('model_registry')
                .select('provider_name,model_id,pricing_status,pricing_input_per_1m,pricing_output_per_1m,pricing_verified_at')
                .eq('is_active',true).eq('pricing_status','verified').limit(100);
            if(registryError)console.warn('[Projects] Verified pricing snapshot unavailable');
            const {data:history,error:historyError}=await db.from('agent_missions')
                .select('actual_tokens,created_at,updated_at').eq('status','completed').in('project_kind',['research','specification','development','assessment'])
                .order('updated_at',{ascending:false}).limit(60);
            if(historyError)console.warn('[Projects] Mission duration evidence unavailable');
            const forecast=enrichResourceForecast(scopeForecast,{
                models:registryError?[]:registry??[],missionHistory:historyError?[]:history??[]
            });
            const specialistPlan=provisionalSpecialistPlan(forecast);
            // This is explicit EO baseline ownership, not independent specialist
            // agreement. Specialist submissions must replace it after review.
            const consolidatedForecast={...forecast,specialistPlan};
            // A forecast does not increase token_allowance or approve coding.
            // Save the granular rationale durably for audit and future calibration.
            const {error:forecastError}=await db.from('work_projects').eq('id',p.id).eq('phase','specification').update({
                estimated_tokens:forecast.totals.expectedTokens,
                estimate_rationale:JSON.stringify(consolidatedForecast),
                estimate_updated_at:new Date().toISOString()
            });
            if(forecastError)throw Error('Project resource forecast could not be saved');
            await finish('spec', { spec, baseline: base, capacity, detail: 'Specification reviewed. Scope-based resource forecast saved; spending authorization unchanged. ' + (p.repository_id ? 'Preparing your exact coding-scope approval.' : 'Name a connected target repository before coding can begin.') });
            return;
        }
        if (p.phase === 'development') {
            const r = runs.find(r => r.mission_id === m.id)!;
            const job = current.jobs.find(j => j.role === 'development');
            const v = job?.result?.verification as {
                observedHeadSha: string;
                testedHeadSha: string;
                reviewedHeadSha: string;
                changedFiles: Array<{
                    path: string;
                }>;
                projectAcceptance?: unknown;
                packageDelta?:{baseSha:string;headSha:string;changedFiles:Array<{path:string}>};
            } | undefined;
            if (!r.binding || !v || v.observedHeadSha !== v.testedHeadSha || v.testedHeadSha !== v.reviewedHeadSha || !v.changedFiles.length)
                throw Error('Immutable reviewed project increment evidence missing');
            const acceptance = projectAcceptanceSchema.parse(v.projectAcceptance), bound = acceptanceBinding(r.binding);
            if (!acceptance.passed || acceptance.headSha !== v.testedHeadSha || acceptance.projectId !== bound.projectId || acceptance.contractHash !== bound.contractHash || acceptance.checks.length !== bound.scenarioNames.length || acceptance.checks.some((c, i) => !c.passed || c.name !== bound.scenarioNames[i]))
                throw Error('Original approved browser acceptance has not passed for this increment');
            for (const f of v.changedFiles)
                if (!(r.binding.cumulativePaths??p.spec!.allowedPaths).some(prefix => f.path === prefix || prefix.endsWith('/') && f.path.startsWith(prefix)))
                    throw Error('Coding diff escaped the approved project paths: ' + f.path);
            if(r.binding.cumulativePaths){
                const delta=v.packageDelta;
                if(!delta||delta.baseSha!==r.binding.baseSha||delta.headSha!==v.testedHeadSha||!delta.changedFiles.length||delta.changedFiles.some(f=>!r.binding!.allowedPaths.some(prefix=>f.path===prefix||prefix.endsWith('/')&&f.path.startsWith(prefix))))throw Error('Verified package delta outside delegated authority');
            }
            await finish('advance', { head: v.testedHeadSha, taskId: job!.id, verification: v, summary: m.result });
            return;
        }
        if (p.phase === 'assessment') {
            const finalRun = [...runs].reverse().find(r => r.kind === 'development' && r.outcome?.head === p.verified_sha);
            if (!finalRun?.binding || typeof finalRun.outcome?.taskId !== 'string') {
                // A named stop of a covered project: it resumes when the recorded state changes.
                if (p.organization_version === 1) { await finish('block', { detail: 'Final verified task binding is missing; completion and repair wait until the verified binding is restored.' }); return; }
                throw Error('Final verified task binding is missing');
            }
            try { assertProjectAssessmentBinding(p, m, finalRun.outcome.taskId); }
            catch {
                await finish('block', { detail: 'Final assessment is not bound to the accepted task, candidate and approved contract. Saved engineering remains available; completion is withheld.' });
                return;
            }
            const live = await developmentPreview(await readTask(finalRun.outcome.taskId), acceptanceBinding(finalRun.binding));
            if (!live || live.headSha !== p.verified_sha) { await finish('wait', { detail: 'Final preview evidence is not currently verified; completion is withheld.' }); return; }
            const url = new URL(p.spec!.finalContract.path, live.url).href;
            // Completion needs passing deployed browser evidence of this candidate.
            // Without it the deployed check runs again; no repair, cycle or attempt is spent.
            if(!p.preview?.browserAcceptance?.passed){await finish('preview',{...live,url});return;}
            if(live.deploymentId!==p.preview.deploymentId||live.statusId!==p.preview.statusId||url!==p.preview.url){await finish('preview',{...live,url});return;}
            const visualAuthorization=(m.project_evidence as {acceptedAssessmentAuthorizationId?:unknown}|null)?.acceptedAssessmentAuthorizationId;
            const assessmentReview=visualAuthorization?current.jobs.find(job=>job.role==='review'&&job.job_key==='review'&&job.status==='completed'&&job.result?.verdict==='pass'):undefined;
            const visualContext=visualAuthorization?await projectRpc<AcceptedAssessmentVisualContext|null>('project_org_accepted_assessment_visual_context',{p_project:p.id}):null;
            if(visualAuthorization){
              if(!visualContext||visualContext.authorizationId!==visualAuthorization||!assessmentReview||!boundAssessmentVisualReview(p,visualContext,assessmentReview.result,assessmentReview.id)){
                await finish('block',{detail:'Final assessment lacks a bound independent six-profile screenshot review and settled provider receipt. Accepted technical implementation remains intact.'});return;
              }
            }else if(!(await visualGate(finalRun.outcome.verification)).passed)return;
            await finish('complete', {
                result: projectClosure(p,url), preview: { ...live, url },
                verified_head: p.verified_sha, reviewedMissionId:m.id,
                receipt: {
                    version:1, projectId:p.id, taskId:finalRun.outcome.taskId,
                    developmentMissionId:finalRun.mission_id, assessmentMissionId:m.id,
                    verifiedSha:p.verified_sha, approvedScopeHash:p.approved_hash,
                    finalContractHash:digest(p.spec!.finalContract),
                    browserAcceptance:p.preview.browserAcceptance,
                    ...(assessmentReview?{assessmentVisual:{assignmentId:assessmentReview.id,visualAcceptance:assessmentReview.result!.visualAcceptance,visualReview:assessmentReview.result!.visualReview,visualReviewReceipt:assessmentReview.result!.visualReviewReceipt}}:{}),
                },
            });
            return;
        }
    }
    if (p.phase === 'approval' && p.spec) {
        const capacity = await planCapacity(startDb(),p,p.spec,{source,projectText:0});
        if(!capacity.fits){await tooLarge(capacity);return;}
        await finish('spec', { spec: p.spec, baseline: await baseline(p,false,p.spec), capacity, detail: 'Specification and repository are ready for scope approval.' });
        return;
    }
    if (p.phase === 'delivery') {
        const r = [...runs].reverse().find(r => r.kind === 'development' && r.outcome?.head === p.verified_sha);
        if (!r?.binding || typeof r.outcome?.taskId !== 'string')
            throw Error('Final project receipt unavailable');
        const preview = await developmentPreview(await readTask(r.outcome.taskId), acceptanceBinding(r.binding));
        if (!preview) {
            await finish('wait', { detail: 'Waiting for the target repository’s successful same-commit private Preview deployment. Local browser success is not deployed completion.' });
            return;
        }
        await finish('preview', { ...preview, url: new URL(p.spec!.finalContract.path, preview.url).href });
        return;
    }
    if(p.phase==='browser_check'){
        if(!p.preview||p.preview.headSha!==p.verified_sha)throw Error('Head-bound Preview candidate unavailable');
        try{
            // Incremental: one bounded slice of browser units per tick. Only a
            // COMPLETE result with product findings is a product failure.
            const progress=await advanceDeployedPreview(p.preview,p.spec!.finalContract,p.id,{store:databaseAcceptanceStore(projectRpc)});
            if(progress.state==='pending'){await finish('wait',{detail:'Actual deployed browser acceptance is running in bounded steps. '+progress.detail});return;}
            if(progress.state==='unavailable'){
              const detail=`Deployed acceptance infrastructure unavailable (${progress.reason}): ${progress.detail}. No product failure was found and no repair is requested.`.slice(0,1800);
              await finish('block',{detail,infrastructure:{kind:'deployed_acceptance_infrastructure',reason:progress.reason},impediment:projectImpediment(p,detail,[`Attempted approved acceptance against ${p.preview.url} in bounded steps with retries.`],`Restore the availability of the deployment ${p.preview.url} or of the browser runtime, then resume this project. No additional scope or budget is authorized.`)});
              return;
            }
            const result=progress.result;
            if(result.passed){await finish('browser',result);return;}
            const failed=result.checks.filter(c=>!c.passed).map(c=>c.name+': '+c.detail);
            const failures=failed.join('\n');
            // In organization projects the database verifies the failed deployed
            // check against its stored acceptance units and reopens the package
            // that carries the verified head; its manager decides the bounded repair.
            if(p.organization_version===1&&!providerControlled&&failed.length){
              const reopened=await projectRpc<IndependentFailureReopen|null>('project_org_reopen_verified_package',{p_project:p.id,p_lease:p.lease,p_source:'deployed_browser'});
              if(reopened?.reopened!==true){await finish('block',{detail:packageRepairUnavailable(reopened?.limit)});return;}
              await finish('wait',{detail:'Actual deployed browser acceptance failed; the responsible manager decides the bounded repair of the package that carries the verified head.'});
              return;
            }
            const attempts=runs.filter(r=>r.kind==='development'&&r.milestone_index===p.spec!.milestones.length-1).length;
            await finish(!providerControlled&&p.cycles<p.max_cycles&&attempts<2?'retry':'block',{detail:'Actual deployed browser acceptance failed. Repair the unmet original requirements: '+failures,findings:result.checks.filter(c=>!c.passed).map(c=>c.name+': '+c.detail)});
        }catch(error){if(error instanceof PreviewAccessUnavailable){await finish('block',{detail:error.message,impediment:projectImpediment(p,error.message,[`Attempted approved acceptance against ${p.preview.url}.`],`Restore access to the approved preview ${p.preview.url} through the existing authenticated connection.`)});return;}throw error;}
        return;
    }
    if(p.phase==='assessment'&&!p.active_mission_id){
      const finalRun=[...runs].reverse().find(r=>r.kind==='development'&&r.outcome?.head===p.verified_sha);
      assessmentVisual=await visualGate(finalRun?.outcome?.verification,true);
      if(!assessmentVisual.passed&&!assessmentVisual.pendingAssessmentReview)return;
    }
    const covered=await isCovered();
    const recovery=!providerControlled&&p.phase==='specification'&&!p.active_mission_id
      ? await loadSpecificationRecovery(p.id,runs,source,covered) : null;
    if(recovery?.hasPriorDraft&&!recovery.checkpoint&&!continuation){
      await finish('block',{detail:'Saved specification artifacts fail current validation; full regeneration is not authorized.',
        impediment:projectImpediment(p,'No valid saved specification checkpoint',recovery.diagnostics.map(d=>d.sourceJobId+': '+d.detail),'Repair the recorded validation failures against the retained source artifacts.')});return;
    }
    if(recovery?.fingerprint&&!continuation){
      const {data:previous,error}=await getSupabaseAdminClient().from('project_events').select('id')
        .eq('project_id',p.id).eq('event','specification_recovery_dispatched')
        .eq('data->>recoveryKey',specificationRecoveryKey(recovery.checkpoint!.fullSpecificationHash,p.objective,p.clarifications)).limit(1);
      if(error)throw Error('Cannot verify prior specification recovery attempts');
      if(previous?.length){await finish('block',{detail:'This exact specification and authoritative requirements were already attempted. No equivalent mission was launched; artifacts and charges remain saved.'});return;}
    }
    // A finite project needs a progress watchdog before authorizing another
    // expensive child mission. Superseded scope revisions are not failed work.
    const attempts = runs.filter(r => r.kind === p.phase && r.milestone_index === p.milestone_index &&
        !r.outcome?.superseded);
    if (!covered && attempts.length >= 3 && !p.active_mission_id && !recovery?.checkpoint&&!continuation) {
        // A checkpoint recovery is a one-time, explicitly budget-fenced
        // exception to the historical failures watchdog. It authorizes ONE
        // new specification child, not infinite repeats of a failing phase.
        let checkpointPending=false;
        // The native receipt binds one diagnosed pre-host failure to the exact
        // already-commissioned correction. It cannot reset attempts or budgets.
        if(providerControlled&&p.phase==='development'){
            checkpointPending=await projectRpc<boolean>('project_org_package_preflight_watchdog_pending',{p_project:p.id,p_lease:p.lease});
        }
        if(game&&p.phase==='specification'){
            const {data:checkpoints,error:checkpointError}=await getSupabaseAdminClient()
                .from('project_events').select('created_at')
                .eq('project_id',p.id).in('event',['game_specification_checkpoint_recovered','developer_budget_recovery_started'])
                .order('created_at',{ascending:false}).limit(1);
            if(checkpointError)throw Error('Unable to inspect saved checkpoint recovery watchdog');
            const recoveredAt=((checkpoints??[]) as Array<{created_at:string}>)[0]?.created_at;
            checkpointPending=Boolean(recoveredAt)&&!runs.some(r=>r.kind==='specification'&&
                new Date(r.created_at).getTime()>=new Date(recoveredAt).getTime());
        }
        if(!checkpointPending){
        const states = await Promise.all(attempts.slice(-3).map(async r => (await readMission(r.mission_id)).mission.status));
        if (states.every(status => status === 'blocked' || status === 'stopped')) {
            await finish('block', { detail: 'Progress watchdog: three consecutive failed '+p.phase+' attempts at the same milestone. Completed evidence and consumed budgets are preserved; an explicit diagnosis or revised scope is required before any further work.' });
            return;
        }
        }
    }
    if(!providerControlled&&!covered){
        // Do not spawn more research or planning jobs when cumulative spend has
        // consumed the aggregate budget. SQL reservations remain authoritative.
        const { data: spend, error: spendError } = await getSupabaseAdminClient().from('agent_missions')
            .select('actual_tokens,reserved_tokens').eq('project_id',p.id);
        if (spendError) throw Error('Cannot verify cumulative project budget');
        // A mission's reserved_tokens already includes its settled actual_tokens.
        // Match reserve_mission_call's canonical budget accounting (max per mission),
        // rather than double-charging every completed call.
        const charged = ((spend ?? []) as Array<{actual_tokens: number | null;reserved_tokens:number | null}>).reduce((total: number, m) => total +
            Math.max(0, Number(m.actual_tokens ?? 0), Number(m.reserved_tokens ?? 0)), 0);
        const assessmentTokens=p.phase==='specification'&&process.env.KATIE_FULL_BENCHMARK_ENVIRONMENT==='production'
          ?await projectRpc<number>('benchmark_project_assessment_cap',{p_project:p.id}):120000;
        const continuationPlan=continuation?.plan;
        if(continuation){
          const plan=continuationPlan;
          const renewal=plan?.kind==='development-renewal';
          const valid=plan&&(renewal
            ? p.phase==='assessment'&&plan.specificationTokens===0&&([120000,170000,373279].includes(plan.developmentTokens)||(plan.version===6&&plan.capacityRenewal===true&&plan.developmentTokens===448279&&plan.cumulativeTokenCap===625000)||(plan.version===7&&typeof plan.lifecycleProposalId==='string'&&/^[a-f0-9]{64}$/.test(plan.lifecycleProposalId)&&Number.isSafeInteger(plan.developmentTokens)&&plan.developmentTokens>0))&&(plan.version===7?Number.isSafeInteger(plan.assessmentTokens)&&plan.assessmentTokens>=60000:plan.assessmentTokens===60000)
              &&Number.isInteger(plan.developmentRemainingTokens)&&Number.isInteger(plan.developmentSpentTokens)
              &&Number(plan.developmentRemainingTokens)>0&&Number(plan.developmentSpentTokens)>=0
              &&Number(plan.developmentRemainingTokens)+Number(plan.developmentSpentTokens)===plan.developmentTokens
              &&(plan.version===7?Number.isSafeInteger(plan.additionalTokenCap)&&plan.additionalTokenCap>0:Number(plan.developmentRemainingTokens)+plan.assessmentTokens===plan.additionalTokenCap)
            : [plan.specificationTokens,plan.developmentTokens,plan.assessmentTokens,plan.additionalTokenCap].every(n=>Number.isInteger(n)&&n>0)
              &&plan.specificationTokens+plan.developmentTokens+plan.assessmentTokens===plan.additionalTokenCap);
          if(!valid)throw Error('Saved continuation stage allocations unavailable');
        }
        const specAdmission=p.phase==='specification'&&continuationPlan?{missionTokens:continuationPlan.specificationTokens,futureTokens:continuationPlan.developmentTokens+continuationPlan.assessmentTokens,requiredTokens:continuationPlan.additionalTokenCap,requiredMissionSlots:3}:p.phase==='specification'?specificationProjectAdmission(Boolean(recovery?.checkpoint),recovery?.checkpoint?projectPlanSchema.parse(parseJSON(recovery.checkpoint.text)).milestones.length:1,assessmentTokens):null;
        const requiredTokens=specAdmission?.requiredTokens??8000;
        if (p.token_allowance - charged < requiredTokens || (specAdmission&&runs.length+specAdmission.requiredMissionSlots>p.max_missions)) {
            await finish('block', { detail: specAdmission?`Mandatory ${p.phase} stages require ${requiredTokens} tokens; ${Math.max(0,p.token_allowance-charged)} remain of ${p.token_allowance} after ${charged} charged. Required mission slots: ${specAdmission.requiredMissionSlots}; available: ${p.max_missions-runs.length}. Prior work is retained; owner resource approval is required before a new mission.`:'Aggregate project token budget has fewer than 8,000 uncommitted tokens. Previous work is retained; a new mission is not authorized.' });
            return;
        }
    }
    // An ended version of the plan is no milestone: neither the next steps nor the final assessment need it.
    const evidence = await milestoneEvidence(runs.filter(r=>!r.outcome?.planEndedAt));
    let objective: string, capacity: StartCapacity | undefined;
    const priorSource=['research','specification'].includes(p.phase)?await loadProjectFollowupSource(p):null;
    let priorForms:ReturnType<typeof projectFollowupPlanningEvidence>=[];
    try{if(priorSource)priorForms=projectFollowupPlanningEvidence(priorSource,p.objective);}
    catch(error){await refusedForSize(error,p.phase==='research'?'research.evidence':'specification.evidence');return;}
    let projectEvidence: unknown;
    const planning=covered&&['research','specification'].includes(p.phase)&&source.length>PLANNING_SOURCE_CHARACTERS?planningEvidence(p,await organizationProjectEvidence(p.id)):null;
    if(planning)source=planning.source;
    if (p.phase === 'research')
        objective = researchObjective(p,source,Boolean(priorSource));
    else if (p.phase === 'specification') {
        const research=[...evidence].reverse().find(e=>e.phase==='research'&&e.missionStatus==='completed'&&!e.evidence?.superseded);
        if(!research?.result)throw Error('Latest reviewed research is unavailable for specification');
        const previous=[...evidence].reverse().find(e=>e.phase==='development'&&e.evidence?.head===p.verified_sha);
        const v=previous?.evidence?.verification as {changedFiles?:Array<{path:string;status?:string;patch?:string}>}|undefined;let bytes=0;
        projectEvidence=p.verified_sha?{priorVerifiedImplementation:{head:p.verified_sha,baseline:p.baseline_sha,changedFiles:(v?.changedFiles??[]).slice(0,20).map(f=>{const include=typeof f.patch==='string'&&bytes+f.patch.length<=4000;if(include)bytes+=f.patch!.length;return{path:f.path,status:f.status,...(include?{patch:f.patch}:{patchOmitted:true})};}),omittedFileCount:Math.max(0,(v?.changedFiles?.length??0)-20),note:'Bounded planning evidence only; original requirements remain authoritative and native coding reads the complete inherited commit.'}}:undefined;
        projectEvidence={...(projectEvidence as Record<string,unknown>??{}),...(game?{projectProfile:'game'}:{}),reviewedResearch:{text:research.result,reviewedMissionId:research.evidence?.reviewedMissionId??null,phase:'research'}};
        if(recovery?.checkpoint){
            const {text:_savedText,...checkpointReference}=recovery.checkpoint;
            void _savedText;
            projectEvidence={...(projectEvidence as Record<string,unknown>),savedSpecificationCheckpoint:checkpointReference,
              specificationRecovery:{fingerprint:recovery.fingerprint,priorReviews:recovery.priorReviews,diagnostics:recovery.diagnostics}};
        }else if(covered&&recovery?.diagnostics.length)
            projectEvidence={...(projectEvidence as Record<string,unknown>),previousAttempt:{detail:recovery.diagnostics[0].detail,note:'The last attempt at this specification ended without a usable text, for this reason.'}};
        // Keep the complete independently reviewed research as structured evidence,
        // not a second copy inside the 12 KB mission instruction. The original
        // user objective remains unchanged and authoritative.
        objective = specificationObjective(p,source,Boolean(priorSource),covered);
    }
    else if (p.phase === 'development')
        ({objective,evidence:projectEvidence,capacity}=await pendingDevelopmentStart(p,runs,source,continuation));
    else if (p.phase === 'assessment') {
        const final = [...evidence].reverse().find(e => e.phase === 'development');
        const visual=assessmentVisual?.visualAcceptance&&!(p.preview?.browserAcceptance as Record<string,unknown>|undefined)?.visualAcceptance?assessmentVisual.visualAcceptance:undefined;
        let receipts: ReturnType<typeof projectAssessmentEvidence>;
        try{receipts=projectAssessmentEvidence(p,evidence.map(e=>({phase:e.phase,index:e.index,status:e.missionStatus,head:e.evidence?.head})),final?.evidence??null,visual);}
        catch(error){await refusedForSize(error,'assessment.evidence');return;}
        projectEvidence={...receipts,...(assessmentVisual?.pendingAssessmentReview?{visualReviewPending:true}:{} )};
        objective = assessmentObjective(p,source);
    }
    else
        throw Error('Unknown project phase');
    const ownEvidence={...(projectEvidence as Record<string,unknown>??{}),...(planning?.evidence??{}),...(covered&&p.phase==='specification'?{planRevision:true}:{}),...continuationEvidence(continuation)};
    let startEvidence:Record<string,unknown>=ownEvidence;
    const measure=(text:string)=>measureStart(startDb(),p,p.phase as StartKind,text,startEvidence);
    // A start takes the longest form of its predecessor that it has room for.
    for(const priorProject of priorForms){
        startEvidence={...ownEvidence,priorProject};capacity=await measure(objective);
        if(capacity.checks.every(c=>c.name!==`${p.phase}.evidence`||c.chars<=c.limit))break;
    }
    if(p.phase==='specification'){
        // The writer learns the size of a plan from its own objective, when that start still has room for the text.
        const stated=objective+startCapacityStatement(p.profile??'software'),size=await measure(stated);
        if(size.fits){objective=stated;capacity=size;}
    }
    if(p.phase==='assessment')
        ({objective,capacity}=await withRoom(startDb(),p,source,async text=>{const objective=assessmentObjective(p,text);return {objective,capacity:await measure(objective)};},start=>start.capacity.fits));
    capacity??=await measure(objective);
    // The next research learns why the last one ended, when its start still has room for the reason.
    const ended=covered&&p.phase==='research'?[...runs].reverse().find(r=>r.kind==='research'&&r.outcome?.reason==='mission_replaced')?.outcome:undefined;
    if(ended&&capacity.fits){
        const plain=startEvidence;startEvidence={...plain,previousAttempt:{detail:ended.detail,note:'The last attempt at this research ended without a usable result, for this reason.'}};
        const told=await measure(objective);
        if(told.fits)capacity=told;else startEvidence=plain;
    }
    if(!capacity.fits){await tooLarge(capacity);return;}
    await finish('child', { kind: p.phase, objective, evidence: startEvidence });
}
// What this server can measure of a start that stopped for its size: the coding
// start that is due, the reviewed plan, or the plan that waits for its approval.
// Every other start, and a plan that is not valid, is left to the pass that would
// start it. A complete plan needs no room for a longer project text any more: it
// is measured with the text it has.
async function measureStoppedStart(request: {projectId:string;phase:string}): Promise<StandingStart> {
    const p=await savedProject(request.projectId);
    if(p.phase!==request.phase)throw Error('The project left the phase of this stop');
    if(p.phase==='approval'&&p.spec)return {server:await planCapacity(startDb(),p,p.spec,{projectText:0})};
    if(p.phase==='development'&&!p.active_mission_id){
        const providerControlled=p.organization_version===1&&await projectRpc<boolean>('project_provider_mode',{p_project:p.id});
        const {capacity,...start}=await pendingDevelopmentStart(p,await projectRuns(p.id),await projectSource(p,providerControlled),await activeContinuation(p,providerControlled));
        return {server:capacity,...start};
    }
    if(p.phase!=='specification'||!p.active_mission_id)return {};
    const {mission}=await readMission(p.active_mission_id);
    if(mission.status!=='completed')return {};
    let spec: ReturnType<typeof validateProjectPlan>;
    try{spec=validateProjectPlan(parseJSON(mission.result??''));}catch{return {};}
    return {server:await planCapacity(startDb(),p,spec,{projectText:0})};
}
async function reconcileParkedDispatch() {
    if(await dispatchOwnerRenewedNativeDevelopment())return true;
    if(await recoverUnusedNativeStartup())return true;
    const data=await projectRpc<Array<{id:string;external:Record<string,unknown>}>>('project_dispatch_recovery_candidates');
    for(const row of (data??[]) as Array<{id:string;external:Record<string,unknown>}>){
        if(typeof row.external?.projectId!=='string')continue;
        const c=await getDevelopmentProjectContext(row.id);if(!c)continue;
        const {data:p,error:pe}=await getSupabaseAdminClient().from('work_projects').select('*').eq('id',c.projectId).maybeSingle<Project>();
        if(pe||!p)continue;
        const {data:j}=await getSupabaseAdminClient().from('mission_assignments').select('mission_id').eq('id',row.id).maybeSingle<{mission_id:string}>();
        if(p.status==='running'&&p.approved_hash===c.scopeHash&&p.active_mission_id===j?.mission_id)continue;
        await reconcileDevelopment(await readTask(row.id),acceptanceBinding(c));return true;
    }
    return false;
}
async function resumeAuthorizedDeveloperProjects(){
 const db=getSupabaseAdminClient();
 const {data,error}=await db.from('work_projects').select('id').eq('status','blocked')
 .eq('profile','game').eq('phase','specification').eq('budget_authorization_source','user_approved').limit(8).returns<{id:string}>();
 if(error)throw Error('Cannot inspect authorized game project recoveries');
 for(const p of data??[]){
  if(await projectRpc<boolean>('project_provider_mode',{p_project:p.id}))continue;
  const {data:resumed,error:resumeError}=await db.rpc<boolean>('resume_authorized_game_project',{p_id:p.id});
  if(resumeError)throw Error('Authorized saved-project recovery failed');
  if(resumed)return true;
 }
 return false;
}
async function reconcileBlockedResourceApprovals(){
 const db=getSupabaseAdminClient();
 const {data,error}=await db.from('work_projects').select('*').eq('status','blocked')
  .eq('profile','game').eq('phase','specification').order('updated_at',{ascending:false}).limit(5).returns<Project>();
 if(error)throw Error('Cannot inspect blocked developer projects for resource planning');
 for(const p of data??[])if(!await projectRpc<boolean>('project_provider_mode',{p_project:p.id})&&await announceBlockedRecoveryResources(p))return true;
 return false;
}
async function reconcileBlockedGameRevisions(){
    // Recover the same project at specification, not a new research or coding
    // mission. PostgreSQL atomically enforces the old verdict, timeout cause,
    // original aggregate budget, milestone limit and one-recovery ceiling.
    const db=getSupabaseAdminClient();
    const {data,error}=await db.from('work_projects').select('id')
      .eq('status','blocked').eq('profile','game').eq('phase','specification')
      .order('updated_at',{ascending:false}).limit(20);
    if(error)throw Error('Blocked game revision recovery index unavailable');
    for(const p of (data??[]) as Array<{id:string}>){
        if(await projectRpc<boolean>('project_provider_mode',{p_project:p.id}))continue;
        if(await projectRpc<boolean>('recover_game_revision_timeout',{p_id:p.id}) || await projectRpc<boolean>('recover_game_rule_coverage',{p_id:p.id}) || await projectRpc<boolean>('recover_bounded_game_review',{p_id:p.id}) || await projectRpc<boolean>('recover_mission_credit_failure',{p_id:p.id}) || await projectRpc<boolean>('recover_game_specification_checkpoint',{p_id:p.id}) || await projectRpc<boolean>('resume_game_checkpoint_watchdog',{p_id:p.id}) || await projectRpc<boolean>('recover_uncharged_continuation_specification',{p_id:p.id}) || await projectRpc<boolean>('recover_verified_price_review',{p_id:p.id}) || await recoverSpecificationRoute(p.id)){
            console.info('[Projects] Saved game revision timeout recovered without resetting charges',{project:p.id});
            return true;
        }
    }
    return false;
}
async function reconcileBlockedInfrastructureProjects(){
    const db=getSupabaseAdminClient();
    const {data,error}=await db.from('work_projects').select('*')
      .eq('status','blocked').eq('phase','development').order('updated_at',{ascending:false}).limit(2);
    if(error)throw Error('Blocked project recovery index unavailable');
    for(const p of (data??[]) as Project[]){
        if(!p.active_mission_id||!p.approved_hash||p.approved_hash!==p.approval_hash||new Date(p.deadline).getTime()<=Date.now())continue;
        const saved=await readMission(p.active_mission_id);
        if(saved.mission.status!=='blocked')continue;
        const failed=saved.jobs.find(j=>j.role==='development'&&(j.status==='failed'||
            j.status==='completed'&&p.spec?.milestones.length===1&&Boolean((j.result?.verification as Record<string,unknown>|undefined)?.reviewSettlement)));
        if(!failed)continue;
        const task=await readTask(failed.id);
        const context=await getDevelopmentProjectContext(task.id);
        if(context){
            const binding=acceptanceBinding(context);
            const settlement=await loadRetainedReviewSettlement(task,binding);
            if(settlement){
                // This nonbillable path consumes completed technical evidence.
                // It never wakes the manager, dispatches another coding agent,
                // replaces the failed workflow receipt or grants acceptance.
                const release=process.env.VERCEL_GIT_COMMIT_SHA,deployment=process.env.VERCEL_DEPLOYMENT_ID;
                if(process.env.VERCEL_ENV!=='production'||!release||!/^[a-f0-9]{40}$/.test(release)||!deployment)continue;
                const epoch=await projectRpc<{generation:number;active:boolean;deploymentId:string|null}>('project_org_retest_release_epoch',{p_project:p.id,p_release:release});
                if(!epoch?.active||!Number.isSafeInteger(epoch.generation)||epoch.generation<1||epoch.deploymentId!==deployment)continue;
                const preview=await developmentPreview(task,binding);
                if(!preview)continue;
                const deployed={...preview,url:new URL(context.contract.path,preview.url).href};
                let browser:Record<string,unknown>,verification:Record<string,unknown>;
                if(failed.status==='completed'){
                    // Reuse the immutable consumption event after an interrupted
                    // downstream transition. Never rerun accepted browser checks.
                    const consumed=settlement.consumed;
                    if(!consumed||digest(consumed.verification)!==digest(failed.result?.verification))throw Error('Saved technical acceptance does not match its immutable consumption event');
                    verification={...await retainedDevelopmentEvidence(task,binding,consumed.verification.projectAcceptance),preview:deployed};
                    if(digest(verification)!==digest(consumed.verification))throw Error('Consumed source or deployment changed before continuation');
                    browser=consumed.browserAcceptance;
                }else{
                    const checked=await verifyDeployedPreview(deployed,context.contract,p.id);
                    if(!checked.passed)throw Error('Retained implementation failed actual deployed browser acceptance');
                    const acceptance={version:1 as const,projectId:checked.projectId,contractHash:checked.contractHash,
                        headSha:checked.headSha,passed:checked.passed,checks:checked.checks};
                    verification={...await retainedDevelopmentEvidence(task,binding,acceptance),preview:deployed};
                    browser=checked;
                }
                await projectRpc('project_consume_development_review_settlement',{
                    p_task:task.id,p_receipt:settlement.receiptId,p_evidence:verification,p_browser:browser,
                    p_release:release,p_generation:epoch.generation,p_deployment:deployment,
                });
                return true;
            }
        }
        if(failed.status==='completed')continue;
        if(await projectRpc<boolean>('project_provider_mode',{p_project:p.id}))continue;
        const receipt=(failed.result?.external as Record<string,unknown>|undefined)?.receipt as Record<string,unknown>|undefined;
        const checks=receipt?.checks as Record<string,unknown>|undefined;
        const setupFailure=checks?.review==='pass'&&checks?.repair==='failure';
        const browserBootstrapFailure=checks?.review==='changes_requested'&&checks?.repair==='skipped';
        if(receipt?.outcome!=='BLOCKED'||checks?.test!=='false'||(!setupFailure&&!browserBootstrapFailure))continue;
        if(!browserBootstrapFailure&&typeof task.external.verificationSince==='string')continue;
        try {
            if(await retryImmutableProjectVerification(task,p)){
                console.info('[Projects] Existing project commit queued for verification-only recovery',{project:p.id,mission:p.active_mission_id});
                return true;
            }
        } catch(e){
            console.error('[Projects] Verification-only recovery failed',{project:p.id,reason:e instanceof Error?e.message:'Unknown error'});
        }
    }
    return false;
}
export async function runProjectBatch() {
 // Release phase of completed projects: one bounded step per tick, alongside mission work.
 const release=runProjectRelease(Date.now()).catch(error=>{console.error('[Projects] Release phase failed',error instanceof Error?error.message:'Unknown failure');});
 // Limit maintenance fan-out to two DB-using operations at a time; retain
 // independent mission execution and run all maintenance even after failures.
 const maintenance=(async()=>{
    // First, because everything after it can use up the time of the pass: a covered project that a stop blocked returns
    // to running after its retry delay. Two stops are lifted only on this server's own measurement, without a model
    // call: a manager's evidence and a start that did not fit.
    await Promise.resolve().then(()=>resumeStandingProjects(getSupabaseAdminClient() as unknown as StandingDb,
        request=>preflightManagementContext(request.projectId,request.managerId,false,false,undefined,request.assignmentId),
        (message,detail)=>console.warn('[Projects] '+message,detail),measureStoppedStart))
      .then(rounds=>{for(const round of rounds)console.info('[Projects] Standing retry started',{project:round.projectId,kind:round.kind,manager:round.managerId,round:round.round});})
      .catch(error=>{console.error('[Projects] Standing management retry failed',error instanceof Error?error.message:'Unknown failure');});
    await Promise.all([
      runSpecialistResourceBatch().catch(error=>{console.error('[Projects] Specialist forecast execution failed',error instanceof Error?error.message:'Unknown failure');}),
      reconcileParkedDispatch().catch(error=>{console.error('[Projects] Parked dispatch recovery failed',error instanceof Error?error.message:'Unknown failure');})
    ]);
    await Promise.all([
      reconcileBlockedInfrastructureProjects().catch(error=>{console.error('[Projects] Blocked verification recovery failed',error instanceof Error?error.message:'Unknown failure');}),
      reconcileBlockedGameRevisions().catch(error=>{console.error('[Projects] Game revision recovery failed',error instanceof Error?error.message:'Unknown failure');})
    ]);
    // Owner authorization is requested, never silently granted.
    await Promise.all([
      reconcileBlockedResourceApprovals().catch(error=>{console.error('[Projects] Developer resource proposal failed',error instanceof Error?error.message:'Unknown failure');}),
      resumeAuthorizedDeveloperProjects().catch(error=>{console.error('[Projects] Authorized checkpoint continuation failed',error instanceof Error?error.message:'Unknown failure');})
    ]);
    // Every blocked native development task is continued under its owner decision or has one live owner
    // proposal. Deferred through then(): a failure, or a build without this upkeep, never stops the batch.
    await Promise.resolve().then(maintainDeliveryAuthorizations).catch(error=>{console.error('[Projects] Delivery authorization upkeep failed',error instanceof Error?error.message:'Unknown failure');});
 })();try { const p = await projectRpc<Project | null>('claim_work_project'); if (!p)
    return { claimed: 0 }; try {
    await advance(p);
    return { claimed: 1, status: 'processed' };
}
catch (error) {
    if (error instanceof StartCapacityUnavailable) {
        // Not measured is no result and no fault of the project. It waits, and the next pass measures again.
        const detail = error.message+'. The project waits, and the start is measured again before it starts.';
        console.warn('[Projects] Start not measured',{project:p.id,detail});
        await projectRpc('finish_work_project', { p_id: p.id, p_lease: p.lease, p_action: 'wait', p_data: { detail } });
        return { claimed: 1, status: 'waiting_for_measurement' };
    }
    const detail = error instanceof Error ? ('Project coordination error: '+error.name+'; '+error.message.slice(-1550)).slice(0,1800) : 'Project coordination failed';
    console.error('[Projects]', { project: p.id, detail });
    await projectRpc('finish_work_project', { p_id: p.id, p_lease: p.lease, p_action: 'error', p_data: { detail, impediment:projectImpediment(p,detail) } });
    return { claimed: 1, status: 'error_recorded' };
} } finally {await maintenance;await release;} }


