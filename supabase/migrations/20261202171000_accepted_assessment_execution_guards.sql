BEGIN;
-- The new owner window changes execution time only. Accepted source, package,
-- SMART contracts, original deadlines, fingerprints and paid history stay fixed.
CREATE FUNCTION public.project_org_accepted_assessment_assignment(p_job uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM mission_assignments j JOIN agent_missions m ON m.id=j.mission_id
 JOIN work_projects p ON p.id=m.project_id AND p.active_mission_id=m.id
 JOIN project_package_checkpoint_continuations c ON c.project_id=p.id
 JOIN project_work_packages w ON w.id=c.package_id
 JOIN project_organization_nodes n ON n.id=CASE j.role WHEN 'compose' THEN w.writer_id WHEN 'review' THEN w.reviewer_id END
 CROSS JOIN LATERAL (SELECT project_org_accepted_assessment_window(p.id) value) authorized
 WHERE j.id=p_job AND authorized.value IS NOT NULL AND p.status='running' AND p.phase='assessment'
 AND m.project_kind='assessment' AND m.status IN('running','completed')
 AND m.deadline>clock_timestamp() AND m.deadline<=(authorized.value->>'cutoff')::timestamptz
 AND j.role IN('compose','review') AND j.job_key=j.role AND j.attempts BETWEEN 0 AND 1
 AND n.project_id=p.id AND n.kind='worker' AND n.agent_id=j.agent_id AND n.status IN('active','accepted')
 AND m.project_evidence->>'acceptedAssessmentAuthorizationId'=authorized.value->>'authorizationId'
 AND m.project_evidence->>'checkpointRecoveryAuthorizationId'=c.authorization_id::text
 AND m.project_evidence->>'approvedScopeHash'=p.approved_hash
 AND m.project_evidence->'approvedFinalContract'=p.spec->'finalContract'
 AND m.project_evidence->'preview'=p.preview
 AND m.project_evidence#>>'{finalIntegratedEvidence,head}'=p.verified_sha
 AND m.project_evidence#>>'{finalIntegratedEvidence,taskId}'=c.assignment_id::text
 AND (SELECT count(*) FROM agent_missions WHERE project_id=p.id AND project_kind='assessment' AND created_at>=c.authorized_at)=1)
$$;
REVOKE ALL ON FUNCTION public.project_org_accepted_assessment_assignment(uuid) FROM PUBLIC,anon,authenticated,service_role;

DO $patch$
DECLARE body text; anchor text:=$old$writer uuid; reviewer uuid; assessments integer;$old$;
BEGIN
 body:=pg_get_functiondef('public.project_org_package_final_assessment_release_live(uuid,text,bigint,text)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected accepted assessment boundary in public.project_org_package_final_assessment_release_live(uuid,text,bigint,text)';END IF;
 EXECUTE replace(body,anchor,$new$writer uuid; reviewer uuid; assessments integer; assessment_window jsonb; effective_cutoff timestamptz;$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$IF c.project_id IS NULL THEN RETURN false; END IF;$old$;
BEGIN
 body:=pg_get_functiondef('public.project_org_package_final_assessment_release_live(uuid,text,bigint,text)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected accepted assessment boundary in public.project_org_package_final_assessment_release_live(uuid,text,bigint,text)';END IF;
 EXECUTE replace(body,anchor,$new$IF c.project_id IS NULL THEN RETURN false; END IF;
 assessment_window:=project_org_accepted_assessment_window(p_project);
 effective_cutoff:=coalesce((assessment_window->>'cutoff')::timestamptz,c.cutoff);$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$c.cutoff>clock_timestamp() AND c.terms=$old$;
BEGIN
 body:=pg_get_functiondef('public.project_org_package_final_assessment_release_live(uuid,text,bigint,text)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected accepted assessment boundary in public.project_org_package_final_assessment_release_live(uuid,text,bigint,text)';END IF;
 EXECUTE replace(body,anchor,$new$effective_cutoff>clock_timestamp() AND c.terms=$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$p.deadline=c.cutoff AND w.deadline=c.cutoff AND a.deadline=c.cutoff$old$;
BEGIN
 body:=pg_get_functiondef('public.project_org_package_final_assessment_release_live(uuid,text,bigint,text)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected accepted assessment boundary in public.project_org_package_final_assessment_release_live(uuid,text,bigint,text)';END IF;
 EXECUTE replace(body,anchor,$new$p.deadline=effective_cutoff AND w.deadline=c.cutoff AND a.deadline=effective_cutoff$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$a.window_id=c.authorization_id$old$;
BEGIN
 body:=pg_get_functiondef('public.project_org_package_final_assessment_release_live(uuid,text,bigint,text)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected accepted assessment boundary in public.project_org_package_final_assessment_release_live(uuid,text,bigint,text)';END IF;
 EXECUTE replace(body,anchor,$new$a.window_id=coalesce((assessment_window->>'authorizationId')::uuid,c.authorization_id)$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$m.deadline<=c.cutoff$old$;
BEGIN
 body:=pg_get_functiondef('public.project_org_package_final_assessment_release_live(uuid,text,bigint,text)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected accepted assessment boundary in public.project_org_package_final_assessment_release_live(uuid,text,bigint,text)';END IF;
 EXECUTE replace(body,anchor,$new$m.deadline<=effective_cutoff$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$AND m.project_evidence->>'checkpointRecoveryAuthorizationId'=c.authorization_id::text$old$;
BEGIN
 body:=pg_get_functiondef('public.project_org_package_final_assessment_release_live(uuid,text,bigint,text)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected accepted assessment boundary in public.project_org_package_final_assessment_release_live(uuid,text,bigint,text)';END IF;
 EXECUTE replace(body,anchor,$new$AND (assessment_window IS NULL OR m.project_evidence->>'acceptedAssessmentAuthorizationId'=assessment_window->>'authorizationId')
    AND m.project_evidence->>'checkpointRecoveryAuthorizationId'=c.authorization_id::text$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$SELECT EXISTS(SELECT 1 FROM project_package_checkpoint_continuations c$old$;
BEGIN
 body:=pg_get_functiondef('public.project_org_package_checkpoint_live(uuid)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected accepted assessment boundary in public.project_org_package_checkpoint_live(uuid)';END IF;
 EXECUTE replace(body,anchor,$new$SELECT (project_org_accepted_assessment_window(p_project) IS NOT NULL AND EXISTS(
 SELECT 1 FROM project_retest_production_release_gate accepted_gate WHERE accepted_gate.project_id=p_project
 AND project_org_package_final_assessment_release_live(p_project,accepted_gate.release_sha,accepted_gate.generation,accepted_gate.deployment_id)))
 OR EXISTS(SELECT 1 FROM project_package_checkpoint_continuations c$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$c.project_id=p_project and c.cutoff>clock_timestamp()$old$;
BEGIN
 body:=pg_get_functiondef('public.project_org_package_completion_limit(uuid,text,integer)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected accepted assessment boundary in public.project_org_package_completion_limit(uuid,text,integer)';END IF;
 EXECUTE replace(body,anchor,$new$c.project_id=p_project and (c.cutoff>clock_timestamp() or project_org_accepted_assessment_window(p_project) IS NOT NULL)$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$n.status in('active','accepted') and n.deadline>clock_timestamp()$old$;
BEGIN
 body:=pg_get_functiondef('public.project_org_package_execution_assignment(uuid)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected accepted assessment boundary in public.project_org_package_execution_assignment(uuid)';END IF;
 EXECUTE replace(body,anchor,$new$n.status in('active','accepted') and (n.deadline>clock_timestamp() or project_org_accepted_assessment_assignment(j.id))$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$or c.agent_version is distinct from a.version or c.deadline<=now() or w.deadline<=now()
 or (c.contract->'estimate'->>'seconds')::bigint>extract(epoch from least(c.deadline,w.deadline,p.deadline)-now())$old$;
BEGIN
 body:=pg_get_functiondef('public.project_smart_admit(uuid,bigint)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected accepted assessment boundary in public.project_smart_admit(uuid,bigint)';END IF;
 EXECUTE replace(body,anchor,$new$or c.agent_version is distinct from a.version
 or ((c.deadline<=now() or w.deadline<=now()) and not project_org_accepted_assessment_assignment(j.id))
 or (c.contract->'estimate'->>'seconds')::bigint>extract(epoch from
  (case when project_org_accepted_assessment_assignment(j.id) then least(m.deadline,p.deadline) else least(c.deadline,w.deadline,p.deadline) end)-now())$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$and status in ('active','accepted') and deadline>now();$old$;
BEGIN
 body:=pg_get_functiondef('public.project_org_mission_binding()'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected accepted assessment boundary in public.project_org_mission_binding()';END IF;
 EXECUTE replace(body,anchor,$new$and status in ('active','accepted') and (deadline>now() or
  (new.project_kind='assessment' and p.phase='assessment' and p.active_mission_id is null
   and new.project_evidence->>'acceptedAssessmentAuthorizationId'=project_org_accepted_assessment_window(p.id)->>'authorizationId'
   and j.role='plan' and j.job_key='plan' and j.attempts=0
   and id=(select w.writer_id from project_work_packages w join project_package_checkpoint_continuations c on c.package_id=w.id where c.project_id=p.id)
   and not exists(select 1 from agent_missions other where other.project_id=p.id and other.project_kind='assessment' and other.id<>new.id)));$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$p_data:=p_data||jsonb_build_object('evidence',coalesce(p_data->'evidence','{}'::jsonb)||jsonb_build_object('packageExecutionAuthorizationId',(select authorization_id from project_package_execution_receipts where project_id=p.id),'checkpointRecoveryAuthorizationId',(select authorization_id from project_package_checkpoint_continuations where project_id=p.id)));$old$;
BEGIN
 body:=pg_get_functiondef('public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected accepted assessment boundary in public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)';END IF;
 EXECUTE replace(body,anchor,$new$p_data:=p_data||jsonb_build_object('evidence',coalesce(p_data->'evidence','{}'::jsonb)||jsonb_build_object('packageExecutionAuthorizationId',(select authorization_id from project_package_execution_receipts where project_id=p.id),'checkpointRecoveryAuthorizationId',(select authorization_id from project_package_checkpoint_continuations where project_id=p.id))
    ||case when project_org_accepted_assessment_window(p.id) IS NOT NULL then jsonb_build_object('acceptedAssessmentAuthorizationId',project_org_accepted_assessment_window(p.id)->>'authorizationId') else '{}'::jsonb end);$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$elsif p_action='complete' then$old$;
BEGIN
 body:=pg_get_functiondef('public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected accepted assessment boundary in public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)';END IF;
 EXECUTE replace(body,anchor,$new$elsif p_action='complete' then
  if exists(select 1 from project_events where project_id=p.id and event='accepted_assessment_window_authorized')
   and (project_org_accepted_assessment_window(p.id) IS NULL
    or not project_org_accepted_assessment_visual_receipt(p.id,p_data#>'{receipt,assessmentVisual}'))
  then raise exception 'Authenticated first-assessment visual receipt required';end if;$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$AND new.verified_sha=e->>'candidateSha' AND c.cutoff=new.deadline AND c.cutoff>now()$old$;
BEGIN
 body:=pg_get_functiondef('public.project_org_closure_guard()'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected accepted assessment boundary in public.project_org_closure_guard()';END IF;
 EXECUTE replace(body,anchor,$new$AND new.verified_sha=e->>'candidateSha'
    AND (c.cutoff=new.deadline AND c.cutoff>now()
     OR project_org_accepted_assessment_window(new.id) IS NOT NULL
      AND new.deadline=(project_org_accepted_assessment_window(new.id)->>'cutoff')::timestamptz
      AND project_org_accepted_assessment_visual_receipt(new.id,(SELECT outcome#>'{receipt,assessmentVisual}' FROM project_runs WHERE project_id=new.id AND mission_id=m.id)))$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:='if n.deadline<=now() or ((new.payload';
BEGIN
 body:=pg_get_functiondef('public.project_org_bind_assignment()'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected accepted assessment assignment binding';END IF;
 EXECUTE replace(body,anchor,$new$if (n.deadline<=now() and not exists(
  select 1 from agent_missions m join work_projects p on p.id=m.project_id
  join project_package_checkpoint_continuations c on c.project_id=p.id
  join project_work_packages w on w.id=c.package_id
  where m.id=new.mission_id and m.project_kind='assessment' and m.status in('draft','running')
   and p.status='running' and p.phase='assessment' and p.active_mission_id is null
   and m.project_evidence->>'acceptedAssessmentAuthorizationId'=project_org_accepted_assessment_window(p.id)->>'authorizationId'
   and m.project_evidence->>'checkpointRecoveryAuthorizationId'=c.authorization_id::text
   and m.project_evidence->>'approvedScopeHash'=p.approved_hash
   and m.project_evidence->'approvedFinalContract'=p.spec->'finalContract'
   and new.role in('compose','review') and new.job_key=new.role and new.attempts=0
   and n.id=case new.role when 'compose' then w.writer_id else w.reviewer_id end
   and not exists(select 1 from agent_missions other where other.project_id=p.id and other.project_kind='assessment' and other.id<>m.id)
 )) or ((new.payload$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:='or (e.event=''mission_provider_availability_recovered''';
BEGIN
 body:=pg_get_functiondef('public.finish_work_project(uuid,uuid,text,jsonb)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected accepted assessment watchdog boundary';END IF;
 EXECUTE replace(body,anchor,$new$or (e.event='accepted_assessment_window_authorized' and p.phase='assessment'
    and e.data->>'authorizationId'=project_org_accepted_assessment_window(p.id)->>'authorizationId'
    and (p.active_mission_id is null or exists(select 1 from agent_missions assessment
     where assessment.id=p.active_mission_id and assessment.project_id=p.id and assessment.project_kind='assessment'
      and assessment.project_evidence->>'acceptedAssessmentAuthorizationId'=e.data->>'authorizationId')))
   or (e.event='mission_provider_availability_recovered'$new$);
END $patch$;

COMMIT;

