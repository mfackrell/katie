-- Continue the exact failed initial-review handoff through the existing owner
-- controller. The same coordinator may perform deterministic commissioning only:
-- historical model calls, attempts, contracts and every resource ceiling remain.
BEGIN;
DO $patch$
DECLARE body text; anchor text; replacement text;
BEGIN
 body:=pg_get_functiondef('public.project_recover_commissioned_research(uuid,uuid,uuid,text)'::regprocedure);
 anchor:='recovery_contracts jsonb;';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected research continuation declarations';END IF;
 body:=replace(body,anchor,anchor||' review_job mission_assignments; review_worker project_organization_nodes; review_manager project_organization_nodes;');
 anchor:=' select * into strict p from work_projects where id=p_id and actor_id=p_actor and chat_id=p_chat for update;';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected research continuation entry';END IF;
 replacement:=anchor||$review$
 if p.status='blocked' and p.phase='research' and exists(select 1 from agent_missions m
  join mission_assignments j on j.mission_id=m.id where m.id=p.active_mission_id
   and m.project_kind='management' and m.status='blocked' and j.status='failed'
   and j.result#>>'{managementCommandRejection,code}'='smart_contract_capacity'
   and j.result#>>'{managementCommandRejection,action}'='authorize_assignment') then
  select * into coordinator from agent_missions where id=p.active_mission_id for update;
  select * into recovery_job from mission_assignments where mission_id=coordinator.id for update;
  select * into saved from agent_missions where id::text=coordinator.project_evidence->>'previousMissionId' for update;
  select * into review_job from mission_assignments where mission_id=saved.id and role='review' for update;
  select n.* into review_manager from project_organization_nodes n
   join project_organization_assignments b on b.node_id=n.id where b.assignment_id=recovery_job.id;
  select n.* into review_worker from project_organization_nodes n
   join project_organization_assignments b on b.node_id=n.id where b.assignment_id=review_job.id;
  select * into grant_row from project_organization_authority where project_id=p.id;
  select * into grant_event from project_events where project_id=p.id and event='organization_financial_authority'
   and created_at=grant_row.created_at order by id limit 1;
  select * into block_event from project_events where project_id=p.id and event='block'
   and created_at=p.updated_at order by id limit 1;
  if not coalesce((p.organization_version=1 and not project_provider_mode(p.id) and p.deadline>now()
   and p.lease is null and p.lease_until is null and p.cycles=0 and p.spec is null
   and p.approved_hash is null and p.approval_hash is null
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
   and block_event.data->>'detail'='Project management cannot achieve its objective within bounded retry authority'
   and p.detail=block_event.data->>'detail' and p.impediment->>'impediment'=p.detail
   and p.impediment->>'step'=p.phase and block_event.created_at>=coordinator.updated_at
   and coordinator.project_id=p.id and coordinator.deadline>now() and coordinator.deadline<=p.deadline
   and coordinator.result is null and coordinator.calls>0
   and coordinator.detail=recovery_job.detail and coordinator.updated_at>=recovery_job.updated_at
   and recovery_job.role='work' and recovery_job.attempts=1
   and recovery_job.lease is null and recovery_job.lease_until is null
   and recovery_job.detail='SMART estimated workload exceeds single-worker context, resources or execution window; decompose before dispatch'
   and recovery_job.result=jsonb_build_object('detail',recovery_job.detail,'managementCommandRejection',jsonb_build_object(
    'code','smart_contract_capacity','action','authorize_assignment','reason',recovery_job.detail,
    'targets','[]'::jsonb,'position',1,'proposalHash',recovery_job.result#>>'{managementCommandRejection,proposalHash}','priorAppointments',0))
   and recovery_job.result#>>'{managementCommandRejection,proposalHash}'~'^[0-9a-f]{64}$'
   and (select count(*) from mission_assignments where mission_id=coordinator.id)=1
   and not exists(select 1 from project_organization_decisions where assignment_id=recovery_job.id)
   and exists(select 1 from mission_calls c where c.job_id=recovery_job.id and c.status='completed'
    and c.actual_tokens>0 and c.provider_receipt#>>'{receipt,operation}'='execution')
   and review_manager.project_id=p.id and review_manager.kind='project_director' and review_manager.parent_id is null
   and review_manager.status='active' and review_manager.deadline>now()
   and review_manager.id::text=coordinator.project_evidence->>'organizationNodeId'
   and recovery_job.agent_id=review_manager.agent_id
   and recovery_job.payload=jsonb_build_object('organizationNodeId',review_manager.id)
   and exists(select 1 from project_organization_assignments b where b.assignment_id=recovery_job.id
    and b.node_id=review_manager.id and b.contract_hash=encode(sha256(convert_to(project_canonical(review_manager.acceptance),'UTF8')),'hex'))
   and exists(select 1 from managed_agents a join jsonb_array_elements(coordinator.team) member on member->>'id'=a.id::text
    where a.id=review_manager.agent_id and not a.archived and member->'config'=a.config and (member->>'version')::integer=a.version)
   and saved.project_id=p.id and saved.project_kind='research' and saved.status='running' and saved.result is null
   and saved.deadline>now() and saved.deadline<=p.deadline and saved.created_at<coordinator.created_at
   and review_job.job_key='review' and review_job.status='queued' and review_job.attempts=0
   and review_job.result is null and review_job.detail is null and review_job.payload='{}'::jsonb
   and review_job.lease is null and review_job.lease_until is null and review_job.dependencies=array['compose']::text[]
   and review_job.created_at<coordinator.created_at and review_job.updated_at<=coordinator.created_at
   and review_job.instruction='Independently verify the requested outcome and supporting work. Challenge unsupported conclusions, incorrect calculations, missing material requirements and false action claims.'
   and (select count(*) from mission_assignments where mission_id=saved.id and role='review')=1
   and not exists(select 1 from project_worker_contracts where target_assignment=review_job.id)
   and not exists(select 1 from project_worker_admissions where assignment_id=review_job.id)
   and not exists(select 1 from mission_calls where job_id=review_job.id)
   and not exists(select 1 from agent_tasks where id in(review_job.id,recovery_job.id))
   and review_worker.project_id=p.id and review_worker.kind='worker' and review_worker.parent_id=review_manager.id
   and review_worker.status='active' and review_worker.deadline>now() and 'analysis'=any(review_worker.tools)
   and review_worker.agent_id=review_job.agent_id
   and exists(select 1 from project_organization_assignments b where b.assignment_id=review_job.id
    and b.node_id=review_worker.id and b.contract_hash=encode(sha256(convert_to(project_canonical(review_worker.acceptance),'UTF8')),'hex'))
   and not exists(select 1 from jsonb_array_elements(saved.team) member where not exists(select 1 from managed_agents a
    where a.id::text=member->>'id' and not a.archived and member->'config'=a.config and (member->>'version')::integer=a.version))
   and exists(select 1 from jsonb_array_elements(saved.team) member where member->>'id'=review_worker.agent_id::text)
   and exists(select 1 from mission_assignments j where j.mission_id=saved.id and j.job_key='compose' and j.role='compose'
    and j.agent_id<>review_job.agent_id and j.status='completed' and length(j.result->>'text')>0
    and j.updated_at<=coordinator.created_at
    and exists(select 1 from mission_calls c where c.job_id=j.id and c.status='completed' and c.actual_tokens>0
     and c.provider_receipt#>>'{receipt,operation}'='execution'))
   and exists(select 1 from mission_assignments j where j.mission_id=saved.id and j.role='work' and j.status='completed')
   and not exists(select 1 from mission_assignments j where j.mission_id=saved.id and j.id<>review_job.id
    and (j.status<>'completed' or j.role not in('plan','work','compose') or length(coalesce(j.result->>'text',''))=0
     or j.updated_at>coordinator.created_at))
   and not exists(select 1 from project_events e where e.project_id=p.id and e.created_at>block_event.created_at)
   and not exists(select 1 from project_events e where e.project_id=p.id and e.event='resume'
    and e.data->>'recovery'='deterministic-review-commissioning' and e.data->>'assignmentId'=recovery_job.id::text)
   and not exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id where m.project_id=p.id
    and (j.lease is not null or j.lease_until is not null or j.status in('running','waiting_external')))
   and not exists(select 1 from agent_missions m where m.project_id=p.id and m.id<>saved.id and m.status in('draft','running','awaiting_approval'))
   and not exists(select 1 from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id
    where m.project_id=p.id and (c.status<>'completed' or c.actual_tokens is null or c.organization_exposure_microusd is null))
   and not exists(select 1 from benchmark_budget_accounts where developer_project_id=p.id)
   and not project_provider_request_pending(p.id)
   and saved.calls<saved.max_calls and greatest(saved.reserved_tokens,saved.actual_tokens)<saved.token_allowance
   and project_org_remaining_tokens(review_worker.id)>project_worker_unspent_commitments(review_worker.id,null,0)
   and review_worker.token_limit>(select coalesce(sum(token_limit),0) from project_worker_contracts where worker_id=review_worker.id)
   and (select coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) from agent_missions where project_id=p.id)<p.token_allowance
   and (select coalesce(sum(c.organization_exposure_microusd),0) from mission_calls c join mission_assignments j on j.id=c.job_id
    join agent_missions m on m.id=j.mission_id where m.project_id=p.id)<grant_row.ceiling_microusd
  ),false) then raise exception 'Authenticated deterministic initial review continuation is not eligible';end if;
  insert into project_events(project_id,event,data) values(p.id,'resume',jsonb_build_object(
   'text',p_text,'recovery','deterministic-review-commissioning','assignmentId',recovery_job.id,
   'reviewAssignmentId',review_job.id,'checkpointMissionId',saved.id,'sourceMissionId',coordinator.id,
   'blockEventId',block_event.id,'authorizationEventId',grant_event.id,'additionalPaidInference',0,
   'priorProject',to_jsonb(p),'priorMission',to_jsonb(coordinator),'priorAssignment',to_jsonb(recovery_job),
   'priorCheckpoint',to_jsonb(saved),'priorReviewAssignment',to_jsonb(review_job)));
  update mission_assignments set status='queued',available_at=now(),updated_at=now(),
   payload=payload||jsonb_build_object('deterministicReviewCommissioning',jsonb_build_object(
    'assignmentId',review_job.id,'checkpointMissionId',saved.id)) where id=recovery_job.id;
  update agent_missions set status='running',updated_at=now() where id=coordinator.id;
  update work_projects set status='running',updated_at=now(),
   detail='Continuing the existing independent review through deterministic commissioning within retained authority.' where id=p.id;
  select * into strict p from work_projects where id=p.id;perform project_publish(p.id,p.detail);return to_jsonb(p);
 end if;
$review$;
 EXECUTE replace(body,anchor,replacement);
END $patch$;

-- A deployment race or later application regression cannot buy management
-- inference on the explicitly deterministic recovered coordinator.
DO $patch$
DECLARE body text; anchor text;
BEGIN
 body:=pg_get_functiondef('public.project_org_call_guard()'::regprocedure);
 anchor:=' manager:=n.kind<>''worker'';';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected organization call guard';END IF;
 EXECUTE replace(body,anchor,anchor||$guard$
 if manager and (exists(select 1 from mission_assignments j where j.id=new.job_id
  and j.payload ? 'deterministicReviewCommissioning')
  or exists(select 1 from project_events e where e.project_id=n.project_id and e.event='resume'
   and e.data->>'recovery'='deterministic-review-commissioning' and e.data->>'assignmentId'=new.job_id::text)) then
  raise exception 'Deterministic reviewer commissioning cannot purchase inference';
 end if;
$guard$);
END $patch$;

-- The immutable one-shot continuation starts its own bounded wait interval;
-- ordinary resumes and polling still cannot move the watchdog clock.
DO $patch$
DECLARE body text; anchor text;
BEGIN
 body:=pg_get_functiondef('public.finish_work_project(uuid,uuid,text,jsonb)'::regprocedure);
 anchor:=$old$(e.data->>'previous_status'='paused' or e.data->>'recovery'='management-context-preparation')$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected deterministic review watchdog clock';END IF;
 EXECUTE replace(body,anchor,$new$(e.data->>'previous_status'='paused' or e.data->>'recovery'='management-context-preparation'
     or e.data->>'recovery'='deterministic-review-commissioning'
      and e.data->>'sourceMissionId'=p.active_mission_id::text
      and exists(select 1 from mission_assignments recovered_job where recovered_job.mission_id=p.active_mission_id
       and recovered_job.id::text=e.data->>'assignmentId'
       and recovered_job.payload->'deterministicReviewCommissioning'=jsonb_build_object(
        'assignmentId',e.data->>'reviewAssignmentId','checkpointMissionId',e.data->>'checkpointMissionId')))$new$);
END $patch$;

create unique index project_deterministic_review_one_resume on public.project_events(project_id,(data->>'assignmentId'))
 where event='resume' and data->>'recovery'='deterministic-review-commissioning';
create trigger project_deterministic_review_resume_immutable before update or delete on public.project_events
 for each row when(old.event='resume' and old.data->>'recovery'='deterministic-review-commissioning')
 execute function public.project_org_change_immutable();
COMMIT;
