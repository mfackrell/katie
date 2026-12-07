BEGIN;
-- Distinct read-only recovery boundary for a consumed WIP renewal whose
-- subsequent unchanged-source failure was incorrectly routed to management.
-- No existing binding is broadened. The failed manager is never leased,
-- resumed, commissioned, or represented as having made a decision.
CREATE FUNCTION public.project_org_retained_wip_capacity_source(p_job uuid,p_package uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
 SELECT jsonb_build_object('assignmentId',manager_job.id,'missionId',manager.id,
   'sourceMissionId',m.id,'principalId',principal.id,'taskId',j.id,'projectId',p.id,'ownerId',a.owner_id,
   'packageId',w.id,'approvalId',a.id)
 FROM mission_assignments manager_job
 JOIN agent_missions manager ON manager.id=manager_job.mission_id
 JOIN work_projects p ON p.id=manager.project_id AND p.active_mission_id=manager.id
 JOIN project_organization_assignments manager_binding ON manager_binding.assignment_id=manager_job.id
 JOIN project_organization_nodes principal ON principal.id=manager_binding.node_id
 JOIN project_work_packages w ON w.id=p_package AND w.project_id=p.id AND w.manager_id=principal.id
 JOIN project_work_package_attempts attempt ON attempt.package_id=w.id
 JOIN agent_missions m ON m.id=attempt.mission_id AND m.project_id=p.id
   AND m.id::text=manager.project_evidence->>'previousMissionId'
 JOIN mission_assignments j ON j.mission_id=m.id AND j.role='development'
 JOIN agent_tasks t ON t.id=j.id
 JOIN benchmark_native_spending_approvals a ON a.id::text=t.external->>'developerApprovalId'
   AND a.task_id=j.id AND a.project_id=p.id AND a.mission_assignment_id=j.id
 JOIN benchmark_budget_accounts account ON account.id=a.account_id
 JOIN project_organization_authority org ON org.project_id=p.id AND org.owner_id=a.owner_id
 JOIN benchmark_lifecycle_proposals offer ON offer.id=a.developer_proposal_id
   AND offer.task_id=j.id AND offer.project_id=p.id AND offer.owner_id=a.owner_id
 JOIN benchmark_lifecycle_decisions decision ON decision.proposal_id=offer.id AND decision.developer_approval_id=a.id
   AND decision.owner_id=a.owner_id AND decision.decision='approved'
 JOIN benchmark_execution_grants grant_current ON grant_current.developer_approval_id=a.id AND grant_current.account_id=account.id
 JOIN benchmark_execution_grants grant_source ON grant_source.id::text=offer.checkpoint->>'grantId'
   AND grant_source.account_id=account.id AND grant_source.developer_approval_id::text=offer.checkpoint->>'approvalId'
 WHERE manager_job.id=p_job AND p.status='blocked' AND p.phase='development' AND p.deadline=a.deadline
 AND p.approved_hash IS NOT NULL AND p.approval_hash=p.approved_hash AND w.scope_hash=p.approved_hash
 AND org.autonomous_execution AND org.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
 AND standalone_authorize_scope(org.owner_id,p.actor_id,p.chat_id)
 AND principal.project_id=p.id AND principal.agent_id=manager_job.agent_id
 AND principal.kind IN ('project_director','manager') AND principal.status='active' AND principal.deadline=(SELECT deadline FROM work_projects WHERE id=principal.project_id)
 AND manager_binding.contract_hash=encode(sha256(convert_to(project_canonical(principal.acceptance),'UTF8')),'hex')
 AND manager.project_kind='management' AND manager.status='blocked' AND manager.deadline=p.deadline
 AND manager.project_evidence=jsonb_build_object('previousMissionId',m.id,'organizationNodeId',principal.id)
 AND manager.calls=0 AND manager.routing_calls=0 AND manager.actual_tokens=0 AND manager.reserved_tokens=0
 AND manager_job.role='work' AND manager_job.job_key='plan' AND manager_job.status='failed'
 AND manager_job.attempts=1 AND manager_job.lease IS NULL AND manager_job.lease_until IS NULL
 AND manager_job.payload=jsonb_build_object('organizationNodeId',principal.id)
 AND manager.detail='NATIVE_PACKAGE_CLEAN_BASELINE_DENIED: WIP inventory contradicts clean baseline diagnostics'
 AND manager_job.result->>'detail'=manager.detail AND manager_job.result#>>'{diagnostic,stage}'='work'
 AND manager_job.result#>>'{diagnostic,errorType}'='Error' AND manager_job.result#>'{diagnostic,acceptedIssue}'='false'::jsonb
 AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=manager_job.id)
 AND NOT EXISTS(SELECT 1 FROM project_organization_decisions WHERE assignment_id=manager_job.id)
 AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE decision_assignment=manager_job.id)
 AND NOT EXISTS(SELECT 1 FROM mission_assignments peer WHERE peer.mission_id=manager.id AND peer.id<>manager_job.id)
 AND w.status IN ('review','rejected') AND w.deadline=p.deadline
 AND m.project_kind='development' AND m.status='blocked' AND m.deadline=p.deadline
 AND j.status='failed' AND j.lease IS NULL AND j.lease_until IS NULL AND t.status='blocked'
 AND t.external->'receipt'=j.result#>'{external,receipt}' AND t.external#>>'{receipt,outcome}'='BLOCKED'
 AND t.external#>>'{receipt,checks,build}'='failure'
 AND t.external#>>'{receipt,run_id}'~'^[1-9][0-9]*$' AND t.external#>>'{receipt,run_id}'<>offer.checkpoint->>'runId'
 AND t.external#>>'{receipt,tested_head_sha}' IS NULL AND t.external#>>'{receipt,reviewed_head_sha}' IS NULL
 AND a.actor_id=p.actor_id AND a.chat_id=p.chat_id AND a.trial_id IS NULL AND a.previous_developer_approval_id IS NOT NULL
 AND a.revoked_at IS NULL AND a.consumed_at IS NOT NULL AND a.deadline=p.deadline
 AND account.arm='developer' AND account.developer_task_id=j.id AND account.developer_project_id=p.id
 AND account.owner_actor_id=p.actor_id AND account.frozen_at IS NULL
 AND grant_current.revoked_at IS NULL AND grant_source.revoked_at IS NULL
 AND offer.proposal->>'version'='lifecycle-owner-proposal-v1' AND offer.proposal->>'kind'='proposal_not_authorization'
 AND offer.checkpoint=a.developer_authority->'checkpoint'
 AND offer.checkpoint->>'kind'='native-unverified-wip' AND offer.checkpoint->>'authorityKind'='ordinary-developer'
 AND offer.checkpoint->>'verification'='unverified' AND offer.checkpoint->>'taskId'=j.id::text
 AND offer.checkpoint->>'projectId'=p.id::text AND offer.checkpoint->>'scopeHash'=p.approved_hash
 AND offer.checkpoint->>'approvedScopeHash'=p.approved_hash AND offer.checkpoint->>'checkpointSha'~'^[a-f0-9]{40}$'
 AND offer.proposal->>'checkpointSha'=offer.checkpoint->>'checkpointSha'
 AND a.developer_authority#>>'{binding,scopeHash}'=p.approved_hash
 AND NOT EXISTS(SELECT 1 FROM benchmark_native_spending_approvals child WHERE child.previous_developer_approval_id=a.id)
 AND NOT EXISTS(SELECT 1 FROM benchmark_budget_calls call WHERE call.account_id=account.id AND call.state<>'settled');
$function$;
REVOKE ALL ON FUNCTION public.project_org_retained_wip_capacity_source(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Recoverable time is a historical, owner-bound receipt, not permission.
CREATE FUNCTION public.project_retained_wip_window_proof(p_source jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $function$
DECLARE p work_projects; a benchmark_native_spending_approvals; m agent_missions; w project_work_packages;
 prior_window jsonb; financial jsonb; financial_event jsonb; nodes jsonb; contracts jsonb;
 minimum_seconds bigint; duration_seconds integer;
BEGIN
 SELECT * INTO p FROM work_projects WHERE id=(p_source->>'projectId')::uuid;
 SELECT * INTO a FROM benchmark_native_spending_approvals WHERE id=(p_source->>'approvalId')::uuid;
 SELECT * INTO m FROM agent_missions WHERE id=(p_source->>'sourceMissionId')::uuid;
 SELECT * INTO w FROM project_work_packages WHERE id=(p_source->>'packageId')::uuid;
 SELECT to_jsonb(x) INTO prior_window FROM project_execution_windows x
 JOIN project_organization_decisions d ON d.id=x.decision_id AND d.project_id=p.id
 WHERE x.id=a.id AND x.project_id=p.id AND x.owner_id=a.owner_id AND x.cutoff=p.deadline;
 SELECT to_jsonb(f) INTO financial FROM project_organization_authority f WHERE f.project_id=p.id;
 SELECT to_jsonb(e) INTO financial_event FROM project_events e WHERE e.project_id=p.id
 AND e.event='organization_financial_authority' AND e.created_at=(financial->>'created_at')::timestamptz;
 SELECT jsonb_agg(to_jsonb(n) ORDER BY n.id) INTO nodes FROM project_organization_nodes n WHERE n.project_id=p.id;
 SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id),sum((c.contract#>>'{estimate,seconds}')::bigint)
 INTO contracts,minimum_seconds FROM project_worker_contracts c WHERE c.package_id=w.id AND c.project_id=p.id;
 duration_seconds:=(a.developer_authority#>>'{limits,durationSeconds}')::integer;
 IF NOT coalesce((p.status='blocked' AND a.owner_id::text=p_source->>'ownerId'
 AND a.project_id=p.id AND a.task_id::text=p_source->>'taskId' AND a.consumed_at IS NOT NULL AND a.revoked_at IS NULL
 AND a.deadline=p.deadline AND m.deadline=p.deadline AND w.deadline=p.deadline
 AND m.project_id=p.id AND w.project_id=p.id AND prior_window IS NOT NULL
 AND financial->>'owner_id'=a.owner_id::text AND financial->>'autonomous_execution'='true'
 AND financial_event->'data'->>'owner'=a.owner_id::text AND financial_event#>>'{data,objectiveHash}'=financial->>'objective_hash'
 AND financial_event#>>'{data,ceilingMicrousd}'=financial->>'ceiling_microusd'
 AND financial_event#>>'{data,perCallMicrousd}'=financial->>'per_call_microusd'
 AND financial_event#>>'{data,autonomousExecution}'='true'
 AND (financial_event#>>'{data,terms,deadline}')::timestamptz=p.deadline
 AND (financial_event#>>'{data,terms,limits,modelTokens}')::bigint=p.token_allowance
 AND (financial_event#>>'{data,terms,limits,codingJobs}')::integer=p.max_cycles
 AND (financial_event#>>'{data,terms,limits,missions}')::integer=p.max_missions
 AND jsonb_array_length(nodes)>0 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(nodes) n
 WHERE n->>'status'<>'active' OR (n->>'deadline')::timestamptz IS DISTINCT FROM p.deadline)
 AND jsonb_array_length(contracts)=3
 AND (SELECT count(DISTINCT c->>'role') FROM jsonb_array_elements(contracts) c WHERE c->>'role' IN ('development','compose','review'))=3
 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(contracts) c WHERE (c->>'deadline')::timestamptz IS DISTINCT FROM p.deadline
 OR NOT coalesce(c#>>'{contract,estimate,seconds}'~'^[1-9][0-9]{0,5}$',false))
 AND minimum_seconds>0 AND duration_seconds=86400 AND duration_seconds>minimum_seconds),false)
 THEN RAISE EXCEPTION 'Retained authenticated execution window or delegated estimates unavailable'; END IF;
 RETURN jsonb_build_object('kind','retained-wip-window-v1','priorWindowId',prior_window->>'id',
 'priorDecisionId',prior_window->>'decision_id','priorReleaseSha',prior_window->>'release_sha',
 'priorCutoff',p.deadline,'priorCutoffMs',floor(extract(epoch from p.deadline)*1000)::bigint,
 'financialEventId',financial_event->>'id','minimumSeconds',minimum_seconds,'durationSeconds',duration_seconds,
 'stateHash',encode(sha256(convert_to(project_canonical(jsonb_build_object('source',p_source,'window',prior_window,
 'financial',financial,'financialEvent',financial_event,'nodes',nodes,'contracts',contracts,'deadline',p.deadline)),'UTF8')),'hex'));
END $function$;
REVOKE ALL ON FUNCTION public.project_retained_wip_window_proof(jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.project_retained_wip_remaining_tokens(p_node uuid,p_cutoff timestamptz)
RETURNS bigint LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $function$
DECLARE n project_organization_nodes; used bigint; remaining bigint:=9223372036854775807; project uuid;
BEGIN
 SELECT * INTO n FROM project_organization_nodes WHERE id=p_node;
 IF n.id IS NULL THEN RETURN 0;END IF;
 project:=n.project_id;
 LOOP
  IF n.id IS NULL OR n.project_id<>project OR n.status<>'active' OR n.deadline IS DISTINCT FROM p_cutoff THEN RETURN 0;END IF;
  WITH RECURSIVE tree(id,agent_id) AS (SELECT n.id,n.agent_id UNION ALL SELECT x.id,x.agent_id FROM project_organization_nodes x JOIN tree t ON x.parent_id=t.id)
  SELECT coalesce((SELECT sum(CASE WHEN c.status='completed' AND c.actual_tokens=0 THEN 0 ELSE greatest(c.reserved_tokens,coalesce(c.actual_tokens,0)) END) FROM mission_calls c JOIN project_organization_assignments b ON b.assignment_id=c.job_id WHERE b.node_id IN(SELECT id FROM tree)),0)
  +coalesce((SELECT sum(greatest(c.reserved_tokens,coalesce(c.actual_tokens,0))) FROM benchmark_budget_calls c JOIN benchmark_budget_accounts a ON a.id=c.account_id JOIN mission_assignments j ON j.id=a.developer_task_id WHERE a.developer_project_id=n.project_id AND c.legacy_mission_call_id IS NULL AND j.agent_id IN(SELECT agent_id FROM tree)),0) INTO used;
  remaining:=least(remaining,n.token_limit-used);
  EXIT WHEN n.parent_id IS NULL;
  SELECT * INTO n FROM project_organization_nodes WHERE id=n.parent_id;
 END LOOP;
 RETURN greatest(0,remaining);
END $function$;
REVOKE ALL ON FUNCTION public.project_retained_wip_remaining_tokens(uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

-- Reuse the deployed canonical capacity arithmetic and all its independent
-- financial, SMART, scope and accounting predicates. Clone the read-only
-- entry rather than widening the existing leased-manager mutation path.
DO $patch$
DECLARE body text;start_anchor text;end_anchor text;first_pos integer;last_pos integer;
BEGIN
 body:=pg_get_functiondef('public.project_org_package_native_capacity(uuid,uuid,uuid)'::regprocedure);
 body:=replace(body,'FUNCTION public.project_org_package_native_capacity(','FUNCTION public.project_org_retained_wip_capacity_position(');
 start_anchor:=' IF p_lease IS NULL THEN';
 end_anchor:=' ELSE n:=project_org_principal(p_job,p_lease);END IF;';
 first_pos:=position(start_anchor IN body);last_pos:=position(end_anchor IN body);
 IF first_pos=0 OR last_pos<=first_pos OR position('inspecting boolean:=false; source_job mission_assignments;' IN body)=0
  OR position('FUNCTION public.project_org_retained_wip_capacity_position(' IN body)=0
 THEN RAISE EXCEPTION 'Unexpected retained capacity position predecessor';END IF;
 body:=substring(body FROM 1 FOR first_pos-1)||$new$
 IF p_lease IS NOT NULL OR project_org_retained_wip_capacity_source(p_job,p_package) IS NULL THEN RETURN NULL;END IF;
 SELECT * INTO source_job FROM mission_assignments WHERE id=p_job;
 SELECT principal.* INTO n FROM project_organization_nodes principal JOIN project_organization_assignments binding ON binding.node_id=principal.id
  WHERE binding.assignment_id=source_job.id AND principal.agent_id=source_job.agent_id
   AND principal.kind IN ('project_director','manager') AND principal.status='active' AND principal.deadline=(SELECT deadline FROM work_projects WHERE id=principal.project_id)
   AND binding.contract_hash=encode(sha256(convert_to(project_canonical(principal.acceptance),'UTF8')),'hex');
 IF source_job.id IS NULL OR n.id IS NULL THEN RETURN NULL;END IF;
 inspecting:=true;
$new$||substring(body FROM last_pos+length(end_anchor));
 -- Only the isolated read-only copy may inspect the exact prior window.
 body:=replace(body,'p.deadline>now()','p.deadline=a.deadline');
 body:=replace(body,'w.deadline>now()','w.deadline=p.deadline');
 body:=replace(body,'c.deadline>now()','c.deadline=p.deadline');
 body:=replace(body,'m.deadline>now()','m.deadline=p.deadline');
 body:=replace(body,'a.deadline>now()','a.deadline=p.deadline');
 body:=replace(body,'project_org_remaining_tokens(n.id)','project_retained_wip_remaining_tokens(n.id,p.deadline)');
 body:=replace(body,'project_org_remaining_tokens(worker.id)','project_retained_wip_remaining_tokens(worker.id,p.deadline)');
 EXECUTE body;
END $patch$;
REVOKE ALL ON FUNCTION public.project_org_retained_wip_capacity_position(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
-- The canonical ordinary task binding remains unchanged. This isolated
-- reader has the same repository, owner, scope, task and contract checks,
-- with the single failed-manager exception verified by the separate source
-- proof. It cannot be used to admit an execution or a generic decision.
DO $patch$
DECLARE body text;start_anchor text;end_anchor text;first_pos integer;last_pos integer;
BEGIN
 body:=pg_get_functiondef('public.developer_task_binding(uuid,uuid)'::regprocedure);
 IF position('FUNCTION public.developer_task_binding(p_owner uuid, p_task uuid)' IN body)=0 THEN
  RAISE EXCEPTION 'Unexpected ordinary binding signature';END IF;
 body:=replace(body,'FUNCTION public.developer_task_binding(p_owner uuid, p_task uuid)',
  'FUNCTION public.developer_retained_wip_binding(p_owner uuid,p_task uuid,p_job uuid,p_package uuid)');
 start_anchor:='  or (p.active_mission_id is distinct from m.id AND NOT (';
 end_anchor:='  or p.phase<>''development''';
 first_pos:=position(start_anchor IN body);last_pos:=position(end_anchor IN body);
 IF first_pos=0 OR last_pos<=first_pos THEN RAISE EXCEPTION 'Unexpected ordinary binding pointer predecessor';END IF;
 body:=substring(body FROM 1 FOR first_pos-1)||$new$  or NOT coalesce((retained->>'taskId'=p_task::text AND retained->>'ownerId'=p_owner::text
   AND retained->>'projectId'=p.id::text AND retained->>'sourceMissionId'=m.id::text
   AND retained->>'missionId'=p.active_mission_id::text),false)
$new$||substring(body FROM last_pos);
 IF position('r project_runs;' IN body)=0 OR position(' select * into t from agent_tasks' IN body)=0 THEN
  RAISE EXCEPTION 'Unexpected ordinary binding source predecessor';END IF;
 body:=replace(body,'r project_runs;','r project_runs;retained jsonb;');
 body:=replace(body,' select * into t from agent_tasks',$new$ retained:=project_org_retained_wip_capacity_source(p_job,p_package);
 select * into t from agent_tasks$new$);
 start_anchor:='  ''capacityManager'',CASE WHEN p.active_mission_id<>m.id THEN';
 end_anchor:='   ELSE NULL END);';
 first_pos:=position(start_anchor IN body);last_pos:=position(end_anchor IN body);
 IF first_pos=0 OR last_pos<=first_pos THEN RAISE EXCEPTION 'Unexpected ordinary capacity manager projection';END IF;
 body:=substring(body FROM 1 FOR first_pos-1)||$new$  'capacityManager',retained);
$new$||substring(body FROM last_pos+length(end_anchor));
 EXECUTE body;

 body:=pg_get_functiondef('public.developer_lifecycle_snapshot(uuid)'::regprocedure);
 IF position('FUNCTION public.developer_lifecycle_snapshot(p_task uuid)' IN body)=0
  OR position(' s:=developer_task_binding(a.owner_id,p_task);' IN body)=0 THEN
  RAISE EXCEPTION 'Unexpected ordinary snapshot predecessor';END IF;
 body:=replace(body,'FUNCTION public.developer_lifecycle_snapshot(p_task uuid)',
  'FUNCTION public.developer_retained_wip_snapshot(p_task uuid,p_owner uuid,p_job uuid,p_package uuid)');
 body:=replace(body,' s:=developer_task_binding(a.owner_id,p_task);',$new$
 if a.owner_id is distinct from p_owner then raise exception 'Retained capacity owner binding denied';end if;
 s:=developer_retained_wip_binding(p_owner,p_task,p_job,p_package);$new$);
 EXECUTE body;
END $patch$;
REVOKE ALL ON FUNCTION public.developer_retained_wip_binding(uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.developer_retained_wip_snapshot(uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- An explicit owner/task/package/failed-manager read is the only new entry.
-- It contains no operation that can approve, change limits, or restore a pointer.
CREATE FUNCTION public.project_retained_wip_capacity_inspect(p_owner uuid,p_task uuid,p_job uuid,p_package uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE source jsonb;position jsonb;snapshot jsonb;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 source:=project_org_retained_wip_capacity_source(p_job,p_package);
 IF source IS NULL OR source->>'ownerId' IS DISTINCT FROM p_owner::text
  OR source->>'taskId' IS DISTINCT FROM p_task::text THEN
  RAISE EXCEPTION 'Retained capacity owner/task/package binding denied';END IF;
 position:=project_org_retained_wip_capacity_position(p_job,NULL,p_package);
 IF position IS NULL OR position->>'taskId' IS DISTINCT FROM p_task::text
  OR position->>'approvalId' IS DISTINCT FROM source->>'approvalId'
  OR position->>'packageId' IS DISTINCT FROM p_package::text THEN
  RAISE EXCEPTION 'Retained capacity accounting or delegated bounds unavailable';END IF;
 snapshot:=developer_retained_wip_snapshot(p_task,p_owner,p_job,p_package);
 IF snapshot->>'approvalId' IS DISTINCT FROM source->>'approvalId'
  OR snapshot->>'missionId' IS DISTINCT FROM source->>'sourceMissionId'
  OR snapshot->>'accountId' IS DISTINCT FROM position->>'accountId'
  OR snapshot#>>'{position,outstandingMicrousd}' IS DISTINCT FROM '0'
  OR (snapshot#>>'{position,developmentConsumedCalls}')::bigint IS DISTINCT FROM (position#>>'{usage,calls}')::bigint
  OR (snapshot#>>'{position,accountEncumberedTokens}')::bigint IS DISTINCT FROM (position#>>'{usage,nativeTokens}')::bigint
 THEN RAISE EXCEPTION 'Retained capacity snapshot and delegated position differ';END IF;
 IF snapshot->'position' ? 'expiresAt' THEN
  position:=position||jsonb_build_object('window',project_retained_wip_window_proof(source));
 END IF;
 RETURN jsonb_build_object('source',source,'capacity',position,'lifecycle',snapshot);
END $function$;
REVOKE ALL ON FUNCTION public.project_retained_wip_capacity_inspect(uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.project_retained_wip_capacity_inspect(uuid,uuid,uuid,uuid) TO service_role;
COMMIT;
