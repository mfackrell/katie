-- Apply the existing ordinary-native ownership exclusion before the generic
-- recovery page limit. Native waiting rows must not hide eligible generic work.
-- The per-task ownership guard remains authoritative for direct callers.
BEGIN;
DO $patch$
DECLARE body text;anchor text;
BEGIN
 body:=pg_get_functiondef('public.project_dispatch_recovery_candidates()'::regprocedure);
 anchor:=$old$ ORDER BY j.updated_at LIMIT 20 LOOP$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN
  RAISE EXCEPTION 'Unexpected native dispatch candidate ownership predecessor';
 END IF;
 EXECUTE replace(body,anchor,$new$
 AND NOT EXISTS(SELECT 1 FROM benchmark_native_spending_approvals native
  WHERE native.task_id=j.id AND native.trial_id IS NULL AND native.developer_authority IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM project_organization_native_delegations WHERE task_id=j.id)
$new$||anchor);
END $patch$;
COMMIT;
