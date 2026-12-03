-- Scope propagation to the uniquely appointed direct developer is already
-- determined by exact owner approval. Keep the existing grant_scope command,
-- subsequent separate package decision, SMART and dispatch guards unchanged.
BEGIN;
CREATE FUNCTION public.project_org_initial_development_scope(p_project uuid,p_manager uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=public,pg_temp AS $function$
DECLARE p work_projects; manager agent_missions; job mission_assignments; n project_organization_nodes;
 coder project_organization_nodes; reviewer project_organization_nodes; authority project_organization_authority;
 parent_scope project_organization_scope_grants;
BEGIN
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 SELECT * INTO manager FROM agent_missions WHERE id=p_manager AND project_id=p.id;
 SELECT * INTO job FROM mission_assignments WHERE mission_id=manager.id;
 SELECT node.* INTO n FROM project_organization_nodes node JOIN project_organization_assignments binding ON binding.node_id=node.id
  WHERE binding.assignment_id=job.id AND binding.contract_hash=encode(sha256(convert_to(project_canonical(node.acceptance),'UTF8')),'hex');
 SELECT * INTO authority FROM project_organization_authority WHERE project_id=p.id;
 SELECT * INTO parent_scope FROM project_organization_scope_grants WHERE node_id=n.id AND scope_hash=p.approved_hash AND parent_id IS NULL;
 SELECT * INTO coder FROM project_organization_nodes WHERE project_id=p.id AND parent_id=n.id AND kind='worker' AND 'development'=ANY(tools);
 SELECT * INTO reviewer FROM project_organization_nodes WHERE project_id=p.id AND parent_id=n.id AND kind='worker' AND NOT 'development'=ANY(tools);
 IF NOT coalesce((p.organization_version=1 AND p.phase='development' AND p.status IN ('running','blocked','paused')
  AND p.active_mission_id=manager.id AND p.cycles=0 AND p.milestone_index=0 AND p.verified_sha IS NULL
  AND p.repository_id IS NOT NULL AND p.baseline_sha~'^[a-f0-9]{40}$' AND p.deadline>now()
  AND p.approved_hash IS NOT NULL AND p.approved_hash=p.approval_hash
  AND p.approved_hash=encode(sha256(convert_to(project_canonical(jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,
   'spec',p.spec,'repository',p.repository_id,'repository_name',p.repository_full_name,'baseline',p.baseline_sha,
   'max_cycles',p.max_cycles,'max_missions',p.max_missions,'token_allowance',p.token_allowance,'deadline',p.deadline)),'UTF8')),'hex')
  AND EXISTS(SELECT 1 FROM repo_sync_runs repository WHERE repository.id=p.repository_id AND repository.repository_full_name=p.repository_full_name)
  AND EXISTS(SELECT 1 FROM project_events approval WHERE approval.project_id=p.id AND approval.event='approve'
   AND approval.data->>'approval_hash'=p.approved_hash AND approval.data->>'previous_status'='awaiting_approval'
   AND approval.created_at>=authority.created_at AND approval.created_at<=manager.created_at)
  AND jsonb_typeof(p.spec->'milestones')='array' AND jsonb_array_length(p.spec->'milestones')=1
  AND p.spec->'finalContract' IS NOT NULL AND p.spec->'finalContract'<>'null'::jsonb AND p.spec#>'{milestones,0,contract}'=p.spec->'finalContract'
  AND jsonb_typeof(p.spec->'allowedPaths')='array' AND jsonb_array_length(p.spec->'allowedPaths')>0
  AND cardinality(parent_scope.paths)>0 AND parent_scope.paths=ARRAY(SELECT jsonb_array_elements_text(p.spec->'allowedPaths'))
  AND manager.project_kind='management' AND manager.project_evidence->>'organizationNodeId'=n.id::text
  AND manager.project_evidence->>'previousMissionId' IS NULL AND manager.deadline>now() AND manager.deadline<=p.deadline
  AND manager.calls=0 AND manager.routing_calls=0 AND manager.actual_tokens=0 AND manager.reserved_tokens=0 AND manager.result IS NULL
  AND (project_management_context_preparation_failed(manager.id) AND job.attempts=1 AND p.status IN ('blocked','paused') AND p.lease IS NULL AND p.lease_until IS NULL
   OR p.status='running' AND manager.status='running' AND job.status IN ('queued','running') AND job.attempts BETWEEN 0 AND 2)
  AND (SELECT count(*) FROM mission_assignments WHERE mission_id=manager.id)=1
  AND job.role='work' AND job.agent_id=n.agent_id AND job.payload=jsonb_build_object('organizationNodeId',n.id)
  AND n.project_id=p.id AND n.kind='project_director' AND n.parent_id IS NULL AND n.status='active' AND n.deadline>now()
  AND array['manage','development','analysis']::text[]<@n.tools
  AND EXISTS(SELECT 1 FROM project_organization_plans plan WHERE plan.node_id=n.id
   AND plan.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex') AND plan.organizations='[]'::jsonb)
  AND EXISTS(SELECT 1 FROM managed_agents a JOIN LATERAL jsonb_array_elements(manager.team) member ON member->>'id'=a.id::text
   WHERE a.id=n.agent_id AND NOT a.archived AND member->'config'=a.config AND (member->>'version')::integer=a.version)
  AND authority.autonomous_execution AND authority.ceiling_microusd>0 AND authority.per_call_microusd>0
  AND authority.per_call_microusd<=authority.ceiling_microusd AND standalone_authorize_scope(authority.owner_id,p.actor_id,p.chat_id)
  AND authority.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
  AND EXISTS(SELECT 1 FROM project_events e WHERE e.project_id=p.id AND e.event='organization_financial_authority' AND e.created_at=authority.created_at
   AND e.data=jsonb_build_object('owner',authority.owner_id,'objectiveHash',authority.objective_hash,'ceilingMicrousd',authority.ceiling_microusd,
    'perCallMicrousd',authority.per_call_microusd,'autonomousExecution',true,'terms',jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,
     'repositoryId',p.repository_id,'repository',e.data#>'{terms,repository}','deadline',e.data#>>'{terms,deadline}',
     'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance)))
   AND (e.data#>'{terms,repository}'='null'::jsonb OR e.data#>>'{terms,repository}'=p.repository_full_name)
   AND (e.data#>>'{terms,deadline}')::timestamptz=p.deadline)
  AND (SELECT count(*) FROM project_organization_nodes WHERE project_id=p.id)=3
  AND coder.id<>reviewer.id AND coder.agent_id<>reviewer.agent_id AND coder.status='active' AND reviewer.status='active'
  AND coder.deadline>now() AND reviewer.deadline>now() AND 'analysis'=ANY(coder.tools) AND 'analysis'=ANY(reviewer.tools)
  -- Committed immediate appointments are execution authority; the project's
  -- original default roster need not contain subsequently appointed workers.
  AND EXISTS(SELECT 1 FROM managed_agents WHERE id=coder.agent_id AND NOT archived AND config->>'development'='true')
  AND EXISTS(SELECT 1 FROM managed_agents WHERE id=reviewer.agent_id AND NOT archived)
  AND NOT EXISTS(SELECT 1 FROM project_organization_scope_grants WHERE node_id=coder.id)
  AND NOT EXISTS(SELECT 1 FROM project_work_packages WHERE project_id=p.id)
  AND NOT EXISTS(SELECT 1 FROM project_organization_work WHERE project_id=p.id AND status IN ('queued','running'))
  AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=job.id)
  AND NOT EXISTS(SELECT 1 FROM project_organization_decisions WHERE assignment_id=job.id)
  AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE decision_assignment=job.id)
  AND NOT EXISTS(SELECT 1 FROM mission_assignments j JOIN agent_missions m ON m.id=j.mission_id WHERE m.project_id=p.id AND j.id<>job.id
   AND (j.lease IS NOT NULL OR j.lease_until IS NOT NULL OR j.status IN ('running','waiting_external')))
  AND NOT EXISTS(SELECT 1 FROM mission_calls c JOIN mission_assignments j ON j.id=c.job_id JOIN agent_missions m ON m.id=j.mission_id
   WHERE m.project_id=p.id AND (c.status<>'completed' OR c.actual_tokens IS NULL OR c.organization_exposure_microusd IS NULL))
  AND NOT EXISTS(SELECT 1 FROM agent_tasks task JOIN mission_assignments j ON j.id=task.id JOIN agent_missions m ON m.id=j.mission_id WHERE m.project_id=p.id)
  AND NOT EXISTS(SELECT 1 FROM benchmark_budget_accounts WHERE developer_project_id=p.id)
  AND NOT project_provider_mode(p.id) AND NOT project_provider_request_pending(p.id)
 ),false) THEN RETURN NULL;END IF;
 RETURN jsonb_build_object('projectId',p.id,'managerMissionId',manager.id,'principalId',n.id,'workerId',coder.id,'scopeHash',p.approved_hash,'paths',parent_scope.paths);
END $function$;
REVOKE ALL ON FUNCTION public.project_org_initial_development_scope(uuid,uuid) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.project_org_initial_development_scope(uuid,uuid) TO service_role;
DO $patch$
DECLARE body text;anchor text;resume_start integer;resume_end integer;resume_body text;
BEGIN
 body:=pg_get_functiondef('public.project_org_call_guard()'::regprocedure);
 anchor:=$old$ manager:=n.kind<>'worker';$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected deterministic initial coding scope guard';END IF;
 body:=replace(body,anchor,anchor||$new$
 IF manager AND project_org_initial_development_scope(n.project_id,(SELECT mission_id FROM mission_assignments WHERE id=new.job_id)) IS NOT NULL
 THEN RAISE EXCEPTION 'Deterministic initial developer scope grant cannot purchase management inference';END IF;
$new$);
 EXECUTE body;
 -- finish('spec') resolves the already connected repository's display name.
 -- The original null label remains historical; exact owner-approved scope,
 -- repository identity and current connection above bind its hydrated name.
 body:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
 anchor:=$old$ if p_action='resume' and p.status in ('paused','blocked')
  and project_management_context_preparation_failed(p.active_mission_id) then$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected management preparation resume branch';END IF;
 resume_start:=strpos(body,anchor);
 anchor:=$old$ if p_action='resume' and p.status in ('paused','blocked') and p.phase='research'$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected preparation resume branch boundary';END IF;
 resume_end:=strpos(body,anchor);
 IF resume_end<=resume_start THEN RAISE EXCEPTION 'Unexpected preparation resume branch order';END IF;
 resume_body:=substring(body FROM resume_start FOR resume_end-resume_start);
 anchor:=$old$'repository',p.repository_full_name,'deadline',grant_event.data#>>'{terms,deadline}'$old$;
 IF (length(resume_body)-length(replace(resume_body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected initial coding scope repository binding';END IF;
 body:=left(body,resume_start-1)||replace(resume_body,anchor,$new$'repository',case when project_org_initial_development_scope(p.id,coordinator.id) IS NOT NULL
      then grant_event.data#>>'{terms,repository}' else p.repository_full_name end,'deadline',grant_event.data#>>'{terms,deadline}'$new$)||substring(body FROM resume_end);
 anchor:=$old$'additionalPaidInference',0,'attemptsPreserved',preparation_job.attempts,'controlSnapshotHash',p_hash$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected initial coding scope resume receipt';END IF;
 body:=replace(body,anchor,anchor||$new$,'initialDevelopmentScope',project_org_initial_development_scope(p.id,coordinator.id)$new$);
 EXECUTE body;
END $patch$;
COMMIT;
