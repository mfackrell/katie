-- An authenticated retained invocation receives the existing bounded watchdog
-- interval from its immutable authorization time. Polls are never progress.
BEGIN;
CREATE FUNCTION public.project_org_retained_transport_watchdog_receipt(p_job uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $function$
 SELECT retry.id FROM mission_assignments job JOIN agent_missions manager ON manager.id=job.mission_id
 JOIN work_projects project ON project.id=manager.project_id AND project.active_mission_id=manager.id
 JOIN project_events retry ON retry.project_id=project.id AND retry.event='retained_package_transport_retry'
  AND retry.data->>'assignmentId'=job.id::text AND retry.data->>'missionId'=manager.id::text
  AND retry.data->>'priorAttempts'=job.attempts::text
 JOIN project_events source ON source.project_id=project.id AND source.event='resume'
  AND source.id::text=job.payload#>>'{deterministicPackageCommissioning,receiptId}'
 WHERE job.id=p_job AND job.role='work' AND job.job_key='plan' AND job.status='queued'
  AND job.attempts BETWEEN 1 AND 2147483646 AND job.lease IS NULL AND job.lease_until IS NULL
  AND manager.status='running' AND manager.project_kind='management' AND manager.deadline>now()
  AND manager.calls=0 AND manager.routing_calls=0 AND manager.actual_tokens=0 AND manager.reserved_tokens=0
  AND project.status='blocked' AND project.phase='development' AND project.organization_version=1
  AND project.deadline>now() AND project.lease IS NULL AND project.lease_until IS NULL
  AND project.detail='No new completed artifact or external execution transition for 00:45:00 in development. Work is blocked; saved results and charges are retained.'
  AND source.data->>'recovery'='deterministic-package-commissioning' AND source.data->>'operation'='native-package-resource-repair'
  AND retry.data->>'receiptId'=source.id::text AND retry.data->'proof'=source.data
  AND jsonb_typeof(retry.data->'priorProject')='object' AND retry.data#>>'{priorProject,id}'=project.id::text
  AND retry.data#>>'{priorProject,active_mission_id}'=manager.id::text
  AND retry.data->'result'=job.result AND project_org_retained_transport_failure(job.result)
  AND retry.created_at>now()-interval '45 minutes' AND retry.created_at<=now()
  AND EXISTS(SELECT 1 FROM project_events blocked WHERE blocked.project_id=project.id AND blocked.event='block'
   AND blocked.created_at=project.updated_at AND blocked.created_at>retry.created_at
   AND blocked.data->>'detail'=project.detail AND blocked.data#>>'{impediment,kind}'='blocked'
   AND blocked.data#>>'{impediment,step}'=project.phase)
  AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=job.id)
  AND NOT EXISTS(SELECT 1 FROM project_organization_decisions WHERE assignment_id=job.id)
  AND NOT EXISTS(SELECT 1 FROM project_events completed WHERE completed.project_id=project.id
   AND completed.event='retained_package_transport_watchdog_continued' AND completed.data->>'transportRetryId'=retry.id::text)
$function$;
REVOKE ALL ON FUNCTION public.project_org_retained_transport_watchdog_receipt(uuid) FROM public,anon,authenticated,service_role;
CREATE UNIQUE INDEX project_retained_transport_one_watchdog_completion ON public.project_events(project_id,(data->>'transportRetryId'))
 WHERE event='retained_package_transport_watchdog_continued';
CREATE TRIGGER project_retained_transport_watchdog_immutable BEFORE UPDATE OR DELETE ON public.project_events
 FOR EACH ROW WHEN(old.event='retained_package_transport_watchdog_continued') EXECUTE FUNCTION public.project_org_change_immutable();

DO $patch$
DECLARE body text;anchor text;
BEGIN
 body:=pg_get_functiondef('public.finish_work_project(uuid,uuid,text,jsonb)'::regprocedure);
 anchor:=$old$ elsif action='wait' and greatest(p.progress_since,$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained transport watchdog clock';END IF;
 EXECUTE replace(body,anchor,anchor||$new$
  coalesce((select max(e.created_at) from public.project_events e where e.project_id=p.id and e.event='retained_package_transport_retry'
    and jsonb_typeof(e.data->'priorProject')='object' and e.data#>>'{priorProject,id}'=p.id::text
    and e.data->>'missionId'=p.active_mission_id::text
    and e.data#>>'{proof,scopeHash}'=p.approved_hash
    and exists(select 1 from mission_assignments recovered_job join project_events source
     on source.id::text=recovered_job.payload#>>'{deterministicPackageCommissioning,receiptId}'
     and source.project_id=p.id and source.event='resume' and source.data->>'recovery'='deterministic-package-commissioning'
     where recovered_job.id::text=e.data->>'assignmentId' and recovered_job.mission_id=p.active_mission_id
      and e.data->>'receiptId'=source.id::text and e.data->'proof'=source.data
      and source.data->>'operation'='native-package-resource-repair'
      and (e.data->>'priorAttempts'=recovered_job.attempts::text
       or e.data->>'priorAttempts'=(recovered_job.attempts::bigint-1)::text))),p.progress_since),
$new$);

 body:=pg_get_functiondef('public.project_org_package_native_capacity(uuid,uuid,uuid)'::regprocedure);
 anchor:=$old$WHERE job.id=p_job AND job.status='failed'$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected pending retained capacity job';END IF;
 body:=replace(body,anchor,$new$WHERE job.id=p_job AND (job.status='failed' OR project_org_retained_transport_watchdog_receipt(job.id) IS NOT NULL)$new$);
 anchor:=$old$AND manager.status='blocked'
    AND manager.project_kind='management'$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected pending retained capacity manager';END IF;
 body:=replace(body,anchor,$new$AND (manager.status='blocked' OR project_org_retained_transport_watchdog_receipt(job.id) IS NOT NULL) AND manager.project_kind='management'$new$);
 anchor:=$old$AND (manager.status='running' AND NOT inspecting OR manager.status='blocked' AND inspecting)$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected pending retained native manager proof';END IF;
 EXECUTE replace(body,anchor,$new$AND (manager.status='running' AND NOT inspecting OR manager.status='blocked' AND inspecting
     OR inspecting AND source_job.status='queued' AND project_org_retained_transport_watchdog_receipt(source_job.id) IS NOT NULL)$new$);

 body:=pg_get_functiondef('public.project_org_retained_native_resource_proposal(uuid,uuid,uuid,uuid)'::regprocedure);
 anchor:=$old$WHERE retry.id=p_job AND current_manager.id=p.active_mission_id AND current_manager.status='blocked'
      AND retry.status='failed'$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected pending retained source proof';END IF;
 EXECUTE replace(body,anchor,$new$WHERE retry.id=p_job AND current_manager.id=p.active_mission_id
      AND ((current_manager.status='blocked' AND retry.status='failed') OR project_org_retained_transport_watchdog_receipt(retry.id) IS NOT NULL)$new$);

 body:=pg_get_functiondef('public.project_org_retained_package_commands(uuid,uuid)'::regprocedure);
 anchor:='previous_retry uuid;';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected pending retained command declaration';END IF;
 body:=replace(body,anchor,anchor||' pending_retry uuid;');
 anchor:=' IF p_lease IS NULL THEN';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected pending retained inspection entry';END IF;
 body:=replace(body,anchor,anchor||E'\n  pending_retry:=project_org_retained_transport_watchdog_receipt(p_job);');
 anchor:=$old$WHERE retry.id=p_job AND retry.status='failed'$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected pending retained inspection job';END IF;
 body:=replace(body,anchor,$new$WHERE retry.id=p_job AND (retry.status='failed' OR pending_retry IS NOT NULL)$new$);
 anchor:=$old$AND project_org_retained_transport_failure(retry.result) AND current_manager.status='blocked'$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected pending retained inspection mission';END IF;
 body:=replace(body,anchor,$new$AND project_org_retained_transport_failure(retry.result) AND (current_manager.status='blocked' OR pending_retry IS NOT NULL)$new$);
 anchor:=$old$AND NOT EXISTS(SELECT 1 FROM project_events event WHERE event.project_id=project.id AND event.event='retained_package_transport_retry'
     AND event.data->>'assignmentId'=retry.id::text AND event.data->>'priorAttempts'=retry.attempts::text);$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected pending retained receipt guard';END IF;
 body:=replace(body,anchor,$new$AND (pending_retry IS NOT NULL OR NOT EXISTS(SELECT 1 FROM project_events event WHERE event.project_id=project.id AND event.event='retained_package_transport_retry'
     AND event.data->>'assignmentId'=retry.id::text AND event.data->>'priorAttempts'=retry.attempts::text));$new$);
 anchor:=$old$IF job.attempts<1 OR history_count<>job.attempts-1 THEN RETURN NULL;END IF;$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected pending retained history count';END IF;
 EXECUTE replace(body,anchor,$new$IF job.attempts<1 OR history_count<>job.attempts-(CASE WHEN pending_retry IS NULL THEN 1 ELSE 0 END)
   OR pending_retry IS NOT NULL AND previous_retry IS DISTINCT FROM pending_retry THEN RETURN NULL;END IF;$new$);

 body:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
 anchor:=$old$transport_proof:=project_org_retained_package_commands(retry_job.id,null);$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected pending retained controller proof';END IF;
 body:=replace(body,anchor,anchor||$new$
   if transport_proof is null and retry_job.status='queued' and retry_job.payload ? 'deterministicPackageCommissioning'
    and p.detail='No new completed artifact or external execution transition for 00:45:00 in development. Work is blocked; saved results and charges are retained.' then
    raise exception 'Existing authenticated retained watchdog interval or unchanged authority is unavailable';
   end if;
$new$);
 anchor:=$old$select * into retained_receipt from project_events where id::text=retry_job.payload#>>'{deterministicPackageCommissioning,receiptId}';$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected pending retained controller';END IF;
 EXECUTE replace(body,anchor,anchor||$new$
    if retry_job.status='queued' then
     -- Complete the already authorized invocation. This audit is deliberately
     -- excluded from the watchdog clock and creates no attempt authorization.
     insert into project_events(project_id,event,data)
      select p.id,'retained_package_transport_watchdog_continued',jsonb_build_object(
       'assignmentId',retry_job.id,'missionId',retry_mission.id,'transportRetryId',pending.id,
       'transportCreatedAt',pending.created_at,'sourceReceiptId',retained_receipt.id,
       'watchdogBlockEventId',(select id from project_events blocked where blocked.project_id=p.id and blocked.event='block'
        and blocked.created_at=p.updated_at and blocked.data->>'detail'=p.detail),
       'priorProject',p,'priorAssignment',retry_job)
      from project_events pending where pending.project_id=p.id and pending.event='retained_package_transport_retry'
       and pending.data->>'assignmentId'=retry_job.id::text and pending.data->>'priorAttempts'=retry_job.attempts::text;
     if not found then raise exception 'Existing authenticated retained invocation changed';end if;
     update work_projects set status='running',detail='Continuing the already authorized retained decision within its original execution interval; no attempt or authority changed.',updated_at=now() where id=p.id;
     select * into p from work_projects where id=p.id;perform project_publish(p.id,p.detail);return to_jsonb(p);
    end if;
$new$);
END $patch$;
COMMIT;
