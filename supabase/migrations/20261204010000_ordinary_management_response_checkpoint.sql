-- Ordinary native coding uses benchmark_budget_accounts as its canonical
-- ledger. Its existence cannot prevent retaining a settled management answer.
-- Archival grants no call, command, package resource or execution authority.
BEGIN;
DO $patch$
DECLARE body text; anchor text;
BEGIN
 body:=pg_get_functiondef('public.checkpoint_mission_management_response(uuid,uuid,uuid,text,jsonb)'::regprocedure);
 anchor:=$old$AND NOT project_provider_mode(p.id) AND NOT EXISTS(SELECT 1 FROM benchmark_budget_accounts WHERE developer_project_id=p.id)$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected ordinary management checkpoint guard';END IF;
 EXECUTE replace(body,anchor,'AND NOT project_provider_mode(p.id)');

 -- A failed execution attempt is a distinct management decision target from
 -- the earlier package commission. Keep the same two-failure ceiling, scope
 -- epoch, provider path and every historical mission/charge.
 body:=pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure);
 anchor:=$old$and (project_provider_mode(p.id) or not project_management_context_preparation_failed(agent_missions.id))$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected package management decision epoch';END IF;
 EXECUTE replace(body,anchor,anchor||$new$
 and (project_provider_mode(p.id) or not exists(
  select 1 from agent_missions current_manager
  join project_work_package_attempts attempt on attempt.mission_id::text=current_manager.project_evidence->>'previousMissionId'
  join project_work_packages package on package.id=attempt.package_id
  join agent_missions target on target.id=attempt.mission_id and target.project_id=p.id and target.project_kind='development'
  where current_manager.id=p.active_mission_id and current_manager.project_id=p.id
   and package.project_id=p.id and package.manager_id=n.id and package.scope_hash=p.approved_hash
   and p.phase='development' and p.approved_hash=p.approval_hash
   and exists(select 1 from benchmark_budget_accounts account join mission_assignments job on job.id=account.developer_task_id
    where account.developer_project_id=p.id and account.arm='developer' and account.owner_actor_id=p.actor_id
     and job.mission_id=target.id and job.role='development')
 ) or project_evidence->>'previousMissionId'=(select project_evidence->>'previousMissionId' from agent_missions where id=p.active_mission_id))$new$);
END $patch$;

-- Read-only proof for the existing authenticated Resume controller. The failed
-- paid response stays failed and is never replayed as resource allocation.
CREATE FUNCTION public.project_org_management_archive_retry(p_project uuid,p_manager uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE p work_projects; manager agent_missions; job mission_assignments; principal project_organization_nodes;
 authority project_organization_authority; package project_work_packages; attempt project_work_package_attempts;
 source agent_missions; call mission_calls; response jsonb; calls jsonb; failures integer; spent numeric;
BEGIN
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 SELECT * INTO manager FROM agent_missions WHERE id=p_manager AND project_id=p.id;
 SELECT * INTO job FROM mission_assignments WHERE mission_id=manager.id;
 SELECT node.* INTO principal FROM project_organization_nodes node JOIN project_organization_assignments binding ON binding.node_id=node.id
  WHERE binding.assignment_id=job.id AND binding.contract_hash=encode(sha256(convert_to(project_canonical(node.acceptance),'UTF8')),'hex');
 SELECT * INTO authority FROM project_organization_authority WHERE project_id=p.id;
 SELECT * INTO attempt FROM project_work_package_attempts WHERE mission_id::text=manager.project_evidence->>'previousMissionId';
 SELECT * INTO package FROM project_work_packages WHERE id=attempt.package_id;
 SELECT * INTO source FROM agent_missions WHERE id=attempt.mission_id;
 response:=job.result->'managementResponse';
 SELECT * INTO call FROM mission_calls WHERE id::text=response->>'callId';
 SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) INTO calls FROM mission_calls c WHERE c.job_id=job.id;
 SELECT count(*) INTO failures FROM agent_missions m WHERE m.project_id=p.id AND m.project_kind='management'
  AND m.project_evidence->>'organizationNodeId'=principal.id::text AND m.status IN ('blocked','stopped')
  AND m.project_evidence->>'previousMissionId'=source.id::text AND NOT project_management_context_preparation_failed(m.id);
 SELECT coalesce(sum(c.organization_exposure_microusd),0) INTO spent FROM mission_calls c JOIN mission_assignments j ON j.id=c.job_id
  JOIN agent_missions m ON m.id=j.mission_id WHERE m.project_id=p.id;
 spent:=spent+(SELECT coalesce(sum(e.exposure_microusd),0) FROM benchmark_dollar_exposures e JOIN benchmark_budget_calls c ON c.id=e.call_id
  JOIN benchmark_budget_accounts a ON a.id=c.account_id WHERE a.developer_project_id=p.id AND c.legacy_mission_call_id IS NULL);
 IF NOT coalesce((p.organization_version=1 AND p.phase='development' AND p.status='blocked'
  AND p.active_mission_id=manager.id AND p.lease IS NULL AND p.lease_until IS NULL AND p.deadline>now()
  AND p.detail='Project management cannot achieve its objective within bounded retry authority'
  AND EXISTS(SELECT 1 FROM project_events e WHERE e.project_id=p.id AND e.event='block' AND e.created_at=p.updated_at
   AND e.data->>'detail'=p.detail AND e.created_at>=manager.updated_at AND e.created_at>=job.updated_at)
  AND NOT project_provider_mode(p.id) AND NOT project_provider_request_pending(p.id)
  AND p.approved_hash IS NOT NULL AND p.approved_hash=p.approval_hash
  AND p.approved_hash=encode(sha256(convert_to(project_canonical(jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,
   'spec',p.spec,'repository',p.repository_id,'repository_name',p.repository_full_name,'baseline',p.baseline_sha,
   'max_cycles',p.max_cycles,'max_missions',p.max_missions,'token_allowance',p.token_allowance,'deadline',p.deadline)),'UTF8')),'hex')
  AND EXISTS(SELECT 1 FROM project_events e WHERE e.project_id=p.id AND e.event='approve' AND e.data->>'approval_hash'=p.approved_hash
   AND e.data->>'previous_status'='awaiting_approval' AND e.created_at<=package.created_at)
  AND manager.project_kind='management' AND manager.status='blocked' AND manager.result IS NULL AND manager.deadline>now()
  AND manager.project_evidence=jsonb_build_object('organizationNodeId',principal.id,'previousMissionId',source.id)
  AND manager.created_at>=source.created_at AND manager.calls=1 AND manager.routing_calls BETWEEN 1 AND 2
  AND manager.calls<manager.max_calls AND greatest(manager.actual_tokens,manager.reserved_tokens)<manager.token_allowance
  AND manager.actual_tokens=(SELECT sum(c.actual_tokens) FROM mission_calls c WHERE c.job_id=job.id)
  AND manager.reserved_tokens=manager.actual_tokens
  AND (SELECT count(*) FROM mission_assignments WHERE mission_id=manager.id)=1
  AND job.role='work' AND job.job_key='plan' AND job.status='failed' AND job.attempts=1
  AND job.lease IS NULL AND job.lease_until IS NULL AND job.agent_id=principal.agent_id
  AND job.payload=jsonb_build_object('organizationNodeId',principal.id)
  AND job.detail='Paid management response could not be checkpointed; no retry authorized' AND manager.detail=job.detail
  AND job.result->>'detail'=job.detail AND job.result->>'checkpointFailed'='true'
  AND job.result->>'specificationCheckpointError'='Provider response archival failed before settlement'
  AND principal.project_id=p.id AND principal.kind IN ('project_director','manager') AND principal.status='active'
  AND principal.deadline>now() AND principal.decision_needed AND 'manage'=ANY(principal.tools)
  AND project_org_remaining_tokens(principal.id)>0
  AND package.project_id=p.id AND package.manager_id=principal.id AND package.scope_hash=p.approved_hash
  AND package.milestone_index=p.milestone_index AND package.deadline>now() AND package.status IN ('review','rejected')
  AND source.project_id=p.id AND source.project_kind='development' AND source.status='blocked'
  AND attempt.attempt=(SELECT max(a.attempt) FROM project_work_package_attempts a WHERE a.package_id=package.id)
  AND attempt.attempt<package.max_attempts AND p.cycles<p.max_cycles
  AND EXISTS(SELECT 1 FROM benchmark_budget_accounts a JOIN mission_assignments j ON j.id=a.developer_task_id
   WHERE a.developer_project_id=p.id AND a.arm='developer' AND a.owner_actor_id=p.actor_id AND a.frozen_at IS NULL
    AND j.mission_id=source.id AND j.role='development')
  AND authority.autonomous_execution AND authority.ceiling_microusd>0 AND authority.per_call_microusd>0
  AND authority.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
  AND standalone_authorize_scope(authority.owner_id,p.actor_id,p.chat_id)
  AND failures=1 AND (SELECT count(*) FROM agent_missions WHERE project_id=p.id)<p.max_missions
  AND (SELECT coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) FROM agent_missions WHERE project_id=p.id)<p.token_allowance
  AND spent<authority.ceiling_microusd
  AND call.job_id=job.id AND call.lease IS NOT NULL AND call.status='completed' AND call.actual_tokens>0 AND call.reserved_tokens>0
  AND call.organization_exposure_microusd IS NOT NULL AND call.provider_receipt->>'version'='1'
  AND call.provider_receipt#>>'{receipt,operation}'='execution' AND call.provider_receipt#>>'{receipt,responseStatus}'='completed'
  AND jsonb_typeof(response)='object' AND octet_length(response::text)<=1048576 AND jsonb_typeof(response->'text')='string'
  AND jsonb_typeof(response->'output')='array' AND jsonb_typeof(response->'usage')='object'
  AND response->>'requestHash'~'^[a-f0-9]{64}$' AND response->>'hash'=encode(sha256(convert_to(response->>'text','UTF8')),'hex')
  AND response->>'status'='completed' AND length(response->>'responseId')>0 AND length(response->>'requestId')>0
  AND response->>'responseId'=call.provider_receipt#>>'{receipt,id}' AND response->>'requestId'=call.provider_receipt#>>'{receipt,requestId}'
  AND response->>'provider'=call.provider_receipt#>>'{receipt,provider}' AND response->>'model'=call.provider_receipt#>>'{receipt,model}'
  AND call.model=(response->>'provider')||':'||(response->>'model') AND response->'usage'=call.provider_receipt#>'{receipt,usage}'
  AND (response#>>'{usage,total_tokens}')::integer=call.actual_tokens
  AND (SELECT count(*) FROM mission_calls c WHERE c.job_id=job.id)=manager.calls+manager.routing_calls
  AND (SELECT count(*) FROM mission_calls c WHERE c.job_id=job.id AND c.provider_receipt#>>'{receipt,operation}'='execution')=1
  AND (SELECT count(*) FROM mission_calls c WHERE c.job_id=job.id AND c.provider_receipt#>>'{receipt,operation}'='routing')=manager.routing_calls
  AND NOT EXISTS(SELECT 1 FROM mission_calls c WHERE c.job_id=job.id AND NOT coalesce((c.lease=call.lease
   AND c.status='completed' AND c.actual_tokens>0 AND c.reserved_tokens>0 AND c.organization_exposure_microusd IS NOT NULL
   AND c.provider_receipt->>'version'='1' AND c.provider_receipt#>>'{receipt,responseStatus}'='completed'
   AND length(c.provider_receipt#>>'{receipt,id}')>0 AND length(c.provider_receipt#>>'{receipt,requestId}')>0
   AND c.model=(c.provider_receipt#>>'{receipt,provider}')||':'||(c.provider_receipt#>>'{receipt,model}')
   AND (c.provider_receipt#>>'{receipt,usage,total_tokens}')::integer=c.actual_tokens
   AND (c.provider_receipt->>'observedAt')::timestamptz<=job.updated_at),false))
  AND NOT EXISTS(SELECT 1 FROM project_organization_decisions WHERE assignment_id=job.id)
  AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE decision_assignment=job.id)
  AND NOT EXISTS(SELECT 1 FROM mission_assignments j JOIN agent_missions m ON m.id=j.mission_id WHERE m.project_id=p.id
   AND (j.lease IS NOT NULL OR j.lease_until IS NOT NULL OR j.status IN ('running','waiting_external')))
  AND NOT EXISTS(SELECT 1 FROM agent_missions m WHERE m.project_id=p.id AND m.status IN ('running','draft','awaiting_approval'))
  AND NOT EXISTS(SELECT 1 FROM mission_calls c JOIN mission_assignments j ON j.id=c.job_id JOIN agent_missions m ON m.id=j.mission_id
   WHERE m.project_id=p.id AND (c.status<>'completed' OR c.actual_tokens IS NULL))
  AND NOT EXISTS(SELECT 1 FROM benchmark_budget_calls c JOIN benchmark_budget_accounts a ON a.id=c.account_id
   WHERE a.developer_project_id=p.id AND c.state<>'settled')
  AND NOT EXISTS(SELECT 1 FROM project_events e WHERE e.project_id=p.id AND e.event='resume'
   AND e.data->>'recovery'='ordinary-management-archive' AND e.data->>'sourceAssignmentId'=job.id::text)
 ),false) THEN RETURN NULL;END IF;
 RETURN jsonb_build_object('projectId',p.id,'managerMissionId',manager.id,'sourceAssignmentId',job.id,'principalId',principal.id,
  'checkpointMissionId',source.id,'packageId',package.id,'scopeHash',p.approved_hash,'ownerId',authority.owner_id,
  'scopedFailures',failures,'failureLimit',2,'attemptsPreserved',job.attempts,'callsPreserved',calls,'managementResponse',response,
  'sourceStateHash',encode(sha256(convert_to(project_canonical(jsonb_build_array(p,manager,job,principal,authority,package,attempt,calls)),'UTF8')),'hex'));
END $function$;
REVOKE ALL ON FUNCTION public.project_org_management_archive_retry(uuid,uuid) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.project_org_management_archive_retry(uuid,uuid) TO service_role;
CREATE UNIQUE INDEX project_management_archive_one_resume ON project_events(project_id,(data->>'sourceAssignmentId'))
 WHERE event='resume' AND data->>'recovery'='ordinary-management-archive';
CREATE TRIGGER project_management_archive_resume_immutable BEFORE UPDATE OR DELETE ON project_events
 FOR EACH ROW WHEN (old.event='resume' AND old.data->>'recovery'='ordinary-management-archive') EXECUTE FUNCTION project_org_change_immutable();
DO $patch$
DECLARE body text;anchor text;
BEGIN
 body:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
 anchor:=$old$ if p_action='status' then return to_jsonb(p);end if;$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected management archive resume controller';END IF;
 EXECUTE replace(body,anchor,anchor||$new$
 if p_action='resume' and p.status='blocked' and p.phase='development' and p_hash is null then
  declare archive_retry jsonb;
  begin
   archive_retry:=project_org_management_archive_retry(p.id,p.active_mission_id);
   if archive_retry is not null then
    insert into project_events(project_id,event,data) values(p.id,'resume',archive_retry||jsonb_build_object(
     'recovery','ordinary-management-archive','previous_status',p.status,'deadline',p.deadline,
     'maxMissions',p.max_missions,'tokenAllowance',p.token_allowance,'maxCodingJobs',p.max_cycles));
    update work_projects set status='running',detail='Resuming the remaining package management decision; its prior paid response and all historical authority and charges are preserved.',updated_at=now() where id=p.id;
    select * into p from work_projects where id=p.id;perform project_publish(p.id,p.detail);return to_jsonb(p);
   end if;
  end;
 end if;
$new$);
END $patch$;
COMMIT;
