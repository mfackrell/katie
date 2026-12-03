-- The retained correction already exists. A failed model estimate must not
-- replace it or reset its failed coordinator; resume the existing scheduler
-- with a deterministic, measured commissioning assignment only.
BEGIN;
DO $patch$
DECLARE body text; anchor text;
BEGIN
 body:=pg_get_functiondef('public.recover_game_specification_checkpoint(uuid)'::regprocedure);
 anchor:=$old$  IF p.organization_version=1 AND NOT project_provider_mode(p.id) AND EXISTS($old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained correction continuation predecessor'; END IF;
 EXECUTE replace(body,anchor,$new$
  IF p.organization_version=1 AND NOT project_provider_mode(p.id) AND source_mission.project_kind='management'
   AND EXISTS(SELECT 1 FROM mission_assignments WHERE mission_id=source_mission.id AND status='failed'
    AND result#>>'{managementCommandRejection,code}'='smart_contract_capacity'
    AND result#>>'{managementCommandRejection,action}'='authorize_assignment') THEN
   DECLARE
    failed mission_assignments; saved agent_missions; compose_job mission_assignments; review_job mission_assignments;
    original mission_assignments; original_contract project_worker_contracts; checkpoint project_events;
    financial project_events; authority project_organization_authority; blocked project_events;
    director project_organization_nodes; developer project_organization_nodes; reviewer project_organization_nodes;
    required_tokens bigint; director_remaining bigint;
   BEGIN
    SELECT * INTO failed FROM mission_assignments WHERE mission_id=source_mission.id FOR UPDATE;
    SELECT * INTO saved FROM agent_missions WHERE id::text=source_mission.project_evidence->>'previousMissionId' AND project_id=p.id FOR UPDATE;
    SELECT * INTO checkpoint FROM project_events WHERE project_id=p.id AND event='game_specification_checkpoint_recovered'
     AND data->>'recoveryType'='retained_rejected_specification_correction' AND data->>'missionId'=saved.id::text;
    SELECT * INTO compose_job FROM mission_assignments WHERE id::text=checkpoint.data->>'composeAssignmentId' AND mission_id=saved.id FOR UPDATE;
    SELECT * INTO review_job FROM mission_assignments WHERE mission_id=saved.id AND role='review';
    SELECT * INTO original FROM mission_assignments WHERE id::text=checkpoint.data->>'sourceJobId';
    SELECT * INTO original_contract FROM project_worker_contracts WHERE target_assignment=original.id;
    SELECT n.* INTO director FROM project_organization_nodes n JOIN project_organization_assignments b ON b.node_id=n.id WHERE b.assignment_id=failed.id;
    SELECT n.* INTO developer FROM project_organization_nodes n JOIN project_organization_assignments b ON b.node_id=n.id WHERE b.assignment_id=compose_job.id;
    SELECT n.* INTO reviewer FROM project_organization_nodes n JOIN project_organization_assignments b ON b.node_id=n.id WHERE b.assignment_id=review_job.id;
    SELECT * INTO authority FROM project_organization_authority WHERE project_id=p.id;
    SELECT * INTO financial FROM project_events WHERE project_id=p.id AND event='organization_financial_authority' AND created_at=authority.created_at ORDER BY id LIMIT 1;
    SELECT * INTO blocked FROM project_events WHERE project_id=p.id AND event='block' AND created_at=p.updated_at ORDER BY id LIMIT 1;
    required_tokens:=saved.token_allowance+(saved.project_evidence#>>'{specificationBudget,futureTokens}')::bigint;
    WITH RECURSIVE tree(id) AS (SELECT director.id UNION ALL SELECT n.id FROM project_organization_nodes n JOIN tree t ON n.parent_id=t.id)
    SELECT director.token_limit-coalesce(sum(CASE WHEN c.status='completed' AND c.actual_tokens=0 THEN 0 ELSE greatest(c.reserved_tokens,coalesce(c.actual_tokens,0)) END),0)
     INTO director_remaining FROM mission_calls c JOIN project_organization_assignments b ON b.assignment_id=c.job_id WHERE b.node_id IN(SELECT id FROM tree);
    IF NOT coalesce((
     p.lease IS NULL AND p.lease_until IS NULL AND p.spec IS NULL AND p.approval_hash IS NULL AND p.approved_hash IS NULL
     AND p.cycles=0 AND p.milestone_index=0 AND p.verified_sha IS NULL
     AND blocked.id IS NOT NULL AND blocked.data->>'detail'='Project management cannot achieve its objective within bounded retry authority'
     AND p.detail=blocked.data->>'detail' AND p.impediment->>'impediment'=p.detail AND p.impediment->>'step'=p.phase
     AND blocked.created_at>=source_mission.updated_at
     AND source_mission.result IS NULL AND source_mission.calls>0 AND source_mission.deadline>now()
     AND source_mission.deadline<=p.deadline AND source_mission.detail=failed.detail
     AND failed.role='work' AND failed.attempts=1 AND failed.lease IS NULL AND failed.lease_until IS NULL
     AND failed.detail='SMART estimated workload exceeds single-worker context, resources or execution window; decompose before dispatch'
     AND failed.result=jsonb_build_object('detail',failed.detail,'managementCommandRejection',jsonb_build_object(
      'code','smart_contract_capacity','action','authorize_assignment','reason',failed.detail,'targets','[]'::jsonb,
      'position',1,'proposalHash',failed.result#>>'{managementCommandRejection,proposalHash}','priorAppointments',0))
     AND failed.result#>>'{managementCommandRejection,proposalHash}'~'^[0-9a-f]{64}$'
     AND (SELECT count(*) FROM mission_assignments WHERE mission_id=source_mission.id)=1
     AND NOT EXISTS(SELECT 1 FROM project_organization_decisions WHERE assignment_id=failed.id)
     AND EXISTS(SELECT 1 FROM mission_calls WHERE job_id=failed.id AND status='completed' AND actual_tokens>0
      AND provider_receipt#>>'{receipt,operation}'='execution' AND provider_receipt#>>'{receipt,responseStatus}'='completed')
     AND director.project_id=p.id AND director.kind='project_director' AND director.parent_id IS NULL
     AND director.status='active' AND director.decision_needed AND director.deadline>now() AND director.deadline<=p.deadline
     AND failed.agent_id=director.agent_id AND failed.payload=jsonb_build_object('organizationNodeId',director.id)
     AND source_mission.project_evidence=jsonb_build_object('organizationNodeId',director.id,'previousMissionId',saved.id)
     AND EXISTS(SELECT 1 FROM project_organization_assignments WHERE assignment_id=failed.id AND node_id=director.id
      AND contract_hash=encode(sha256(convert_to(project_canonical(director.acceptance),'UTF8')),'hex'))
     AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(source_mission.team) member WHERE NOT EXISTS(SELECT 1 FROM managed_agents a
      WHERE a.id::text=member->>'id' AND NOT a.archived AND member->'config'=a.config AND (member->>'version')::integer=a.version))
     AND saved.project_kind='specification' AND saved.status='running' AND saved.result IS NULL AND saved.deadline>now()+interval '10 minutes'
     AND saved.deadline<=p.deadline AND saved.created_at<source_mission.created_at AND saved.calls=0 AND saved.routing_calls=0
     AND saved.actual_tokens=0 AND saved.reserved_tokens=0 AND saved.token_allowance=120000
     AND saved.project_evidence#>>'{specificationBudget,version}'='1' AND saved.project_evidence->>'projectProfile'='game'
     AND checkpoint.id IS NOT NULL AND checkpoint.created_at=saved.created_at AND checkpoint.data->>'authorizationEventId'=financial.id::text
     AND checkpoint.data->'independentReviewRequired'='true'::jsonb
     AND checkpoint.data->>'sourceMissionId'=original.mission_id::text
     AND checkpoint.data->>'sourceHash'=encode(sha256(convert_to(original.result->>'rejectedSpecification','UTF8')),'hex')
     AND checkpoint.data->>'sourceResultHash'=encode(sha256(convert_to(project_canonical(original.result),'UTF8')),'hex')
     AND original.status='failed' AND original.role='compose'
     AND EXISTS(SELECT 1 FROM mission_calls WHERE id::text=checkpoint.data->>'sourceCallId' AND job_id=original.id
      AND status='completed' AND actual_tokens>0 AND organization_exposure_microusd>0
      AND provider_receipt#>>'{receipt,operation}'='execution' AND provider_receipt#>>'{receipt,responseStatus}'='completed'
      AND length(provider_receipt#>>'{receipt,id}')>0 AND length(provider_receipt#>>'{receipt,requestId}')>0)
     AND saved.project_evidence->'rejectedSpecificationCheckpoint'=jsonb_build_object('sourceJobId',original.id,'sourceMissionId',original.mission_id,
      'sourceCallId',checkpoint.data->>'sourceCallId','sourceHash',checkpoint.data->>'sourceHash','recoveryKey',checkpoint.data->>'recoveryKey','independentReviewRequired',true)
     AND saved.project_evidence=(SELECT project_evidence FROM agent_missions WHERE id=original.mission_id)||jsonb_build_object(
      'specificationBudget',jsonb_build_object('version',1,'missionTokens',120000,'futureTokens',(checkpoint.data->>'futureTokens')::bigint),
      'rejectedSpecificationCheckpoint',saved.project_evidence->'rejectedSpecificationCheckpoint')
     AND original_contract.project_id=p.id AND original_contract.worker_id=developer.id AND original_contract.manager_id=director.id
     AND original_contract.role='compose' AND original_contract.max_assignments=1 AND original_contract.deadline>now()
     AND original_contract.scope_hash IS NOT DISTINCT FROM p.approved_hash
     AND original_contract.parent_hash=encode(sha256(convert_to(director.objective,'UTF8')),'hex')
     AND original_contract.agent_version=(SELECT version FROM managed_agents WHERE id=original.agent_id AND NOT archived)
     AND EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=original.id AND contract_id=original_contract.id
      AND fingerprint=encode(sha256(convert_to(jsonb_build_object('mission',original.mission_id,'worker',original.agent_id,'role',original.role,
       'instruction',original.instruction,'payload',original.payload-'development_input'-'reviewModelCheckpoint','dependencies',original.dependencies)::text,'UTF8')),'hex'))
     AND compose_job.job_key='compose' AND compose_job.role='compose' AND compose_job.status='queued' AND compose_job.attempts=0
     AND compose_job.lease IS NULL AND compose_job.lease_until IS NULL AND compose_job.detail IS NULL
     AND compose_job.payload='{}'::jsonb AND compose_job.dependencies=ARRAY[]::text[]
     AND compose_job.result=jsonb_build_object('rejectedSpecification',original.result->'rejectedSpecification',
      'specificationValidationFeedback',original.result->'specificationValidationFeedback',
      'specificationCharacters',length(original.result->>'rejectedSpecification'),'sourceCandidateId',original.id,'sourceCandidateHash',checkpoint.data->>'sourceHash')
     AND compose_job.instruction=original.instruction||E'\nRepair the retained rejected specification against every recorded diagnostic. Preserve its requirements; full validation and fresh independent review are mandatory.'
     AND review_job.job_key='review' AND review_job.status='queued' AND review_job.attempts=0 AND review_job.result IS NULL
     AND review_job.lease IS NULL AND review_job.lease_until IS NULL AND review_job.payload='{}'::jsonb
     AND review_job.dependencies=ARRAY['compose']::text[]
     AND (SELECT count(*) FROM mission_assignments WHERE mission_id=saved.id)=3
     AND EXISTS(SELECT 1 FROM mission_assignments WHERE mission_id=saved.id AND job_key='plan' AND status='completed'
      AND result=jsonb_build_object('output','Server-owned retained specification correction; no planning inference claimed.'))
     AND developer.project_id=p.id AND developer.kind='worker' AND developer.parent_id=director.id AND developer.agent_id=compose_job.agent_id
     AND developer.status='active' AND developer.deadline>now() AND developer.deadline<=p.deadline AND ARRAY['analysis','development']::text[]<@developer.tools
     AND reviewer.project_id=p.id AND reviewer.kind='worker' AND reviewer.parent_id=director.id AND reviewer.agent_id=review_job.agent_id
     AND reviewer.id<>developer.id AND reviewer.status='active' AND reviewer.deadline>now() AND reviewer.deadline<=p.deadline
     AND 'analysis'=ANY(reviewer.tools) AND NOT 'development'=ANY(reviewer.tools)
     AND NOT EXISTS(SELECT 1 FROM project_organization_assignments b JOIN project_organization_nodes n ON n.id=b.node_id
      WHERE b.assignment_id IN(compose_job.id,review_job.id) AND b.contract_hash<>encode(sha256(convert_to(project_canonical(n.acceptance),'UTF8')),'hex'))
     AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(saved.team) member WHERE NOT EXISTS(SELECT 1 FROM managed_agents a
      WHERE a.id::text=member->>'id' AND NOT a.archived AND member->'config'=a.config AND (member->>'version')::integer=a.version))
     AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE target_assignment IN(compose_job.id,review_job.id))
     AND NOT EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id IN(compose_job.id,review_job.id))
     AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id IN(compose_job.id,review_job.id))
     AND NOT EXISTS(SELECT 1 FROM agent_tasks WHERE id IN(compose_job.id,review_job.id,failed.id))
     AND authority.autonomous_execution AND authority.ceiling_microusd>0 AND authority.per_call_microusd>0
     AND standalone_authorize_scope(authority.owner_id,p.actor_id,p.chat_id)
     AND authority.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
     AND financial.data=jsonb_build_object('owner',authority.owner_id,'objectiveHash',authority.objective_hash,
      'ceilingMicrousd',authority.ceiling_microusd,'perCallMicrousd',authority.per_call_microusd,'autonomousExecution',true,
      'terms',jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,'repositoryId',p.repository_id,
       'repository',p.repository_full_name,'deadline',financial.data#>>'{terms,deadline}',
       'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance)))
     AND (financial.data#>>'{terms,deadline}')::timestamptz=p.deadline
     AND required_tokens>=240000 AND p.token_allowance-spent>=required_tokens AND director_remaining>=required_tokens
     AND (SELECT count(*) FROM agent_missions WHERE project_id=p.id)+(checkpoint.data->>'futureTokens')::integer/120000+1<=p.max_missions
     AND run_count+(checkpoint.data->>'futureTokens')::integer/120000+1<=p.max_missions
     AND NOT EXISTS(SELECT 1 FROM project_work_packages WHERE project_id=p.id)
     AND NOT EXISTS(SELECT 1 FROM agent_missions WHERE project_id=p.id AND id<>saved.id AND status IN('draft','running','awaiting_approval'))
     AND NOT EXISTS(SELECT 1 FROM mission_assignments j JOIN agent_missions m ON m.id=j.mission_id WHERE m.project_id=p.id
      AND (j.lease IS NOT NULL OR j.lease_until IS NOT NULL OR j.status IN('running','waiting_external')))
     AND NOT EXISTS(SELECT 1 FROM agent_tasks t JOIN mission_assignments j ON j.id=t.id JOIN agent_missions m ON m.id=j.mission_id
      WHERE m.project_id=p.id AND t.status IN('dispatching','submitted'))
     AND NOT EXISTS(SELECT 1 FROM mission_calls c JOIN mission_assignments j ON j.id=c.job_id JOIN agent_missions m ON m.id=j.mission_id
      WHERE m.project_id=p.id AND (c.status<>'completed' OR c.actual_tokens IS NULL OR c.organization_exposure_microusd IS NULL))
     AND NOT EXISTS(SELECT 1 FROM benchmark_budget_accounts WHERE developer_project_id=p.id)
     AND NOT project_provider_request_pending(p.id)
     AND (SELECT coalesce(sum(c.organization_exposure_microusd),0) FROM mission_calls c JOIN mission_assignments j ON j.id=c.job_id
      JOIN agent_missions m ON m.id=j.mission_id WHERE m.project_id=p.id)<authority.ceiling_microusd
     AND NOT EXISTS(SELECT 1 FROM project_events WHERE project_id=p.id AND event='resume'
      AND data->>'recovery'='deterministic-specification-commissioning' AND data->>'checkpointMissionId'=saved.id::text)
    ),false) THEN RETURN false; END IF;
    INSERT INTO project_events(project_id,event,data) VALUES(p.id,'resume',jsonb_build_object(
     'recovery','deterministic-specification-commissioning','sourceMissionId',source_mission.id,'sourceAssignmentId',failed.id,
     'checkpointMissionId',saved.id,'assignmentId',compose_job.id,'checkpointEventId',checkpoint.id,'blockEventId',blocked.id,
     'authorizationEventId',financial.id,'providerCallsDispatched',0,'chargedTokens',spent,'remainingTokens',p.token_allowance-spent,
     'sourceResultHash',encode(sha256(convert_to(project_canonical(failed.result),'UTF8')),'hex')));
    UPDATE work_projects SET status='running',active_mission_id=saved.id,updated_at=now(),
     detail='Commissioning the retained specification correction from its measured request; existing authority and charges are preserved.' WHERE id=p.id;
    PERFORM project_publish(p.id,'The existing retained specification correction will be commissioned deterministically. No management inference is authorized.');
    RETURN true;
   END;
  END IF;
  IF p.organization_version=1 AND NOT project_provider_mode(p.id) AND EXISTS($new$);
END $patch$;

-- Use the normal scheduler/factory and its lease, mission and scope checks.
DO $patch$
DECLARE body text; anchor text;
BEGIN
 body:=pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure);
 anchor:=$old$ insert into project_organization_assignments values(j,n.id,encode(sha256(convert_to(project_canonical(n.acceptance),'UTF8')),'hex'),now());$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected deterministic specification scheduler predecessor'; END IF;
 EXECUTE replace(body,anchor,anchor||$new$
 update mission_assignments assignment set payload=assignment.payload||jsonb_build_object('deterministicSpecificationCommissioning',
  jsonb_build_object('assignmentId',e.data->>'assignmentId','checkpointMissionId',previous_mid))
 from project_events e join mission_assignments target on target.id::text=e.data->>'assignmentId'
 where assignment.id=j and e.project_id=p.id and e.event='resume' and e.data->>'recovery'='deterministic-specification-commissioning'
  and e.data->>'checkpointMissionId'=previous_mid::text and target.mission_id=previous_mid
  and target.status='queued' and target.attempts=0 and target.lease is null and target.lease_until is null
  and not exists(select 1 from project_worker_contracts where target_assignment=target.id)
  and not exists(select 1 from mission_calls where job_id=target.id);
$new$);
END $patch$;

-- A deployment race cannot purchase another estimate for this fixed handoff.
DO $patch$
DECLARE body text; anchor text;
BEGIN
 body:=pg_get_functiondef('public.project_org_call_guard()'::regprocedure);
 anchor:=' manager:=n.kind<>''worker'';';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected deterministic specification call guard'; END IF;
 EXECUTE replace(body,anchor,anchor||$new$
 if manager and (exists(select 1 from mission_assignments j where j.id=new.job_id and j.payload ? 'deterministicSpecificationCommissioning')
  or exists(select 1 from project_events e join agent_missions m on m.project_id=e.project_id
   join mission_assignments j on j.mission_id=m.id join mission_assignments target on target.id::text=e.data->>'assignmentId'
   where j.id=new.job_id and m.project_kind='management' and m.created_at>=e.created_at and e.event='resume'
    and e.data->>'recovery'='deterministic-specification-commissioning'
    and e.data->>'checkpointMissionId'=m.project_evidence->>'previousMissionId'
    and target.status='queued' and target.attempts=0
    and not exists(select 1 from project_worker_contracts where target_assignment=target.id))) then
  raise exception 'Deterministic specification commissioning cannot purchase inference';
 end if;
$new$);
END $patch$;
CREATE UNIQUE INDEX project_deterministic_specification_one_resume ON public.project_events(project_id,(data->>'checkpointMissionId'))
 WHERE event='resume' AND data->>'recovery'='deterministic-specification-commissioning';
CREATE TRIGGER project_deterministic_specification_resume_immutable BEFORE UPDATE OR DELETE ON public.project_events
 FOR EACH ROW WHEN(old.event='resume' AND old.data->>'recovery'='deterministic-specification-commissioning')
 EXECUTE FUNCTION public.project_org_change_immutable();
COMMIT;
