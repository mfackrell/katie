-- A transient authenticated read failure consumes the existing job retry, not
-- another management decision. Keep its paid command and failure immutable.
BEGIN;
CREATE FUNCTION public.project_org_retained_transport_failure(result jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $function$
 SELECT coalesce(jsonb_typeof(result)='object' AND result-'detail'-'diagnostic'='{}'::jsonb
  AND jsonb_typeof(result->'detail')='string' AND length(result->>'detail') BETWEEN 1 AND 600
  AND result->'diagnostic'=jsonb_build_object('stage','work','errorType','HttpError',
   'httpStatus',result#>'{diagnostic,httpStatus}','acceptedIssue',false)
  AND result#>'{diagnostic,httpStatus}' IN ('429'::jsonb,'500'::jsonb,'502'::jsonb,'503'::jsonb,'504'::jsonb),false)
$function$;
REVOKE ALL ON FUNCTION public.project_org_retained_transport_failure(jsonb) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.project_org_retained_transport_failure(jsonb) TO service_role;

CREATE UNIQUE INDEX project_retained_package_one_transport_retry ON public.project_events(project_id,(data->>'assignmentId'))
 WHERE event='retained_package_transport_retry';
CREATE TRIGGER project_retained_package_transport_immutable BEFORE UPDATE OR DELETE ON public.project_events
 FOR EACH ROW WHEN(old.event='retained_package_transport_retry') EXECUTE FUNCTION public.project_org_change_immutable();

DO $patch$
DECLARE body text;anchor text;
BEGIN
 -- Permit read-only inspection of the exact current failed marked assignment.
 -- The mutating resource helper independently requires a live principal lease.
 body:=pg_get_functiondef('public.project_org_package_native_capacity(uuid,uuid,uuid)'::regprocedure);
 anchor:=$old$AND job.payload ? 'managementModelCheckpoint' AND job.result#>>'{managementCommandRejection,code}'='native_package_resources'
    AND job.result#>>'{managementCommandRejection,action}'='repair_package' AND manager.status='blocked'$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained capacity inspection';END IF;
 EXECUTE replace(body,anchor,$new$AND ((job.payload ? 'managementModelCheckpoint' AND job.result#>>'{managementCommandRejection,code}'='native_package_resources'
    AND job.result#>>'{managementCommandRejection,action}'='repair_package')
   OR (project_org_retained_transport_failure(job.result) AND manager.calls=0 AND manager.routing_calls=0
    AND manager.actual_tokens=0 AND manager.reserved_tokens=0
    AND EXISTS(SELECT 1 FROM project_events receipt WHERE receipt.id::text=job.payload#>>'{deterministicPackageCommissioning,receiptId}'
     AND receipt.project_id=project.id AND receipt.event='resume' AND receipt.data->>'recovery'='deterministic-package-commissioning'
     AND receipt.data->>'operation'='native-package-resource-repair'
     AND receipt.data->>'sourceAssignmentId'=job.payload#>>'{deterministicPackageCommissioning,sourceAssignmentId}')
    AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=job.id)
    AND NOT EXISTS(SELECT 1 FROM project_organization_decisions WHERE assignment_id=job.id)))
   AND manager.status='blocked'$new$);

 body:=pg_get_functiondef('public.project_org_retained_native_resource_proposal(uuid,uuid,uuid,uuid)'::regprocedure);
 anchor:=$old$AND data->>'detail'='Project management cannot achieve its objective within bounded retry authority' ORDER BY created_at DESC,id DESC LIMIT 1;$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained source block';END IF;
 body:=replace(body,anchor,$new$AND data->>'detail'='Project management cannot achieve its objective within bounded retry authority'
  AND (receipt.id IS NULL OR created_at<=receipt.created_at) ORDER BY created_at DESC,id DESC LIMIT 1;$new$);
 anchor:=$old$OR (p.status='running' AND receipt.id IS NOT NULL AND p_job IS NOT NULL AND p_lease IS NOT NULL))$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained source state';END IF;
 body:=replace(body,anchor,$new$OR (p.status='running' AND receipt.id IS NOT NULL AND p_job IS NOT NULL AND p_lease IS NOT NULL)
   OR (p.status='blocked' AND receipt.id IS NOT NULL AND p_job IS NOT NULL AND p_lease IS NULL
    AND p.lease IS NULL AND p.lease_until IS NULL
    AND EXISTS(SELECT 1 FROM mission_assignments retry JOIN agent_missions current_manager ON current_manager.id=retry.mission_id
     WHERE retry.id=p_job AND current_manager.id=p.active_mission_id AND current_manager.status='blocked'
      AND retry.status='failed' AND retry.attempts=1 AND retry.lease IS NULL AND retry.lease_until IS NULL
      AND retry.payload#>>'{deterministicPackageCommissioning,receiptId}'=receipt.id::text
      AND project_org_retained_transport_failure(retry.result)
      AND current_manager.calls=0 AND current_manager.routing_calls=0 AND current_manager.actual_tokens=0 AND current_manager.reserved_tokens=0
      AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=retry.id)
      AND NOT EXISTS(SELECT 1 FROM project_organization_decisions WHERE assignment_id=retry.id))))$new$);
 anchor:=$old$AND failed.project_evidence->>'previousMissionId'=manager.project_evidence->>'previousMissionId';$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained paid failure count';END IF;
 EXECUTE replace(body,anchor,$new$AND failed.project_evidence->>'previousMissionId'=manager.project_evidence->>'previousMissionId'
  AND NOT EXISTS(SELECT 1 FROM mission_assignments retry WHERE retry.id=p_job AND retry.mission_id=failed.id
   AND retry.payload#>>'{deterministicPackageCommissioning,receiptId}'=receipt.id::text
   AND project_org_retained_transport_failure(retry.result) AND retry.attempts=1
   AND failed.calls=0 AND failed.routing_calls=0 AND failed.actual_tokens=0 AND failed.reserved_tokens=0
   AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=retry.id)
   AND NOT EXISTS(SELECT 1 FROM project_organization_decisions WHERE assignment_id=retry.id));$new$);

 body:=pg_get_functiondef('public.project_org_retained_package_commands(uuid,uuid)'::regprocedure);
 anchor:=' principal:=project_org_principal(p_job,p_lease);';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained principal entry';END IF;
 body:=replace(body,anchor,$new$
 IF p_lease IS NULL THEN
  SELECT node.* INTO principal FROM project_organization_nodes node
   JOIN project_organization_assignments binding ON binding.node_id=node.id
   JOIN mission_assignments retry ON retry.id=binding.assignment_id AND retry.agent_id=node.agent_id
   JOIN agent_missions current_manager ON current_manager.id=retry.mission_id
   JOIN work_projects project ON project.id=current_manager.project_id AND project.id=node.project_id AND project.active_mission_id=current_manager.id
   WHERE retry.id=p_job AND retry.status='failed' AND retry.attempts=1 AND retry.lease IS NULL AND retry.lease_until IS NULL
    AND project_org_retained_transport_failure(retry.result) AND current_manager.status='blocked' AND current_manager.deadline>now()
    AND project.status='blocked' AND project.deadline>now() AND project.lease IS NULL AND project.lease_until IS NULL
    AND node.status='active' AND node.decision_needed AND node.deadline>now()
    AND binding.contract_hash=encode(sha256(convert_to(project_canonical(node.acceptance),'UTF8')),'hex')
    AND NOT EXISTS(SELECT 1 FROM project_events event WHERE event.project_id=project.id AND event.event='retained_package_transport_retry'
     AND event.data->>'assignmentId'=retry.id::text);
  IF principal.id IS NULL THEN RETURN NULL;END IF;
 ELSE principal:=project_org_principal(p_job,p_lease);END IF;
$new$);
 anchor:=$old$AND job.attempts=1 AND job.result IS NULL
   AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=job.id)$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected native retained attempt guard';END IF;
 EXECUTE replace(body,anchor,$new$AND ((p_lease IS NOT NULL AND job.attempts=1 AND job.result IS NULL)
    OR (p_lease IS NULL AND job.attempts=1 AND project_org_retained_transport_failure(job.result)
     AND NOT EXISTS(SELECT 1 FROM benchmark_lifecycle_proposals offer WHERE offer.project_id=p.id
      AND offer.task_id::text=receipt.data->>'taskId' AND offer.created_at>=m.created_at
      AND NOT EXISTS(SELECT 1 FROM benchmark_native_spending_approvals frozen JOIN agent_tasks task ON task.id=frozen.task_id
       WHERE frozen.project_id=offer.project_id AND frozen.task_id=offer.task_id AND frozen.developer_proposal_id=offer.id
        AND frozen.id::text=task.external->>'developerApprovalId' AND frozen.developer_authority IS NOT NULL
        AND frozen.consumed_at IS NOT NULL AND frozen.revoked_at IS NULL)))
    OR (p_lease IS NOT NULL AND job.attempts=2 AND project_org_retained_transport_failure(job.result)
     AND EXISTS(SELECT 1 FROM project_events retry WHERE retry.project_id=p.id AND retry.event='retained_package_transport_retry'
      AND retry.data->>'assignmentId'=job.id::text AND retry.data->>'missionId'=m.id::text
      AND retry.data->>'receiptId'=receipt.id::text AND retry.data->>'priorAttempts'='1'
      AND retry.data->'result'=job.result AND retry.data->'proof'=receipt.data
      AND (retry.data->'priorAssignment')-'status'-'result'-'detail'-'attempts'-'lease'-'lease_until'-'available_at'-'updated_at'-'heartbeat_at'
       =to_jsonb(job)-'status'-'result'-'detail'-'attempts'-'lease'-'lease_until'-'available_at'-'updated_at'-'heartbeat_at'
      AND (retry.data->'priorMission')-'status'-'detail'-'updated_at'=to_jsonb(m)-'status'-'detail'-'updated_at')))
   AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=job.id)$new$);

 -- The authenticated controller proves the blocked state before changing it.
 -- Retain the failed result until a real second execution commits its outcome.
 body:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
 anchor:=$old$ if p_action='status' then return to_jsonb(p);end if;$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained transport controller';END IF;
 EXECUTE replace(body,anchor,anchor||$new$
 if p_action='resume' and p.status='blocked' and p.phase='development' and p_hash is null then
  declare transport_proof jsonb; retry_job mission_assignments; retry_mission agent_missions; retained_receipt project_events;
  begin
   select * into retry_job from mission_assignments where mission_id=p.active_mission_id and role='work' and job_key='plan';
   transport_proof:=project_org_retained_package_commands(retry_job.id,null);
   if transport_proof is not null then
    select * into retry_mission from agent_missions where id=retry_job.mission_id;
    select * into retained_receipt from project_events where id::text=retry_job.payload#>>'{deterministicPackageCommissioning,receiptId}';
    insert into project_events(project_id,event,data) values(p.id,'retained_package_transport_retry',jsonb_build_object(
     'assignmentId',retry_job.id,'missionId',retry_mission.id,'receiptId',retained_receipt.id,'priorAttempts',retry_job.attempts,
     'result',retry_job.result,'priorAssignment',retry_job,'priorMission',retry_mission,'priorProject',p,'proof',retained_receipt.data));
    update mission_assignments set status='queued',available_at=now(),updated_at=now() where id=retry_job.id;
    update agent_missions set status='running',updated_at=now() where id=retry_mission.id;
    update work_projects set status='running',detail='Retrying the same retained decision after a transient verification read failed; all paid history and original limits are preserved.',updated_at=now() where id=p.id;
    select * into p from work_projects where id=p.id;perform project_publish(p.id,p.detail);return to_jsonb(p);
   end if;
  end;
 end if;
$new$);

 -- Future automatic retries use the same immutable evidence and original two
 -- attempts. This hook adds no retry and cannot authorize any paid model call.
 body:=pg_get_functiondef('public.commit_mission_work(uuid,uuid,jsonb,jsonb,text,text,text)'::regprocedure);
 anchor:=$old$ if p_status='awaiting_approval' then perform public.prepare_mission_development(j.id,p_lease);p_mission_status:='awaiting_approval'; end if;$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained transport commit';END IF;
 EXECUTE replace(body,anchor,$new$
 if p_status='queued' and p_mission_status is null and p_children='[]'::jsonb and p_final is null
  and j.attempts=1 and project_org_retained_transport_failure(p_result)
  and j.payload ? 'deterministicPackageCommissioning' then
  declare transport_proof jsonb; retained_receipt project_events;
  begin
   transport_proof:=project_org_retained_package_commands(j.id,p_lease);
   if transport_proof->>'operation'='native-package-resource-repair'
    and not exists(select 1 from benchmark_lifecycle_proposals offer where offer.project_id=m.project_id
     and offer.task_id::text=transport_proof->>'taskId' and offer.created_at>=m.created_at
     and not exists(select 1 from benchmark_native_spending_approvals frozen join agent_tasks task on task.id=frozen.task_id
      where frozen.project_id=offer.project_id and frozen.task_id=offer.task_id and frozen.developer_proposal_id=offer.id
       and frozen.id::text=task.external->>'developerApprovalId' and frozen.developer_authority is not null
       and frozen.consumed_at is not null and frozen.revoked_at is null)) then
    select * into retained_receipt from project_events where id::text=j.payload#>>'{deterministicPackageCommissioning,receiptId}';
    insert into project_events(project_id,event,data) values(m.project_id,'retained_package_transport_retry',jsonb_build_object(
     'assignmentId',j.id,'missionId',m.id,'receiptId',retained_receipt.id,'priorAttempts',j.attempts,
     'result',p_result,'priorAssignment',j,'priorMission',m,'proof',retained_receipt.data));
   end if;
  end;
 end if;
$new$||anchor);
END $patch$;
COMMIT;
