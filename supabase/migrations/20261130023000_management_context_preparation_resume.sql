-- A deterministic failure to assemble management evidence is not a failed
-- management decision. Keep its durable record and the saved worker checkpoint;
-- do not commission another management mission or reset consumed authority.
BEGIN;
create function public.project_management_context_preparation_failed(p_mission uuid)
returns boolean language sql stable security invoker set search_path=public,pg_temp as $$
 select exists(select 1 from agent_missions m
  join mission_assignments j on j.mission_id=m.id
  join project_organization_assignments binding on binding.assignment_id=j.id
  join project_organization_nodes n on n.id=binding.node_id
  join managed_agents agent on agent.id=n.agent_id
  where m.id=p_mission and m.project_kind='management' and m.status='blocked'
   and not project_provider_mode(m.project_id)
   and m.detail='Required management decision evidence exceeds bounded context; do not omit current contracts, unresolved exceptions, or necessary assignment results.'
   and m.calls=0 and m.routing_calls=0 and m.actual_tokens=0 and m.reserved_tokens=0 and m.result is null
   and (select count(*) from mission_assignments other where other.mission_id=m.id)=1
   and j.role='work' and j.status='failed' and j.attempts between 1 and 2
   and j.detail=m.detail and j.result=jsonb_build_object('detail',m.detail,
    'diagnostic',jsonb_build_object('stage','work','errorType','Error','acceptedIssue',false))
   and j.lease is null and j.lease_until is null
   and n.project_id=m.project_id and n.kind in ('project_director','manager') and n.status='active'
   and n.agent_id=j.agent_id and m.project_evidence->>'organizationNodeId'=n.id::text
   and j.payload=jsonb_build_object('organizationNodeId',n.id)
   and binding.contract_hash=encode(sha256(convert_to(project_canonical(n.acceptance),'UTF8')),'hex')
   and exists(select 1 from jsonb_array_elements(m.team) member where member->>'id'=agent.id::text
    and member->'config'=agent.config and (member->>'version')::integer=agent.version and not agent.archived)
   and not exists(select 1 from mission_calls c join mission_assignments call_job on call_job.id=c.job_id where call_job.mission_id=m.id)
   -- Provider-controlled projects are excluded above. Ordinary inference and
   -- routing use mission_calls, whose complete absence is checked here. Native
   -- accounts/dispatches reference agent_tasks, so their absent parent also
   -- rules out native execution without exposing private provider tables.
   and not exists(select 1 from agent_tasks task where task.id=j.id)
   and not exists(select 1 from project_organization_decisions decision where decision.assignment_id=j.id)
   and not exists(select 1 from project_worker_contracts contract where contract.decision_assignment=j.id));
$$;
revoke all on function public.project_management_context_preparation_failed(uuid) from public,anon,authenticated,service_role;
grant execute on function public.project_management_context_preparation_failed(uuid) to service_role;

create unique index project_management_context_one_resume on public.project_events(project_id,(data->>'assignmentId'))
 where event='resume' and data->>'recovery'='management-context-preparation';
create trigger project_management_context_resume_immutable before update or delete on public.project_events
 for each row when (old.event='resume' and old.data->>'recovery'='management-context-preparation')
 execute function public.project_org_change_immutable();

DO $patch$
DECLARE body text;anchor text;
BEGIN
 body:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
 anchor:=' next_deadline timestamptz;begin';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected project control declarations';END IF;
 body:=replace(body,anchor,' next_deadline timestamptz; preparation_job mission_assignments; preparation_node project_organization_nodes;begin');
 anchor:=' if p_action=''status'' then return to_jsonb(p);end if;';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected project control entry';END IF;
 EXECUTE replace(body,anchor,anchor||$resume$
 -- A context-preflight snapshot is checked even if a newer owner action changed
 -- eligibility. It must never fall through into an unrelated ordinary resume.
 if p_action='resume' and p_hash like 'management-context-preparation-v1:%'
  and p_hash is distinct from 'management-context-preparation-v1:'||encode(sha256(convert_to(project_canonical(
   jsonb_build_array('management-context-preparation-v1',p.id,p.status,p.active_mission_id,p.updated_at)),'UTF8')),'hex') then
  raise exception 'Project changed after management context preflight; inspect the current owner state before resuming';
 end if;
 if p_action='resume' and p.status in ('paused','blocked')
  and project_management_context_preparation_failed(p.active_mission_id) then
  select * into coordinator from agent_missions where id=p.active_mission_id for update;
  select * into preparation_job from mission_assignments where mission_id=coordinator.id for update;
  select n.* into preparation_node from project_organization_nodes n
   join project_organization_assignments binding on binding.node_id=n.id where binding.assignment_id=preparation_job.id;
  select * into saved from agent_missions where id::text=coordinator.project_evidence->>'previousMissionId';
  select * into grant_row from project_organization_authority where project_id=p.id;
  select * into grant_event from project_events where project_id=p.id and event='organization_financial_authority'
   and created_at=grant_row.created_at order by id limit 1;
  if not coalesce((
   project_management_context_preparation_failed(coordinator.id)
   and p_hash='management-context-preparation-v1:'||encode(sha256(convert_to(project_canonical(jsonb_build_array('management-context-preparation-v1',p.id,p.status,p.active_mission_id,p.updated_at)),'UTF8')),'hex')
   and p.organization_version=1 and coordinator.project_id=p.id and p.deadline>now()
   and p.lease is null and p.lease_until is null and preparation_job.attempts=1
   and coordinator.deadline>now() and coordinator.deadline<=p.deadline and preparation_node.deadline>now()
   and (coordinator.project_evidence->>'previousMissionId' is null or
    saved.project_id=p.id and saved.project_kind=p.phase and saved.status in ('running','awaiting_approval','completed') and saved.deadline>now())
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
   and not exists(select 1 from project_events e where e.project_id=p.id and e.event='resume'
    and e.data->>'recovery'='management-context-preparation' and e.data->>'assignmentId'=preparation_job.id::text)
   and not exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id
    where m.project_id=p.id and (j.lease is not null or j.lease_until is not null or j.status in ('running','waiting_external')))
   and not exists(select 1 from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id
    where m.project_id=p.id and (c.status<>'completed' or c.actual_tokens is null or c.organization_exposure_microusd is null))
   and not exists(select 1 from benchmark_budget_calls c join benchmark_budget_accounts a on a.id=c.account_id
    where a.developer_project_id=p.id and (c.state<>'settled' or c.actual_tokens is null
     or not exists(select 1 from benchmark_dollar_exposures e where e.call_id=c.id)))
   and not project_provider_request_pending(p.id)
   and coordinator.calls<coordinator.max_calls and greatest(coordinator.actual_tokens,coordinator.reserved_tokens)<coordinator.token_allowance
   and (select coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) from agent_missions where project_id=p.id)<p.token_allowance
   and (select coalesce(sum(c.organization_exposure_microusd),0) from mission_calls c join mission_assignments j on j.id=c.job_id
    join agent_missions m on m.id=j.mission_id where m.project_id=p.id)
    +(select coalesce(sum(e.exposure_microusd),0) from benchmark_dollar_exposures e join benchmark_budget_calls c on c.id=e.call_id
     join benchmark_budget_accounts a on a.id=c.account_id where a.developer_project_id=p.id and c.legacy_mission_call_id is null)<grant_row.ceiling_microusd
  ),false) then raise exception 'Existing owner authority and one unused management preparation retry are required';end if;
  -- The ordinary controller first runs the current read-only context assembler.
  -- This writer independently rechecks every authority under its existing lock.
  -- Preserve the failure verbatim before requeueing the same bounded attempt.
  insert into project_events(project_id,event,data) values(p.id,'resume',jsonb_build_object(
   'text',p_text,'previous_status',p.status,'recovery','management-context-preparation',
   'missionId',coordinator.id,'assignmentId',preparation_job.id,'managerId',preparation_node.id,
   'checkpointMissionId',saved.id,'authorizationEventId',grant_event.id,
   'priorMission',to_jsonb(coordinator),'priorAssignment',to_jsonb(preparation_job),
   'additionalPaidInference',0,'attemptsPreserved',preparation_job.attempts,'controlSnapshotHash',p_hash));
  update mission_assignments set status='queued',available_at=now(),updated_at=now() where id=preparation_job.id;
  update agent_missions set status='running',updated_at=now() where id=coordinator.id;
  update work_projects set status='running',updated_at=now(),
   detail='Continuing the saved project after correcting work preparation. Existing approval, completed work and spending are preserved.' where id=p.id;
  select * into strict p from work_projects where id=p.id;
  perform project_publish(p.id,p.detail);return to_jsonb(p);
 end if;
$resume$);
END $patch$;

DO $patch$
DECLARE body text;anchor text;
BEGIN
 body:=pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure);
 anchor:=' if exists(select 1 from agent_missions where id=p.active_mission_id and status in (''blocked'',''stopped'')) then';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected management failure branch';END IF;
 EXECUTE replace(body,anchor,anchor||$block$
 -- No model call was admitted. Do not consume a management decision retry or
 -- commission another mission while deterministic preparation remains broken.
 if project_management_context_preparation_failed(p.active_mission_id) then
  return jsonb_build_object('blocked','Management evidence could not be prepared within its existing input limit. Saved work and unused inference authority are preserved.');
 end if;
$block$);
END $patch$;

-- The progress watchdog already excludes an explicit paused interval using
-- resume events. Apply the same existing clock to this authenticated correction
-- when the project was blocked directly, without rewriting progress history.
DO $patch$
DECLARE body text;anchor text;
BEGIN
 body:=pg_get_functiondef('public.finish_work_project(uuid,uuid,text,jsonb)'::regprocedure);
 anchor:=$old$where e.project_id=p.id and e.event='resume' and e.data->>'previous_status'='paused'$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected project resume watchdog clock';END IF;
 EXECUTE replace(body,anchor,$new$where e.project_id=p.id and e.event='resume' and
   (e.data->>'previous_status'='paused' or e.data->>'recovery'='management-context-preparation')$new$);
END $patch$;
COMMIT;
