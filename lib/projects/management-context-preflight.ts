import {createHash} from 'node:crypto';
import type {Project} from './store';
import type {Mission,Assignment} from '@/lib/missions/types';
import {rpc} from '@/lib/missions/store';
import {getSupabaseAdminClient} from '@/lib/data/supabase/admin';
import {DEFAULT_MISSION_INPUT_LIMIT,missionInputLimit} from '@/lib/missions/request-budget';
import {initialSpecificationReviewRequest,initialSpecificationReviewFormat} from '@/lib/missions/initial-specification-review-request';
import {specificationFollowupStage} from '@/lib/missions/specification-followup-request';
import {withSavedReading} from '@/lib/missions/specification-reading';
import {completedSpecificationHandoff} from '@/lib/missions/completed-specification-handoff';
import {initialDevelopmentScopeCommand} from './initial-development-scope';
import {commissioningSmartCapacity,type CommissioningSmartCapacity} from './smart-diagnostics';
import {
  completeManagementRows,eligibleCommissioningAgents,requireCommissioningAgentPair,codingCapacityManagerStage,committedCommissioningPackageRoles,type CommissioningPackageRoles,
} from './organization';
import {
  buildManagementDecisionContext,managementScope,selectManagementEvidenceIds,pendingWorkerMissionIds,
  type ManagementNode,type ManagementRow,type AssignmentBinding,type AssignmentStatus,
} from './management-context';

async function rowsByIds<T>(ids:string[],factory:(batch:string[])=>unknown,order:string|string[]):Promise<T[]> {
  const all:T[]=[];
  for(let i=0;i<ids.length;i+=32)
    all.push(...await completeManagementRows<T>(()=>factory(ids.slice(i,i+32)),order));
  return all;
}

export type ManagementContextPreflight={
  principalId:string;chars:number;sha256:string|null;inputLimit:number;
  capacityBound?:{kind:'paused-research-clock';checkpointMissionId:string;rawChars:number;deadlineJsonChars:number;maxDeadlineJsonChars:number};
  selectedAssignments:number;unresolvedExceptions:number;organizationNodes:number;packageRoles?:CommissioningPackageRoles;packageCapacity?:CommissioningSmartCapacity;
};

// The exact production assembler, fed from its ordinary durable data sources.
// This never calls a model, reserves tokens or mutates database state.
export function preflightManagementContext(projectId:string,principalId:string,commissioningAppointment?:boolean,commissioningPackage?:boolean,configuredInputLimit?:number):Promise<ManagementContextPreflight&{sha256:string}>;
export function preflightManagementContext(projectId:string,principalId:string,commissioningAppointment:boolean,commissioningPackage:boolean,configuredInputLimit:number|undefined,preparingRetryAssignmentId:string):Promise<ManagementContextPreflight>;
export async function preflightManagementContext(projectId:string,principalId:string,commissioningAppointment=false,commissioningPackage=false,configuredInputLimit?:number,preparingRetryAssignmentId?:string):Promise<ManagementContextPreflight>{
  const db=getSupabaseAdminClient();
  const [topology,projectRecord]=await Promise.all([
    completeManagementRows<ManagementNode>(()=>db.from('project_organization_nodes')
      .select('id,agent_id,kind,management_level,parent_id,area,depth,status,decision_needed')
      .eq('project_id',projectId),'id'),
    db.from('work_projects').select('id,objective,team,approved_hash,approval_hash,verified_sha,phase,deadline,spec,milestone_index,max_cycles,active_mission_id,status')
      .eq('id',projectId).single(),
  ]);
  if(projectRecord.error||!projectRecord.data)throw Error('Current project contract unavailable');
  const scope=managementScope(topology,principalId);
  const project=projectRecord.data as ManagementRow&{team:string[]};
  const [focused,bindings,team,grants,plans,dependencies,owned,origin,packages,contracts,work,decisions]=await Promise.all([
    rowsByIds<ManagementNode>(scope.contextIds,ids=>db.from('project_organization_nodes').select('*').in('id',ids),'id'),
    completeManagementRows<AssignmentBinding>(()=>db.from('project_organization_assignments')
      .select('assignment_id,node_id,created_at').in('node_id',scope.decisionIds),'assignment_id'),
    rowsByIds<ManagementRow>(project.team??[],ids=>db.from('managed_agents').select('id,config,archived').in('id',ids),'id'),
    rowsByIds<ManagementRow>(scope.contextIds,ids=>db.from('project_organization_scope_grants').select('*').in('node_id',ids),'node_id'),
    rowsByIds<ManagementRow>(scope.contextIds,ids=>db.from('project_organization_plans').select('*').in('node_id',ids),'node_id'),
    completeManagementRows<ManagementRow>(()=>db.from('project_organization_dependencies').select('*').in('node_id',scope.decisionIds),['node_id','depends_on']),
    completeManagementRows<ManagementRow>(()=>db.from('project_organization_exceptions').select('*')
      .eq('project_id',projectId).in('owner_id',scope.decisionIds),'id'),
    completeManagementRows<ManagementRow>(()=>db.from('project_organization_exceptions').select('*')
      .eq('project_id',projectId).in('origin_id',scope.decisionIds),'id'),
    completeManagementRows<ManagementRow>(()=>db.from('project_work_packages').select('*')
      .eq('project_id',projectId).in('manager_id',scope.decisionIds),'id'),
    completeManagementRows<ManagementRow>(()=>db.from('project_worker_contracts').select('*')
      .eq('project_id',projectId).in('manager_id',scope.decisionIds),'id'),
    completeManagementRows<ManagementRow>(()=>db.from('project_organization_work').select('*')
      .eq('project_id',projectId).in('node_id',scope.decisionIds),'id'),
    completeManagementRows<ManagementRow>(()=>db.from('project_organization_decisions')
      .select('id,node_id,assignment_id,decision,created_at').eq('project_id',projectId)
      .in('node_id',scope.decisionIds),'id'),
  ]);
  const savedStatuses=await rowsByIds<AssignmentStatus>(bindings.map(b=>b.assignment_id),
    ids=>db.from('mission_assignments').select('id,status,updated_at,mission_id,job_key').in('id',ids),'id');
  if(preparingRetryAssignmentId && (!bindings.some(b=>b.assignment_id===preparingRetryAssignmentId&&b.node_id===principalId)
    ||savedStatuses.find(s=>s.id===preparingRetryAssignmentId)?.status!=='failed'))
    throw Error('Failed management retry binding changed');
  // Reclaim makes the same job nonterminal, so the preceding failure becomes
  // required evidence again. Select and read that exact future context now.
  const statuses=preparingRetryAssignmentId?savedStatuses.map(s=>s.id===preparingRetryAssignmentId?{...s,status:'running'}:s):savedStatuses;
  const chosen=selectManagementEvidenceIds(bindings,statuses,scope.decisionIds);
  const [savedEvidence,attempts]=await Promise.all([
    rowsByIds<ManagementRow>(chosen,ids=>db.from('mission_assignments')
      .select('id,status,result,detail,mission_id,role,agent_id,instruction,payload,dependencies,lease,lease_until,attempts')
      .in('id',ids),'id'),
    rowsByIds<ManagementRow>(packages.map(p=>String(p.id)),ids=>db.from('project_work_package_attempts')
      .select('*').in('package_id',ids),['package_id','attempt']),
  ]);
  if(preparingRetryAssignmentId){
    const job=savedEvidence.find(e=>e.id===preparingRetryAssignmentId);
    if(!job||job.status!=='failed'||job.role!=='work'||job.agent_id!==scope.principal.agent_id
      ||(job.payload as ManagementRow|null)?.organizationNodeId!==principalId||job.mission_id!==project.active_mission_id)
      throw Error('Failed management retry assignment changed');
  }
  // SQL preserves the failed result and detail when requeuing this job.
  const evidence=preparingRetryAssignmentId?savedEvidence.map(e=>e.id===preparingRetryAssignmentId?{...e,status:'running'}:e):savedEvidence;
  const evidenceMissions=await rowsByIds<ManagementRow>([...new Set(evidence.map(e=>String(e.mission_id)))],ids=>db.from('agent_missions')
      .select('id,project_id,project_kind,status').eq('project_id',projectId).in('id',ids),'id');
  let inputLimit=configuredInputLimit??DEFAULT_MISSION_INPUT_LIMIT;
  let preparingCheckpointId:string|undefined;
  // The mission under the current management decision, as the worker reads it.
  // Unknown (an explicit diagnostic ceiling with no saved pair) stays undefined,
  // which keeps the assembler's last resort off.
  let currentMissionIds:string[]|undefined;
  if(configuredInputLimit===undefined||preparingRetryAssignmentId){
    const jobs=savedEvidence.filter(e=>e.mission_id===project.active_mission_id&&e.role==='work'
      &&e.agent_id===scope.principal.agent_id&&(e.payload as ManagementRow|null)?.organizationNodeId===principalId
      &&bindings.some(b=>b.assignment_id===e.id&&b.node_id===principalId));
    if(jobs.length>1)throw Error('Current management assignment is ambiguous');
    const job=jobs[0];
    if(job){
      const {data:mission,error}=await db.from('agent_missions')
        .select('id,project_id,project_kind,project_evidence,objective,repository_id')
        .eq('id',job.mission_id).eq('project_id',projectId).single<Mission>();
      if(error||!mission||mission.id!==job.mission_id||mission.project_id!==projectId||mission.project_kind!=='management')
        throw Error('Current management mission binding unavailable');
      if(preparingRetryAssignmentId&&(mission.project_evidence as ManagementRow|null)?.organizationNodeId!==principalId)
        throw Error('Failed management retry mission principal changed');
      const managed=(mission.project_evidence as ManagementRow|null)?.previousMissionId;
      currentMissionIds=typeof managed==='string'&&managed?[managed]:[];
      if(preparingRetryAssignmentId&&project.status==='paused'&&project.phase==='research'){
        const previous=(mission.project_evidence as ManagementRow|null)?.previousMissionId;
        if(previous!=null){
          if(typeof previous!=='string'||!previous)throw Error('Paused research recovery checkpoint binding unavailable');
          preparingCheckpointId=previous;
        }
      }
      // Use the same saved-pair policy as actual inference. An unrelated or
      // unbound diagnostic retains 48k; explicit diagnostic ceilings still work.
      if(configuredInputLimit===undefined)inputLimit=missionInputLimit({mission,job:job as Assignment});
    }
  }
  const pendingIds=pendingWorkerMissionIds(principalId,project.phase,bindings,evidence,focused,statuses);
  const savedPendingMissions=await rowsByIds<ManagementRow>(pendingIds,ids=>db.from('agent_missions')
    .select('id,project_id,project_kind,status,objective,project_evidence,deadline,team,repository_id')
    .eq('project_id',projectId).in('id',ids),'id');
  let checkpoint=preparingCheckpointId?savedPendingMissions.find(m=>m.id===preparingCheckpointId):undefined;
  // A completed predecessor can have no pending worker jobs and needs no clock
  // projection. Read its saved binding rather than treating any missing ID as
  // evidence of that legitimate completed state.
  if(preparingCheckpointId&&!checkpoint){
    const {data,error}=await db.from('agent_missions').select('id,project_id,project_kind,status,deadline')
      .eq('id',preparingCheckpointId).eq('project_id',projectId).single<ManagementRow>();
    if(error||!data)throw Error('Paused research recovery checkpoint binding changed');
    checkpoint=data;
  }
  if(checkpoint&&(checkpoint.id!==preparingCheckpointId||checkpoint.project_id!==projectId||checkpoint.project_kind!=='research'
    ||!['running','blocked','completed','awaiting_approval'].includes(String(checkpoint.status))))
    throw Error('Paused research recovery checkpoint changed');
  const restoreClock=checkpoint&&['running','blocked'].includes(String(checkpoint.status))?checkpoint:undefined;
  if(restoreClock&&(!pendingIds.includes(String(restoreClock.id))
    ||typeof restoreClock.deadline!=='string'||!Number.isFinite(Date.parse(restoreClock.deadline))))
    throw Error('Paused research recovery checkpoint changed');
  // The locked SQL writer may restore an internal research clock that expired
  // during the owner's pause. Only status and deadline affect this projection;
  // queued jobs, full source, prior results and authority stay exactly as saved.
  const pendingMissions=restoreClock?savedPendingMissions.map(m=>m===restoreClock?{...m,status:'running'}:m):savedPendingMissions;
  // As the worker reads it: a blocked current mission stopped only by its own
  // window keeps the evidence ceiling of a running one. The database decides,
  // and only for a running project; a paused one has nothing to reopen.
  const reopenableMissionIds:string[]=[];
  for(const id of project.status==='running'?currentMissionIds??[]:[])
    if(pendingMissions.some(m=>m.id===id&&m.status==='blocked')&&await rpc<boolean>('project_org_mission_reopenable',{p_mission:id})===true)
      reopenableMissionIds.push(id);
  const exceptions=[...owned,...origin].filter((e,i,a)=>a.findIndex(v=>v.id===e.id)===i);
  const eligible=commissioningAppointment?eligibleCommissioningAgents(topology,team):null;
  if(eligible)requireCommissioningAgentPair(eligible);
  let packageRoles:CommissioningPackageRoles|undefined,packageCapacity:CommissioningSmartCapacity|undefined;
  if(commissioningPackage){
    if(packages.length)throw Error('Current milestone package already exists');
    const principal=focused.find(n=>n.id===principalId);
    if(!principal)throw Error('Persisted Delivery Manager unavailable');
    const stage=codingCapacityManagerStage(principal,focused,grants,project.approved_hash);
    packageRoles=committedCommissioningPackageRoles(principal,focused,team,decisions,statuses,grants,project.approved_hash,stage,project.milestone_index);
    packageCapacity=commissioningSmartCapacity(principal,project,focused,team,contracts,packageRoles,true);
  }
  const context={
    principalId,topology,scopedNodes:focused,project,executionTeam:eligible??team,
    exceptions,bindings,statuses,evidence,evidenceMissions,plans,dependencies,scopeGrants:grants,
    workerContracts:contracts,workPackages:packages,workPackageAttempts:attempts,work,decisions,pendingMissions,currentMissionIds,
    reopenableMissionIds,
  };
  // A transaction-time deadline is not known before resume. Bound the complete
  // raw projection instead of relying on timestamp-sensitive deduplication.
  // Forty JSON characters cover PostgreSQL's finite ISO timestamp text, including
  // quotes, a six-digit year, microseconds and a seconds-bearing UTC offset.
  const serialized=buildManagementDecisionContext(context,restoreClock?Number.MAX_SAFE_INTEGER:inputLimit);
  const capacityBound=restoreClock?{
    kind:'paused-research-clock' as const,checkpointMissionId:String(restoreClock.id),
    rawChars:serialized.length,deadlineJsonChars:JSON.stringify(restoreClock.deadline).length,maxDeadlineJsonChars:40,
  }:undefined;
  const chars=serialized.length+(capacityBound?Math.max(0,capacityBound.maxDeadlineJsonChars-capacityBound.deadlineJsonChars):0);
  if(chars>inputLimit)throw Error('Required management decision evidence exceeds bounded context; do not omit current contracts, unresolved exceptions, or necessary assignment results.');
  return {
    principalId,chars,capacityBound,
    // A capacity bound is not an exact future runtime serialization or receipt.
    sha256:capacityBound?null:createHash('sha256').update(serialized).digest('hex'),
    inputLimit,selectedAssignments:chosen.length,
    unresolvedExceptions:exceptions.filter(e=>e.status==='open').length,
    organizationNodes:topology.length,packageRoles,packageCapacity,
  };
}

export async function preflightManagementResume(p: Project): Promise<string | null> {
    if (p.organization_version !== 1 || !p.active_mission_id || !['paused', 'blocked', 'failed'].includes(p.status)) return null;
    const updatedAt = (p as Project & {updated_at?: string}).updated_at;
    const snapshot = ['management-context-preparation-v1', p.id, p.status, p.active_mission_id, updatedAt];
    const db = getSupabaseAdminClient();
    const { data: mission, error: missionError } = await db.from('agent_missions')
        .select('id,project_id,project_kind,project_evidence,status,detail,calls,routing_calls,actual_tokens,reserved_tokens')
        .eq('id', p.active_mission_id).eq('project_id', p.id)
        .maybeSingle<Pick<Mission, 'id' | 'project_id' | 'project_kind' | 'project_evidence' | 'status' | 'detail' | 'calls' | 'actual_tokens' | 'reserved_tokens'> & {routing_calls: number}>();
    if (missionError || !mission || mission.id !== p.active_mission_id || mission.project_id !== p.id)
        throw Error('Saved project recovery state unavailable');
    const overflow = 'Required management decision evidence exceeds bounded context; do not omit current contracts, unresolved exceptions, or necessary assignment results.';
    if (mission.project_kind !== 'management' || mission.status !== 'blocked' || mission.detail !== overflow) return null;
    if (typeof updatedAt !== 'string' || !Number.isFinite(Date.parse(updatedAt)))
        throw Error('Saved project recovery version unavailable');
    if (mission.calls !== 0 || mission.routing_calls !== 0 || mission.actual_tokens !== 0 || mission.reserved_tokens !== 0)
        throw Error('Management context recovery requires an unspent failed assignment');
    const { data: jobs, error: jobsError } = await db.from('mission_assignments')
        .select('id,mission_id,role,status,detail,agent_id,payload')
        .eq('mission_id', mission.id).eq('role', 'work').eq('status', 'failed').eq('detail', overflow).limit(2)
        .returns<Pick<Assignment, 'id' | 'mission_id' | 'role' | 'status' | 'detail' | 'agent_id' | 'payload'>>();
    const job = jobs?.[0];
    if (jobsError || jobs?.length !== 1 || !job || job.mission_id !== mission.id || job.role !== 'work'
        || job.status !== 'failed' || job.detail !== overflow || typeof job.payload?.organizationNodeId !== 'string')
        throw Error('Exact failed management assignment unavailable');
    const { data: binding, error: bindingError } = await db.from('project_organization_assignments')
        .select('assignment_id,node_id').eq('assignment_id', job.id).maybeSingle<{assignment_id: string; node_id: string}>();
    if (bindingError || !binding || binding.assignment_id !== job.id || binding.node_id !== job.payload.organizationNodeId)
        throw Error('Failed management assignment principal changed');
    if ((mission.project_evidence as ManagementRow | null)?.organizationNodeId !== binding.node_id)
        throw Error('Failed management mission principal changed');
    const { data: principal, error: principalError } = await db.from('project_organization_nodes')
        .select('id,project_id,agent_id,kind,status').eq('id', binding.node_id).eq('project_id', p.id)
        .maybeSingle<{id: string; project_id: string; agent_id: string; kind: string; status: string}>();
    if (principalError || !principal || principal.id !== binding.node_id || principal.project_id !== p.id
        || principal.kind === 'worker' || principal.status !== 'active' || principal.agent_id !== job.agent_id)
        throw Error('Failed management assignment principal changed');
    // Validate the same durable decision evidence the worker will use before
    // resuming. The existing SQL writer independently preserves retry authority,
    // paid-call history and the exact assignment under its transaction locks.
    // The initial specification review is already determined by its completed
    // candidate, dependency and appointed reviewer. Validate that exact worker
    // request instead of building a management prompt which will never be used.
    const previous=(mission.project_evidence as ManagementRow|null)?.previousMissionId;
    const completedCheckpoint=p.phase==='specification'&&typeof previous==='string'
        ?await db.from('agent_missions').select('id').eq('id',previous).eq('project_id',p.id).eq('status','completed').maybeSingle<{id:string}>():null;
    if(completedCheckpoint?.error)throw Error('Completed specification checkpoint unavailable');
    const completedHandoff=Boolean(completedCheckpoint?.data)&&await completedSpecificationHandoff(p.id,mission.id,previous);
    const establishedDevelopmentScope=await initialDevelopmentScopeCommand(p as unknown as ManagementRow,mission.id,binding.node_id);
    if (!establishedDevelopmentScope&&!completedHandoff&&!await preflightInitialSpecificationReview(p, mission.project_evidence, job.payload, binding.node_id)
        && !await preflightSpecificationFollowup(p, mission.project_evidence, job.payload, binding.node_id)) {
        const current = await preflightManagementContext(p.id, binding.node_id, false, false, undefined, job.id);
        if (current.principalId !== binding.node_id || current.chars > current.inputLimit)
            throw Error('Current management context cannot fit without losing required evidence');
    }
    return 'management-context-preparation-v1:' + createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}

async function preflightInitialSpecificationReview(p:Project,managementEvidence:unknown,managementPayload:unknown,principalId:string):Promise<boolean>{
    const previous=(managementEvidence as ManagementRow|null)?.previousMissionId;
    if(p.phase!=='specification'||typeof previous!=='string')return false;
    const db=getSupabaseAdminClient();
    const {data:mission,error}=await db.from('agent_missions').select('*')
        .eq('id',previous).eq('project_id',p.id).maybeSingle<Mission>();
    if(error||!mission)throw Error('Initial specification review checkpoint unavailable');
    if(mission.project_kind!=='specification'||(mission.project_evidence as ManagementRow|null)?.projectProfile!=='game')return false;
    const jobs=await completeManagementRows<Assignment>(()=>db.from('mission_assignments').select('*').eq('mission_id',mission.id),'id');
    if(jobs.some(j=>j.role==='revise'||j.role==='review'&&j.status==='completed'))return false;
    const candidates=jobs.filter(j=>j.job_key==='compose'&&j.role==='compose'&&j.status==='completed');
    const reviews=jobs.filter(j=>j.job_key==='review'&&j.role==='review');
    if(candidates.length!==1||reviews.length!==1)return false;
    const candidate=candidates[0],review=reviews[0];
    if(!initialSpecificationReviewFormat(mission,candidate))return false;
    const marker=(managementPayload as ManagementRow|null)?.deterministicReviewCommissioning as ManagementRow|undefined;
    if(marker&&(marker.assignmentId!==review.id||marker.checkpointMissionId!==mission.id))
        throw Error('Initial specification review resume identity changed');
    if(review.status!=='queued'||review.attempts!==0||review.result!==null||review.lease||review.lease_until)return false;
    if(mission.status!=='running'||candidate.agent_id===review.agent_id||candidate.lease||candidate.lease_until
        ||review.dependencies.length!==1||review.dependencies[0]!=='compose')
        throw Error('Initial specification review candidate or dependency changed');
    const [bindings,contracts]=await Promise.all([
        completeManagementRows<AssignmentBinding>(()=>db.from('project_organization_assignments').select('assignment_id,node_id')
            .in('assignment_id',[candidate.id,review.id]),'assignment_id'),
        completeManagementRows<ManagementRow>(()=>db.from('project_worker_contracts').select('*').eq('project_id',p.id)
            .in('target_assignment',[candidate.id,review.id]),'id'),
    ]);
    const candidateBinding=bindings.find(b=>b.assignment_id===candidate.id),reviewBinding=bindings.find(b=>b.assignment_id===review.id);
    if(bindings.length!==2||!candidateBinding||!reviewBinding||candidateBinding.node_id===reviewBinding.node_id)
        throw Error('Initial specification reviewer assignment binding changed');
    const nodes=await rowsByIds<ManagementNode>([principalId,candidateBinding.node_id,reviewBinding.node_id],
        ids=>db.from('project_organization_nodes').select('*').eq('project_id',p.id).in('id',ids),'id');
    const principal=nodes.find(n=>n.id===principalId),writer=nodes.find(n=>n.id===candidateBinding.node_id),reviewer=nodes.find(n=>n.id===reviewBinding.node_id);
    if(!principal||!writer||!reviewer||principal.status!=='active'||principal.kind==='worker'
        ||[writer,reviewer].some(n=>n.kind!=='worker'||n.status!=='active'||n.parent_id!==principalId
            ||!Array.isArray(n.tools)||!n.tools.includes('analysis'))
        ||(reviewer.tools as string[]).includes('development')
        ||writer.agent_id!==candidate.agent_id||reviewer.agent_id!==review.agent_id)
        throw Error('Initial specification reviewer reporting authority changed');
    const agents=await rowsByIds<ManagementRow>([candidate.agent_id,review.agent_id],
        ids=>db.from('managed_agents').select('id,version,archived').in('id',ids),'id');
    if(agents.length!==2||agents.some(a=>a.archived!==false||a.version!==mission.team.find(t=>t.id===a.id)?.version))
        throw Error('Initial specification reviewer roster changed');
    const source=contracts.find(c=>c.target_assignment===candidate.id);
    if(contracts.length!==1||!source||source.manager_id!==principalId||source.worker_id!==writer.id
        ||source.role!=='compose'||source.agent_version!==mission.team.find(t=>t.id===candidate.agent_id)?.version
        ||(source.contract as ManagementRow|null)?.parentObjective!==principal.objective)
        throw Error('Initial specification candidate SMART authority changed');
    const cutoff=Math.min(...[p.deadline,mission.deadline,principal.deadline,writer.deadline,reviewer.deadline].map(v=>Date.parse(String(v))));
    if(!Number.isFinite(cutoff)||cutoff-Date.now()<180000)throw Error('Initial specification review execution window is insufficient');
    const calls=await completeManagementRows<ManagementRow>(()=>db.from('mission_calls').select('id,lease,created_at,status,reserved_tokens,actual_tokens,model,provider_receipt')
        .eq('job_id',candidate.id),'id');
    const authenticated=(call:ManagementRow,operation:string)=>{
        const envelope=call.provider_receipt as {version?:number;receipt?:ManagementRow}|null,receipt=envelope?.receipt;
        return call.status==='completed'&&Number.isSafeInteger(call.actual_tokens)&&Number(call.actual_tokens)>0
            &&Number.isSafeInteger(call.reserved_tokens)&&Number(call.reserved_tokens)>0&&envelope?.version===1
            &&receipt?.operation===operation&&receipt.responseStatus==='completed'
            &&typeof receipt.id==='string'&&receipt.id.length>0&&typeof receipt.requestId==='string'&&receipt.requestId.length>0
            &&call.model===String(receipt.provider)+':'+String(receipt.model)
            &&Number((receipt.usage as ManagementRow)?.total_tokens)===call.actual_tokens;
    };
    const execution=calls.filter(c=>authenticated(c,'execution')&&c.model===candidate.result?.provider+':'+candidate.result?.model)
        .sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)))[0];
    if(!execution||!calls.some(c=>authenticated(c,'routing')&&c.lease===execution.lease&&String(c.created_at)<=String(execution.created_at)))
        throw Error('Initial specification review authenticated candidate receipts unavailable');
    initialSpecificationReviewRequest({mission:await withSavedReading(mission),job:review},jobs);
    return true;
}

/** A failed independent review already establishes the existing correction and
 * second review jobs. Validate their exact saved lineage and worker request;
 * the authenticated native resume and SMART writer still enforce all authority. */
async function preflightSpecificationFollowup(p:Project,managementEvidence:unknown,managementPayload:unknown,principalId:string):Promise<boolean>{
    const previous=(managementEvidence as ManagementRow|null)?.previousMissionId;
    if(p.phase!=='specification'||typeof previous!=='string')return false;
    const db=getSupabaseAdminClient();
    const {data:savedMission,error}=await db.from('agent_missions').select('*')
        .eq('id',previous).eq('project_id',p.id).maybeSingle<Mission>();
    if(error||!savedMission)throw Error('Specification follow-up checkpoint unavailable');
    let mission=await withSavedReading(savedMission);
    const jobs=await completeManagementRows<Assignment>(()=>db.from('mission_assignments').select('*').eq('mission_id',mission.id),'id');
    // Only this established correction chain can project an internal clock.
    // Other workflows keep their existing management preparation path.
    const stage=specificationFollowupStage(mission.status==='blocked'?{...mission,status:'running'}:mission,jobs);
    if(!stage)return false;
    // The native read-only guard proves the exact idle interval since this
    // zero-call coordination failure. Project only that unused internal clock;
    // the authenticated writer rechecks the same frozen checkpoint under locks.
    // No source grant, owner deadline, attempt or provider receipt is changed.
    if(Date.parse(String(mission.deadline))-Date.now()<180000||mission.status==='blocked'){
        const clock=await rpc<{checkpointMissionId:string;blockEventId:string;previousDeadline:string;deadline:string;unusedMilliseconds:number}|null>(
            'project_management_context_checkpoint_clock',{p_project:p.id,p_manager:p.active_mission_id,p_checkpoint:mission.id});
        if(!clock||clock.checkpointMissionId!==mission.id||typeof clock.blockEventId!=='string'||!clock.blockEventId
            ||Date.parse(clock.previousDeadline)!==Date.parse(String(mission.deadline))
            ||!Number.isFinite(clock.unusedMilliseconds)||clock.unusedMilliseconds<180000
            ||!Number.isFinite(Date.parse(clock.deadline))||Date.parse(clock.deadline)-Date.now()<180000
            ||Date.parse(clock.deadline)>Date.parse(String(p.deadline)))
            throw Error('Specification follow-up execution window is insufficient');
        mission={...mission,status:'running',deadline:clock.deadline};
    }
    const {target}=stage;
    const marker=(managementPayload as ManagementRow|null)?.deterministicReviewCommissioning as ManagementRow|undefined;
    if(marker&&(marker.assignmentId!==target.id||marker.checkpointMissionId!==mission.id))
        throw Error('Specification follow-up resume identity changed');
    const relevant=jobs.filter(j=>['compose','review','revision','review_again'].includes(j.job_key));
    const completed=relevant.filter(j=>j.status==='completed');
    const [bindings,contracts]=await Promise.all([
        completeManagementRows<AssignmentBinding>(()=>db.from('project_organization_assignments').select('assignment_id,node_id')
            .in('assignment_id',relevant.map(j=>j.id)),'assignment_id'),
        completeManagementRows<ManagementRow>(()=>db.from('project_worker_contracts').select('*').eq('project_id',p.id)
            .in('target_assignment',relevant.map(j=>j.id)),'id'),
    ]);
    if(bindings.length!==relevant.length||contracts.some(c=>c.target_assignment===target.id))
        throw Error('Specification follow-up assignment authority changed');
    const nodes=await rowsByIds<ManagementNode>([...new Set([principalId,...bindings.map(b=>b.node_id)])],
        ids=>db.from('project_organization_nodes').select('*').eq('project_id',p.id).in('id',ids),'id');
    const principal=nodes.find(n=>n.id===principalId);
    if(!principal||principal.status!=='active'||principal.kind==='worker')
        throw Error('Specification follow-up manager changed');
    const agents=await rowsByIds<ManagementRow>([...new Set(relevant.map(j=>j.agent_id))],
        ids=>db.from('managed_agents').select('id,version,archived').in('id',ids),'id');
    const cutoffs=[p.deadline,mission.deadline,principal.deadline];
    for(const job of relevant){
        const binding=bindings.find(b=>b.assignment_id===job.id),worker=nodes.find(n=>n.id===binding?.node_id);
        const agent=agents.find(a=>a.id===job.agent_id),savedAgent=mission.team.find(a=>a.id===job.agent_id);
        if(!worker||worker.kind!=='worker'||worker.status!=='active'||worker.parent_id!==principalId
            ||worker.agent_id!==job.agent_id||!Array.isArray(worker.tools)||!worker.tools.includes('analysis')
            ||job.role==='review'&&worker.tools.includes('development')
            ||!agent||agent.archived!==false||!savedAgent||agent.version!==savedAgent.version)
            throw Error('Specification follow-up worker reporting authority changed');
        cutoffs.push(worker.deadline as string);
        if(job.status==='completed'){
            const source=contracts.filter(c=>c.target_assignment===job.id);
            if(source.length!==1||source[0].manager_id!==principalId||source[0].worker_id!==worker.id
                ||source[0].role!==job.role||source[0].agent_version!==agent.version
                ||(source[0].contract as ManagementRow|null)?.parentObjective!==principal.objective)
                throw Error('Specification follow-up source SMART changed');
        }
    }
    const cutoff=Math.min(...cutoffs.map(v=>Date.parse(String(v))));
    if(!Number.isFinite(cutoff)||cutoff-Date.now()<180000)throw Error('Specification follow-up execution window is insufficient');
    const calls=await completeManagementRows<ManagementRow>(()=>db.from('mission_calls')
        .select('id,job_id,lease,created_at,status,reserved_tokens,actual_tokens,model,provider_receipt')
        .in('job_id',completed.map(j=>j.id)),'id');
    const authenticated=(call:ManagementRow,operation:string)=>{
        const envelope=call.provider_receipt as {version?:number;receipt?:ManagementRow}|null,receipt=envelope?.receipt;
        return call.status==='completed'&&Number.isSafeInteger(call.actual_tokens)&&Number(call.actual_tokens)>0
            &&Number.isSafeInteger(call.reserved_tokens)&&Number(call.reserved_tokens)>0&&envelope?.version===1
            &&receipt?.operation===operation&&receipt.responseStatus==='completed'
            &&typeof receipt.id==='string'&&receipt.id.length>0&&typeof receipt.requestId==='string'&&receipt.requestId.length>0
            &&call.model===String(receipt.provider)+':'+String(receipt.model)
            &&Number((receipt.usage as ManagementRow)?.total_tokens)===call.actual_tokens;
    };
    for(const job of completed){
        const executions=calls.filter(c=>c.job_id===job.id&&authenticated(c,'execution'));
        if(!executions.some(execution=>calls.some(c=>c.job_id===job.id&&authenticated(c,'routing')
            &&c.lease===execution.lease&&String(c.created_at)<=String(execution.created_at))))
            throw Error('Specification follow-up authenticated source receipts unavailable');
    }
    // Constructing the shared request checks complete findings and the unchanged
    // worker envelope. No provider call, reservation or state mutation occurs.
    if(!stage.request)throw Error('Specification follow-up request unavailable');
    return true;
}
