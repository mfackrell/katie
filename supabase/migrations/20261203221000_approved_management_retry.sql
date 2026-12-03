-- Owner approval starts the existing development decision epoch for ordinary
-- projects too. Retain the two-failure ceiling and every historical charge.
BEGIN;
CREATE FUNCTION public.project_org_approved_management_retry(p_project uuid,p_manager uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=public,pg_temp AS $function$
DECLARE p work_projects; manager agent_missions; job mission_assignments; principal project_organization_nodes;
 authority project_organization_authority; approval project_events; blocked project_events;
 calls jsonb; failures integer;
BEGIN
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 SELECT * INTO manager FROM agent_missions WHERE id=p_manager AND project_id=p.id;
 SELECT * INTO job FROM mission_assignments WHERE mission_id=manager.id;
 SELECT node.* INTO principal FROM project_organization_nodes node JOIN project_organization_assignments binding ON binding.node_id=node.id
  WHERE binding.assignment_id=job.id AND binding.contract_hash=encode(sha256(convert_to(project_canonical(node.acceptance),'UTF8')),'hex');
 SELECT * INTO authority FROM project_organization_authority WHERE project_id=p.id;
 SELECT * INTO approval FROM project_events WHERE project_id=p.id AND event='approve'
  AND data->>'approval_hash'=p.approved_hash AND data->>'previous_status'='awaiting_approval' ORDER BY created_at,id LIMIT 1;
 SELECT * INTO blocked FROM project_events WHERE project_id=p.id AND event='block' AND created_at=p.updated_at ORDER BY id LIMIT 1;
 SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) INTO calls FROM mission_calls c WHERE c.job_id=job.id;
 SELECT count(*) INTO failures FROM agent_missions m WHERE m.project_id=p.id AND m.project_kind='management'
  AND m.project_evidence->>'organizationNodeId'=principal.id::text AND m.status IN ('blocked','stopped')
  AND m.created_at>=approval.created_at AND NOT project_management_context_preparation_failed(m.id);
 IF NOT coalesce((p.organization_version=1 AND p.phase='development' AND p.status='blocked'
  AND p.active_mission_id=manager.id AND p.lease IS NULL AND p.lease_until IS NULL
  AND p.detail='Project management cannot achieve its objective within bounded retry authority'
  AND blocked.data->>'detail'=p.detail AND blocked.created_at>=job.updated_at AND blocked.created_at>=manager.updated_at
  AND p.cycles=0 AND p.milestone_index=0 AND p.verified_sha IS NULL AND p.deadline>now()
  AND p.repository_id IS NOT NULL AND p.baseline_sha~'^[a-f0-9]{40}$'
  AND p.approved_hash IS NOT NULL AND p.approved_hash=p.approval_hash
  AND p.approved_hash=encode(sha256(convert_to(project_canonical(jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,
   'spec',p.spec,'repository',p.repository_id,'repository_name',p.repository_full_name,'baseline',p.baseline_sha,
   'max_cycles',p.max_cycles,'max_missions',p.max_missions,'token_allowance',p.token_allowance,'deadline',p.deadline)),'UTF8')),'hex')
  AND EXISTS(SELECT 1 FROM repo_sync_runs repository WHERE repository.id=p.repository_id AND repository.repository_full_name=p.repository_full_name)
  AND approval.id IS NOT NULL AND approval.created_at>=authority.created_at AND approval.created_at<=manager.created_at
  AND manager.project_kind='management' AND manager.status='blocked' AND manager.result IS NULL
  AND manager.project_evidence=jsonb_build_object('organizationNodeId',principal.id,'previousMissionId',null)
  AND manager.deadline>now() AND manager.deadline<=p.deadline AND manager.calls=1 AND manager.routing_calls BETWEEN 1 AND 2
  AND manager.calls<manager.max_calls AND greatest(manager.actual_tokens,manager.reserved_tokens)<manager.token_allowance
  AND manager.actual_tokens=(SELECT sum(c.actual_tokens) FROM mission_calls c WHERE c.job_id=job.id)
  AND manager.reserved_tokens=manager.actual_tokens
  AND (SELECT count(*) FROM mission_assignments WHERE mission_id=manager.id)=1
  AND job.role='work' AND job.job_key='plan' AND job.status='failed' AND job.attempts=1
  AND job.lease IS NULL AND job.lease_until IS NULL AND job.agent_id=principal.agent_id
  AND job.payload-'managementModelCheckpoint'=jsonb_build_object('organizationNodeId',principal.id)
  AND job.detail='Management response is not a JSON command batch' AND manager.detail=job.detail
  AND job.result->>'detail'=job.detail AND job.result#>>'{managementCommandRejection,code}'='invalid_json'
  AND principal.project_id=p.id AND principal.kind='project_director' AND principal.parent_id IS NULL
  AND principal.status='active' AND principal.deadline>now() AND principal.decision_needed
  AND array['manage','development','analysis']::text[]<@principal.tools
  AND EXISTS(SELECT 1 FROM managed_agents a JOIN LATERAL jsonb_array_elements(manager.team) member ON member->>'id'=a.id::text
   WHERE a.id=principal.agent_id AND NOT a.archived AND member->'config'=a.config AND (member->>'version')::integer=a.version)
  AND EXISTS(SELECT 1 FROM project_organization_scope_grants g WHERE g.node_id=principal.id AND g.parent_id IS NULL
   AND g.scope_hash=p.approved_hash AND g.paths=ARRAY(SELECT jsonb_array_elements_text(p.spec->'allowedPaths')))
  AND EXISTS(SELECT 1 FROM project_organization_nodes coder JOIN project_organization_scope_grants g ON g.node_id=coder.id
   WHERE coder.parent_id=principal.id AND coder.project_id=p.id AND coder.kind='worker' AND coder.status='active'
    AND coder.deadline>now() AND 'development'=ANY(coder.tools) AND g.parent_id=principal.id AND g.scope_hash=p.approved_hash
    AND cardinality(g.paths)>0 AND g.paths<@ARRAY(SELECT jsonb_array_elements_text(p.spec->'allowedPaths')))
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
  AND failures=1 AND (SELECT count(*) FROM agent_missions WHERE project_id=p.id)<p.max_missions
  AND (SELECT coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) FROM agent_missions WHERE project_id=p.id)<p.token_allowance
  AND (SELECT coalesce(sum(c.organization_exposure_microusd),0) FROM mission_calls c JOIN mission_assignments j ON j.id=c.job_id
   JOIN agent_missions m ON m.id=j.mission_id WHERE m.project_id=p.id)<authority.ceiling_microusd
  AND (SELECT count(*) FROM mission_calls c WHERE c.job_id=job.id)=manager.calls+manager.routing_calls
  AND (SELECT count(*) FROM mission_calls c WHERE c.job_id=job.id AND c.provider_receipt#>>'{receipt,operation}'='execution')=1
  AND (SELECT count(*) FROM mission_calls c WHERE c.job_id=job.id AND c.provider_receipt#>>'{receipt,operation}'='routing')=manager.routing_calls
  AND NOT EXISTS(SELECT 1 FROM mission_calls c WHERE c.job_id=job.id AND NOT coalesce((
   c.status='completed' AND c.reserved_tokens>0 AND c.actual_tokens>0 AND c.organization_exposure_microusd IS NOT NULL
   AND c.provider_receipt->>'version'='1' AND c.provider_receipt#>>'{receipt,responseStatus}'='completed'
   AND length(c.provider_receipt#>>'{receipt,id}')>0 AND length(c.provider_receipt#>>'{receipt,requestId}')>0
   AND c.model=(c.provider_receipt#>>'{receipt,provider}')||':'||(c.provider_receipt#>>'{receipt,model}')
   AND (c.provider_receipt#>>'{receipt,usage,total_tokens}')::integer=c.actual_tokens
   AND (c.provider_receipt->>'observedAt')::timestamptz<=job.updated_at
   AND EXISTS(SELECT 1 FROM mission_calls peer WHERE peer.job_id=job.id AND peer.lease=c.lease
    AND peer.provider_receipt#>>'{receipt,operation}'<>c.provider_receipt#>>'{receipt,operation}')
  ),false))
  AND NOT EXISTS(SELECT 1 FROM project_work_packages WHERE project_id=p.id)
  AND NOT EXISTS(SELECT 1 FROM project_organization_decisions WHERE assignment_id=job.id)
  AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE decision_assignment=job.id)
  AND NOT EXISTS(SELECT 1 FROM project_organization_work WHERE project_id=p.id AND status IN ('queued','running'))
  AND NOT EXISTS(SELECT 1 FROM mission_assignments j JOIN agent_missions m ON m.id=j.mission_id WHERE m.project_id=p.id
   AND (j.lease IS NOT NULL OR j.lease_until IS NOT NULL OR j.status IN ('running','waiting_external')))
  AND NOT EXISTS(SELECT 1 FROM agent_missions m WHERE m.project_id=p.id AND m.id<>manager.id AND m.status IN ('running','draft','awaiting_approval'))
  AND NOT EXISTS(SELECT 1 FROM mission_calls c JOIN mission_assignments j ON j.id=c.job_id JOIN agent_missions m ON m.id=j.mission_id
   WHERE m.project_id=p.id AND (c.status<>'completed' OR c.actual_tokens IS NULL OR c.organization_exposure_microusd IS NULL))
  AND NOT EXISTS(SELECT 1 FROM agent_tasks task JOIN mission_assignments j ON j.id=task.id JOIN agent_missions m ON m.id=j.mission_id WHERE m.project_id=p.id)
  AND NOT EXISTS(SELECT 1 FROM benchmark_budget_accounts WHERE developer_project_id=p.id)
  AND NOT EXISTS(SELECT 1 FROM project_events e WHERE e.project_id=p.id AND e.event='resume'
   AND e.data->>'recovery'='approved-management-retry' AND e.data->>'sourceAssignmentId'=job.id::text)
  AND NOT project_provider_mode(p.id) AND NOT project_provider_request_pending(p.id)
 ),false) THEN RETURN NULL;END IF;
 RETURN jsonb_build_object('projectId',p.id,'managerMissionId',manager.id,'sourceAssignmentId',job.id,'principalId',principal.id,
  'scopeHash',p.approved_hash,'scopeApprovalEventId',approval.id,'scopeApprovedAt',approval.created_at,'blockEventId',blocked.id,
  'scopedFailures',failures,'failureLimit',2,'attemptsPreserved',job.attempts,'callsPreserved',calls,
  'sourceStateHash',encode(sha256(convert_to(project_canonical(jsonb_build_array(p,manager,job,principal,authority,approval,blocked,calls)),'UTF8')),'hex'));
END $function$;
REVOKE ALL ON FUNCTION public.project_org_approved_management_retry(uuid,uuid) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.project_org_approved_management_retry(uuid,uuid) TO service_role;
CREATE UNIQUE INDEX project_approved_management_one_resume ON project_events(project_id,(data->>'sourceAssignmentId'))
 WHERE event='resume' AND data->>'recovery'='approved-management-retry';
CREATE TRIGGER project_approved_management_resume_immutable BEFORE UPDATE OR DELETE ON project_events
 FOR EACH ROW WHEN (old.event='resume' AND old.data->>'recovery'='approved-management-retry') EXECUTE FUNCTION project_org_change_immutable();
-- Existing assignment payload checkpoints retain the paid output before any
-- command parsing. This never authorizes replay, another call, or a decision.
CREATE FUNCTION public.checkpoint_mission_management_response(p_id uuid,p_lease uuid,p_call uuid,p_request_hash text,p_response jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE job mission_assignments; manager agent_missions; p work_projects; call mission_calls;
 principal project_organization_nodes; checkpoint jsonb;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 SELECT * INTO job FROM mission_assignments WHERE id=p_id FOR UPDATE;
 SELECT * INTO manager FROM agent_missions WHERE id=job.mission_id FOR UPDATE;
 SELECT * INTO p FROM work_projects WHERE id=manager.project_id FOR UPDATE;
 SELECT * INTO call FROM mission_calls WHERE id=p_call;
 SELECT node.* INTO principal FROM project_organization_nodes node JOIN project_organization_assignments binding ON binding.node_id=node.id
  WHERE binding.assignment_id=job.id AND binding.contract_hash=encode(sha256(convert_to(project_canonical(node.acceptance),'UTF8')),'hex');
 IF NOT coalesce((job.status='running' AND job.role='work' AND job.lease=p_lease AND p_lease IS NOT NULL AND job.lease_until>now()
  AND manager.status='running' AND manager.project_kind='management' AND manager.deadline>now()
  AND manager.project_evidence->>'organizationNodeId'=principal.id::text AND job.agent_id=principal.agent_id
  AND job.payload->>'organizationNodeId'=principal.id::text AND principal.project_id=p.id
  AND principal.kind IN ('project_director','manager') AND principal.status='active' AND principal.deadline>now()
  AND p.organization_version=1 AND p.status='running' AND p.active_mission_id=manager.id AND p.deadline>now()
  AND NOT project_provider_mode(p.id) AND NOT EXISTS(SELECT 1 FROM benchmark_budget_accounts WHERE developer_project_id=p.id)
  AND EXISTS(SELECT 1 FROM project_organization_authority a WHERE a.project_id=p.id AND a.autonomous_execution
   AND a.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
   AND standalone_authorize_scope(a.owner_id,p.actor_id,p.chat_id))
  AND call.job_id=job.id AND call.lease=p_lease AND call.status='completed' AND call.actual_tokens>0 AND call.reserved_tokens>0
  AND call.organization_exposure_microusd IS NOT NULL
  AND call.provider_receipt->>'version'='1' AND call.provider_receipt#>>'{receipt,operation}'='execution'
  AND call.provider_receipt#>>'{receipt,responseStatus}'='completed'
  AND p_request_hash~'^[a-f0-9]{64}$' AND jsonb_typeof(p_response)='object' AND octet_length(p_response::text)<=1048576
  AND jsonb_typeof(p_response->'text')='string' AND jsonb_typeof(p_response->'output')='array' AND jsonb_typeof(p_response->'usage')='object'
  AND p_response->>'hash'=encode(sha256(convert_to(p_response->>'text','UTF8')),'hex')
  AND p_response->>'callId'=p_call::text AND p_response->>'requestHash'=p_request_hash
  AND p_response->>'status'='completed' AND length(p_response->>'responseId')>0 AND length(p_response->>'requestId')>0
  AND p_response->>'responseId'=call.provider_receipt#>>'{receipt,id}'
  AND p_response->>'requestId'=call.provider_receipt#>>'{receipt,requestId}'
  AND p_response->>'provider'=call.provider_receipt#>>'{receipt,provider}'
  AND p_response->>'model'=call.provider_receipt#>>'{receipt,model}'
  AND call.model=(p_response->>'provider')||':'||(p_response->>'model')
  AND p_response->'usage'=call.provider_receipt#>'{receipt,usage}' AND (p_response#>>'{usage,total_tokens}')::integer=call.actual_tokens
 ),false) THEN RETURN false;END IF;
 checkpoint:=jsonb_build_object('callId',p_call,'requestHash',p_request_hash,'response',p_response);
 IF job.payload ? 'managementModelCheckpoint' THEN RETURN job.payload->'managementModelCheckpoint'=checkpoint;END IF;
 UPDATE mission_assignments SET payload=payload||jsonb_build_object('managementModelCheckpoint',checkpoint) WHERE id=job.id;
 RETURN true;
END $function$;
REVOKE ALL ON FUNCTION public.checkpoint_mission_management_response(uuid,uuid,uuid,text,jsonb) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.checkpoint_mission_management_response(uuid,uuid,uuid,text,jsonb) TO service_role;
DO $patch$
DECLARE body text;anchor text;
BEGIN
 body:=pg_get_functiondef('public.project_smart_metadata_guard()'::regprocedure);
 anchor:=$old$new.payload->'reviewModelCheckpoint' is distinct from old.payload->'reviewModelCheckpoint'$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected management response metadata guard';END IF;
 EXECUTE replace(body,anchor,anchor||$new$ or new.payload->'managementModelCheckpoint' is distinct from old.payload->'managementModelCheckpoint'$new$);
 body:=pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure);
 anchor:=$old$(not project_provider_mode(p.id) or p.phase<>'development' or p.approved_hash is null or created_at>=coalesce((select max(s.approved_at) from project_scope_ratification_approvals s where s.project_id=p.id and s.scope_hash=p.approved_hash),'-infinity'::timestamptz))$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected approved management retry epoch';END IF;
 body:=replace(body,anchor,$new$(case when project_provider_mode(p.id) then
  (p.phase<>'development' or p.approved_hash is null or created_at>=coalesce((select max(s.approved_at) from project_scope_ratification_approvals s where s.project_id=p.id and s.scope_hash=p.approved_hash),'-infinity'::timestamptz))
  else (p.phase<>'development' or p.approved_hash is null or created_at>=coalesce((select min(e.created_at) from project_events e
   where e.project_id=p.id and e.event='approve' and e.data->>'approval_hash'=p.approved_hash and p.approved_hash=p.approval_hash
    and e.data->>'previous_status'='awaiting_approval'),'-infinity'::timestamptz)) end)
 and (project_provider_mode(p.id) or not project_management_context_preparation_failed(agent_missions.id))$new$);
 EXECUTE body;
 body:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
 anchor:=$old$ if p_action='status' then return to_jsonb(p);end if;$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected approved management retry controller';END IF;
 body:=replace(body,anchor,anchor||$new$
 if p_action='resume' and p.status='blocked' and p.phase='development' and p_hash is null then
  declare approved_retry jsonb;
  begin
  approved_retry:=project_org_approved_management_retry(p.id,p.active_mission_id);
  if approved_retry is not null then
   -- Resume the existing scheduler, not the failed assignment. Its recorded
   -- first decision and all provider charges remain immutable checkpoints.
   insert into project_events(project_id,event,data) values(p.id,'resume',approved_retry||jsonb_build_object(
    'recovery','approved-management-retry','previous_status',p.status,'ownerId',(select owner_id from project_organization_authority where project_id=p.id),
    'deadline',p.deadline,'maxMissions',p.max_missions,'tokenAllowance',p.token_allowance,'maxCodingJobs',p.max_cycles));
   update work_projects set status='running',detail='Resuming the remaining approved-scope management decision; historical attempts and charges are preserved.',updated_at=now() where id=p.id;
   select * into p from work_projects where id=p.id;perform project_publish(p.id,p.detail);return to_jsonb(p);
  end if;
  end;
 end if;
$new$);
 EXECUTE body;
END $patch$;
COMMIT;
