-- Read-only, locked projection of the SMART/package constraints that the
-- native account's actual-token position cannot represent. No authorization
-- or accounting state is changed; gateway admission remains authoritative.
BEGIN;
CREATE FUNCTION public.developer_package_forecast_snapshot(p_task uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE s jsonb; j mission_assignments; m agent_missions; p work_projects;
 c project_worker_contracts; w project_work_packages; n project_organization_nodes;
 a benchmark_native_spending_approvals; usage jsonb; charged bigint; project_charged bigint;
 completion bigint; assessment bigint; account_exposure numeric; package_exposure numeric;
 other_commitments bigint; worker_remaining bigint; parent_remaining bigint;
 smart_remaining bigint; package_remaining bigint; project_remaining bigint;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 s:=public.developer_lifecycle_snapshot(p_task);
 SELECT * INTO j FROM mission_assignments WHERE id=p_task;
 SELECT * INTO m FROM agent_missions WHERE id=j.mission_id;
 SELECT * INTO p FROM work_projects WHERE id=m.project_id;
 SELECT * INTO a FROM benchmark_native_spending_approvals WHERE id=(s->>'approvalId')::uuid;
 IF p.organization_version IS DISTINCT FROM 1 THEN RETURN s; END IF;
 SELECT contract.* INTO c FROM project_worker_admissions admission
 JOIN project_worker_contracts contract ON contract.id=admission.contract_id
 WHERE admission.assignment_id=j.id AND contract.role='development';
 SELECT * INTO w FROM project_work_packages WHERE id=c.package_id;
 SELECT * INTO n FROM project_organization_nodes WHERE id=c.worker_id;
 IF NOT coalesce((j.role='development' AND m.project_kind='development'
  AND p.id=a.project_id AND a.task_id=j.id AND p.approved_hash=p.approval_hash
  AND c.project_id=p.id AND c.scope_hash=p.approved_hash AND c.manager_id=w.manager_id
  AND c.worker_id=w.worker_id AND w.project_id=p.id AND w.scope_hash=p.approved_hash
  AND c.deadline>now() AND w.deadline>now() AND c.token_limit=(c.contract->>'tokens')::bigint
  AND w.token_limit=(w.contract->>'tokens')::bigint
  AND w.contract_hash=encode(sha256(convert_to(project_canonical(w.contract),'UTF8')),'hex')
  AND n.project_id=p.id AND n.parent_id=w.manager_id AND n.agent_id=j.agent_id
  AND EXISTS(SELECT 1 FROM project_work_package_attempts attempt WHERE attempt.package_id=w.id AND attempt.mission_id=m.id)
 ),false) THEN RAISE EXCEPTION 'Ordinary delegated forecast binding unavailable'; END IF;
 SELECT coalesce(sum(tokens),0) INTO charged FROM (
  SELECT greatest(mc.reserved_tokens,coalesce(mc.actual_tokens,0)) tokens
   FROM mission_calls mc JOIN project_worker_admissions admission ON admission.assignment_id=mc.job_id
   WHERE admission.contract_id=c.id
  UNION ALL
  SELECT greatest(bc.reserved_tokens,coalesce(bc.actual_tokens,0))
   FROM benchmark_budget_calls bc JOIN benchmark_budget_accounts ba ON ba.id=bc.account_id
   JOIN project_worker_admissions admission ON admission.assignment_id=ba.developer_task_id
   WHERE admission.contract_id=c.id AND bc.legacy_mission_call_id IS NULL
 ) charges;
 SELECT coalesce(sum(tokens),0) INTO project_charged FROM (
  SELECT greatest(mc.reserved_tokens,coalesce(mc.actual_tokens,0)) tokens
   FROM mission_calls mc JOIN mission_assignments job ON job.id=mc.job_id
   JOIN agent_missions mission ON mission.id=job.mission_id WHERE mission.project_id=p.id
  UNION ALL
  SELECT greatest(bc.reserved_tokens,coalesce(bc.actual_tokens,0))
   FROM benchmark_budget_calls bc JOIN benchmark_budget_accounts ba ON ba.id=bc.account_id
   WHERE ba.developer_project_id=p.id AND bc.legacy_mission_call_id IS NULL
 ) charges;
 usage:=project_package_usage(w.id);
 completion:=(s#>>'{position,completionTokens}')::bigint;
 assessment:=(s#>>'{position,assessmentTokens}')::bigint;
 other_commitments:=project_worker_unspent_commitments(n.id,c.id,0);
 worker_remaining:=project_org_remaining_tokens(n.id)-other_commitments;
 parent_remaining:=project_org_remaining_tokens(w.manager_id)-completion-assessment;
 smart_remaining:=c.token_limit-charged;
 package_remaining:=w.token_limit-(usage->>'tokens')::bigint-completion;
 project_remaining:=p.token_allowance-project_charged-completion-assessment;
 package_exposure:=(usage->>'cost')::numeric;
 account_exposure:=(s->>'exposureMicrousd')::numeric;
 IF completion IS NULL OR assessment IS NULL OR package_exposure IS NULL OR account_exposure IS NULL
 THEN RAISE EXCEPTION 'Ordinary delegated forecast accounting unavailable'; END IF;
 RETURN s||jsonb_build_object('delegatedForecast',jsonb_build_object(
  'version','ordinary-delegated-forecast-v1','packageId',w.id,'taskId',j.id,
  'smartLimit',c.token_limit,'smartEncumbered',charged,'packageLimit',w.token_limit,
  'packageEncumbered',(usage->>'tokens')::bigint,'projectLimit',p.token_allowance,
  'projectEncumbered',project_charged,'otherWorkerCommitments',other_commitments,
  'smartRemaining',greatest(0,smart_remaining),'packageRemaining',greatest(0,package_remaining),
  'workerRemaining',greatest(0,worker_remaining),'parentRemaining',greatest(0,parent_remaining),
  'projectRemaining',greatest(0,project_remaining),'nativeRemaining',
  greatest(0,least(smart_remaining,package_remaining,worker_remaining,parent_remaining,project_remaining)),
  'packageMoneyRemainingMicrousd',greatest(0,w.ceiling_microusd-package_exposure)::text));
END $function$;
REVOKE ALL ON FUNCTION public.developer_package_forecast_snapshot(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.developer_package_forecast_snapshot(uuid) TO service_role;
COMMIT;
