-- Prepared ordinary native tasks belong to the existing native dispatcher.
-- Generic issue-dispatch recovery must not consume retries while that dispatcher
-- is waiting for its canonical production release. No authority is created.
BEGIN;
DO $patch$
DECLARE body text;anchor text;
BEGIN
 body:=pg_get_functiondef('public.recover_project_development_dispatch(uuid)'::regprocedure);
 anchor:=$old$ SELECT * INTO t FROM agent_tasks WHERE id=j.id FOR UPDATE;$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected ordinary native dispatch recovery predecessor';END IF;
 EXECUTE replace(body,anchor,anchor||$new$
 -- Ownership remains native even when an approval expires or is revoked.
 -- This exclusion authorizes no execution and changes no historical row.
 IF EXISTS(SELECT 1 FROM benchmark_native_spending_approvals native
  WHERE native.task_id=j.id AND native.trial_id IS NULL AND native.developer_authority IS NOT NULL)
  OR EXISTS(SELECT 1 FROM project_organization_native_delegations WHERE task_id=j.id)
 THEN RETURN false;END IF;
$new$);
END $patch$;

-- Read the exact misclassified checkpoint while it is still blocked. The
-- authenticated controller below is the only state-changing continuation.
CREATE FUNCTION public.project_org_native_dispatch_wait(p_project uuid,p_task uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE p work_projects; m agent_missions; j mission_assignments; t agent_tasks; r project_runs;
 authority project_organization_authority; delegation project_organization_native_delegations;
 approval benchmark_native_spending_approvals; account benchmark_budget_accounts;
 node project_organization_nodes; parent project_organization_nodes; agent managed_agents;
 contract project_worker_contracts; admission project_worker_admissions; package project_work_packages;
 attempt project_work_package_attempts; blocked project_events; recovered project_events;
 authorized project_events; delegated project_events; key text; reason text;
BEGIN
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 SELECT * INTO j FROM mission_assignments WHERE id=p_task;
 SELECT * INTO m FROM agent_missions WHERE id=j.mission_id AND project_id=p.id;
 SELECT * INTO t FROM agent_tasks WHERE id=j.id;
 SELECT * INTO r FROM project_runs WHERE project_id=p.id AND mission_id=m.id;
 SELECT * INTO authority FROM project_organization_authority WHERE project_id=p.id;
 SELECT * INTO delegation FROM project_organization_native_delegations WHERE task_id=t.id AND project_id=p.id;
 SELECT * INTO approval FROM benchmark_native_spending_approvals WHERE id=delegation.approval_id;
 SELECT * INTO account FROM benchmark_budget_accounts WHERE id=approval.account_id;
 SELECT * INTO node FROM project_organization_nodes WHERE id=delegation.node_id;
 SELECT * INTO parent FROM project_organization_nodes WHERE id=node.parent_id;
 SELECT * INTO agent FROM managed_agents WHERE id=node.agent_id;
 SELECT * INTO admission FROM project_worker_admissions WHERE assignment_id=j.id;
 SELECT * INTO contract FROM project_worker_contracts WHERE id=admission.contract_id;
 SELECT * INTO package FROM project_work_packages WHERE id=contract.package_id;
 SELECT * INTO attempt FROM project_work_package_attempts WHERE package_id=package.id AND mission_id=m.id;
 reason:='Equivalent dispatch recovery was already attempted or its two-recovery bound is exhausted.';
 key:=j.result#>>'{dispatchRecoveryBlocker,key}';
 SELECT * INTO blocked FROM project_events WHERE project_id=p.id AND event='development_dispatch_recovery_blocked'
  AND data->>'task'=j.id::text AND data->>'key'=key AND created_at=j.updated_at ORDER BY id LIMIT 1;
 SELECT * INTO recovered FROM project_events WHERE project_id=p.id AND event='development_dispatch_recovered'
  AND data->>'task'=j.id::text AND data->>'key'=key ORDER BY created_at,id LIMIT 1;
 SELECT * INTO authorized FROM project_events WHERE project_id=p.id AND event='native_resource_authorization'
  AND data->>'approvalId'=approval.id::text ORDER BY created_at,id LIMIT 1;
 SELECT * INTO delegated FROM project_events WHERE project_id=p.id AND event='organization_native_delegation'
  AND data->>'approvalId'=approval.id::text ORDER BY created_at,id LIMIT 1;
 IF NOT coalesce((
  p.organization_version=1 AND p.phase='development' AND p.status='blocked' AND p.active_mission_id=m.id
  AND p.lease IS NULL AND p.lease_until IS NULL AND p.deadline>now() AND p.detail=reason
  AND p.approved_hash IS NOT NULL AND p.approved_hash=p.approval_hash
  AND p.approved_hash=encode(sha256(convert_to(project_canonical(jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,
   'spec',p.spec,'repository',p.repository_id,'repository_name',p.repository_full_name,'baseline',p.baseline_sha,
   'max_cycles',p.max_cycles,'max_missions',p.max_missions,'token_allowance',p.token_allowance,'deadline',p.deadline)),'UTF8')),'hex')
  AND p.cycles>0 AND p.cycles<=p.max_cycles AND p.repository_full_name='mfackrell/katie'
  AND EXISTS(SELECT 1 FROM repo_sync_runs repository WHERE repository.id=p.repository_id AND repository.repository_full_name=p.repository_full_name)
  AND m.status='blocked' AND m.project_kind='development' AND m.detail=reason AND m.result IS NULL
  AND m.deadline>now() AND m.deadline<=p.deadline AND m.repository_id=p.repository_id
  AND m.calls=0 AND m.routing_calls=0 AND m.actual_tokens=0 AND m.reserved_tokens=0
  AND j.status='failed' AND j.role='development' AND j.attempts=1 AND j.lease IS NULL AND j.lease_until IS NULL
  AND j.agent_id=node.agent_id AND j.detail=reason AND j.payload->'approved'='true'::jsonb
  AND j.result=jsonb_build_object('detail',reason,'external','{}'::jsonb,'dispatchRecoveryBlocker',jsonb_build_object(
   'key',key,'minimumAction','Reconcile the saved execution/checkpoint and precise last failure before authorizing further recovery.',
   'sourceFailure',jsonb_build_object('detail','Native task authority derived from the original owner envelope and management delegation. Awaiting trusted dispatch.')))
  AND t.status='dispatching' AND t.kind='development' AND t.agent_id=j.agent_id AND t.external='{}'::jsonb
  AND t.execution_claimed_at IS NULL AND t.execution_request_id IS NULL
  AND t.details='Native task authority derived from the original owner envelope and management delegation. Awaiting trusted dispatch.'
  AND t.initial_input=j.payload->>'development_input' AND t.input=t.initial_input AND length(t.input)>0
  AND t.repository_id=p.repository_id AND t.repository_full_name=p.repository_full_name
  AND t.snapshot=agent.config AND t.definition_version=agent.version AND NOT agent.archived
  AND agent.config->'development'='true'::jsonb
  AND EXISTS(SELECT 1 FROM jsonb_array_elements(m.team) member WHERE member->>'id'=agent.id::text
   AND member->'config'=agent.config AND (member->>'version')::int=agent.version)
  AND node.project_id=p.id AND node.kind='worker' AND node.status='active' AND node.deadline>now()
  AND 'development'=ANY(node.tools) AND parent.project_id=p.id AND parent.status='active' AND parent.deadline>now()
  AND parent.kind IN ('project_director','manager') AND project_org_dependencies_ready(node.id)
  AND EXISTS(SELECT 1 FROM project_organization_assignments binding WHERE binding.assignment_id=j.id AND binding.node_id=node.id
   AND binding.contract_hash=encode(sha256(convert_to(project_canonical(node.acceptance),'UTF8')),'hex'))
  AND EXISTS(SELECT 1 FROM project_organization_scope_grants g WHERE g.node_id=node.id AND g.parent_id=parent.id AND g.scope_hash=p.approved_hash
   AND NOT EXISTS(SELECT 1 FROM unnest(package.paths) path WHERE NOT EXISTS(SELECT 1 FROM unnest(g.paths) prefix WHERE path=prefix OR right(prefix,1)='/' AND starts_with(path,prefix))))
  AND contract.project_id=p.id AND contract.manager_id=parent.id AND contract.worker_id=node.id AND contract.role='development'
  AND contract.scope_hash=p.approved_hash AND contract.agent_version=agent.version AND contract.deadline>now()
  AND contract.parent_hash=encode(sha256(convert_to(parent.objective,'UTF8')),'hex')
  AND contract.contract->>'instruction'=j.instruction AND contract.contract->'paths'=r.binding->'allowedPaths'
  AND admission.fingerprint=encode(sha256(convert_to(jsonb_build_object('mission',j.mission_id,'worker',j.agent_id,'role',j.role,
   'instruction',j.instruction,'payload',j.payload-'development_input'-'reviewModelCheckpoint','dependencies',j.dependencies)::text,'UTF8')),'hex')
  AND package.project_id=p.id AND package.worker_id=node.id AND package.manager_id=parent.id AND package.status='running'
  AND package.scope_hash=p.approved_hash AND package.deadline>now() AND package.milestone_index=p.milestone_index
  AND package.contract_hash=encode(sha256(convert_to(project_canonical(package.contract),'UTF8')),'hex')
  AND attempt.mission_id=m.id AND attempt.attempt=1 AND attempt.base_sha=r.binding->>'baseSha'
  AND r.kind='development' AND r.milestone_index=p.milestone_index AND r.outcome IS NULL
  AND r.binding->>'projectId'=p.id::text AND r.binding->>'scopeHash'=p.approved_hash AND r.binding->>'baselineSha'=p.baseline_sha
  AND r.binding->>'contractHash'=encode(sha256(convert_to(project_canonical(r.binding->'contract'),'UTF8')),'hex')
  AND r.binding->'contract'=package.contract#>'{milestone,contract}'
  AND authority.autonomous_execution AND authority.owner_id=approval.owner_id
  AND authority.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
  AND standalone_verify_scope(authority.owner_id,p.actor_id,p.chat_id)
  AND approval.project_id=p.id AND approval.task_id=t.id AND approval.mission_assignment_id=j.id
  AND approval.actor_id=p.actor_id AND approval.chat_id=p.chat_id AND approval.repository=p.repository_full_name
  AND approval.trial_id IS NULL AND approval.continuation_id IS NULL AND approval.previous_developer_approval_id IS NULL
  AND approval.revoked_at IS NULL AND approval.consumed_at IS NULL AND approval.deadline>now()
  AND approval.deadline<=least(p.deadline,node.deadline) AND approval.developer_authority->>'version'='ordinary-developer-v1'
  AND approval.developer_authority->>'originalTaskId'=t.id::text AND approval.developer_authority->>'scopeHash'=p.approved_hash
  AND approval.developer_authority->'binding'=r.binding AND approval.developer_authority->'completionContract'=p.completion_contract
  AND approval.developer_authority->'limits'=delegation.limits AND approval.developer_proposal_id=delegation.proposal_id
  AND developer_validate_limits(delegation.limits) AND approval.max_tokens=(delegation.limits->>'cumulativeTokens')::bigint
  AND (delegation.limits->>'ceilingMicrousd')::numeric<=authority.ceiling_microusd
  AND (delegation.limits->>'perCallMicrousd')::numeric<=authority.per_call_microusd
  AND delegation.scope_hash=p.approved_hash AND delegation.authority_objective_hash=authority.objective_hash
  AND account.arm='developer' AND account.developer_project_id=p.id AND account.developer_task_id=t.id
  AND account.owner_actor_id=p.actor_id AND account.trial_id IS NULL AND account.experiment_id IS NULL AND account.frozen_at IS NULL
  AND account.cap_tokens=approval.max_tokens AND account.spent_tokens=0
  AND authorized.created_at=approval.created_at AND authorized.data=jsonb_build_object('limits',delegation.limits,'taskId',t.id,
   'ownerId',authority.owner_id,'approvalId',approval.id,'proposalId',delegation.proposal_id)
  AND delegated.created_at=delegation.created_at AND delegated.data=jsonb_build_object('nodeId',node.id,'source','original-owner-project-envelope',
   'taskId',t.id,'scopeHash',p.approved_hash,'approvalId',approval.id,'newOwnerConsent',false,'authorityObjectiveHash',authority.objective_hash)
  AND key~'^[a-f0-9]{64}$' AND key=encode(sha256(convert_to(project_canonical(jsonb_build_object('task',j.id,'scope',p.approved_hash,
   'request',t.request_id,'attempted',false,'issue',null,'receipt',null,'failure',j.result#>'{dispatchRecoveryBlocker,sourceFailure}')),'UTF8')),'hex')
  AND blocked.id IS NOT NULL AND blocked.created_at=m.updated_at AND blocked.created_at>=recovered.created_at
  AND blocked.data=jsonb_build_object('task',j.id,'key',key,'reason',reason,
   'minimumAction','Reconcile the saved execution/checkpoint and precise last failure before authorizing further recovery.')
  AND recovered.created_at>=authorized.created_at AND recovered.data=jsonb_build_object('task',j.id,'key',key,'reconcileOnly',false,'mission',m.id,'scope',p.approved_hash)
  AND (SELECT count(*) FROM project_events e WHERE e.project_id=p.id AND e.event='development_dispatch_recovered' AND e.data->>'task'=j.id::text)=1
  AND (SELECT count(*) FROM project_events e WHERE e.project_id=p.id AND e.event='development_dispatch_recovery_blocked' AND e.data->>'task'=j.id::text)=1
  AND NOT EXISTS(SELECT 1 FROM benchmark_budget_calls WHERE account_id=account.id)
  AND NOT EXISTS(SELECT 1 FROM benchmark_execution_grants WHERE account_id=account.id OR mission_assignment_id=j.id)
  AND NOT EXISTS(SELECT 1 FROM mission_calls call JOIN mission_assignments job ON job.id=call.job_id WHERE job.mission_id=m.id)
  AND NOT EXISTS(SELECT 1 FROM benchmark_native_spending_approvals WHERE previous_developer_approval_id=approval.id)
  AND NOT EXISTS(SELECT 1 FROM project_events e WHERE e.project_id=p.id AND e.event='developer_native_dispatch_claimed' AND e.data->>'taskId'=t.id::text)
  AND NOT EXISTS(SELECT 1 FROM project_events e WHERE e.project_id=p.id AND e.event='resume' AND e.data->>'recovery'='ordinary-native-dispatch-wait' AND e.data->>'taskId'=t.id::text)
  AND NOT EXISTS(SELECT 1 FROM mission_assignments job WHERE job.mission_id=m.id AND job.id<>j.id AND job.status='failed')
  AND NOT EXISTS(SELECT 1 FROM mission_assignments job JOIN agent_missions mission ON mission.id=job.mission_id WHERE mission.project_id=p.id
   AND (job.lease IS NOT NULL OR job.lease_until IS NOT NULL OR job.status IN ('running','waiting_external')))
  AND NOT EXISTS(SELECT 1 FROM mission_calls call JOIN mission_assignments job ON job.id=call.job_id JOIN agent_missions mission ON mission.id=job.mission_id
   WHERE mission.project_id=p.id AND (call.status<>'completed' OR call.actual_tokens IS NULL OR call.organization_exposure_microusd IS NULL))
  AND NOT EXISTS(SELECT 1 FROM benchmark_full_project_bindings WHERE project_id=p.id)
  AND NOT EXISTS(SELECT 1 FROM benchmark_development_dispatches WHERE task_id=t.id)
  AND NOT project_provider_mode(p.id) AND NOT project_provider_request_pending(p.id)
 ),false) THEN RETURN NULL;END IF;
 RETURN jsonb_build_object('projectId',p.id,'missionId',m.id,'taskId',t.id,'approvalId',approval.id,'accountId',account.id,
  'scopeHash',p.approved_hash,'ownerId',authority.owner_id,'blockEvent',to_jsonb(blocked),'recoveryEvent',to_jsonb(recovered),
  'authorizationEventId',authorized.id,'delegationEventId',delegated.id,
  'priorAssignment',to_jsonb(j)-'payload'-'instruction','priorMission',to_jsonb(m)-'team'-'objective'-'project_evidence',
  'priorTask',to_jsonb(t)-'input'-'initial_input'-'snapshot','priorProject',jsonb_build_object('status',p.status,'detail',p.detail,'impediment',p.impediment),
  'sourceStateHash',encode(sha256(convert_to(project_canonical(jsonb_build_array(p,m,j,t,r,authority,delegation,approval,account,node,parent,agent,contract,admission,package,attempt,blocked,recovered,authorized,delegated)),'UTF8')),'hex'));
END $function$;
REVOKE ALL ON FUNCTION public.project_org_native_dispatch_wait(uuid,uuid) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.project_org_native_dispatch_wait(uuid,uuid) TO service_role;
CREATE UNIQUE INDEX project_native_dispatch_wait_one_resume ON public.project_events(project_id,(data->>'taskId'))
 WHERE event='resume' AND data->>'recovery'='ordinary-native-dispatch-wait';
CREATE TRIGGER project_native_dispatch_wait_resume_immutable BEFORE UPDATE OR DELETE ON public.project_events
 FOR EACH ROW WHEN(old.event='resume' AND old.data->>'recovery'='ordinary-native-dispatch-wait')
 EXECUTE FUNCTION public.project_org_change_immutable();

DO $patch$
DECLARE body text;anchor text;
BEGIN
 body:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
 anchor:=$old$ if p_action='status' then return to_jsonb(p);end if;$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected ordinary native wait controller';END IF;
 EXECUTE replace(body,anchor,anchor||$new$
 if p_action='resume' and p.status='blocked' and p.phase='development' and p_hash is null then
  declare prepared_native jsonb;
  begin
   prepared_native:=project_org_native_dispatch_wait(p.id,(select id from mission_assignments where mission_id=p.active_mission_id and role='development'));
   if prepared_native is not null then
    insert into project_events(project_id,event,data) values(p.id,'resume',prepared_native||jsonb_build_object(
     'recovery','ordinary-native-dispatch-wait','previous_status',p.status,'deadline',p.deadline,
     'maxMissions',p.max_missions,'tokenAllowance',p.token_allowance,'maxCodingJobs',p.max_cycles));
    -- Keep the failed result, recovery events, attempts, coding cycle and all
    -- authority. Only resume polling of the same unclaimed native task.
    update mission_assignments set status='waiting_external',available_at=now(),updated_at=now() where id=(prepared_native->>'taskId')::uuid;
    update agent_missions set status='running',updated_at=now() where id=p.active_mission_id;
    update work_projects set status='running',detail='Resuming the existing prepared native task; its original authority, failure evidence and charges are preserved.',updated_at=now() where id=p.id;
    select * into p from work_projects where id=p.id;perform project_publish(p.id,p.detail);return to_jsonb(p);
   end if;
  end;
 end if;
$new$);
END $patch$;
COMMIT;
