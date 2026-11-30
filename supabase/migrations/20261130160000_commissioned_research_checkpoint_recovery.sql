-- Recover only a persisted duplicate-commissioning failure with retained paid
-- research. Restore its unused internal time, never owner spending authority.
BEGIN;
create unique index project_commissioned_research_one_resume on public.project_events(project_id,(data->>'checkpointMissionId'))
 where event='resume' and data->>'recovery'='commissioned-research-state-recovery';
create trigger project_commissioned_research_resume_immutable before update or delete on public.project_events
 for each row when (old.event='resume' and old.data->>'recovery'='commissioned-research-state-recovery')
 execute function public.project_org_change_immutable();
create function public.project_recover_commissioned_research(p_id uuid,p_actor uuid,p_chat uuid,p_text text default '')
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare p work_projects;saved agent_missions;coordinator agent_missions;grant_row project_organization_authority;
 grant_event project_events;block_event project_events;checkpoint_event project_events;saved_run project_runs;
 next_deadline timestamptz;recovery_job mission_assignments;recovery_error jsonb;recovery_contracts jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into strict p from work_projects where id=p_id and actor_id=p_actor and chat_id=p_chat for update;
 if not (p.status='running' and exists(select 1 from project_events e where e.project_id=p.id
   and e.event='resume' and e.data->>'recovery'='commissioned-research-state-recovery'
   and e.data->>'checkpointMissionId'=p.active_mission_id::text)
  or p.status='blocked' and p.phase='research' and exists(select 1 from agent_missions m join mission_assignments j on j.mission_id=m.id
   where m.id=p.active_mission_id and m.project_kind='management' and m.status='blocked'
    and j.detail like 'Mission state operation failed: %project_worker_contracts_target_assignment_key%')) then return null;end if;
 if not exists(select 1 from project_organization_authority authority where authority.project_id=p.id
  and standalone_authorize_scope(authority.owner_id,p_actor,p_chat)) then raise exception 'Current authenticated owner scope required';end if;
 if p.status='running' and exists(select 1 from project_events e where e.project_id=p.id
  and e.event='resume' and e.data->>'recovery'='commissioned-research-state-recovery'
  and e.data->>'checkpointMissionId'=p.active_mission_id::text
  and not exists(select 1 from project_events later where later.project_id=p.id and later.event in ('pause','stop','block') and later.created_at>e.created_at)) then
  return to_jsonb(p);
 end if;
 if p.status='blocked' and p.phase='research'
  and exists(select 1 from agent_missions m join mission_assignments j on j.mission_id=m.id where m.id=p.active_mission_id and m.project_kind='management' and m.status='blocked' and j.detail like 'Mission state operation failed: %project_worker_contracts_target_assignment_key%') then
  select * into coordinator from agent_missions where id=p.active_mission_id;
  select * into saved from agent_missions where id::text=coordinator.project_evidence->>'previousMissionId';
  select * into saved_run from project_runs where project_id=p.id and mission_id=saved.id;
  select * into grant_row from project_organization_authority where project_id=p.id;
  select * into grant_event from project_events where project_id=p.id and event='organization_financial_authority' and created_at=grant_row.created_at order by id limit 1;
  select * into block_event from project_events where project_id=p.id and event='block' order by created_at desc,id desc limit 1;
  select * into checkpoint_event from project_events where project_id=p.id and event='child' and created_at=saved.created_at order by id limit 1;
  select * into recovery_job from mission_assignments where mission_id=coordinator.id and status='failed';
  begin
   recovery_error:=substring(recovery_job.detail from length('Mission state operation failed: ')+1)::jsonb;
  exception when others then raise exception 'Invalid persisted commissioning failure evidence';end;
  if not coalesce((
   p.organization_version=1 and not project_provider_mode(p.id)
   and p.deadline>now() and p.lease is null and p.lease_until is null
   and p.spec is null and p.approval_hash is null and p.approved_hash is null
   and p.cycles=0 and p.milestone_index=0 and p.verified_sha is null and p.preview is null
   and grant_row.autonomous_execution and grant_row.ceiling_microusd>0
   and grant_row.per_call_microusd>0 and grant_row.per_call_microusd<=grant_row.ceiling_microusd
   and standalone_authorize_scope(grant_row.owner_id,p.actor_id,p.chat_id)
   and grant_row.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
   and grant_event.data=jsonb_build_object('owner',grant_row.owner_id,'objectiveHash',grant_row.objective_hash,
    'ceilingMicrousd',grant_row.ceiling_microusd,'perCallMicrousd',grant_row.per_call_microusd,'autonomousExecution',true,
    'terms',jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,'repositoryId',p.repository_id,
     'repository',p.repository_full_name,'deadline',grant_event.data#>>'{terms,deadline}',
     'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance)))
   and (grant_event.data#>>'{terms,deadline}')::timestamptz=p.deadline
   and coordinator.project_id=p.id and coordinator.calls>0
   and exists(select 1 from mission_assignments j join project_organization_assignments b on b.assignment_id=j.id
    join project_organization_nodes n on n.id=b.node_id
    where j.mission_id=coordinator.id and j.role='work' and j.status='failed' and j.attempts>0
     and j.agent_id=n.agent_id and n.project_id=p.id and n.id::text=coordinator.project_evidence->>'organizationNodeId'
     and j.payload->>'organizationNodeId'=n.id::text
     and b.contract_hash=encode(sha256(convert_to(project_canonical(n.acceptance),'UTF8')),'hex'))
   and coordinator.created_at>=saved.created_at and block_event.created_at>=coordinator.created_at
   and block_event.data->>'detail'='Project management cannot achieve its objective within bounded retry authority'
   and p.impediment->>'impediment'=block_event.data->>'detail' and p.impediment->>'step'='research'
   and exists(select 1 from project_organization_nodes n where n.id::text=coordinator.project_evidence->>'organizationNodeId'
    and n.project_id=p.id and n.kind='project_director' and n.parent_id is null and n.status='active' and n.deadline>now())
   and p.detail=block_event.data->>'detail'
   and not exists(select 1 from project_events e where e.project_id=p.id and e.event in ('pause','stop','resume') and e.created_at>block_event.created_at)
   and recovery_error->>'code'='23505'
   and recovery_error->>'message'='duplicate key value violates unique constraint "project_worker_contracts_target_assignment_key"'
   and recovery_job.result=jsonb_build_object('detail',recovery_job.detail,'diagnostic',jsonb_build_object('stage','work','errorType','Error','acceptedIssue',false))
   and (select count(*) from mission_assignments where mission_id=coordinator.id)=1
   and recovery_job.lease is null and recovery_job.lease_until is null and recovery_job.updated_at<=block_event.created_at
   and coordinator.updated_at<=block_event.created_at
   and exists(select 1 from project_worker_contracts c join mission_assignments j on j.id=c.target_assignment
    where c.project_id=p.id and j.mission_id=saved.id and c.manager_id::text=coordinator.project_evidence->>'organizationNodeId'
     and recovery_error->>'details'='Key (target_assignment)=('||j.id::text||') already exists.')
   and saved.project_id=p.id and saved.project_kind='research' and saved.repository_id is null
   and (saved.status='running' and saved.deadline>now() or saved.status='blocked'
    and saved.deadline<=now() and saved.detail='Mission deadline reached. Inspect partial results; no new work will start.')
   and saved.deadline>saved.created_at and saved.deadline<=p.deadline
   and saved.result is null and block_event.created_at<saved.deadline
   and not exists(select 1 from jsonb_array_elements(saved.team) member where not exists(
    select 1 from managed_agents a join project_organization_nodes n on n.agent_id=a.id
     where a.id::text=member->>'id' and a.version=(member->>'version')::integer and a.config=member->'config' and not a.archived
      and n.project_id=p.id and n.kind='worker' and n.parent_id::text=coordinator.project_evidence->>'organizationNodeId'
      and n.status='active' and n.deadline>now()))
   and saved_run.kind='research' and saved_run.binding is null and saved_run.outcome is null and saved_run.milestone_index=p.milestone_index
   and saved_run.ordinal=(select max(r.ordinal) from project_runs r where r.project_id=p.id)
   and checkpoint_event.data->>'kind'='research' and checkpoint_event.data->>'objective'=saved.objective
   and checkpoint_event.data->'evidence'=saved.project_evidence
   and (select count(*) from mission_assignments j where j.mission_id=saved.id and j.role='plan')=1
   and exists(select 1 from mission_assignments j join project_worker_admissions admission on admission.assignment_id=j.id
    join project_worker_contracts c on c.id=admission.contract_id
    where j.mission_id=saved.id and j.role='plan' and j.status='completed' and j.attempts>0
     and length(j.result->>'text')>0 and jsonb_array_length(j.result#>'{output,assignments}')>0
     and c.target_assignment=j.id and c.project_id=p.id and admission.fingerprint=project_smart_fingerprint(j)
     and exists(select 1 from mission_calls call where call.job_id=j.id and call.status='completed' and call.actual_tokens is not null))
   and exists(select 1 from project_worker_contracts c join mission_assignments j on j.id=c.target_assignment
    where j.mission_id=saved.id and j.role='work')
   and not exists(select 1 from mission_assignments j where j.mission_id=saved.id and j.status='queued'
    and not exists(select 1 from unnest(j.dependencies) dependency where not exists(select 1 from mission_assignments predecessor
     where predecessor.mission_id=saved.id and predecessor.job_key=dependency and predecessor.status='completed'))
    and not exists(select 1 from project_worker_contracts c where c.target_assignment=j.id))
   and not exists(select 1 from mission_assignments j where j.mission_id=saved.id and (
    j.created_at>block_event.created_at or j.updated_at>block_event.created_at or j.lease is not null or j.lease_until is not null
    or j.role not in ('plan','work','compose','review')
    or j.role='work' and coalesce(j.payload->>'capability','') not in ('analysis','research','writing','repository_review')
    or j.role<>'plan' and (j.status<>'queued' or j.attempts<>0 or j.result is not null
     or exists(select 1 from project_worker_admissions a where a.assignment_id=j.id))
    or not exists(select 1 from project_organization_assignments binding join project_organization_nodes w on w.id=binding.node_id
     join managed_agents a on a.id=w.agent_id where binding.assignment_id=j.id and w.project_id=p.id
      and w.parent_id::text=coordinator.project_evidence->>'organizationNodeId' and w.kind='worker' and w.agent_id=j.agent_id
      and w.deadline>now() and not a.archived and w.status in ('active','accepted')
      and binding.contract_hash=encode(sha256(convert_to(project_canonical(w.acceptance),'UTF8')),'hex'))))
   and not exists(select 1 from project_worker_contracts c join mission_assignments j on j.id=c.target_assignment
    join project_organization_nodes w on w.id=c.worker_id join project_organization_nodes n on n.id=c.manager_id
    join managed_agents a on a.id=w.agent_id where j.mission_id=saved.id and j.role<>'plan' and coalesce((
     c.created_at>block_event.created_at or c.deadline<=block_event.created_at
     or jsonb_typeof(c.contract->'paths') is distinct from 'array' or c.contract->>'capability' is null
     or c.contract->>'deadline' is null or c.contract#>>'{estimate,seconds}' is null
     or c.deadline<> (c.contract->>'deadline')::timestamptz or c.deadline>saved.deadline
     or not exists(select 1 from project_organization_decisions decision
      where decision.assignment_id=c.decision_assignment and decision.project_id=p.id and decision.node_id=c.manager_id
       and decision.created_at<=block_event.created_at and exists(select 1 from jsonb_array_elements(decision.decision) command
        where command->>'action'='authorize_assignment' and command->>'assignmentId'=j.id::text and command->'smart'=c.contract))
     or c.project_id<>p.id or c.manager_id::text<>coordinator.project_evidence->>'organizationNodeId'
     or not exists(select 1 from project_organization_assignments binding where binding.assignment_id=j.id and binding.node_id=c.worker_id) or w.status not in ('active','accepted') or w.deadline<=now() or w.agent_id<>j.agent_id or w.parent_id<>n.id or c.role<>j.role
     or c.agent_version<>a.version or c.scope_hash is distinct from p.approved_hash
     or c.parent_hash<>encode(sha256(convert_to(n.objective,'UTF8')),'hex')
     or not w.tools<@n.tools
     or c.contract->>'instruction'<>j.instruction or not (case when c.role in ('compose','review','revise') then 'analysis'
      when c.contract->>'capability'='writing' then 'analysis' else c.contract->>'capability' end)=any(w.tools)
     or exists(select 1 from jsonb_array_elements_text(c.contract->'paths') path where not exists(
      select 1 from unnest(coalesce((select g.paths from project_organization_scope_grants g where g.node_id=w.id and g.scope_hash=p.approved_hash),w.scope_paths)) prefix
       where path=prefix or right(prefix,1)='/' and starts_with(path,prefix)))
     or (c.contract#>>'{estimate,seconds}')::bigint*c.max_assignments>extract(epoch from least(p.deadline,w.deadline,n.deadline,now()+(c.deadline-block_event.created_at))-now())),true))
   and not exists(select 1 from project_worker_contracts c where c.project_id=p.id and c.created_at>block_event.created_at)
   and not exists(select 1 from project_organization_nodes n where n.project_id=p.id and n.created_at>block_event.created_at)
   and not exists(select 1 from project_organization_contract_changes c where c.project_id=p.id and c.changed_at>block_event.created_at)
   and not exists(select 1 from project_worker_admissions a join mission_assignments j on j.id=a.assignment_id join agent_missions m on m.id=j.mission_id where m.project_id=p.id and a.created_at>block_event.created_at)
   and not exists(select 1 from benchmark_budget_calls c join benchmark_budget_accounts a on a.id=c.account_id where a.developer_project_id=p.id and c.created_at>block_event.created_at)
   and not exists(select 1 from project_organization_decisions d where d.project_id=p.id and d.created_at>block_event.created_at)
   and not exists(select 1 from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id
    where m.project_id=p.id and (c.created_at>block_event.created_at or (c.provider_receipt->>'observedAt')::timestamptz>block_event.created_at))
   and not exists(select 1 from agent_tasks t join mission_assignments j on j.id=t.id where j.mission_id=saved.id)
   and not exists(select 1 from agent_missions m where m.project_id=p.id and m.id<>saved.id and m.status in ('draft','running','awaiting_approval'))
   and not exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id where m.project_id=p.id
    and (j.lease is not null or j.lease_until is not null or j.status in ('running','waiting_external')))
   and not exists(select 1 from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id
    where m.project_id=p.id and (c.status<>'completed' or c.actual_tokens is null or c.organization_exposure_microusd is null))
   and not exists(select 1 from benchmark_budget_calls c join benchmark_budget_accounts a on a.id=c.account_id
    where a.developer_project_id=p.id and (c.state<>'settled' or c.actual_tokens is null
      or not exists(select 1 from benchmark_dollar_exposures e where e.call_id=c.id)))
   and not project_provider_request_pending(p.id)
   and not exists(select 1 from project_events e where e.project_id=p.id and e.event='resume'
    and e.data->>'recovery'='commissioned-research-state-recovery' and e.data->>'checkpointMissionId'=saved.id::text)
   and (select count(*) from agent_missions where project_id=p.id)<p.max_missions
   and (select coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) from agent_missions where project_id=p.id)<p.token_allowance
   and (select coalesce(sum(c.organization_exposure_microusd),0) from mission_calls c join mission_assignments j on j.id=c.job_id
    join agent_missions m on m.id=j.mission_id where m.project_id=p.id)
    +(select coalesce(sum(e.exposure_microusd),0) from benchmark_dollar_exposures e join benchmark_budget_calls c on c.id=e.call_id
      join benchmark_budget_accounts a on a.id=c.account_id where a.developer_project_id=p.id and c.legacy_mission_call_id is null)<grant_row.ceiling_microusd
  ),false) then raise exception 'Authenticated retained research commissioning checkpoint is not eligible for recovery';end if;
  next_deadline:=least(p.deadline,now()+(saved.deadline-block_event.created_at));
  select jsonb_agg(jsonb_build_object('prior',to_jsonb(c),'deadline',least(p.deadline,w.deadline,n.deadline,now()+(c.deadline-block_event.created_at))) order by c.id)
   into recovery_contracts from project_worker_contracts c join mission_assignments j on j.id=c.target_assignment
   join project_organization_nodes w on w.id=c.worker_id join project_organization_nodes n on n.id=c.manager_id
   where j.mission_id=saved.id and j.role<>'plan';
  -- The complete prior rows and replacement deadlines are retained immutably
  -- in the same transaction. No admission, binding, budget or result changes.
  update project_worker_contracts c set deadline=(x->>'deadline')::timestamptz,
   contract=jsonb_set(c.contract,'{deadline}',x->'deadline')
   from jsonb_array_elements(recovery_contracts) x where c.id=(x#>>'{prior,id}')::uuid;
  update agent_missions set status='running',deadline=next_deadline,detail=null,updated_at=now() where id=saved.id;
  update work_projects set status='running',active_mission_id=saved.id,
   detail='Resuming saved research after correction of commissioning; existing authorization, charges and failure history are preserved.',
   updated_at=now() where id=p.id;
  insert into project_events(project_id,event,data) values(p.id,'resume',jsonb_build_object(
   'text',p_text,'previous_status',p.status,'recovery','commissioned-research-state-recovery',
   'checkpointMissionId',saved.id,'sourceMissionId',coordinator.id,'managerId',coordinator.project_evidence->>'organizationNodeId',
   'blockEventId',block_event.id,'authorizationEventId',grant_event.id,'priorMissionDeadline',saved.deadline,
   'missionDeadline',next_deadline,'parentDeadline',p.deadline,'priorCheckpoint',to_jsonb(saved),'priorProject',to_jsonb(p),'recoveryOperationPaidInference',0,'contracts',recovery_contracts,'failureAssignmentId',recovery_job.id,'blockedAt',block_event.created_at));
  select * into strict p from work_projects where id=p.id;
  perform project_publish(p.id,p.detail);return to_jsonb(p);
 end if;
 return null;
end $$;
revoke all on function public.project_recover_commissioned_research(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.project_recover_commissioned_research(uuid,uuid,uuid,text) to service_role;
DO $patch$
DECLARE body text;anchor text;
BEGIN
 body:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
 anchor:=' preparation_deadline timestamptz;begin';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected control declarations';END IF;
 body:=replace(body,anchor,' preparation_deadline timestamptz; recovery_result jsonb;begin');
 anchor:=' if p_action=''status'' then return to_jsonb(p);end if;';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected control entry';END IF;
 EXECUTE replace(body,anchor,anchor||$resume$
 if p_action='resume' then
  recovery_result:=project_recover_commissioned_research(p.id,p_actor,p_chat,p_text);
  if recovery_result is not null then return recovery_result;end if;
 end if;
$resume$);
END $patch$;
COMMIT;
