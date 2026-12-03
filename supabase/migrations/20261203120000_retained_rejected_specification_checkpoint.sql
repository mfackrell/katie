-- Extend the existing checkpoint recovery, preserving its validated-checkpoint
-- branch. A paid rejected draft may need a new bounded correction assignment;
-- it must never be marked valid, regenerated blank, or reopen a spent SMART grant.
DO $patch$
DECLARE body text; anchor text;
BEGIN
 body:=pg_get_functiondef('public.recover_game_specification_checkpoint(uuid)'::regprocedure);
 anchor:=$old$  -- Source must be a persisted, completed specification composition, never a$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN
  RAISE EXCEPTION 'Unexpected retained specification recovery predecessor';
 END IF;
 EXECUTE replace(body,anchor,$new$
  IF p.organization_version=1 AND NOT project_provider_mode(p.id) AND EXISTS(
   SELECT 1 FROM mission_assignments j JOIN agent_missions m ON m.id=j.mission_id
   WHERE m.project_id=p.id AND m.project_kind='specification' AND m.status='blocked'
    AND j.role='compose' AND j.status='failed' AND jsonb_typeof(j.result->'rejectedSpecification')='string'
    AND (m.id=p.active_mission_id OR m.id::text=(SELECT project_evidence->>'previousMissionId' FROM agent_missions WHERE id=p.active_mission_id AND project_kind='management'))
  ) THEN
   DECLARE
    saved agent_missions; failed mission_assignments; review_job mission_assignments;
    manager agent_missions; authority project_organization_authority; financial project_events;
    prior_contract project_worker_contracts; director project_organization_nodes;
    developer project_organization_nodes; reviewer project_organization_nodes;
    raw text; parsed jsonb; source_hash text; recovery_key text; evidence jsonb;
    child uuid; compose_id uuid; required_tokens integer:=120000; future_tokens integer;
    milestones integer; source_call mission_calls; total_missions integer;
    director_remaining bigint; developer_remaining bigint; reviewer_remaining bigint;
   BEGIN
    -- The active pointer can be the failed specification or its failed manager.
    -- Neither old mission, its jobs nor its consumed leases/calls are changed.
    SELECT * INTO manager FROM agent_missions WHERE id=p.active_mission_id;
    IF manager.project_kind='management' THEN
     IF NOT project_management_context_preparation_failed(manager.id) THEN RETURN false; END IF;
     SELECT * INTO saved FROM agent_missions WHERE id::text=manager.project_evidence->>'previousMissionId' AND project_id=p.id FOR UPDATE;
    ELSE SELECT * INTO saved FROM agent_missions WHERE id=p.active_mission_id AND project_id=p.id FOR UPDATE; END IF;
    SELECT * INTO failed FROM mission_assignments WHERE mission_id=saved.id AND role='compose' AND job_key='compose' FOR UPDATE;
    SELECT * INTO review_job FROM mission_assignments WHERE mission_id=saved.id AND role='review' AND job_key='review';
    IF saved.id IS NULL OR saved.project_kind<>'specification' OR saved.status<>'blocked'
     OR saved.project_evidence#>>'{specificationBudget,version}' IS DISTINCT FROM '1'
     OR saved.project_evidence->>'projectProfile' IS DISTINCT FROM 'game'
     OR failed.status IS DISTINCT FROM 'failed' OR failed.lease IS NOT NULL OR failed.lease_until IS NOT NULL
     OR failed.result->'admissionDenied' IS DISTINCT FROM 'true'::jsonb
     OR failed.result->>'detail' IS DISTINCT FROM failed.detail
     OR failed.result#>>'{diagnostic,errorType}' IS DISTINCT FROM 'MissionModelFailure'
     OR failed.result#>>'{diagnostic,stage}' IS DISTINCT FROM 'compose'
     OR NOT coalesce(failed.result->>'admissionReason' LIKE 'Specification retry cannot fit:%No provider call was authorized.',false)
     OR jsonb_typeof(failed.result->'rejectedSpecification') IS DISTINCT FROM 'string'
     OR length(coalesce(failed.result->>'rejectedSpecification','')) NOT BETWEEN 100 AND 200000
     OR length(coalesce(failed.result->>'specificationValidationFeedback','')) NOT BETWEEN 1 AND 2000
     OR review_job.status IS DISTINCT FROM 'queued' OR review_job.attempts<>0 OR review_job.result IS NOT NULL
     OR review_job.dependencies IS DISTINCT FROM ARRAY['compose']::text[]
     OR EXISTS(SELECT 1 FROM mission_assignments WHERE mission_id=saved.id AND role='revise')
    THEN RETURN false; END IF;
    raw:=failed.result->>'rejectedSpecification';
    BEGIN parsed:=raw::jsonb; EXCEPTION WHEN invalid_text_representation THEN RETURN false; END;
    IF jsonb_typeof(parsed) IS DISTINCT FROM 'object' OR jsonb_typeof(parsed->'milestones') IS DISTINCT FROM 'array'
     OR jsonb_array_length(parsed->'milestones') NOT BETWEEN 1 AND 6 THEN RETURN false; END IF;
    milestones:=jsonb_array_length(parsed->'milestones');future_tokens:=(milestones+1)*120000;
    source_hash:=encode(sha256(convert_to(raw,'UTF8')),'hex');
    recovery_key:=encode(sha256(convert_to(project_canonical(jsonb_build_object('sourceHash',source_hash,'objective',p.objective,'clarifications',coalesce(p.clarifications,''))),'UTF8')),'hex');
    SELECT * INTO source_call FROM mission_calls WHERE job_id=failed.id AND status='completed' AND actual_tokens>0
     AND provider_receipt#>>'{receipt,operation}'='execution' AND provider_receipt#>>'{receipt,responseStatus}'='completed'
     AND length(provider_receipt#>>'{receipt,id}')>0 AND length(provider_receipt#>>'{receipt,requestId}')>0
     AND organization_exposure_microusd>0 ORDER BY created_at DESC,id DESC LIMIT 1;
    SELECT * INTO prior_contract FROM project_worker_contracts WHERE target_assignment=failed.id;
    SELECT * INTO authority FROM project_organization_authority WHERE project_id=p.id;
    SELECT * INTO financial FROM project_events WHERE project_id=p.id AND event='organization_financial_authority'
     AND created_at=authority.created_at ORDER BY id LIMIT 1;
    SELECT * INTO developer FROM project_organization_nodes WHERE id=prior_contract.worker_id;
    SELECT * INTO director FROM project_organization_nodes WHERE id=developer.parent_id;
    SELECT * INTO reviewer FROM project_organization_nodes WHERE project_id=p.id AND agent_id=review_job.agent_id AND parent_id=director.id;
    SELECT count(*) INTO total_missions FROM agent_missions WHERE project_id=p.id;
    -- Ordinary-project projection of the private admission helper's unchanged
    -- max(reserved,actual) accounting. No helper privilege is broadened. Native
    -- SMART admission still reserves and checks all unspent commitments later.
    WITH RECURSIVE tree(id) AS (SELECT director.id UNION ALL SELECT n.id FROM project_organization_nodes n JOIN tree t ON n.parent_id=t.id)
    SELECT director.token_limit-coalesce(sum(CASE WHEN c.status='completed' AND c.actual_tokens=0 THEN 0 ELSE greatest(c.reserved_tokens,coalesce(c.actual_tokens,0)) END),0)
     INTO director_remaining FROM mission_calls c JOIN project_organization_assignments b ON b.assignment_id=c.job_id WHERE b.node_id IN(SELECT id FROM tree);
    SELECT developer.token_limit-coalesce(sum(CASE WHEN c.status='completed' AND c.actual_tokens=0 THEN 0 ELSE greatest(c.reserved_tokens,coalesce(c.actual_tokens,0)) END),0)
     INTO developer_remaining FROM mission_calls c JOIN project_organization_assignments b ON b.assignment_id=c.job_id WHERE b.node_id=developer.id;
    SELECT reviewer.token_limit-coalesce(sum(CASE WHEN c.status='completed' AND c.actual_tokens=0 THEN 0 ELSE greatest(c.reserved_tokens,coalesce(c.actual_tokens,0)) END),0)
     INTO reviewer_remaining FROM mission_calls c JOIN project_organization_assignments b ON b.assignment_id=c.job_id WHERE b.node_id=reviewer.id;
    IF NOT coalesce((
     p.lease IS NULL AND p.lease_until IS NULL AND p.spec IS NULL AND p.approval_hash IS NULL
     AND p.approved_hash IS NULL AND p.cycles=0 AND p.milestone_index=0 AND p.verified_sha IS NULL
     AND source_call.id IS NOT NULL AND source_call.created_at<=failed.updated_at
     AND prior_contract.id IS NOT NULL AND prior_contract.project_id=p.id AND prior_contract.role='compose'
     AND prior_contract.package_id IS NULL AND prior_contract.work_id IS NULL AND prior_contract.max_assignments=1
     AND prior_contract.manager_id=director.id AND prior_contract.scope_hash IS NOT DISTINCT FROM p.approved_hash
     AND EXISTS(SELECT 1 FROM project_worker_admissions a WHERE a.assignment_id=failed.id AND a.contract_id=prior_contract.id AND a.fingerprint=encode(sha256(convert_to(jsonb_build_object('mission',failed.mission_id,'worker',failed.agent_id,'role',failed.role,'instruction',failed.instruction,'payload',failed.payload-'development_input'-'reviewModelCheckpoint','dependencies',failed.dependencies)::text,'UTF8')),'hex'))
     AND EXISTS(SELECT 1 FROM project_organization_assignments a WHERE a.assignment_id=failed.id AND a.node_id=developer.id
      AND a.contract_hash=encode(sha256(convert_to(project_canonical(developer.acceptance),'UTF8')),'hex'))
     AND prior_contract.contract->>'instruction'=failed.instruction AND prior_contract.deadline>now()
     AND prior_contract.parent_hash=encode(sha256(convert_to(director.objective,'UTF8')),'hex')
     AND prior_contract.agent_version=(SELECT version FROM managed_agents WHERE id=failed.agent_id AND NOT archived)
     AND developer.project_id=p.id AND developer.agent_id=failed.agent_id AND developer.kind='worker'
     AND developer.status='active' AND developer.deadline>now() AND developer.deadline<=p.deadline
     AND ARRAY['analysis','development']::text[]<@developer.tools
     AND reviewer.id<>developer.id AND reviewer.kind='worker' AND reviewer.status='active'
     AND reviewer.deadline>now() AND reviewer.deadline<=p.deadline AND 'analysis'=ANY(reviewer.tools) AND NOT 'development'=ANY(reviewer.tools)
     AND director.project_id=p.id AND director.kind='project_director' AND director.parent_id IS NULL
     AND director.status='active' AND director.deadline>now() AND director.deadline<=p.deadline
     AND authority.autonomous_execution AND authority.ceiling_microusd>0 AND authority.per_call_microusd>0
     AND standalone_authorize_scope(authority.owner_id,p.actor_id,p.chat_id)
     AND authority.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
     AND financial.data=jsonb_build_object('owner',authority.owner_id,'objectiveHash',authority.objective_hash,
      'ceilingMicrousd',authority.ceiling_microusd,'perCallMicrousd',authority.per_call_microusd,'autonomousExecution',true,
      'terms',jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,'repositoryId',p.repository_id,
       'repository',p.repository_full_name,'deadline',financial.data#>>'{terms,deadline}',
       'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance)))
     AND (financial.data#>>'{terms,deadline}')::timestamptz=p.deadline
     AND p.token_allowance-spent>=required_tokens+future_tokens
     AND total_missions+milestones+2<=p.max_missions AND run_count+milestones+2<=p.max_missions
     AND director_remaining>=required_tokens+future_tokens
     AND developer_remaining>0 AND reviewer_remaining>0
     AND NOT EXISTS(SELECT 1 FROM project_work_packages WHERE project_id=p.id)
     AND NOT EXISTS(SELECT 1 FROM agent_missions WHERE project_id=p.id AND status IN('draft','running','awaiting_approval'))
     AND NOT EXISTS(SELECT 1 FROM mission_assignments j JOIN agent_missions m ON m.id=j.mission_id WHERE m.project_id=p.id
      AND (j.lease IS NOT NULL OR j.lease_until IS NOT NULL OR j.status IN('running','waiting_external')))
     AND NOT EXISTS(SELECT 1 FROM agent_tasks t JOIN mission_assignments j ON j.id=t.id JOIN agent_missions m ON m.id=j.mission_id
      WHERE m.project_id=p.id AND t.status IN('dispatching','submitted'))
     AND NOT project_provider_request_pending(p.id)
     AND NOT EXISTS(SELECT 1 FROM benchmark_budget_accounts WHERE developer_project_id=p.id)
     AND NOT EXISTS(SELECT 1 FROM mission_calls c JOIN mission_assignments j ON j.id=c.job_id JOIN agent_missions m ON m.id=j.mission_id
      WHERE m.project_id=p.id AND (c.status<>'completed' OR c.actual_tokens IS NULL OR c.organization_exposure_microusd IS NULL))
     AND (SELECT coalesce(sum(c.organization_exposure_microusd),0) FROM mission_calls c JOIN mission_assignments j ON j.id=c.job_id
      JOIN agent_missions m ON m.id=j.mission_id WHERE m.project_id=p.id)<authority.ceiling_microusd
     AND NOT EXISTS(SELECT 1 FROM project_events WHERE project_id=p.id AND event='game_specification_checkpoint_recovered'
      AND (data->>'sourceJobId'=failed.id::text OR data->>'recoveryKey'=recovery_key))
    ),false) THEN RETURN false; END IF;
    evidence:=saved.project_evidence||jsonb_build_object('specificationBudget',jsonb_build_object('version',1,'missionTokens',required_tokens,'futureTokens',future_tokens),
     'rejectedSpecificationCheckpoint',jsonb_build_object('sourceJobId',failed.id,'sourceMissionId',saved.id,'sourceCallId',source_call.id,
      'sourceHash',source_hash,'recoveryKey',recovery_key,'independentReviewRequired',true));
    IF length(evidence::text)>30000 THEN RETURN false; END IF;
    -- Existing mission factory and ordinary compose/review lifecycle. The new
    -- assignment has no SMART grant: normal native commissioning remains required.
    child:=gen_random_uuid();
    PERFORM create_mission(child,saved.objective,ARRAY[developer.agent_id,reviewer.agent_id],120,NULL);
    UPDATE agent_missions SET project_id=p.id,project_kind='specification',project_evidence=evidence,token_allowance=required_tokens WHERE id=child;
    PERFORM control_mission(child,'start');
    UPDATE agent_missions SET deadline=least(deadline,p.deadline,developer.deadline,reviewer.deadline) WHERE id=child;
    UPDATE mission_assignments SET status='completed',result=jsonb_build_object('output','Server-owned retained specification correction; no planning inference claimed.') WHERE mission_id=child AND job_key='plan';
    INSERT INTO mission_assignments(mission_id,job_key,role,agent_id,instruction,dependencies,payload,result)
     VALUES(child,'compose','compose',developer.agent_id,failed.instruction||E'\nRepair the retained rejected specification against every recorded diagnostic. Preserve its requirements; full validation and fresh independent review are mandatory.',ARRAY[]::text[],'{}',
      jsonb_build_object('rejectedSpecification',raw,'specificationValidationFeedback',failed.result->'specificationValidationFeedback',
       'specificationCharacters',length(raw),'sourceCandidateId',failed.id,'sourceCandidateHash',source_hash)) RETURNING id INTO compose_id;
    INSERT INTO mission_assignments(mission_id,job_key,role,agent_id,instruction,dependencies,payload)
     VALUES(child,'review','review',reviewer.agent_id,review_job.instruction,ARRAY['compose'],'{}');
    INSERT INTO project_runs(project_id,mission_id,kind,ordinal,milestone_index) VALUES(p.id,child,'specification',run_count+1,p.milestone_index);
    UPDATE work_projects SET status='running',active_mission_id=child,detail='Retained specification correction requires bounded worker commissioning, full validation and fresh independent review.',updated_at=now() WHERE id=p.id;
    INSERT INTO project_events(project_id,event,data) VALUES(p.id,'game_specification_checkpoint_recovered',jsonb_build_object(
     'sourceJobId',failed.id,'sourceMissionId',saved.id,'sourceCallId',source_call.id,'sourceHash',source_hash,
     'sourceResultHash',encode(sha256(convert_to(project_canonical(failed.result),'UTF8')),'hex'),
     'recoveryKey',recovery_key,'recoveryType','retained_rejected_specification_correction','missionId',child,'composeAssignmentId',compose_id,
     'previousActiveMissionId',p.active_mission_id,'authorizationEventId',financial.id,'chargedTokens',spent,
     'remainingTokens',p.token_allowance-spent,'missionTokens',required_tokens,'futureTokens',future_tokens,
     'providerCallsDispatched',0,'independentReviewRequired',true));
    PERFORM project_publish(p.id,'The paid specification draft is retained for bounded correction and fresh independent review. Existing charges and authority are preserved.');
    RETURN true;
   END;
  END IF;
  -- Source must be a persisted, completed specification composition, never a$new$);
END $patch$;

-- Keep the one-use proof append-only under the existing receipt guard.
CREATE UNIQUE INDEX project_rejected_specification_one_recovery ON public.project_events(project_id,(data->>'sourceJobId'))
 WHERE event='game_specification_checkpoint_recovered' AND data->>'recoveryType'='retained_rejected_specification_correction';
CREATE TRIGGER project_rejected_specification_receipt_immutable BEFORE UPDATE OR DELETE ON public.project_events
 FOR EACH ROW WHEN (old.event='game_specification_checkpoint_recovered' AND old.data->>'recoveryType'='retained_rejected_specification_correction')
 EXECUTE FUNCTION public.project_org_change_immutable();
