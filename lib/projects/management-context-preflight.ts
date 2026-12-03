import {createHash} from 'node:crypto';
import type {Project} from './store';
import type {Mission,Assignment} from '@/lib/missions/types';
import {getSupabaseAdminClient} from '@/lib/data/supabase/admin';
import {DEFAULT_MISSION_INPUT_LIMIT,missionInputLimit} from '@/lib/missions/request-budget';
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
    db.from('work_projects').select('id,objective,team,approved_hash,verified_sha,phase,deadline,spec,milestone_index,max_cycles,active_mission_id,status')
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
  let inputLimit=configuredInputLimit??DEFAULT_MISSION_INPUT_LIMIT;
  let preparingCheckpointId:string|undefined;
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
    exceptions,bindings,statuses,evidence,plans,dependencies,scopeGrants:grants,
    workerContracts:contracts,workPackages:packages,workPackageAttempts:attempts,work,decisions,pendingMissions,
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
    const current = await preflightManagementContext(p.id, binding.node_id, false, false, undefined, job.id);
    if (current.principalId !== binding.node_id || current.chars > current.inputLimit)
        throw Error('Current management context cannot fit without losing required evidence');
    return 'management-context-preparation-v1:' + createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}
