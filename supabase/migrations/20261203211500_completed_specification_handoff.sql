-- Completed, independently accepted specifications need a lifecycle handoff,
-- not another paid management judgment. Existing ready and owner scope approval
-- remain the only writers; historical exceptions are deliberately preserved.
BEGIN;
CREATE FUNCTION public.project_org_completed_specification_handoff(p_project uuid,p_manager uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=public,pg_temp AS $function$
DECLARE p work_projects; manager agent_missions; saved agent_missions; job mission_assignments;
 n project_organization_nodes; authority project_organization_authority; candidate mission_assignments; review mission_assignments;
BEGIN
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 SELECT * INTO manager FROM agent_missions WHERE id=p_manager AND project_id=p.id;
 SELECT * INTO saved FROM agent_missions WHERE id::text=manager.project_evidence->>'previousMissionId' AND project_id=p.id;
 SELECT * INTO job FROM mission_assignments WHERE mission_id=manager.id;
 SELECT node.* INTO n FROM project_organization_nodes node JOIN project_organization_assignments binding ON binding.node_id=node.id
  WHERE binding.assignment_id=job.id AND binding.contract_hash=encode(sha256(convert_to(project_canonical(node.acceptance),'UTF8')),'hex');
 SELECT * INTO authority FROM project_organization_authority WHERE project_id=p.id;
 IF NOT coalesce((p.organization_version=1 AND p.profile='game' AND p.phase='specification' AND p.status IN ('running','blocked','paused')
  AND p.active_mission_id=manager.id AND p.spec IS NULL AND p.approved_hash IS NULL AND p.approval_hash IS NULL AND p.cycles=0
  AND p.deadline>now() AND manager.deadline>now() AND manager.deadline<=p.deadline
  AND manager.project_kind='management' AND manager.project_evidence->>'organizationNodeId'=n.id::text
  AND manager.calls=0 AND manager.routing_calls=0 AND manager.actual_tokens=0 AND manager.reserved_tokens=0 AND manager.result IS NULL
  AND (project_management_context_preparation_failed(manager.id) AND job.attempts=1 AND p.status IN ('blocked','paused') AND p.lease IS NULL AND p.lease_until IS NULL
   OR p.status='running' AND manager.status='running' AND job.status IN ('queued','running') AND job.attempts BETWEEN 0 AND 2)
  AND (SELECT count(*) FROM mission_assignments WHERE mission_id=manager.id)=1
  AND job.role='work' AND job.agent_id=n.agent_id AND job.payload=jsonb_build_object('organizationNodeId',n.id)
  AND n.project_id=p.id AND n.kind='project_director' AND n.parent_id IS NULL AND n.status='active' AND n.deadline>now()
  AND EXISTS(SELECT 1 FROM project_organization_plans plan WHERE plan.node_id=n.id
   AND plan.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
   AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements_text(plan.organizations) required(area_key)
    WHERE NOT EXISTS(SELECT 1 FROM project_organization_nodes appointed WHERE appointed.parent_id=n.id AND appointed.kind='manager' AND appointed.area=required.area_key)))
  AND EXISTS(SELECT 1 FROM managed_agents a JOIN LATERAL jsonb_array_elements(manager.team) member ON member->>'id'=a.id::text
   WHERE a.id=n.agent_id AND NOT a.archived AND member->'config'=a.config AND (member->>'version')::integer=a.version)
  AND authority.autonomous_execution AND authority.ceiling_microusd>0 AND authority.per_call_microusd>0
  AND authority.per_call_microusd<=authority.ceiling_microusd AND standalone_authorize_scope(authority.owner_id,p.actor_id,p.chat_id)
  AND authority.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
  AND EXISTS(SELECT 1 FROM project_events e WHERE e.project_id=p.id AND e.event='organization_financial_authority' AND e.created_at=authority.created_at
   AND e.data=jsonb_build_object('owner',authority.owner_id,'objectiveHash',authority.objective_hash,'ceilingMicrousd',authority.ceiling_microusd,
    'perCallMicrousd',authority.per_call_microusd,'autonomousExecution',true,'terms',jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,
     'repositoryId',p.repository_id,'repository',p.repository_full_name,'deadline',e.data#>>'{terms,deadline}',
     'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance)))
   AND (e.data#>>'{terms,deadline}')::timestamptz=p.deadline)
  AND saved.project_kind='specification' AND saved.status='completed' AND saved.repository_id IS NULL AND length(saved.result)>0
  AND saved.project_evidence->>'projectProfile'='game' AND saved.project_evidence#>>'{specificationBudget,version}'='1'
  AND position(E'\nExecutive source handoff: use the verified source reports supplied in projectEvidence.executiveSources.' in saved.objective)=0
  AND NOT (saved.objective ~* '(^|[^a-z0-9_])audit([^a-z0-9_]|$)' AND saved.objective ~* '(^|[^a-z0-9_])(workflow|operational|assignment histor|execution record)')
  AND CASE WHEN jsonb_typeof(saved.project_evidence#>'{specificationRecovery,priorReviews}')='array'
   THEN jsonb_array_length(saved.project_evidence#>'{specificationRecovery,priorReviews}')=0 ELSE true END
  AND EXISTS(SELECT 1 FROM project_runs r WHERE r.project_id=p.id AND r.mission_id=saved.id AND r.kind='specification' AND r.binding IS NULL AND r.outcome IS NULL)
  AND NOT EXISTS(SELECT 1 FROM mission_assignments j WHERE j.mission_id=saved.id AND (j.status<>'completed' OR j.lease IS NOT NULL OR j.lease_until IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM mission_calls c WHERE c.job_id=job.id)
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
 SELECT r.* INTO review FROM mission_assignments r WHERE r.mission_id=saved.id AND r.role='review'
  AND ((r.job_key='review' AND r.dependencies=ARRAY['compose']::text[] AND NOT EXISTS(SELECT 1 FROM mission_assignments WHERE mission_id=saved.id AND role='revise'))
   OR r.job_key='review_again' AND r.dependencies=ARRAY['revision']::text[]);
 SELECT * INTO candidate FROM mission_assignments WHERE mission_id=saved.id AND job_key=review.dependencies[1]
  AND (job_key='compose' AND role='compose' OR job_key='revision' AND role='revise' AND dependencies=ARRAY['review']::text[]);
 IF NOT coalesce((candidate.status='completed' AND review.status='completed' AND candidate.agent_id<>review.agent_id
  AND candidate.attempts BETWEEN 1 AND 2 AND review.attempts BETWEEN 1 AND 2
  AND candidate.result->>'text'=saved.result
  AND candidate.result#>>'{specificationNormalization,operation}'='canonical-validation-and-contract-expansion'
  AND candidate.result#>>'{specificationNormalization,expandedHash}'=encode(sha256(convert_to(saved.result,'UTF8')),'hex')
  AND candidate.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb
  AND review.result->>'verdict'='pass' AND review.result#>'{clarification,essential}' IS DISTINCT FROM 'true'::jsonb
  AND jsonb_array_length(CASE WHEN jsonb_typeof(review.result->'checks')='array' THEN review.result->'checks' ELSE '[]'::jsonb END)=6
  AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['requirement:assigned-outcome','criterion:1','criterion:2','overall-objective','factual-support','prior-findings']) expected(id)
   WHERE (SELECT count(*) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(review.result->'checks')='array' THEN review.result->'checks' ELSE '[]'::jsonb END) check_row
    WHERE check_row->>'id'=expected.id AND check_row->'passed'='true'::jsonb AND jsonb_typeof(check_row->'evidence')='string' AND length(btrim(check_row->>'evidence'))>0)<>1)
  AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY[candidate.id,review.id]) target(id) WHERE NOT EXISTS(
   SELECT 1 FROM mission_assignments j JOIN project_worker_admissions admission ON admission.assignment_id=j.id
   JOIN project_worker_contracts contract ON contract.id=admission.contract_id
   JOIN project_organization_nodes worker ON worker.id=contract.worker_id
   JOIN project_organization_assignments binding ON binding.assignment_id=j.id AND binding.node_id=worker.id
   JOIN managed_agents agent ON agent.id=worker.agent_id
   WHERE j.id=target.id AND contract.project_id=p.id AND contract.target_assignment=j.id AND contract.role=j.role
    AND contract.manager_id=n.id AND worker.project_id=p.id AND worker.parent_id=n.id AND worker.kind='worker' AND worker.agent_id=j.agent_id
    AND worker.status IN ('active','accepted') AND 'analysis'=ANY(worker.tools) AND (j.id<>review.id OR NOT 'development'=ANY(worker.tools))
    AND contract.agent_version=agent.version AND NOT agent.archived AND contract.scope_hash IS NULL AND contract.contract->>'instruction'=j.instruction
    AND contract.parent_hash=encode(sha256(convert_to(n.objective,'UTF8')),'hex')
    AND binding.contract_hash=encode(sha256(convert_to(project_canonical(worker.acceptance),'UTF8')),'hex')
    AND admission.fingerprint=encode(sha256(convert_to(jsonb_build_object('mission',j.mission_id,'worker',j.agent_id,'role',j.role,'instruction',j.instruction,
     'payload',j.payload-'development_input'-'reviewModelCheckpoint','dependencies',j.dependencies)::text,'UTF8')),'hex')
    AND EXISTS(SELECT 1 FROM jsonb_array_elements(saved.team) member WHERE member->>'id'=agent.id::text AND member->'config'=agent.config AND (member->>'version')::integer=agent.version)
    AND EXISTS(SELECT 1 FROM mission_calls call WHERE call.job_id=j.id AND call.status='completed' AND call.actual_tokens>0 AND call.reserved_tokens>0
     AND call.organization_exposure_microusd IS NOT NULL AND call.provider_receipt->>'version'='1'
     AND call.provider_receipt#>>'{receipt,operation}'='execution' AND call.provider_receipt#>>'{receipt,responseStatus}'='completed'
     AND length(call.provider_receipt#>>'{receipt,id}')>0 AND length(call.provider_receipt#>>'{receipt,requestId}')>0
     AND call.model=(call.provider_receipt#>>'{receipt,provider}')||':'||(call.provider_receipt#>>'{receipt,model}')
     AND call.provider_receipt#>>'{receipt,model}'=j.result->>'model'
     AND (j.id<>candidate.id OR call.provider_receipt#>>'{receipt,provider}'=j.result->>'provider')
     AND call.provider_receipt#>'{receipt,usage,total_tokens}'=to_jsonb(call.actual_tokens)
     AND EXISTS(SELECT 1 FROM mission_calls routing WHERE routing.job_id=j.id AND routing.lease=call.lease AND routing.created_at<=call.created_at
      AND routing.status='completed' AND routing.actual_tokens>0 AND routing.reserved_tokens>0 AND routing.organization_exposure_microusd IS NOT NULL
      AND routing.provider_receipt->>'version'='1' AND routing.provider_receipt#>>'{receipt,operation}'='routing'
      AND routing.provider_receipt#>>'{receipt,responseStatus}'='completed' AND length(routing.provider_receipt#>>'{receipt,id}')>0
      AND length(routing.provider_receipt#>>'{receipt,requestId}')>0
      AND routing.model=(routing.provider_receipt#>>'{receipt,provider}')||':'||(routing.provider_receipt#>>'{receipt,model}')
      AND routing.provider_receipt#>'{receipt,usage,total_tokens}'=to_jsonb(routing.actual_tokens)))))
 ),false) THEN RETURN NULL;END IF;
 RETURN jsonb_build_object('projectId',p.id,'managerMissionId',manager.id,'checkpointMissionId',saved.id,
  'candidateAssignmentId',candidate.id,'reviewAssignmentId',review.id,'candidateHash',encode(sha256(convert_to(saved.result,'UTF8')),'hex'));
END $function$;
REVOKE ALL ON FUNCTION public.project_org_completed_specification_handoff(uuid,uuid) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.project_org_completed_specification_handoff(uuid,uuid) TO service_role;

DO $patch$
DECLARE body text;anchor text;
BEGIN
 body:=pg_get_functiondef('public.project_org_decide(uuid,uuid,jsonb)'::regprocedure);
 anchor:=$old$   and exists(select 1 from project_organization_exceptions where project_id=n.project_id and owner_id=n.id and status='open')$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected completed specification ready guard';END IF;
 body:=replace(body,anchor,anchor||$new$
   and NOT (p_commands='[{"action":"ready"}]'::jsonb AND project_org_completed_specification_handoff(n.project_id,
    (select mission_id from mission_assignments where id=p_job)) IS NOT NULL)$new$);
 EXECUTE body;
 body:=pg_get_functiondef('public.project_org_call_guard()'::regprocedure);
 anchor:=$old$ manager:=n.kind<>'worker';$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected completed specification inference guard';END IF;
 body:=replace(body,anchor,anchor||$new$
 IF manager AND project_org_completed_specification_handoff(n.project_id,(SELECT mission_id FROM mission_assignments WHERE id=new.job_id)) IS NOT NULL
 THEN RAISE EXCEPTION 'Deterministic completed specification handoff cannot purchase management inference';END IF;
$new$);
 EXECUTE body;
 body:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
 anchor:=$old$(saved.status in ('running','awaiting_approval','completed') and saved.deadline>now()$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected completed specification resume admission';END IF;
 body:=replace(body,anchor,anchor||$new$
      or saved.status='completed' and project_org_completed_specification_handoff(p.id,coordinator.id) IS NOT NULL$new$);
 anchor:=$old$'additionalPaidInference',0,'attemptsPreserved',preparation_job.attempts,'controlSnapshotHash',p_hash$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected completed specification resume receipt';END IF;
 body:=replace(body,anchor,anchor||$new$,'completedSpecificationHandoff',project_org_completed_specification_handoff(p.id,coordinator.id)$new$);
 EXECUTE body;
END $patch$;
COMMIT;
