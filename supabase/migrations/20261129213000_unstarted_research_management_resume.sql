-- Resume a saved, never-executed research checkpoint after bounded management
-- failed to commission it. Use the existing authenticated project control;
-- preserve owner authority, usage, all failures and the worker admission gate.
BEGIN;
create unique index project_unstarted_research_one_resume on public.project_events(project_id,(data->>'checkpointMissionId'))
 where event='resume' and data->>'recovery'='unstarted-research-commissioning';
create trigger project_unstarted_research_resume_immutable before update or delete on public.project_events
 for each row when (old.event='resume' and old.data->>'recovery'='unstarted-research-commissioning')
 execute function public.project_org_change_immutable();
DO $patch$
DECLARE body text; anchor text;
BEGIN
 body:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
 anchor:=' progress text;begin';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected project control variables';END IF;
 body:=replace(body,anchor,' progress text; saved agent_missions; coordinator agent_missions; grant_row project_organization_authority; grant_event project_events; block_event project_events; checkpoint_event project_events; saved_run project_runs; next_deadline timestamptz;begin');
 anchor:=' if p_action=''status'' then return to_jsonb(p);end if;';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected project control entry';END IF;
 body:=replace(body,anchor,anchor||$resume$
 if p_action='resume' and p.status in ('paused','blocked') and p.phase='research'
  and exists(select 1 from agent_missions m where m.id=p.active_mission_id and m.project_kind='management' and m.status='blocked') then
  select * into coordinator from agent_missions where id=p.active_mission_id;
  select * into saved from agent_missions where id::text=coordinator.project_evidence->>'previousMissionId';
  select * into saved_run from project_runs where project_id=p.id and mission_id=saved.id;
  select * into grant_row from project_organization_authority where project_id=p.id;
  select * into grant_event from project_events where project_id=p.id and event='organization_financial_authority' and created_at=grant_row.created_at order by id limit 1;
  select * into block_event from project_events where project_id=p.id and event='block' order by created_at desc,id desc limit 1;
  select * into checkpoint_event from project_events where project_id=p.id and event='child' and created_at=saved.created_at order by id limit 1;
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
   and (p.status='blocked' and p.detail=block_event.data->>'detail'
    or p.status='paused' and exists(select 1 from project_events e where e.project_id=p.id and e.event='pause'
      and e.created_at=p.updated_at and e.created_at>=block_event.created_at and e.data->>'previous_status'='blocked'))
   and saved.project_id=p.id and saved.project_kind='research' and saved.repository_id is null
   and (saved.status='running' and saved.deadline>now() or saved.status='blocked'
    and saved.deadline<=now() and saved.detail='Mission deadline reached. Inspect partial results; no new work will start.')
   and saved.deadline>saved.created_at and saved.deadline<=p.deadline
   and saved.calls=0 and saved.routing_calls=0 and saved.reserved_tokens=0 and saved.actual_tokens=0 and saved.result is null
   and not exists(select 1 from jsonb_array_elements(saved.team) member where not exists(
    select 1 from managed_agents a join project_organization_nodes n on n.agent_id=a.id
     where a.id::text=member->>'id' and a.version=(member->>'version')::integer and a.config=member->'config' and not a.archived
      and n.project_id=p.id and n.kind='worker' and n.parent_id::text=coordinator.project_evidence->>'organizationNodeId'
      and n.status='active' and n.deadline>now()))
   and saved_run.kind='research' and saved_run.binding is null and saved_run.outcome is null and saved_run.milestone_index=p.milestone_index
   and saved_run.ordinal=(select max(r.ordinal) from project_runs r where r.project_id=p.id)
   and checkpoint_event.data->>'kind'='research' and checkpoint_event.data->>'objective'=saved.objective
   and checkpoint_event.data->'evidence'=saved.project_evidence
   and (select count(*) from mission_assignments j where j.mission_id=saved.id)=1
   and exists(select 1 from mission_assignments j where j.mission_id=saved.id and j.role='plan' and j.job_key='plan'
    and j.status='queued' and j.attempts=0 and j.result is null and j.detail is null and j.lease is null and j.lease_until is null
    and j.payload='{}'::jsonb and cardinality(j.dependencies)=0 and j.heartbeat_at is null
    and j.instruction='Decompose the objective into bounded assignments and verifiable deliverables.'
    and exists(select 1 from jsonb_array_elements(saved.team) member where member->>'id'=j.agent_id::text)
    and exists(select 1 from project_organization_nodes n where n.project_id=p.id and n.agent_id=j.agent_id and n.kind='worker'
     and n.parent_id::text=coordinator.project_evidence->>'organizationNodeId' and n.status='active' and n.deadline>now()
     and exists(select 1 from project_organization_assignments b where b.assignment_id=j.id and b.node_id=n.id
      and b.contract_hash=encode(sha256(convert_to(project_canonical(n.acceptance),'UTF8')),'hex'))))
   and not exists(select 1 from mission_calls c join mission_assignments j on j.id=c.job_id where j.mission_id=saved.id)
   and not exists(select 1 from project_worker_contracts c where c.project_id=p.id)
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
    and e.data->>'recovery'='unstarted-research-commissioning' and e.data->>'checkpointMissionId'=saved.id::text)
   and (select count(*) from agent_missions where project_id=p.id)<p.max_missions
   and (select coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) from agent_missions where project_id=p.id)<p.token_allowance
   and (select coalesce(sum(c.organization_exposure_microusd),0) from mission_calls c join mission_assignments j on j.id=c.job_id
    join agent_missions m on m.id=j.mission_id where m.project_id=p.id)
    +(select coalesce(sum(e.exposure_microusd),0) from benchmark_dollar_exposures e join benchmark_budget_calls c on c.id=e.call_id
      join benchmark_budget_accounts a on a.id=c.account_id where a.developer_project_id=p.id and c.legacy_mission_call_id is null)<grant_row.ceiling_microusd
  ),false) then raise exception 'Only an authorized, never-executed research checkpoint stranded by bounded commissioning failure can resume';end if;
  next_deadline:=case when saved.deadline<=now() then least(p.deadline,now()+(saved.deadline-saved.created_at)) else saved.deadline end;
  -- Renew only the unused internal execution window, never its parent's owner
  -- deadline or resource limits. No SMART contract is manufactured here.
  update agent_missions set status='running',deadline=next_deadline,detail=null,updated_at=now() where id=saved.id;
  update work_projects set status='running',active_mission_id=saved.id,
   detail='Resuming saved research after correction of commissioning; existing authorization, charges and failure history are preserved.',
   updated_at=now() where id=p.id;
  insert into project_events(project_id,event,data) values(p.id,'resume',jsonb_build_object(
   'text',p_text,'previous_status',p.status,'recovery','unstarted-research-commissioning',
   'checkpointMissionId',saved.id,'sourceMissionId',coordinator.id,'managerId',coordinator.project_evidence->>'organizationNodeId',
   'blockEventId',block_event.id,'authorizationEventId',grant_event.id,'priorMissionDeadline',saved.deadline,
   'missionDeadline',next_deadline,'parentDeadline',p.deadline,'additionalPaidInference',0));
  select * into strict p from work_projects where id=p.id;
  perform project_publish(p.id,p.detail);return to_jsonb(p);
 end if;
$resume$);
 EXECUTE body;
END $patch$;

-- A recovered checkpoint receives one corrected management attempt. Historical
-- failures remain immutable; subsequent failure blocks again rather than
-- granting another recovery epoch or resetting a retry counter.
DO $patch$
DECLARE body text; anchor text; replacement text; epoch text;
BEGIN
 body:=pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure);
 anchor:='if (select count(*) from agent_missions where project_id=p.id and project_kind=''management'' and project_evidence->>''organizationNodeId''=n.id::text and status in (''blocked'',''stopped'') and (not project_provider_mode(p.id) or p.phase<>''development'' or p.approved_hash is null or created_at>=coalesce((select max(s.approved_at) from project_scope_ratification_approvals s where s.project_id=p.id and s.scope_hash=p.approved_hash),''-infinity''::timestamptz)))>=2 then';
 epoch:=$epoch$select max(e.created_at) from project_events e where e.project_id=p.id and e.event='resume'
  and e.data->>'recovery'='unstarted-research-commissioning' and e.data->>'managerId'=n.id::text
  and e.data->>'checkpointMissionId'=(select project_evidence->>'previousMissionId' from agent_missions where id=p.active_mission_id)$epoch$;
 replacement:=replace(anchor,')>=2 then', ' and created_at>=coalesce(('||epoch||'),''-infinity''::timestamptz))>=(case when ('||epoch||') is null then 2 else 1 end) then');
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected management retry epoch';END IF;
 EXECUTE replace(body,anchor,replacement);
END $patch$;
COMMIT;
