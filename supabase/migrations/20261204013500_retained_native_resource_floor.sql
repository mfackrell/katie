-- A resource amendment preserves an existing native call ceiling. A smaller
-- requested ceiling does not revoke already-granted calls or require inference.
-- Retain the paid command verbatim and use the existing retained-package path.
BEGIN;
DO $patch$
DECLARE body text;anchor text;
BEGIN
 body:=pg_get_functiondef('public.project_org_repair_native_package(uuid,uuid,jsonb)'::regprocedure);
 anchor:=$old$ proof:=project_org_package_native_capacity(p_job,p_lease,(command->>'packageId')::uuid);$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected native repair principal boundary';END IF;
 body:=replace(body,anchor,' PERFORM project_org_principal(p_job,p_lease);'||chr(10)||anchor);
 anchor:=$old$ native_calls:=(resources->>'developmentCalls')::bigint;$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected native cumulative call projection';END IF;
 body:=replace(body,anchor,$new$ native_calls:=greatest((resources->>'developmentCalls')::bigint,(proof#>>'{current,nativeCalls}')::bigint);$new$);
 anchor:=$old$ OR native_calls<=(proof#>>'{usage,calls}')::bigint$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected native requested call admission';END IF;
 EXECUTE replace(body,anchor,$new$ OR (resources->>'developmentCalls')::bigint<=(proof#>>'{usage,calls}')::bigint$new$);

 -- This inspection branch writes nothing. Its only caller-visible extension is
 -- the exact blocked current manager with a retained paid capacity rejection.
 body:=pg_get_functiondef('public.project_org_package_native_capacity(uuid,uuid,uuid)'::regprocedure);
 anchor:='remaining_money numeric;rate numeric;source_hash text;';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected native capacity declarations';END IF;
 body:=replace(body,anchor,anchor||' inspecting boolean:=false; source_job mission_assignments;');
 anchor:=' n:=project_org_principal(p_job,p_lease);';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected native capacity principal';END IF;
 body:=replace(body,anchor,$new$
 IF p_lease IS NULL THEN
  SELECT job.* INTO source_job FROM mission_assignments job JOIN agent_missions manager ON manager.id=job.mission_id
   JOIN work_projects project ON project.id=manager.project_id AND project.active_mission_id=manager.id
   WHERE job.id=p_job AND job.status='failed' AND job.attempts=1 AND job.lease IS NULL AND job.lease_until IS NULL
    AND job.payload ? 'managementModelCheckpoint' AND job.result#>>'{managementCommandRejection,code}'='native_package_resources'
    AND job.result#>>'{managementCommandRejection,action}'='repair_package' AND manager.status='blocked'
    AND manager.project_kind='management' AND manager.deadline>now() AND project.status='blocked' AND project.deadline>now();
  SELECT principal.* INTO n FROM project_organization_nodes principal JOIN project_organization_assignments binding ON binding.node_id=principal.id
   WHERE binding.assignment_id=source_job.id AND principal.agent_id=source_job.agent_id
    AND principal.kind IN ('project_director','manager') AND principal.status='active' AND principal.deadline>now()
    AND binding.contract_hash=encode(sha256(convert_to(project_canonical(principal.acceptance),'UTF8')),'hex');
  IF source_job.id IS NULL OR n.id IS NULL THEN RETURN NULL;END IF;
  inspecting:=true;
 ELSE n:=project_org_principal(p_job,p_lease);END IF;
$new$);
 anchor:=$old$AND p.status='running'$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected native capacity project state';END IF;
 body:=replace(body,anchor,$new$AND (p.status='running' AND NOT inspecting OR p.status='blocked' AND inspecting)$new$);
 anchor:=$old$AND manager.status='running' AND manager.project_evidence->>'previousMissionId'=m.id::text)$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected native capacity source manager';END IF;
 EXECUTE replace(body,anchor,$new$AND (manager.status='running' AND NOT inspecting OR manager.status='blocked' AND inspecting)
    AND manager.project_evidence->>'previousMissionId'=m.id::text)$new$);
END $patch$;

CREATE FUNCTION public.project_org_retained_native_resource_proposal(p_project uuid,p_source uuid,p_job uuid DEFAULT NULL,p_lease uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE p work_projects;source mission_assignments;manager agent_missions;principal project_organization_nodes;
 checkpoint jsonb;proposal jsonb;command jsonb;resources jsonb;capacity jsonb;calls jsonb;authority project_organization_authority;
 receipt project_events;blocked project_events;failures bigint;ledger_hash text;proof_hash text;
BEGIN
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 SELECT * INTO source FROM mission_assignments WHERE id=p_source;
 SELECT * INTO manager FROM agent_missions WHERE id=source.mission_id AND project_id=p.id;
 SELECT node.* INTO principal FROM project_organization_nodes node JOIN project_organization_assignments binding ON binding.node_id=node.id
  WHERE binding.assignment_id=source.id AND binding.contract_hash=encode(sha256(convert_to(project_canonical(node.acceptance),'UTF8')),'hex');
 SELECT * INTO authority FROM project_organization_authority WHERE project_id=p.id;
 SELECT * INTO receipt FROM project_events WHERE project_id=p.id AND event='resume' AND data->>'recovery'='deterministic-package-commissioning'
  AND data->>'operation'='native-package-resource-repair' AND data->>'sourceAssignmentId'=source.id::text;
 SELECT * INTO blocked FROM project_events WHERE project_id=p.id AND event='block' AND created_at>=source.updated_at
  AND data->>'detail'='Project management cannot achieve its objective within bounded retry authority' ORDER BY created_at DESC,id DESC LIMIT 1;
 checkpoint:=source.payload->'managementModelCheckpoint';
 BEGIN proposal:=(checkpoint#>>'{response,text}')::jsonb;EXCEPTION WHEN invalid_text_representation THEN RETURN NULL;END;
 command:=proposal#>'{commands,0}';resources:=command->'resources';
 IF NOT coalesce((p.organization_version=1 AND p.phase='development' AND p.deadline>now() AND NOT project_provider_mode(p.id)
  AND p.approved_hash=p.approval_hash AND p.approved_hash IS NOT NULL
  AND ((p.status='blocked' AND p.active_mission_id=manager.id AND p.lease IS NULL AND p.lease_until IS NULL
    AND receipt.id IS NULL AND p_job IS NULL AND p_lease IS NULL)
   OR (p.status='running' AND receipt.id IS NOT NULL AND p_job IS NOT NULL AND p_lease IS NOT NULL))
  AND blocked.id IS NOT NULL AND authority.autonomous_execution
  AND authority.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
  AND standalone_authorize_scope(authority.owner_id,p.actor_id,p.chat_id)
  AND source.status='failed' AND source.role='work' AND source.job_key='plan' AND source.attempts=1
  AND source.lease IS NULL AND source.lease_until IS NULL AND source.agent_id=principal.agent_id
  AND source.payload-'managementModelCheckpoint'=jsonb_build_object('organizationNodeId',principal.id)
  AND source.result#>>'{managementCommandRejection,code}'='native_package_resources'
  AND source.result#>>'{managementCommandRejection,action}'='repair_package'
  AND source.result#>>'{managementCommandRejection,responseCheckpoint,hash}'=checkpoint#>>'{response,hash}'
  AND source.detail='Native capacity correction must fit current delegated bounds and the measured request with protected reserves'
  AND source.result->>'detail'=source.detail AND manager.detail=source.detail
  AND manager.status='blocked' AND manager.project_kind='management' AND manager.result IS NULL AND manager.deadline>now()
  AND manager.project_evidence->>'organizationNodeId'=principal.id::text
  AND manager.project_evidence->>'previousMissionId'~'^[a-f0-9-]{36}$'
  AND manager.calls=1 AND manager.routing_calls BETWEEN 1 AND 2 AND manager.actual_tokens=manager.reserved_tokens
  AND principal.project_id=p.id AND principal.kind IN ('project_director','manager') AND principal.status='active' AND principal.decision_needed AND principal.deadline>now()
  AND EXISTS(SELECT 1 FROM managed_agents agent JOIN LATERAL jsonb_array_elements(manager.team) member ON member->>'id'=agent.id::text
   WHERE agent.id=principal.agent_id AND NOT agent.archived AND member->'config'=agent.config AND (member->>'version')::integer=agent.version)
  AND jsonb_typeof(proposal)='object' AND proposal-'commands'='{}'::jsonb
  AND jsonb_typeof(proposal->'commands')='array' AND jsonb_array_length(proposal->'commands')=1
  AND command->>'action'='repair_package' AND command-'action'-'packageId'-'resources'='{}'::jsonb
  AND jsonb_typeof(resources)='object' AND resources-'previousContractHash'-'previousPackageHash'-'developmentTokens'-'developmentCalls'-'packageTokens'-'reason'='{}'::jsonb
  AND checkpoint#>>'{response,hash}'=encode(sha256(convert_to(checkpoint#>>'{response,text}','UTF8')),'hex')
  AND checkpoint->>'requestHash'=checkpoint#>>'{response,requestHash}' AND checkpoint->>'requestHash'~'^[a-f0-9]{64}$'
  AND checkpoint->>'callId'=checkpoint#>>'{response,callId}' AND checkpoint#>>'{response,status}'='completed'
  AND NOT EXISTS(SELECT 1 FROM project_organization_decisions WHERE assignment_id=source.id)
  AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE decision_assignment=source.id)
 ),false) THEN RETURN NULL;END IF;
 SELECT count(*) INTO failures FROM agent_missions failed WHERE failed.project_id=p.id AND failed.project_kind='management'
  AND failed.status IN ('blocked','stopped') AND failed.project_evidence->>'organizationNodeId'=principal.id::text
  AND failed.project_evidence->>'previousMissionId'=manager.project_evidence->>'previousMissionId';
 IF failures NOT BETWEEN 1 AND 2 THEN RETURN NULL;END IF;
 SELECT jsonb_agg(to_jsonb(call) ORDER BY call.id) INTO calls FROM mission_calls call WHERE call.job_id=source.id;
 IF jsonb_array_length(calls)<>manager.calls+manager.routing_calls
  OR manager.actual_tokens<>(SELECT sum(actual_tokens) FROM mission_calls WHERE job_id=source.id)
  OR NOT EXISTS(SELECT 1 FROM mission_calls call WHERE call.id::text=checkpoint->>'callId' AND call.job_id=source.id
   AND call.provider_receipt#>>'{receipt,operation}'='execution'
   AND call.provider_receipt#>>'{receipt,id}'=checkpoint#>>'{response,responseId}'
   AND call.provider_receipt#>>'{receipt,requestId}'=checkpoint#>>'{response,requestId}'
   AND call.provider_receipt#>>'{receipt,provider}'=checkpoint#>>'{response,provider}'
   AND call.provider_receipt#>>'{receipt,model}'=checkpoint#>>'{response,model}'
   AND call.provider_receipt#>'{receipt,usage}'=checkpoint#>'{response,usage}')
  OR EXISTS(SELECT 1 FROM mission_calls call WHERE call.job_id=source.id AND NOT coalesce((call.status='completed'
   AND call.actual_tokens>0 AND call.reserved_tokens>0 AND call.organization_exposure_microusd IS NOT NULL
   AND call.provider_receipt->>'version'='1' AND call.provider_receipt#>>'{receipt,responseStatus}'='completed'
   AND call.model=(call.provider_receipt#>>'{receipt,provider}')||':'||(call.provider_receipt#>>'{receipt,model}')
   AND length(call.provider_receipt#>>'{receipt,id}')>0 AND length(call.provider_receipt#>>'{receipt,requestId}')>0
   AND (call.provider_receipt#>>'{receipt,usage,total_tokens}')::bigint=call.actual_tokens
   AND EXISTS(SELECT 1 FROM mission_calls peer WHERE peer.job_id=source.id AND peer.lease=call.lease
    AND peer.provider_receipt#>>'{receipt,operation}'<>call.provider_receipt#>>'{receipt,operation}')),false))
 THEN RETURN NULL;END IF;
 capacity:=project_org_package_native_capacity(coalesce(p_job,source.id),p_lease,(command->>'packageId')::uuid);
 IF capacity IS NULL OR capacity->>'scopeHash'<>p.approved_hash
  OR resources->>'previousContractHash' IS DISTINCT FROM capacity->>'developmentContractHash'
  OR resources->>'previousPackageHash' IS DISTINCT FROM capacity->>'packageContractHash'
  OR coalesce(resources->>'developmentCalls','')!~'^[1-9][0-9]{0,8}$'
  OR coalesce(resources->>'developmentTokens','')!~'^[1-9][0-9]{0,8}$'
  OR coalesce(resources->>'packageTokens','')!~'^[1-9][0-9]{0,8}$'
  OR jsonb_typeof(resources->'developmentCalls')<>'number' OR jsonb_typeof(resources->'developmentTokens')<>'number' OR jsonb_typeof(resources->'packageTokens')<>'number'
  OR length(trim(coalesce(resources->>'reason',''))) NOT BETWEEN 1 AND 2000
 THEN RETURN NULL;END IF;
 -- Only the already-granted call ceiling is retained. Every explicit new token
 -- allocation must still be monotone and within the current delegated bounds.
 IF (resources->>'developmentCalls')::bigint<=(capacity#>>'{usage,calls}')::bigint
  OR (resources->>'developmentCalls')::bigint>=(capacity#>>'{current,nativeCalls}')::bigint
  OR (resources->>'developmentTokens')::bigint<=(capacity#>>'{current,developmentTokens}')::bigint
  OR (resources->>'developmentTokens')::bigint>(capacity#>>'{bounds,maxDevelopmentTokens}')::bigint
  OR (resources->>'packageTokens')::bigint<(capacity#>>'{current,packageTokens}')::bigint
  OR (resources->>'packageTokens')::bigint>(capacity#>>'{bounds,maxPackageTokens}')::bigint
  OR (resources->>'packageTokens')::bigint<(resources->>'developmentTokens')::bigint+(capacity#>>'{reserves,completionTokens}')::bigint
  OR (SELECT mission_id::text FROM mission_assignments WHERE id=(capacity->>'taskId')::uuid) IS DISTINCT FROM manager.project_evidence->>'previousMissionId'
  OR (SELECT count(*) FROM agent_missions WHERE project_id=p.id)>p.max_missions
  OR (p_job IS NULL AND (SELECT count(*) FROM agent_missions WHERE project_id=p.id)>=p.max_missions)
 THEN RETURN NULL;END IF;
 SELECT encode(sha256(convert_to(project_canonical(jsonb_agg(to_jsonb(call) ORDER BY call.id)),'UTF8')),'hex') INTO ledger_hash
  FROM mission_calls call JOIN mission_assignments job ON job.id=call.job_id JOIN agent_missions mission ON mission.id=job.mission_id WHERE mission.project_id=p.id;
 proof_hash:=encode(sha256(convert_to(project_canonical(jsonb_build_object('source',source,'manager',manager,'calls',calls,
  'authority',authority,'principal',to_jsonb(principal)-'decision_needed','block',blocked,'capacitySourceStateHash',capacity->>'sourceStateHash',
  'ledgerHash',ledger_hash,'scopeHash',p.approved_hash,'limits',jsonb_build_array(p.token_allowance,p.max_cycles,p.max_missions,p.deadline))),'UTF8')),'hex');
 RETURN jsonb_build_object('operation','native-package-resource-repair','projectId',p.id,'sourceAssignmentId',source.id,
  'principalId',principal.id,'developmentMissionId',manager.project_evidence->>'previousMissionId','packageId',command->>'packageId',
  'taskId',capacity->>'taskId','scopeHash',p.approved_hash,'responseHash',checkpoint#>>'{response,hash}',
  'sourceStateHash',proof_hash,'capacitySourceStateHash',capacity->>'sourceStateHash','scopedFailures',failures,'failureLimit',2,
  'currentCallFloor',capacity#>'{current,nativeCalls}','rawRequestedCalls',resources->'developmentCalls','commands',proposal->'commands');
END $function$;
REVOKE ALL ON FUNCTION public.project_org_retained_native_resource_proposal(uuid,uuid,uuid,uuid) FROM public,anon,authenticated,service_role;

DO $patch$
DECLARE body text;anchor text;
BEGIN
 body:=pg_get_functiondef('public.project_org_retained_package_proposal(uuid,uuid)'::regprocedure);
 anchor:=' SELECT * INTO p FROM work_projects WHERE id=p_project;';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained package proposal entry';END IF;
 EXECUTE replace(body,anchor,$new$
 IF EXISTS(SELECT 1 FROM mission_assignments WHERE id=p_source
  AND result#>>'{managementCommandRejection,code}'='native_package_resources') THEN
  RETURN project_org_retained_native_resource_proposal(p_project,p_source);
 END IF;
$new$||anchor);

 body:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
 anchor:=$old$update work_projects set status='running',active_mission_id=null,
     detail='Commissioning the retained paid package command without further management inference.',updated_at=now() where id=p.id;$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained package resume transition';END IF;
 EXECUTE replace(body,anchor,$new$update work_projects set status='running',active_mission_id=CASE
      WHEN retained_package->>'operation'='native-package-resource-repair' THEN (retained_package->>'developmentMissionId')::uuid ELSE NULL END,
     detail='Executing the retained paid package command without further management inference.',updated_at=now() where id=p.id;$new$);

 body:=pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure);
 anchor:=$old$and e.data->>'principalId'=n.id::text and previous_mid is null
  and not exists(select 1 from project_work_packages where project_id=p.id)$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained package scheduler marker';END IF;
 EXECUTE replace(body,anchor,$new$and e.data->>'principalId'=n.id::text
  and ((e.data->>'operation' IS NULL AND previous_mid IS NULL AND NOT EXISTS(SELECT 1 FROM project_work_packages WHERE project_id=p.id))
   OR (e.data->>'operation'='native-package-resource-repair' AND previous_mid::text=e.data->>'developmentMissionId'
    AND EXISTS(SELECT 1 FROM project_work_packages package WHERE package.id::text=e.data->>'packageId'
     AND package.project_id=p.id AND package.manager_id=n.id AND package.scope_hash=p.approved_hash AND package.status IN ('review','rejected'))))$new$);

 body:=pg_get_functiondef('public.project_org_retained_package_commands(uuid,uuid)'::regprocedure);
 anchor:=$old$ IF NOT coalesce((receipt.id IS NOT NULL AND m.id=p.active_mission_id AND m.project_kind='management'$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained package command proof';END IF;
 EXECUTE replace(body,anchor,$new$
 IF receipt.data->>'operation'='native-package-resource-repair' THEN
  IF NOT coalesce((m.id=p.active_mission_id AND m.project_kind='management'
   AND m.project_evidence=jsonb_build_object('organizationNodeId',principal.id,'previousMissionId',receipt.data->>'developmentMissionId')
   AND m.calls=0 AND m.routing_calls=0 AND m.actual_tokens=0 AND m.reserved_tokens=0
   AND job.payload=jsonb_build_object('organizationNodeId',principal.id,'deterministicPackageCommissioning',
    jsonb_build_object('receiptId',receipt.id,'sourceAssignmentId',receipt.data->>'sourceAssignmentId'))
   AND job.attempts=1 AND job.result IS NULL
   AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=job.id)
   AND NOT EXISTS(SELECT 1 FROM project_organization_decisions WHERE assignment_id=job.id)
   AND NOT EXISTS(SELECT 1 FROM mission_assignments other WHERE other.mission_id<>m.id
    AND other.payload#>>'{deterministicPackageCommissioning,receiptId}'=receipt.id::text)),false) THEN RETURN NULL;END IF;
  proof:=project_org_retained_native_resource_proposal(p.id,(receipt.data->>'sourceAssignmentId')::uuid,p_job,p_lease);
  IF proof IS NULL OR proof IS DISTINCT FROM receipt.data-'recovery'-'previous_status'-'ownerId'-'deadline'-'maxMissions'-'tokenAllowance'-'maxCodingJobs'
  THEN RETURN NULL;END IF;
  RETURN proof;
 END IF;
$new$||anchor);

 -- Trusted application code attaches one existing authenticated lifecycle
 -- proposal. Nothing else in the paid raw command may be changed.
 body:=pg_get_functiondef('public.project_org_decide(uuid,uuid,jsonb)'::regprocedure);
 anchor:='proof->''commands'' IS DISTINCT FROM p_commands';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained decision exact-command guard';END IF;
 EXECUTE replace(body,anchor,$new$proof->'commands' IS DISTINCT FROM (CASE WHEN proof->>'operation'='native-package-resource-repair'
   AND jsonb_array_length(p_commands)=1 THEN jsonb_set(p_commands,'{0,resources}',(p_commands#>'{0,resources}')-'proposalId') ELSE p_commands END)$new$);
 body:=pg_get_functiondef('public.project_package_command(uuid,uuid,jsonb)'::regprocedure);
 anchor:='retained->''commands'' is distinct from jsonb_build_array(c)';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained package helper guard';END IF;
 EXECUTE replace(body,anchor,$new$retained->'commands' is distinct from jsonb_build_array(CASE WHEN retained->>'operation'='native-package-resource-repair'
    THEN jsonb_set(c,'{resources}',(c->'resources')-'proposalId') ELSE c END)$new$);
 body:=pg_get_functiondef('public.project_org_decide_hierarchy(uuid,uuid,jsonb)'::regprocedure);
 anchor:=$old$or not exists(select 1 from project_work_packages w where w.commissioned_by=p_job
    and (select count(*) from project_worker_contracts c where c.package_id=w.id)=3)$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained package completion guard';END IF;
 EXECUTE replace(body,anchor,$new$or not (exists(select 1 from project_work_packages w where w.commissioned_by=p_job
    and (select count(*) from project_worker_contracts c where c.package_id=w.id)=3)
   OR EXISTS(SELECT 1 FROM project_events amendment JOIN project_events receipt ON receipt.project_id=amendment.project_id
    JOIN mission_assignments marked ON marked.id=p_job AND marked.payload#>>'{deterministicPackageCommissioning,receiptId}'=receipt.id::text
    JOIN benchmark_native_spending_approvals fresh ON fresh.project_id=amendment.project_id
     AND fresh.developer_authority#>>'{packageResourceAmendment,decisionAssignmentId}'=p_job::text
    WHERE amendment.project_id=p.id AND amendment.event='worker_resource_amended'
     AND amendment.data->>'kind'='ordinary-package-native-capacity-v1' AND amendment.data->>'decisionAssignmentId'=p_job::text
     AND receipt.event='resume' AND receipt.data->>'recovery'='deterministic-package-commissioning'
     AND receipt.data->>'operation'='native-package-resource-repair'
     AND amendment.data->>'assignmentId'=receipt.data->>'taskId' AND fresh.task_id::text=receipt.data->>'taskId'
     AND amendment.data->>'sourceStateHash'=receipt.data->>'capacitySourceStateHash'))$new$);
END $patch$;
COMMIT;
