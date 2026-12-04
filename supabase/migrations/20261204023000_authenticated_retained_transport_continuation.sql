-- Automatic worker retries remain capped at two. A fresh authenticated owner
-- Resume may continue the same zero-effect retained decision once, preserving
-- every prior attempt and receipt within unchanged project/native authority.
BEGIN;
DROP INDEX public.project_retained_package_one_transport_retry;
CREATE UNIQUE INDEX project_retained_package_one_transport_retry ON public.project_events(project_id,(data->>'assignmentId'),(data->>'priorAttempts'))
 WHERE event='retained_package_transport_retry';

DO $patch$
DECLARE body text;anchor text;
BEGIN
 -- These are read-only inspection gates. The native resource mutation still
 -- independently requires its current leased management principal.
 body:=pg_get_functiondef('public.project_org_package_native_capacity(uuid,uuid,uuid)'::regprocedure);
 anchor:=$old$WHERE job.id=p_job AND job.status='failed' AND job.attempts=1 AND job.lease IS NULL AND job.lease_until IS NULL$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained capacity attempt inspection';END IF;
 EXECUTE replace(body,anchor,$new$WHERE job.id=p_job AND job.status='failed'
    AND (job.attempts=1 OR job.attempts BETWEEN 2 AND 2147483646 AND job.payload ? 'deterministicPackageCommissioning')
    AND job.lease IS NULL AND job.lease_until IS NULL$new$);

 body:=pg_get_functiondef('public.project_org_retained_native_resource_proposal(uuid,uuid,uuid,uuid)'::regprocedure);
 anchor:=$old$AND retry.status='failed' AND retry.attempts=1 AND retry.lease IS NULL AND retry.lease_until IS NULL$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained source transport inspection';END IF;
 body:=replace(body,anchor,$new$AND retry.status='failed' AND retry.attempts BETWEEN 1 AND 2147483646 AND retry.lease IS NULL AND retry.lease_until IS NULL$new$);
 anchor:=$old$AND project_org_retained_transport_failure(retry.result) AND retry.attempts=1$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained source paid failure exclusion';END IF;
 EXECUTE replace(body,anchor,$new$AND project_org_retained_transport_failure(retry.result) AND retry.attempts BETWEEN 1 AND 2147483646$new$);

 body:=pg_get_functiondef('public.project_org_retained_package_commands(uuid,uuid)'::regprocedure);
 anchor:='receipt project_events; proof jsonb;';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained command history declaration';END IF;
 body:=replace(body,anchor,anchor||' history project_events; history_count integer:=0; previous_retry uuid;');
 anchor:=$old$WHERE retry.id=p_job AND retry.status='failed' AND retry.attempts=1 AND retry.lease IS NULL AND retry.lease_until IS NULL$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained command failed attempt';END IF;
 body:=replace(body,anchor,$new$WHERE retry.id=p_job AND retry.status='failed' AND retry.attempts BETWEEN 1 AND 2147483646 AND retry.lease IS NULL AND retry.lease_until IS NULL$new$);
 anchor:=$old$AND event.data->>'assignmentId'=retry.id::text);$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained command replay guard';END IF;
 body:=replace(body,anchor,$new$AND event.data->>'assignmentId'=retry.id::text AND event.data->>'priorAttempts'=retry.attempts::text);$new$);
 anchor:=$old$ IF receipt.data->>'operation'='native-package-resource-repair' THEN$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained resource command branch';END IF;
 body:=replace(body,anchor,anchor||$new$
  -- One immutable receipt per completed transport attempt, rooted in the
  -- existing first receipt. No skipped, repeated or disconnected invocation.
  FOR history IN SELECT * FROM project_events event WHERE event.project_id=p.id AND event.event='retained_package_transport_retry'
   AND event.data->>'assignmentId'=job.id::text
   ORDER BY CASE WHEN event.data->>'priorAttempts'~'^[1-9][0-9]{0,9}$' THEN (event.data->>'priorAttempts')::bigint END,event.id
  LOOP
   history_count:=history_count+1;
   IF NOT coalesce((jsonb_typeof(history.data->'priorAttempts')='number' AND history.data->>'priorAttempts'=history_count::text
    AND history.data->>'missionId'=m.id::text AND history.data->>'receiptId'=receipt.id::text
    AND history.data->'proof'=receipt.data AND project_org_retained_transport_failure(history.data->'result')
    AND history.data#>'{priorAssignment,attempts}'=to_jsonb(history_count)
    AND (history.data->'priorAssignment')-'status'-'result'-'detail'-'attempts'-'lease'-'lease_until'-'available_at'-'updated_at'-'heartbeat_at'
     =to_jsonb(job)-'status'-'result'-'detail'-'attempts'-'lease'-'lease_until'-'available_at'-'updated_at'-'heartbeat_at'
    AND (history.data->'priorMission')-'status'-'detail'-'updated_at'=to_jsonb(m)-'status'-'detail'-'updated_at'
    AND ((history_count=1 AND history.data->>'previousRetryId' IS NULL)
     OR (history_count>1 AND history.data->>'previousRetryId'=previous_retry::text))
   ),false) THEN RETURN NULL;END IF;
   previous_retry:=history.id;
  END LOOP;
  IF job.attempts<1 OR history_count<>job.attempts-1 THEN RETURN NULL;END IF;
$new$);
 anchor:=$old$p_lease IS NULL AND job.attempts=1 AND project_org_retained_transport_failure(job.result)$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained failed result inspection';END IF;
 body:=replace(body,anchor,$new$p_lease IS NULL AND job.attempts BETWEEN 1 AND 2147483646 AND project_org_retained_transport_failure(job.result)$new$);
 anchor:=$old$p_lease IS NOT NULL AND job.attempts=2 AND project_org_retained_transport_failure(job.result)$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained next invocation';END IF;
 body:=replace(body,anchor,$new$p_lease IS NOT NULL AND job.attempts>=2 AND project_org_retained_transport_failure(job.result)$new$);
 anchor:=$old$AND retry.data->>'receiptId'=receipt.id::text AND retry.data->>'priorAttempts'='1'$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained latest receipt';END IF;
 EXECUTE replace(body,anchor,$new$AND retry.id=previous_retry AND retry.data->>'receiptId'=receipt.id::text
      AND retry.data->>'priorAttempts'=(job.attempts-1)::text$new$);

 body:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
 anchor:=$old$'assignmentId',retry_job.id,'missionId',retry_mission.id,'receiptId',retained_receipt.id,'priorAttempts',retry_job.attempts,$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected authenticated retained transport receipt';END IF;
 EXECUTE replace(body,anchor,anchor||$new$
     'previousRetryId',(select id from project_events history where history.project_id=p.id and history.event='retained_package_transport_retry'
      and history.data->>'assignmentId'=retry_job.id::text and history.data->>'priorAttempts'=(retry_job.attempts-1)::text),$new$);
END $patch$;
COMMIT;
