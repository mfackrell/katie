BEGIN;
-- An already consumed grant has an expired project window as well as the
-- proven parent shortfall. No change to execution-time checks or to live data.
-- Derive private, invoker-only review calculations from the deployed accounting
-- functions. All debits, commitments and protected reserves are still included.
-- The approval transaction recomputes the proof and then uses the ordinary
-- live forecast after applying both changes, rolling back on any discrepancy.
DO $migration$
DECLARE src text; anchor text;
BEGIN

 src:=pg_get_functiondef('public.project_org_remaining_tokens(uuid)'::regprocedure);
 anchor:=$old$public.project_org_remaining_tokens(p_node uuid)$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN
  RAISE EXCEPTION 'Unexpected project_org_remaining_tokens definition (1)'; END IF;
 src:=replace(src,anchor,$new$public.developer_parent_review_tokens(p_node uuid, p_cutoff timestamptz)$new$);
 anchor:=$old$STABLE SECURITY DEFINER$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN
  RAISE EXCEPTION 'Unexpected project_org_remaining_tokens definition (2)'; END IF;
 src:=replace(src,anchor,$new$STABLE SECURITY INVOKER$new$);
 anchor:=$old$n.deadline<=now()$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN
  RAISE EXCEPTION 'Unexpected project_org_remaining_tokens definition (3)'; END IF;
 src:=replace(src,anchor,$new$n.deadline IS DISTINCT FROM p_cutoff OR p_cutoff>now()$new$);
 EXECUTE src;
 REVOKE ALL ON FUNCTION public.developer_parent_review_tokens(uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

 src:=pg_get_functiondef('public.developer_package_forecast_snapshot(uuid)'::regprocedure);
 anchor:=$old$public.developer_package_forecast_snapshot(p_task uuid)$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN
  RAISE EXCEPTION 'Unexpected developer_package_forecast_snapshot definition (1)'; END IF;
 src:=replace(src,anchor,$new$public.developer_parent_review_forecast(p_task uuid)$new$);
 anchor:=$old$SECURITY DEFINER$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN
  RAISE EXCEPTION 'Unexpected developer_package_forecast_snapshot definition (2)'; END IF;
 src:=replace(src,anchor,$new$SECURITY INVOKER$new$);
 anchor:=$old$c.deadline>now() AND w.deadline>now()$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN
  RAISE EXCEPTION 'Unexpected developer_package_forecast_snapshot definition (3)'; END IF;
 src:=replace(src,anchor,$new$j.id='1801a8de-17d4-4707-a0d8-de22cc98cd0c'::uuid AND p.status='blocked' AND p.deadline<=now()
  AND c.deadline=p.deadline AND w.deadline=p.deadline AND a.deadline=p.deadline AND m.deadline=p.deadline$new$);
 anchor:=$old$project_org_remaining_tokens(n.id)$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN
  RAISE EXCEPTION 'Unexpected developer_package_forecast_snapshot definition (4)'; END IF;
 src:=replace(src,anchor,$new$public.developer_parent_review_tokens(n.id,p.deadline)$new$);
 anchor:=$old$project_org_remaining_tokens(w.manager_id)$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN
  RAISE EXCEPTION 'Unexpected developer_package_forecast_snapshot definition (5)'; END IF;
 src:=replace(src,anchor,$new$public.developer_parent_review_tokens(w.manager_id,p.deadline)$new$);
 EXECUTE src;
 REVOKE ALL ON FUNCTION public.developer_parent_review_forecast(uuid) FROM PUBLIC,anon,authenticated,service_role;

 src:=pg_get_functiondef('public.developer_parent_capacity_evidence(jsonb,jsonb,jsonb)'::regprocedure);
 anchor:=$old$'windowStartsAt','unchanged','expiresAt',pos->'expiresAt','durationSeconds',NULL$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN
  RAISE EXCEPTION 'Unexpected developer_parent_capacity_evidence definition (1)'; END IF;
 src:=replace(src,anchor,$new$'windowStartsAt','authenticated_commit','expiresAt',NULL,'durationSeconds',86400$new$);
 anchor:=$old$No extra development, completion, assessment, time or money.$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN
  RAISE EXCEPTION 'Unexpected developer_parent_capacity_evidence definition (2)'; END IF;
 src:=replace(src,anchor,$new$Renew time only on a new owner decision. Keep all native limits.$new$);
 anchor:=$old$developer_package_forecast_snapshot(a.task_id)$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN
  RAISE EXCEPTION 'Unexpected developer_parent_capacity_evidence definition (3)'; END IF;
 src:=replace(src,anchor,$new$public.developer_parent_review_forecast(a.task_id)$new$);
 anchor:=$old$IF p.deadline<=clock_timestamp()+make_interval(secs=>(win->>'minimumSeconds')::integer)
 THEN RAISE EXCEPTION 'Original execution window no longer covers the authorized work'$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN
  RAISE EXCEPTION 'Unexpected developer_parent_capacity_evidence definition (4)'; END IF;
 src:=replace(src,anchor,$new$IF p.deadline IS NULL OR p.deadline>now() OR p.deadline IS DISTINCT FROM (win->>'priorCutoff')::timestamptz
  OR win->>'durationSeconds' IS DISTINCT FROM '86400' OR (win->>'minimumSeconds')::integer NOT BETWEEN 1 AND 86400
  OR win->>'minimumSeconds' IS NULL OR a.developer_authority#>>'{limits,durationSeconds}' IS DISTINCT FROM '86400'
 THEN RAISE EXCEPTION 'Exact expired parent window and original duration required'$new$);
 EXECUTE src;

 src:=pg_get_functiondef('public.benchmark_lifecycle_offer(uuid,jsonb,jsonb)'::regprocedure);
 anchor:=$old$jsonb_build_array('executionAuthority','projectTokens','directorTokens')$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN
  RAISE EXCEPTION 'Unexpected benchmark_lifecycle_offer definition (1)'; END IF;
 src:=replace(src,anchor,$new$jsonb_build_array('executionAuthority','time','projectTokens','directorTokens')$new$);
 EXECUTE src;

 src:=pg_get_functiondef('public.developer_apply_parent_capacity(benchmark_native_spending_approvals,jsonb)'::regprocedure);
 anchor:=$old$stamp,jsonb_set(financial,'{terms,limits,modelTokens}',change#>'{projectTokens,proposed}')$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN
  RAISE EXCEPTION 'Unexpected developer_apply_parent_capacity definition (1)'; END IF;
 src:=replace(src,anchor,$new$stamp,jsonb_set(jsonb_set(financial,'{terms,deadline}',to_jsonb(fresh.deadline)),
   '{terms,limits,modelTokens}',change#>'{projectTokens,proposed}')$new$);
 EXECUTE src;

 src:=pg_get_functiondef('public.developer_lifecycle_decide(uuid,uuid,text,text,text)'::regprocedure);
 anchor:=$old$'["executionAuthority","projectTokens","directorTokens"]'::jsonb$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN
  RAISE EXCEPTION 'Unexpected developer_lifecycle_decide definition (1)'; END IF;
 src:=replace(src,anchor,$new$'["executionAuthority","time","projectTokens","directorTokens"]'::jsonb$new$);
 anchor:=$old$OR deadline IS DISTINCT FROM a.deadline
  THEN RAISE EXCEPTION 'Fresh owner review of the exact parent amendment required'; END IF;$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN
  RAISE EXCEPTION 'Unexpected developer_lifecycle_decide definition (2)'; END IF;
 src:=replace(src,anchor,$new$OR deadline IS NULL OR deadline<=a.deadline
  THEN RAISE EXCEPTION 'Fresh owner review of the exact parent amendment required'; END IF;
  window_proof:=(parent_proof->'windowProof')||jsonb_build_object('packageId',parent_proof->>'packageId');$new$);
 anchor:=$old$  SELECT e.data INTO financial_data FROM project_events e WHERE e.id=(window_proof->>'financialEventId')::uuid AND e.project_id=a.project_id;
  IF financial_data IS NULL THEN RAISE EXCEPTION 'Original financial authority receipt unavailable'; END IF;
  UPDATE project_organization_authority SET created_at=window_stamp WHERE project_id=a.project_id;
  INSERT INTO project_events(project_id,event,created_at,data) VALUES(a.project_id,'organization_financial_authority',window_stamp,
   jsonb_set(financial_data,'{terms,deadline}',to_jsonb(deadline)));$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN
  RAISE EXCEPTION 'Unexpected developer_lifecycle_decide definition (3)'; END IF;
 src:=replace(src,anchor,$new$  -- A combined renewal writes one receipt covering both terms in developer_apply_parent_capacity.
  IF parent_proof IS NULL THEN
   SELECT e.data INTO financial_data FROM project_events e WHERE e.id=(window_proof->>'financialEventId')::uuid AND e.project_id=a.project_id;
   IF financial_data IS NULL THEN RAISE EXCEPTION 'Original financial authority receipt unavailable'; END IF;
   UPDATE project_organization_authority SET created_at=window_stamp WHERE project_id=a.project_id;
   INSERT INTO project_events(project_id,event,created_at,data) VALUES(a.project_id,'organization_financial_authority',window_stamp,
    jsonb_set(financial_data,'{terms,deadline}',to_jsonb(deadline)));
  END IF;$new$);
 EXECUTE src;
END $migration$;
COMMIT;
