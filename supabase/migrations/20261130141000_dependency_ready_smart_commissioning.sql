-- Commission only work whose dependency evidence is ready. Downstream queued
-- composition/review must not preempt the already commissioned source workers.
BEGIN;
DO $patch$
DECLARE body text; anchor text;
BEGIN
 body:=pg_get_functiondef('public.project_smart_pending(uuid)'::regprocedure);
 anchor:='and j.status in (''queued'',''awaiting_approval'')';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN
  RAISE EXCEPTION 'Unexpected SMART pending assignment predicate';
 END IF;
 EXECUTE replace(body,anchor,anchor||$ready$
 and j.lease is null and j.lease_until is null
 and not exists(select 1 from project_worker_admissions admission where admission.assignment_id=j.id)
 and not exists(select 1 from unnest(j.dependencies) dependency
  where not exists(select 1 from mission_assignments predecessor
   where predecessor.mission_id=j.mission_id and predecessor.job_key=dependency
    and predecessor.status='completed'))
$ready$);
END
$patch$;
COMMIT;
