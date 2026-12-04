-- Project the accepted SMART roles into the existing native authority, and let
-- the immediate leased manager amend a paid capacity failure within its parent.
-- No project authority, charged reservation, task, coding attempt or receipt is reset.
BEGIN;

-- A manager may inspect the exact blocked execution it is already managing.
-- Running execution still requires the original active mission pointer.
DO $patch$
DECLARE body text;anchor text;
BEGIN
 body:=pg_get_functiondef('public.developer_task_binding(uuid,uuid)'::regprocedure);
 anchor:='or p.active_mission_id is distinct from m.id or p.phase<>''development''';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected ordinary task binding predecessor';END IF;
 body:=replace(body,anchor,$new$or (p.active_mission_id is distinct from m.id AND NOT (
   m.status='blocked' AND j.status='failed' AND t.status='blocked' AND p.status='running'
   AND EXISTS(SELECT 1 FROM agent_missions manager JOIN mission_assignments manager_job ON manager_job.mission_id=manager.id
    JOIN project_organization_assignments binding ON binding.assignment_id=manager_job.id
    JOIN project_work_packages package ON package.manager_id=binding.node_id AND package.project_id=p.id
    JOIN project_work_package_attempts attempt ON attempt.package_id=package.id AND attempt.mission_id=m.id
    WHERE manager.id=p.active_mission_id AND manager.project_id=p.id AND manager.project_kind='management'
     AND manager.status='running' AND manager.deadline>now() AND manager.project_evidence->>'previousMissionId'=m.id::text
     AND manager_job.status='running' AND manager_job.lease IS NOT NULL AND manager_job.lease_until>now()
     AND manager_job.agent_id=(SELECT agent_id FROM project_organization_nodes WHERE id=package.manager_id))))
  or p.phase<>'development'$new$);
 anchor:='''project'',to_jsonb(p),''binding'',r.binding,''ownerId'',p_owner)';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected ordinary task snapshot projection';END IF;
 EXECUTE replace(body,anchor,$new$'project',to_jsonb(p),'binding',r.binding,'ownerId',p_owner,
  'capacityManager',CASE WHEN p.active_mission_id<>m.id THEN
   (SELECT jsonb_build_object('assignmentId',manager_job.id,'missionId',manager.id,'sourceMissionId',m.id,'principalId',binding.node_id)
    FROM agent_missions manager JOIN mission_assignments manager_job ON manager_job.mission_id=manager.id
    JOIN project_organization_assignments binding ON binding.assignment_id=manager_job.id
    WHERE manager.id=p.active_mission_id AND manager_job.status='running' AND manager_job.lease IS NOT NULL AND manager_job.lease_until>now())
   ELSE NULL END)$new$);
 body:=pg_get_functiondef('public.developer_lifecycle_decide(uuid,uuid,text,text,text)'::regprocedure);
 anchor:=' perform developer_task_binding(p_owner,p_task);';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected ordinary owner amendment binding';END IF;
 EXECUTE replace(body,anchor,$new$
 IF NOT EXISTS(SELECT 1 FROM mission_assignments j JOIN agent_missions m ON m.id=j.mission_id
  JOIN work_projects p ON p.id=m.project_id AND p.active_mission_id=m.id WHERE j.id=p_task)
 THEN RAISE EXCEPTION 'Owner amendment requires the active original execution mission';END IF;
$new$||anchor);
END $patch$;

CREATE FUNCTION public.project_org_package_native_capacity(p_job uuid,p_lease uuid,p_package uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE n project_organization_nodes;p work_projects;w project_work_packages;worker project_organization_nodes;
 j mission_assignments;m agent_missions;t agent_tasks;c project_worker_contracts;a benchmark_native_spending_approvals;
 authority project_organization_authority;account benchmark_budget_accounts;r project_runs;calls jsonb;grants jsonb;
 limits jsonb;usage jsonb;charged bigint;actual bigint;call_count bigint;completion bigint;assessment bigint;
 max_package bigint;max_development bigint;project_charged bigint;remaining_money numeric;rate numeric;source_hash text;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 n:=project_org_principal(p_job,p_lease);
 SELECT * INTO p FROM work_projects WHERE id=n.project_id;
 SELECT * INTO w FROM project_work_packages WHERE id=p_package AND project_id=p.id AND manager_id=n.id;
 SELECT job.* INTO j FROM project_work_package_attempts attempt JOIN mission_assignments job ON job.mission_id=attempt.mission_id
  WHERE attempt.package_id=w.id AND job.role='development' ORDER BY attempt.attempt DESC LIMIT 1;
 SELECT * INTO m FROM agent_missions WHERE id=j.mission_id;
 SELECT * INTO t FROM agent_tasks WHERE id=j.id;
 SELECT * INTO r FROM project_runs WHERE mission_id=m.id AND project_id=p.id;
 SELECT contract.* INTO c FROM project_worker_admissions admission JOIN project_worker_contracts contract ON contract.id=admission.contract_id
  WHERE admission.assignment_id=j.id AND contract.package_id=w.id AND contract.role='development';
 SELECT * INTO worker FROM project_organization_nodes WHERE id=w.worker_id;
 SELECT approval.* INTO a FROM benchmark_native_spending_approvals approval WHERE approval.task_id=j.id AND approval.developer_authority IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM benchmark_native_spending_approvals child WHERE child.previous_developer_approval_id=approval.id);
 SELECT * INTO account FROM benchmark_budget_accounts WHERE id=a.account_id;
 SELECT * INTO authority FROM project_organization_authority WHERE project_id=p.id;
 limits:=a.developer_authority->'limits';
 IF NOT coalesce((n.kind IN ('manager','project_director') AND NOT project_provider_mode(p.id) AND p.status='running'
  AND p.phase='development' AND p.deadline>now() AND p.approved_hash=p.approval_hash AND p.approved_hash=w.scope_hash
  AND authority.autonomous_execution AND authority.owner_id=a.owner_id
  AND authority.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
  AND standalone_authorize_scope(authority.owner_id,p.actor_id,p.chat_id)
  AND EXISTS(SELECT 1 FROM project_events e WHERE e.project_id=p.id AND e.event='organization_financial_authority'
   AND e.created_at=authority.created_at AND e.data->>'owner'=authority.owner_id::text
   AND e.data->>'objectiveHash'=authority.objective_hash AND (e.data->>'ceilingMicrousd')::numeric=authority.ceiling_microusd
   AND (e.data->>'perCallMicrousd')::numeric=authority.per_call_microusd AND e.data->>'autonomousExecution'='true'
   AND (e.data#>>'{terms,deadline}')::timestamptz=p.deadline
   AND (e.data#>>'{terms,limits,modelTokens}')::bigint=p.token_allowance
   AND (e.data#>>'{terms,limits,codingJobs}')::integer=p.max_cycles AND (e.data#>>'{terms,limits,missions}')::integer=p.max_missions)
  AND w.status IN ('review','rejected') AND w.deadline>now() AND w.deadline<=least(p.deadline,n.deadline)
  AND w.contract_hash=encode(sha256(convert_to(project_canonical(w.contract),'UTF8')),'hex')
  AND w.token_limit=(w.contract->>'tokens')::bigint AND w.ceiling_microusd=(w.contract->>'ceilingMicrousd')::numeric
  AND worker.project_id=p.id AND worker.parent_id=n.id AND worker.kind='worker' AND worker.status='active'
  AND worker.deadline>=w.deadline AND 'development'=ANY(worker.tools)
  AND c.project_id=p.id AND c.manager_id=n.id AND c.worker_id=worker.id AND c.scope_hash=p.approved_hash
  AND c.token_limit=(c.contract->>'tokens')::bigint AND c.deadline>now() AND c.deadline<=w.deadline
  AND c.parent_hash=encode(sha256(convert_to(n.objective,'UTF8')),'hex')
  AND EXISTS(SELECT 1 FROM managed_agents agent WHERE agent.id=j.agent_id AND agent.id=worker.agent_id
   AND NOT agent.archived AND agent.version=c.agent_version AND agent.config->>'development'='true'
   AND t.snapshot=agent.config AND t.definition_version=agent.version
   AND EXISTS(SELECT 1 FROM jsonb_array_elements(m.team) member WHERE member->>'id'=agent.id::text
    AND member->'config'=agent.config AND (member->>'version')::integer=agent.version))
  AND EXISTS(SELECT 1 FROM project_worker_admissions admission WHERE admission.assignment_id=j.id AND admission.contract_id=c.id
   AND admission.fingerprint=encode(sha256(convert_to(jsonb_build_object('mission',j.mission_id,'worker',j.agent_id,'role',j.role,
    'instruction',j.instruction,'payload',j.payload-'development_input'-'reviewModelCheckpoint','dependencies',j.dependencies)::text,'UTF8')),'hex'))
  AND EXISTS(SELECT 1 FROM project_organization_assignments binding WHERE binding.assignment_id=j.id AND binding.node_id=worker.id
   AND binding.contract_hash=encode(sha256(convert_to(project_canonical(worker.acceptance),'UTF8')),'hex'))
  AND EXISTS(SELECT 1 FROM project_organization_scope_grants g WHERE g.node_id=worker.id AND g.parent_id=n.id
   AND g.scope_hash=p.approved_hash AND NOT EXISTS(SELECT 1 FROM unnest(w.paths) path
    WHERE NOT EXISTS(SELECT 1 FROM unnest(g.paths) prefix WHERE path=prefix OR right(prefix,1)='/' AND starts_with(path,prefix))))
  AND m.project_id=p.id AND m.project_kind='development' AND m.status='blocked' AND m.deadline>now()
  AND j.status='failed' AND j.role='development' AND j.lease IS NULL AND j.lease_until IS NULL AND j.attempts>0
  AND j.instruction=c.contract->>'instruction' AND t.status='blocked' AND t.id=j.id
  AND t.kind='development' AND t.agent_id=j.agent_id AND t.repository_id=p.repository_id AND t.repository_full_name=p.repository_full_name
  AND t.initial_input=j.payload->>'development_input' AND t.input=t.initial_input AND length(t.input)>0
  AND c.contract->'paths'=r.binding->'allowedPaths' AND r.binding->>'projectId'=p.id::text
  AND r.binding->>'baselineSha'=p.baseline_sha AND r.binding->>'scopeHash'=p.approved_hash
  AND r.binding->>'contractHash'=encode(sha256(convert_to(project_canonical(r.binding->'contract'),'UTF8')),'hex')
  AND r.binding->'contract'=w.contract#>'{milestone,contract}'
  AND t.external->'receipt'=j.result#>'{external,receipt}' AND t.external#>>'{receipt,outcome}'='BLOCKED'
  AND t.external#>>'{receipt,run_id}'~'^[1-9][0-9]*$' AND t.external#>>'{receipt,repository}'=p.repository_full_name
  AND t.external#>>'{receipt,tested_head_sha}' IS NULL AND t.external#>>'{receipt,reviewed_head_sha}' IS NULL
  AND t.external->>'prUrl' IS NULL AND t.external#>>'{receipt,pr_url}' IS NULL
  AND a.task_id=j.id AND a.project_id=p.id AND a.actor_id=p.actor_id AND a.chat_id=p.chat_id
  AND a.id::text=t.external->>'developerApprovalId' AND a.consumed_at IS NOT NULL AND a.revoked_at IS NULL
  AND a.deadline>now() AND a.deadline<=least(p.deadline,w.deadline,c.deadline)
  AND a.developer_authority->'binding'=r.binding AND a.developer_authority->>'scopeHash'=p.approved_hash
  AND a.developer_authority->'completionContract'=p.completion_contract AND developer_validate_limits(limits)
  AND account.arm='developer' AND account.developer_task_id=j.id AND account.developer_project_id=p.id AND account.frozen_at IS NULL
  AND EXISTS(SELECT 1 FROM benchmark_execution_grants g WHERE g.developer_approval_id=a.id AND g.account_id=account.id
   AND g.mission_assignment_id=j.id AND g.revoked_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM benchmark_budget_calls b WHERE b.account_id=account.id AND b.state<>'settled')
  AND NOT EXISTS(SELECT 1 FROM mission_calls call JOIN mission_assignments job ON job.id=call.job_id
   JOIN agent_missions mission ON mission.id=job.mission_id WHERE mission.project_id=p.id
    AND job.id<>p_job AND (call.status<>'completed' OR call.actual_tokens IS NULL OR call.organization_exposure_microusd IS NULL))
  AND NOT project_provider_request_pending(p.id)
  AND EXISTS(SELECT 1 FROM agent_missions manager WHERE manager.id=p.active_mission_id AND manager.project_kind='management'
   AND manager.status='running' AND manager.project_evidence->>'previousMissionId'=m.id::text)
 ),false) THEN RETURN NULL;END IF;
 -- Canonical native receipts must project one-for-one into the unchanged ledger.
 SELECT jsonb_agg(to_jsonb(call) ORDER BY call.id),sum(call.actual_tokens),count(*) INTO calls,actual,call_count
  FROM benchmark_budget_calls call WHERE call.account_id=account.id;
 IF call_count<1 OR actual<>account.spent_tokens OR call_count<>m.calls+m.routing_calls
  OR m.actual_tokens<>actual OR m.reserved_tokens<>actual
  OR EXISTS(SELECT 1 FROM benchmark_budget_calls call LEFT JOIN mission_calls projected ON projected.id=call.legacy_mission_call_id
   LEFT JOIN benchmark_dollar_exposures money ON money.call_id=call.id AND money.account_id=call.account_id
   WHERE call.account_id=account.id AND NOT coalesce((call.state='settled' AND call.provider_namespace='openai-responses'
    AND call.provider_request_id LIKE 'resp_%' AND call.provider_receipt_at IS NOT NULL
    AND (call.provider_usage->>'total_tokens')::bigint=call.actual_tokens AND call.actual_tokens>0
    AND call.actual_tokens<=call.reserved_tokens AND projected.job_id=j.id AND projected.status='completed'
    AND projected.actual_tokens=call.actual_tokens AND projected.reserved_tokens=call.reserved_tokens
    AND EXISTS(SELECT 1 FROM benchmark_execution_grants source_grant WHERE source_grant.id=projected.lease
     AND source_grant.account_id=account.id AND source_grant.mission_assignment_id=j.id)
    AND money.call_id IS NOT NULL AND projected.organization_exposure_microusd IS NOT NULL),false))
 THEN RETURN NULL;END IF;
 SELECT coalesce(sum(greatest(call.reserved_tokens,coalesce(call.actual_tokens,0))),0) INTO charged
  FROM mission_calls call JOIN project_worker_admissions admission ON admission.assignment_id=call.job_id WHERE admission.contract_id=c.id;
 usage:=project_package_usage(w.id);
 completion:=greatest(60000,(limits->>'completionTokens')::bigint,
  (SELECT coalesce(sum(token_limit),0) FROM project_worker_contracts WHERE package_id=w.id AND role IN ('compose','review')));
 assessment:=greatest(60000,(limits->>'assessmentTokens')::bigint);
 SELECT coalesce(sum(greatest(call.reserved_tokens,coalesce(call.actual_tokens,0))),0) INTO project_charged
  FROM mission_calls call JOIN mission_assignments job ON job.id=call.job_id JOIN agent_missions mission ON mission.id=job.mission_id WHERE mission.project_id=p.id;
 SELECT greatest(pricing_input_per_1m,pricing_output_per_1m) INTO rate FROM model_registry
  WHERE provider_name='openai' AND model_id=a.model AND pricing_status='verified' AND pricing_verified_at BETWEEN now()-interval '24 hours' AND now();
 IF rate IS NULL OR rate<=0 OR rate>28 THEN RETURN NULL;END IF;
 SELECT authority.ceiling_microusd-coalesce(sum(call.organization_exposure_microusd),0)+(usage->>'cost')::numeric INTO remaining_money
  FROM mission_calls call JOIN mission_assignments job ON job.id=call.job_id JOIN agent_missions mission ON mission.id=job.mission_id WHERE mission.project_id=p.id;
 max_package:=least(n.token_limit-(SELECT coalesce(sum(token_limit),0) FROM project_work_packages WHERE manager_id=n.id AND id<>w.id),
  project_org_remaining_tokens(n.id)+(usage->>'tokens')::bigint-assessment,
  p.token_allowance-project_charged+(usage->>'tokens')::bigint-assessment,
  floor(least(w.ceiling_microusd,remaining_money)/rate)::bigint-assessment);
 max_development:=least(max_package-completion,
  worker.token_limit-(SELECT coalesce(sum(token_limit),0) FROM project_worker_contracts WHERE worker_id=worker.id AND id<>c.id),
  project_org_remaining_tokens(worker.id)+charged-project_worker_unspent_commitments(worker.id,c.id,0));
 SELECT coalesce(jsonb_agg(to_jsonb(g)-'token_digest' ORDER BY g.id),'[]') INTO grants FROM benchmark_execution_grants g WHERE g.account_id=account.id;
 source_hash:=encode(sha256(convert_to(project_canonical(jsonb_build_object('package',w,'contract',c,'task',t,'assignment',j,
  'mission',m,'run',r,'approval',a,'account',account,'calls',calls,'grants',grants,'owner',authority,
  'scope',p.approved_hash,'projectLimits',jsonb_build_array(p.token_allowance,p.max_cycles,p.max_missions,p.deadline),
  'worker',worker,'principal',to_jsonb(n)-'decision_needed','roles',(SELECT jsonb_agg(to_jsonb(role) ORDER BY role.id)
   FROM project_worker_contracts role WHERE role.package_id=w.id))),'UTF8')),'hex');
 RETURN jsonb_build_object('version','ordinary-package-native-capacity-v1','packageId',w.id,'taskId',j.id,'approvalId',a.id,'accountId',account.id,
  'developmentContractHash',encode(sha256(convert_to(project_canonical(c.contract),'UTF8')),'hex'),'packageContractHash',w.contract_hash,
  'scopeHash',p.approved_hash,'failedRunId',t.external#>>'{receipt,run_id}','sourceStateHash',source_hash,
  'current',jsonb_build_object('developmentTokens',c.token_limit,'packageTokens',w.token_limit,
   'nativeCalls',(limits->>'developmentCalls')::bigint-(limits->>'completionCalls')::bigint),
  'usage',jsonb_build_object('nativeTokens',actual,'smartTokens',charged,'calls',call_count,'packageTokens',usage->'tokens'),
  'remaining',jsonb_build_object('workerTokens',project_org_remaining_tokens(worker.id),'parentTokens',project_org_remaining_tokens(n.id),
   'projectTokens',greatest(0,p.token_allowance-project_charged),'packageTokens',greatest(0,w.token_limit-(usage->>'tokens')::bigint),
   'developmentTokens',greatest(0,c.token_limit-charged),
   'nativeTokens',greatest(0,(limits->>'developmentTokens')::bigint-(limits->>'completionTokens')::bigint-actual)),
  'commitments',jsonb_build_object('workerUnspentTokens',project_worker_unspent_commitments(worker.id,NULL,0),
   'otherWorkerUnspentTokens',project_worker_unspent_commitments(worker.id,c.id,0)),
  'reserves',jsonb_build_object('completionTokens',completion,'assessmentTokens',assessment,
   'completionCalls',greatest(4,(limits->>'completionCalls')::integer),'assessmentCalls',greatest(4,(limits->>'assessmentCalls')::integer)),
  'bounds',jsonb_build_object('maxDevelopmentTokens',max_development,'maxPackageTokens',max_package),
  'pricing',jsonb_build_object('rateMicrousdPerToken',rate,'maxCeilingMicrousd',least(w.ceiling_microusd,remaining_money),
   'perCallMicrousd',least((limits->>'perCallMicrousd')::numeric,authority.per_call_microusd)),'limits',limits);
END $function$;
REVOKE ALL ON FUNCTION public.project_org_package_native_capacity(uuid,uuid,uuid) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.project_org_package_native_capacity(uuid,uuid,uuid) TO service_role;

CREATE FUNCTION public.project_org_repair_native_package(p_job uuid,p_lease uuid,command jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE proof jsonb;resources jsonb;checkpoint jsonb;admission jsonb;limits jsonb;proposed jsonb;snapshot jsonb;
 n project_organization_nodes;p work_projects;w project_work_packages;c project_worker_contracts;j mission_assignments;
 m agent_missions;t agent_tasks;a benchmark_native_spending_approvals;fresh benchmark_native_spending_approvals;
 offer benchmark_lifecycle_proposals;new_contract jsonb;new_package jsonb;development bigint;package_tokens bigint;native_calls bigint;
 completion bigint;assessment bigint;reservation bigint;ceiling numeric;marker jsonb;key text;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 proof:=project_org_package_native_capacity(p_job,p_lease,(command->>'packageId')::uuid);
 resources:=command->'resources';
 IF proof IS NULL OR command-'action'-'packageId'-'resources'<>'{}'::jsonb OR command->>'action'<>'repair_package'
  OR jsonb_typeof(resources) IS DISTINCT FROM 'object'
  OR resources-'previousContractHash'-'previousPackageHash'-'developmentTokens'-'developmentCalls'-'packageTokens'-'reason'-'proposalId'<>'{}'::jsonb
  OR resources->>'previousContractHash' IS DISTINCT FROM proof->>'developmentContractHash'
  OR resources->>'previousPackageHash' IS DISTINCT FROM proof->>'packageContractHash'
  OR length(trim(coalesce(resources->>'reason',''))) NOT BETWEEN 1 AND 2000
 THEN RAISE EXCEPTION 'Exact failed native package and explicit manager resources required';END IF;
 FOREACH key IN ARRAY ARRAY['developmentTokens','developmentCalls','packageTokens'] LOOP
  IF jsonb_typeof(resources->key) IS DISTINCT FROM 'number' OR coalesce(resources->>key,'')!~'^[1-9][0-9]{0,8}$'
  THEN RAISE EXCEPTION 'Integer cumulative manager resource limits required';END IF;
 END LOOP;
 development:=(resources->>'developmentTokens')::bigint;package_tokens:=(resources->>'packageTokens')::bigint;
 native_calls:=(resources->>'developmentCalls')::bigint;completion:=(proof#>>'{reserves,completionTokens}')::bigint;
 assessment:=(proof#>>'{reserves,assessmentTokens}')::bigint;
 IF development<=(proof#>>'{current,developmentTokens}')::bigint OR development>(proof#>>'{bounds,maxDevelopmentTokens}')::bigint
  OR package_tokens<(proof#>>'{current,packageTokens}')::bigint OR package_tokens>(proof#>>'{bounds,maxPackageTokens}')::bigint
  OR development+completion>package_tokens OR native_calls<(proof#>>'{current,nativeCalls}')::bigint
  OR native_calls<=(proof#>>'{usage,calls}')::bigint OR native_calls>10000-(proof#>>'{reserves,completionCalls}')::bigint
 THEN RAISE EXCEPTION 'Package amendment exceeds existing parent commitments or protected reserves';END IF;
 n:=project_org_principal(p_job,p_lease);
 SELECT * INTO p FROM work_projects WHERE id=n.project_id;
 SELECT * INTO w FROM project_work_packages WHERE id=(proof->>'packageId')::uuid FOR UPDATE;
 SELECT * INTO j FROM mission_assignments WHERE id=(proof->>'taskId')::uuid FOR UPDATE;
 SELECT * INTO m FROM agent_missions WHERE id=j.mission_id FOR UPDATE;
 SELECT * INTO t FROM agent_tasks WHERE id=j.id FOR UPDATE;
 SELECT * INTO c FROM project_worker_contracts WHERE package_id=w.id AND role='development' FOR UPDATE;
 SELECT * INTO a FROM benchmark_native_spending_approvals WHERE id=(proof->>'approvalId')::uuid FOR UPDATE;
 SELECT * INTO offer FROM benchmark_lifecycle_proposals WHERE id=resources->>'proposalId' FOR UPDATE;
 checkpoint:=offer.checkpoint;admission:=checkpoint->'admission';
 snapshot:=developer_lifecycle_snapshot(j.id);
 IF NOT coalesce((offer.owner_id=a.owner_id AND offer.task_id=j.id AND offer.project_id=p.id AND offer.expires_at>now()
  AND offer.proposal->>'version'='lifecycle-owner-proposal-v1' AND offer.proposal->>'kind'='proposal_not_authorization'
  AND offer.proposal->'binding'=snapshot->'binding' AND offer.proposal->'current'=snapshot->'position'
  AND offer.proposal->'scope'=snapshot->'scope' AND offer.proposal->'acceptance'=snapshot->'acceptance'
  AND NOT EXISTS(SELECT 1 FROM benchmark_lifecycle_decisions WHERE proposal_id=offer.id)
  AND checkpoint->>'kind'='authenticated-clean-baseline' AND NOT checkpoint ? 'checkpointSha'
  AND checkpoint->>'capacitySourceStateHash'=proof->>'sourceStateHash'
  AND checkpoint->>'taskId'=j.id::text AND checkpoint->>'projectId'=p.id::text
  AND checkpoint->>'accountId'=a.account_id::text AND checkpoint->>'approvalId'=a.id::text
  AND checkpoint->>'runId'=proof->>'failedRunId' AND checkpoint->>'scopeHash'=p.approved_hash
  AND checkpoint->>'baselineSha'=p.baseline_sha AND checkpoint->>'releaseSha'=t.external->>'developerReleaseSha'
  AND checkpoint->>'sourceTreeSha'~'^[a-f0-9]{40}$'
  AND checkpoint->>'receiptHash'=encode(sha256(convert_to(project_canonical(t.external->'receipt'),'UTF8')),'hex')
  AND checkpoint->>'accountingDigest'~'^[a-f0-9]{64}$' AND checkpoint->>'diagnosticsDigest'~'^[a-f0-9]{64}$'
  AND EXISTS(SELECT 1 FROM benchmark_execution_grants g WHERE g.id::text=checkpoint->>'grantId'
   AND g.developer_approval_id=a.id AND g.mission_assignment_id=j.id AND g.account_id=a.account_id AND g.revoked_at IS NULL)
  AND admission->>'code'='GATEWAY_ADMISSION_DENIED' AND admission->>'runId'=proof->>'failedRunId'
  AND admission->>'jobId'~'^[1-9][0-9]*$' AND admission->>'requestHash'~'^[a-f0-9]{64}$'
  AND admission->>'logDigest'~'^[a-f0-9]{64}$' AND admission->>'reservationTokens'~'^[1-9][0-9]{0,5}$'
  AND admission->>'inputTokens'~'^[0-9]{1,6}$' AND admission->>'opaqueTokens'~'^[0-9]{1,6}$'
  AND admission->>'outputTokens'~'^[1-9][0-9]{0,5}$' AND admission->>'protocolTokens'='1024'
 ),false) THEN RAISE EXCEPTION 'Authenticated native capacity checkpoint or current source changed';END IF;
 reservation:=(admission->>'reservationTokens')::bigint;
 IF reservation>120000 OR reservation<>(admission->>'inputTokens')::bigint+(admission->>'opaqueTokens')::bigint
   +(admission->>'outputTokens')::bigint+(admission->>'protocolTokens')::bigint
  OR NOT (reservation+(proof#>>'{usage,nativeTokens}')::bigint>(proof#>>'{limits,developmentTokens}')::bigint-(proof#>>'{limits,completionTokens}')::bigint
   OR reservation+(proof#>>'{usage,smartTokens}')::bigint>(proof#>>'{current,developmentTokens}')::bigint)
  OR reservation+(proof#>>'{usage,nativeTokens}')::bigint>development
  OR reservation+(proof#>>'{usage,smartTokens}')::bigint>development
 THEN RAISE EXCEPTION 'Recorded denied request must fit the explicit amended authority';END IF;
 ceiling:=greatest((proof#>>'{limits,ceilingMicrousd}')::numeric,ceil((development+completion+assessment)*(proof#>>'{pricing,rateMicrousdPerToken}')::numeric));
 IF ceiling>(proof#>>'{pricing,maxCeilingMicrousd}')::numeric THEN RAISE EXCEPTION 'Native amendment exceeds unchanged monetary authority';END IF;
 limits:=a.developer_authority->'limits'||jsonb_build_object('cumulativeTokens',development+completion+assessment,
  'developmentTokens',development+completion,'developmentCalls',native_calls+(proof#>>'{reserves,completionCalls}')::integer,
  'completionTokens',completion,'completionCalls',(proof#>>'{reserves,completionCalls}')::integer,
  'assessmentTokens',assessment,'assessmentCalls',(proof#>>'{reserves,assessmentCalls}')::integer,'ceilingMicrousd',ceiling);
 proposed:=offer.proposal->'proposed';
 FOREACH key IN ARRAY ARRAY['cumulativeTokens','developmentTokens','developmentCalls','completionTokens','completionCalls','assessmentTokens','assessmentCalls','ceilingMicrousd'] LOOP
  IF (CASE WHEN key='ceilingMicrousd' THEN coalesce(proposed->>key,'')!~'^[0-9]{1,12}(\.[0-9]{1,12})?$'
    OR (proposed->>key)::numeric IS DISTINCT FROM (limits->>key)::numeric ELSE proposed->key IS DISTINCT FROM limits->key END)
   OR (limits->>key)::numeric<(a.developer_authority->'limits'->>key)::numeric
  THEN RAISE EXCEPTION 'Lifecycle proposal differs from exact manager resource allocation';END IF;
 END LOOP;
 IF NOT developer_validate_limits(limits) OR proposed->>'windowStartsAt' IS DISTINCT FROM 'unchanged'
  OR proposed->'expiresAt' IS DISTINCT FROM snapshot#>'{position,expiresAt}' OR a.deadline>p.deadline
 THEN RAISE EXCEPTION 'Native package amendment must preserve its existing execution window';END IF;
 marker:=jsonb_build_object('version','ordinary-package-native-capacity-v1','packageId',w.id,'decisionAssignmentId',p_job,
  'previousContractHash',resources->>'previousContractHash','previousPackageHash',w.contract_hash,'capacitySourceStateHash',proof->>'sourceStateHash');
 new_contract:=jsonb_set(c.contract,'{tokens}',to_jsonb(development));
 new_package:=jsonb_set(w.contract,'{tokens}',to_jsonb(package_tokens));
 -- This immutable existing receipt captures every prior artifact before the
 -- resource-only update. Neither accepted instruction nor scope is rewritten.
 INSERT INTO project_events(project_id,event,data) VALUES(p.id,'worker_resource_amended',jsonb_build_object(
  'kind','ordinary-package-native-capacity-v1','assignmentId',j.id,'decisionAssignmentId',p_job,'command',command,
  'priorContract',to_jsonb(c),'contract',new_contract,'priorPackage',to_jsonb(w),'packageContract',new_package,
  'priorAssignment',to_jsonb(j),'priorMission',to_jsonb(m),'priorTask',to_jsonb(t),'priorApproval',to_jsonb(a),
  'checkpoint',checkpoint,'sourceStateHash',proof->>'sourceStateHash','nativeCalls',proof#>'{usage,calls}',
  'nativeTokens',proof#>'{usage,nativeTokens}','chargedTokens',proof#>'{usage,smartTokens}','newOwnerConsent',false));
 UPDATE project_worker_contracts SET token_limit=development,contract=new_contract,decision_assignment=p_job WHERE id=c.id;
 UPDATE project_work_packages SET token_limit=package_tokens,contract=new_package,
  contract_hash=encode(sha256(convert_to(project_canonical(new_package),'UTF8')),'hex'),status='running' WHERE id=w.id;
 INSERT INTO benchmark_native_spending_approvals(owner_id,actor_id,chat_id,trial_id,account_id,repository,model,protocol_digest,max_tokens,deadline,
  project_id,mission_assignment_id,task_id,developer_authority,previous_developer_approval_id,developer_proposal_id)
 VALUES(a.owner_id,a.actor_id,a.chat_id,NULL,a.account_id,a.repository,a.model,a.protocol_digest,development+completion+assessment,a.deadline,
  p.id,j.id,j.id,a.developer_authority||jsonb_build_object('limits',limits,'checkpoint',checkpoint,
   'packageResourceAmendment',marker,'snapshotHash',offer.snapshot_hash),a.id,offer.id) RETURNING * INTO fresh;
 INSERT INTO benchmark_lifecycle_decisions(proposal_id,owner_id,decision,developer_approval_id) VALUES(offer.id,a.owner_id,'approved',fresh.id);
 UPDATE benchmark_execution_grants SET stopped_at=coalesce(stopped_at,clock_timestamp()) WHERE account_id=a.account_id AND stopped_at IS NULL;
 UPDATE agent_tasks SET status='dispatching',external=(external-'developerDispatchSince'-'developerReleaseSha')||
  jsonb_build_object('developerApprovalId',fresh.id,'lifecycleProposalId',offer.id),updated_at=now() WHERE id=j.id;
 UPDATE mission_assignments SET status='waiting_external',available_at=now(),updated_at=now() WHERE id=j.id;
 UPDATE agent_missions SET status='running',updated_at=now() WHERE id=m.id;
 -- The existing completed management handoff restores its previousMissionId.
 -- Do not replace the active manager or change owner authority here.
END $function$;
REVOKE ALL ON FUNCTION public.project_org_repair_native_package(uuid,uuid,jsonb) FROM public,anon,authenticated,service_role;

DO $patch$
DECLARE body text;anchor text;
BEGIN
 body:=pg_get_functiondef('public.project_package_command(uuid,uuid,jsonb)'::regprocedure);
 anchor:=$old$ elsif c->>'action'='repair_package' then$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected package repair command predecessor';END IF;
 EXECUTE replace(body,anchor,anchor||$new$
 IF c ? 'resources' THEN PERFORM project_org_repair_native_package(p_job,p_lease,c);RETURN;END IF;
$new$);
END $patch$;

-- Initial ordinary package authority uses the commissioned coding role, then
-- retains completion/assessment reserves. The independent assessment is outside
-- the package's development mission and remains inside the original project.
CREATE FUNCTION public.project_org_initial_native_package_limits(p_task uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE j mission_assignments;m agent_missions;p work_projects;c project_worker_contracts;w project_work_packages;
 completion bigint;development bigint;authority project_organization_authority;
BEGIN
 SELECT * INTO j FROM mission_assignments WHERE id=p_task AND role='development';
 SELECT * INTO m FROM agent_missions WHERE id=j.mission_id;
 SELECT * INTO p FROM work_projects WHERE id=m.project_id;
 SELECT contract.* INTO c FROM project_worker_admissions binding JOIN project_worker_contracts contract ON contract.id=binding.contract_id
  WHERE binding.assignment_id=j.id AND contract.role='development' AND contract.package_id IS NOT NULL;
 SELECT * INTO w FROM project_work_packages WHERE id=c.package_id;
 SELECT * INTO authority FROM project_organization_authority WHERE project_id=p.id;
 SELECT greatest(60000,coalesce(sum(token_limit),0)) INTO completion FROM project_worker_contracts WHERE package_id=w.id AND role IN ('compose','review');
 development:=c.token_limit+completion;
 IF NOT coalesce((p.organization_version=1 AND NOT project_provider_mode(p.id) AND p.status='running' AND p.active_mission_id=m.id
  AND p.phase='development' AND p.approved_hash=p.approval_hash AND p.deadline>now()
  AND authority.autonomous_execution AND authority.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
  AND standalone_authorize_scope(authority.owner_id,p.actor_id,p.chat_id)
  AND m.project_kind='development' AND m.status='running' AND m.deadline>now()
  AND m.calls=0 AND m.routing_calls=0 AND m.actual_tokens=0 AND m.reserved_tokens=0
  AND w.project_id=p.id AND w.status='running' AND w.scope_hash=p.approved_hash AND w.deadline>now()
  AND c.manager_id=w.manager_id AND c.worker_id=w.worker_id AND c.scope_hash=w.scope_hash AND c.deadline>now()
  AND c.token_limit=(c.contract->>'tokens')::bigint AND c.contract->>'instruction'=j.instruction
  AND EXISTS(SELECT 1 FROM project_organization_nodes worker WHERE worker.id=c.worker_id AND worker.parent_id=c.manager_id
   AND worker.agent_id=j.agent_id AND worker.status='active' AND worker.kind='worker' AND 'development'=ANY(worker.tools))
  AND (SELECT count(*) FROM project_worker_contracts WHERE package_id=w.id AND role IN ('compose','review'))=2
  AND development<=w.token_limit AND development<=project_org_remaining_tokens(w.worker_id)
  AND development+60000<=project_org_remaining_tokens(w.manager_id)
  AND development+60000<=p.token_allowance-(SELECT coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) FROM agent_missions WHERE project_id=p.id)
  AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=j.id)
  AND NOT EXISTS(SELECT 1 FROM benchmark_budget_accounts WHERE developer_task_id=j.id)),false)
 THEN RETURN NULL;END IF;
 RETURN jsonb_build_object('developmentTokens',development,'completionTokens',completion,'assessmentTokens',60000,'cumulativeTokens',development+60000);
END $function$;
REVOKE ALL ON FUNCTION public.project_org_initial_native_package_limits(uuid) FROM public,anon,authenticated,service_role;

DO $patch$
DECLARE body text;anchor text;
BEGIN
 -- The stored generic mission allowance remains capped at 120k. Native tasks
 -- already use benchmark_effective_mission_allowance from their current exact
 -- approval; initial offers may project only these accepted package roles.
 body:=pg_get_functiondef('public.developer_offer_initial(uuid,uuid,jsonb,text)'::regprocedure);
 anchor:=$old$or (p_limits->>'developmentTokens')::bigint>(s->'snapshot'->'mission'->>'token_allowance')::bigint$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected initial ordinary mission cap admission';END IF;
 EXECUTE replace(body,anchor,$new$or ((p_limits->>'developmentTokens')::bigint>(s->'snapshot'->'mission'->>'token_allowance')::bigint
   AND NOT coalesce(((p_limits->>'developmentTokens')::bigint<=(project_org_initial_native_package_limits(p_task)->>'developmentTokens')::bigint
    AND (p_limits->>'cumulativeTokens')::bigint<=(project_org_initial_native_package_limits(p_task)->>'cumulativeTokens')::bigint
    AND (p_limits->>'completionTokens')::bigint>=(project_org_initial_native_package_limits(p_task)->>'completionTokens')::bigint
    AND (p_limits->>'assessmentTokens')::bigint>=60000),false))$new$);
 body:=pg_get_functiondef('public.project_org_prepare_native_hierarchy(uuid,uuid)'::regprocedure);
 anchor:=$old$ offered:=developer_prepare_initial(a.owner_id,p_task);limits:=offered->'proposal'->'proposed';$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected initial native package projection predecessor';END IF;
 EXECUTE replace(body,anchor,$new$
 DECLARE package project_work_packages;development project_worker_contracts;projection jsonb;original agent_missions;rate numeric;
 BEGIN
  SELECT c.* INTO development FROM project_worker_admissions binding JOIN project_worker_contracts c ON c.id=binding.contract_id
   WHERE binding.assignment_id=j.id AND c.role='development' AND c.package_id IS NOT NULL;
  SELECT * INTO package FROM project_work_packages WHERE id=development.package_id;
  IF package.id IS NOT NULL THEN
   projection:=project_org_initial_native_package_limits(j.id);
   SELECT * INTO original FROM agent_missions WHERE id=j.mission_id;
   IF projection IS NULL THEN
    INSERT INTO project_organization_exceptions(project_id,origin_id,owner_id,reason,detail)
     VALUES(p.id,n.id,n.parent_id,'resources','Accepted native coding and protected completion/assessment reserves do not fit existing package and parent authority.');
    UPDATE project_organization_nodes SET decision_needed=true WHERE id=n.parent_id;RETURN false;
   END IF;
   INSERT INTO project_events(project_id,event,data) VALUES(p.id,'organization_native_role_projection',jsonb_build_object(
    'assignmentId',j.id,'packageId',package.id,'contractId',development.id,'priorMission',to_jsonb(original),
    'developmentTokens',development.token_limit,'completionTokens',projection->'completionTokens','assessmentTokens',60000,
    'packageTokens',package.token_limit,'source','existing-accepted-SMART-roles','newOwnerConsent',false));
   offered:=developer_prepare_initial(a.owner_id,p_task);limits:=offered->'proposal'->'proposed';
   SELECT greatest(pricing_input_per_1m,pricing_output_per_1m) INTO rate FROM model_registry
    WHERE provider_name='openai' AND model_id=offered->'proposal'->>'model';
   limits:=limits||projection||jsonb_build_object('ceilingMicrousd',ceil((projection->>'cumulativeTokens')::bigint*rate));
  ELSE
   offered:=developer_prepare_initial(a.owner_id,p_task);limits:=offered->'proposal'->'proposed';
  END IF;
 END;
$new$);
END $patch$;
CREATE TRIGGER project_native_role_projection_immutable BEFORE UPDATE OR DELETE ON public.project_events
 FOR EACH ROW WHEN(old.event='organization_native_role_projection') EXECUTE FUNCTION public.project_org_change_immutable();
COMMIT;
