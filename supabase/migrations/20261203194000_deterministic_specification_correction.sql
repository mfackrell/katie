-- Continue the server-established correction/re-review chain without purchasing
-- another management decision. The rejected review and paid receipts remain
-- unchanged; ordinary SMART admission and independent re-review are mandatory.
BEGIN;
DO $patch$
DECLARE body text; anchor text; start_at integer; end_at integer; original text;
BEGIN
 body:=pg_get_functiondef('public.project_org_review_token_plan(uuid,uuid,uuid,bigint)'::regprocedure);
 anchor:=' IF p.phase=''specification'' THEN';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected specification stage resource plan';END IF;
 start_at:=strpos(body,anchor);
 end_at:=strpos(substr(body,start_at),' END IF;')+start_at-1+length(' END IF;');
 original:=substr(body,start_at,end_at-start_at);
 -- Existing first review remains exact; only a dependency-ready established
 -- correction/re-review may select a different already-defined stage ceiling.
 body:=overlay(body placing $new$ IF p.phase='specification' AND EXISTS(
 SELECT 1 FROM mission_assignments manager_job JOIN agent_missions manager_mission ON manager_mission.id=manager_job.mission_id
 JOIN agent_missions saved ON saved.id::text=manager_mission.project_evidence->>'previousMissionId'
 WHERE manager_job.id=p_job AND EXISTS(
SELECT 1 FROM mission_assignments target
 JOIN project_organization_assignments binding ON binding.assignment_id=target.id
 JOIN project_organization_nodes worker ON worker.id=binding.node_id
 JOIN mission_assignments candidate ON candidate.mission_id=target.mission_id AND candidate.job_key='compose' AND candidate.role='compose'
 JOIN mission_assignments first_review ON first_review.mission_id=target.mission_id AND first_review.job_key='review' AND first_review.role='review'
 WHERE target.mission_id=saved.id AND saved.project_id=p.id AND saved.project_kind='specification' AND saved.status='running' AND saved.deadline>now()
  AND saved.project_evidence->>'projectProfile'='game' AND saved.project_evidence#>>'{specificationBudget,version}'='1'
  AND position(E'\nExecutive source handoff: use the verified source reports supplied in projectEvidence.executiveSources.' in saved.objective)=0
  AND NOT (saved.objective ~* '(^|[^a-z0-9_])audit([^a-z0-9_]|$)' AND saved.objective ~* '(^|[^a-z0-9_])(workflow|operational|assignment histor|execution record)')
  AND CASE WHEN jsonb_typeof(saved.project_evidence#>'{specificationRecovery,priorReviews}')='array'
   THEN jsonb_array_length(saved.project_evidence#>'{specificationRecovery,priorReviews}')=0 ELSE true END
  AND target.status='queued' AND target.attempts=0 AND target.result IS NULL AND target.lease IS NULL AND target.lease_until IS NULL
  AND target.payload='{}'::jsonb AND worker.project_id=p.id AND worker.parent_id=n.id
  AND worker.kind='worker' AND worker.status='active' AND worker.deadline>now() AND 'analysis'=ANY(worker.tools)
  AND worker.agent_id=target.agent_id AND binding.contract_hash=encode(sha256(convert_to(project_canonical(worker.acceptance),'UTF8')),'hex')
  AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE target_assignment=target.id)
  AND NOT EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=target.id)
  AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=target.id)
  AND candidate.status='completed' AND candidate.agent_id<>first_review.agent_id
  AND candidate.result#>>'{specificationNormalization,operation}'='canonical-validation-and-contract-expansion'
  AND candidate.result#>>'{specificationNormalization,expandedHash}'=encode(sha256(convert_to(candidate.result->>'text','UTF8')),'hex')
  AND candidate.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb
  AND EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=candidate.id)
  AND first_review.status='completed' AND first_review.dependencies=ARRAY['compose']::text[]
  AND first_review.result->>'verdict'='changes_requested' AND jsonb_typeof(first_review.result->'findings')='array'
  AND first_review.result#>'{clarification,essential}' IS DISTINCT FROM 'true'::jsonb
  AND jsonb_array_length(CASE WHEN jsonb_typeof(first_review.result->'findings')='array' THEN first_review.result->'findings' ELSE '[]'::jsonb END)>0
  AND jsonb_array_length(CASE WHEN jsonb_typeof(first_review.result->'checks')='array' THEN first_review.result->'checks' ELSE '[]'::jsonb END)=6
  AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['requirement:assigned-outcome','criterion:1','criterion:2','overall-objective','factual-support','prior-findings']) expected(id)
   WHERE (SELECT count(*) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(first_review.result->'checks')='array' THEN first_review.result->'checks' ELSE '[]'::jsonb END) check_row
    WHERE check_row->>'id'=expected.id AND jsonb_typeof(check_row->'passed')='boolean' AND jsonb_typeof(check_row->'evidence')='string')<>1)
  AND EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(first_review.result->'checks')='array' THEN first_review.result->'checks' ELSE '[]'::jsonb END) check_row WHERE check_row->'passed'='false'::jsonb)
  AND (SELECT count(*) FROM mission_assignments stage WHERE stage.mission_id=saved.id AND stage.job_key IN ('compose','review','revision','review_again'))=4
  AND EXISTS(SELECT 1 FROM mission_assignments second_review WHERE second_review.mission_id=saved.id AND second_review.job_key='review_again'
   AND second_review.role='review' AND second_review.agent_id=first_review.agent_id AND second_review.dependencies=ARRAY['revision']::text[])

  AND EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=first_review.id)
  AND EXISTS(SELECT 1 FROM mission_calls call WHERE call.job_id=first_review.id AND call.status='completed' AND call.actual_tokens>0
   AND call.provider_receipt->>'version'='1' AND call.provider_receipt#>>'{receipt,operation}'='execution'
   AND call.provider_receipt#>>'{receipt,responseStatus}'='completed' AND length(call.provider_receipt#>>'{receipt,id}')>0
   AND length(call.provider_receipt#>>'{receipt,requestId}')>0)
  AND (
   target.role='revise' AND target.job_key='revision' AND target.dependencies=ARRAY['review']::text[] AND target.agent_id=candidate.agent_id
   OR target.role='review' AND target.job_key='review_again' AND target.dependencies=ARRAY['revision']::text[]
    AND target.agent_id=first_review.agent_id AND NOT 'development'=ANY(worker.tools)
    AND EXISTS(SELECT 1 FROM mission_assignments revision JOIN project_worker_admissions admission ON admission.assignment_id=revision.id
     WHERE revision.mission_id=saved.id AND revision.role='revise' AND revision.job_key='revision' AND revision.status='completed'
      AND revision.agent_id=candidate.agent_id AND revision.dependencies=ARRAY['review']::text[]
      AND revision.result#>>'{specificationNormalization,operation}'='canonical-validation-and-contract-expansion'
      AND revision.result#>>'{specificationNormalization,expandedHash}'=encode(sha256(convert_to(revision.result->>'text','UTF8')),'hex')
      AND revision.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb)) AND worker.id=w.id)) THEN
  SELECT CASE WHEN target.role='revise' THEN 40000 ELSE 24000 END INTO stage_limit
  FROM mission_assignments manager_job JOIN agent_missions manager_mission ON manager_mission.id=manager_job.mission_id
   JOIN agent_missions saved ON saved.id::text=manager_mission.project_evidence->>'previousMissionId'
   JOIN mission_assignments target ON target.mission_id=saved.id JOIN project_organization_assignments binding ON binding.assignment_id=target.id
  WHERE manager_job.id=p_job AND binding.node_id=w.id AND target.status='queued' AND target.job_key IN ('revision','review_again')
   AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE target_assignment=target.id)
   AND NOT EXISTS(SELECT 1 FROM unnest(target.dependencies) dependency WHERE NOT EXISTS(SELECT 1 FROM mission_assignments done
    WHERE done.mission_id=target.mission_id AND done.job_key=dependency AND done.status='completed'));
  IF stage_limit IS NULL OR p_tokens>stage_limit THEN RETURN NULL;END IF;
 ELSE
$new$||original||E'
 END IF;' from start_at for end_at-start_at);
 EXECUTE body;
END $patch$;

-- Reuse the existing authenticated resume marker; no job, attempt, child clock
-- or authority is created/reset by this marker.
DO $patch$
DECLARE body text; anchor text;
BEGIN
 body:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
 anchor:='  update mission_assignments set status=''queued'',available_at=now(),updated_at=now() where id=preparation_job.id;';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected correction context resume';END IF;
 EXECUTE replace(body,anchor,anchor||$new$
  IF p.phase='specification' THEN
   UPDATE mission_assignments resumed SET payload=resumed.payload||jsonb_build_object('deterministicReviewCommissioning',
    jsonb_build_object('assignmentId',eligible.id,'checkpointMissionId',saved.id))
   FROM mission_assignments eligible WHERE resumed.id=preparation_job.id AND EXISTS(
SELECT 1 FROM mission_assignments target
 JOIN project_organization_assignments binding ON binding.assignment_id=target.id
 JOIN project_organization_nodes worker ON worker.id=binding.node_id
 JOIN mission_assignments candidate ON candidate.mission_id=target.mission_id AND candidate.job_key='compose' AND candidate.role='compose'
 JOIN mission_assignments first_review ON first_review.mission_id=target.mission_id AND first_review.job_key='review' AND first_review.role='review'
 WHERE target.mission_id=saved.id AND saved.project_id=p.id AND saved.project_kind='specification' AND saved.status='running' AND saved.deadline>now()
  AND saved.project_evidence->>'projectProfile'='game' AND saved.project_evidence#>>'{specificationBudget,version}'='1'
  AND position(E'\nExecutive source handoff: use the verified source reports supplied in projectEvidence.executiveSources.' in saved.objective)=0
  AND NOT (saved.objective ~* '(^|[^a-z0-9_])audit([^a-z0-9_]|$)' AND saved.objective ~* '(^|[^a-z0-9_])(workflow|operational|assignment histor|execution record)')
  AND CASE WHEN jsonb_typeof(saved.project_evidence#>'{specificationRecovery,priorReviews}')='array'
   THEN jsonb_array_length(saved.project_evidence#>'{specificationRecovery,priorReviews}')=0 ELSE true END
  AND target.status='queued' AND target.attempts=0 AND target.result IS NULL AND target.lease IS NULL AND target.lease_until IS NULL
  AND target.payload='{}'::jsonb AND worker.project_id=p.id AND worker.parent_id=preparation_node.id
  AND worker.kind='worker' AND worker.status='active' AND worker.deadline>now() AND 'analysis'=ANY(worker.tools)
  AND worker.agent_id=target.agent_id AND binding.contract_hash=encode(sha256(convert_to(project_canonical(worker.acceptance),'UTF8')),'hex')
  AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE target_assignment=target.id)
  AND NOT EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=target.id)
  AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=target.id)
  AND candidate.status='completed' AND candidate.agent_id<>first_review.agent_id
  AND candidate.result#>>'{specificationNormalization,operation}'='canonical-validation-and-contract-expansion'
  AND candidate.result#>>'{specificationNormalization,expandedHash}'=encode(sha256(convert_to(candidate.result->>'text','UTF8')),'hex')
  AND candidate.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb
  AND EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=candidate.id)
  AND first_review.status='completed' AND first_review.dependencies=ARRAY['compose']::text[]
  AND first_review.result->>'verdict'='changes_requested' AND jsonb_typeof(first_review.result->'findings')='array'
  AND first_review.result#>'{clarification,essential}' IS DISTINCT FROM 'true'::jsonb
  AND jsonb_array_length(CASE WHEN jsonb_typeof(first_review.result->'findings')='array' THEN first_review.result->'findings' ELSE '[]'::jsonb END)>0
  AND jsonb_array_length(CASE WHEN jsonb_typeof(first_review.result->'checks')='array' THEN first_review.result->'checks' ELSE '[]'::jsonb END)=6
  AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['requirement:assigned-outcome','criterion:1','criterion:2','overall-objective','factual-support','prior-findings']) expected(id)
   WHERE (SELECT count(*) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(first_review.result->'checks')='array' THEN first_review.result->'checks' ELSE '[]'::jsonb END) check_row
    WHERE check_row->>'id'=expected.id AND jsonb_typeof(check_row->'passed')='boolean' AND jsonb_typeof(check_row->'evidence')='string')<>1)
  AND EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(first_review.result->'checks')='array' THEN first_review.result->'checks' ELSE '[]'::jsonb END) check_row WHERE check_row->'passed'='false'::jsonb)
  AND (SELECT count(*) FROM mission_assignments stage WHERE stage.mission_id=saved.id AND stage.job_key IN ('compose','review','revision','review_again'))=4
  AND EXISTS(SELECT 1 FROM mission_assignments second_review WHERE second_review.mission_id=saved.id AND second_review.job_key='review_again'
   AND second_review.role='review' AND second_review.agent_id=first_review.agent_id AND second_review.dependencies=ARRAY['revision']::text[])

  AND EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=first_review.id)
  AND EXISTS(SELECT 1 FROM mission_calls call WHERE call.job_id=first_review.id AND call.status='completed' AND call.actual_tokens>0
   AND call.provider_receipt->>'version'='1' AND call.provider_receipt#>>'{receipt,operation}'='execution'
   AND call.provider_receipt#>>'{receipt,responseStatus}'='completed' AND length(call.provider_receipt#>>'{receipt,id}')>0
   AND length(call.provider_receipt#>>'{receipt,requestId}')>0)
  AND (
   target.role='revise' AND target.job_key='revision' AND target.dependencies=ARRAY['review']::text[] AND target.agent_id=candidate.agent_id
   OR target.role='review' AND target.job_key='review_again' AND target.dependencies=ARRAY['revision']::text[]
    AND target.agent_id=first_review.agent_id AND NOT 'development'=ANY(worker.tools)
    AND EXISTS(SELECT 1 FROM mission_assignments revision JOIN project_worker_admissions admission ON admission.assignment_id=revision.id
     WHERE revision.mission_id=saved.id AND revision.role='revise' AND revision.job_key='revision' AND revision.status='completed'
      AND revision.agent_id=candidate.agent_id AND revision.dependencies=ARRAY['review']::text[]
      AND revision.result#>>'{specificationNormalization,operation}'='canonical-validation-and-contract-expansion'
      AND revision.result#>>'{specificationNormalization,expandedHash}'=encode(sha256(convert_to(revision.result->>'text','UTF8')),'hex')
      AND revision.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb)) AND target.id=eligible.id);
  END IF;
$new$);
END $patch$;

-- Enforce zero management routing/execution even before a resume marker exists.
DO $patch$
DECLARE body text; anchor text;
BEGIN
 body:=pg_get_functiondef('public.project_org_call_guard()'::regprocedure);
 anchor:=' manager:=n.kind<>''worker'';';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected correction call guard';END IF;
 EXECUTE replace(body,anchor,anchor||$new$
 IF manager AND EXISTS(SELECT 1 FROM mission_assignments manager_job JOIN agent_missions manager_mission ON manager_mission.id=manager_job.mission_id
  JOIN agent_missions saved ON saved.id::text=manager_mission.project_evidence->>'previousMissionId'
  JOIN work_projects p ON p.id=saved.project_id
  WHERE manager_job.id=new.job_id AND manager_mission.project_kind='management' AND manager_mission.project_id=p.id
   AND p.phase='specification' AND NOT project_provider_mode(p.id) AND EXISTS(
SELECT 1 FROM mission_assignments target
 JOIN project_organization_assignments binding ON binding.assignment_id=target.id
 JOIN project_organization_nodes worker ON worker.id=binding.node_id
 JOIN mission_assignments candidate ON candidate.mission_id=target.mission_id AND candidate.job_key='compose' AND candidate.role='compose'
 JOIN mission_assignments first_review ON first_review.mission_id=target.mission_id AND first_review.job_key='review' AND first_review.role='review'
 WHERE target.mission_id=saved.id AND saved.project_id=p.id AND saved.project_kind='specification' AND saved.status='running' AND saved.deadline>now()
  AND saved.project_evidence->>'projectProfile'='game' AND saved.project_evidence#>>'{specificationBudget,version}'='1'
  AND position(E'\nExecutive source handoff: use the verified source reports supplied in projectEvidence.executiveSources.' in saved.objective)=0
  AND NOT (saved.objective ~* '(^|[^a-z0-9_])audit([^a-z0-9_]|$)' AND saved.objective ~* '(^|[^a-z0-9_])(workflow|operational|assignment histor|execution record)')
  AND CASE WHEN jsonb_typeof(saved.project_evidence#>'{specificationRecovery,priorReviews}')='array'
   THEN jsonb_array_length(saved.project_evidence#>'{specificationRecovery,priorReviews}')=0 ELSE true END
  AND target.status='queued' AND target.attempts=0 AND target.result IS NULL AND target.lease IS NULL AND target.lease_until IS NULL
  AND target.payload='{}'::jsonb AND worker.project_id=p.id AND worker.parent_id=n.id
  AND worker.kind='worker' AND worker.status='active' AND worker.deadline>now() AND 'analysis'=ANY(worker.tools)
  AND worker.agent_id=target.agent_id AND binding.contract_hash=encode(sha256(convert_to(project_canonical(worker.acceptance),'UTF8')),'hex')
  AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE target_assignment=target.id)
  AND NOT EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=target.id)
  AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=target.id)
  AND candidate.status='completed' AND candidate.agent_id<>first_review.agent_id
  AND candidate.result#>>'{specificationNormalization,operation}'='canonical-validation-and-contract-expansion'
  AND candidate.result#>>'{specificationNormalization,expandedHash}'=encode(sha256(convert_to(candidate.result->>'text','UTF8')),'hex')
  AND candidate.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb
  AND EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=candidate.id)
  AND first_review.status='completed' AND first_review.dependencies=ARRAY['compose']::text[]
  AND first_review.result->>'verdict'='changes_requested' AND jsonb_typeof(first_review.result->'findings')='array'
  AND first_review.result#>'{clarification,essential}' IS DISTINCT FROM 'true'::jsonb
  AND jsonb_array_length(CASE WHEN jsonb_typeof(first_review.result->'findings')='array' THEN first_review.result->'findings' ELSE '[]'::jsonb END)>0
  AND jsonb_array_length(CASE WHEN jsonb_typeof(first_review.result->'checks')='array' THEN first_review.result->'checks' ELSE '[]'::jsonb END)=6
  AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['requirement:assigned-outcome','criterion:1','criterion:2','overall-objective','factual-support','prior-findings']) expected(id)
   WHERE (SELECT count(*) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(first_review.result->'checks')='array' THEN first_review.result->'checks' ELSE '[]'::jsonb END) check_row
    WHERE check_row->>'id'=expected.id AND jsonb_typeof(check_row->'passed')='boolean' AND jsonb_typeof(check_row->'evidence')='string')<>1)
  AND EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(first_review.result->'checks')='array' THEN first_review.result->'checks' ELSE '[]'::jsonb END) check_row WHERE check_row->'passed'='false'::jsonb)
  AND (SELECT count(*) FROM mission_assignments stage WHERE stage.mission_id=saved.id AND stage.job_key IN ('compose','review','revision','review_again'))=4
  AND EXISTS(SELECT 1 FROM mission_assignments second_review WHERE second_review.mission_id=saved.id AND second_review.job_key='review_again'
   AND second_review.role='review' AND second_review.agent_id=first_review.agent_id AND second_review.dependencies=ARRAY['revision']::text[])

  AND EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=first_review.id)
  AND EXISTS(SELECT 1 FROM mission_calls call WHERE call.job_id=first_review.id AND call.status='completed' AND call.actual_tokens>0
   AND call.provider_receipt->>'version'='1' AND call.provider_receipt#>>'{receipt,operation}'='execution'
   AND call.provider_receipt#>>'{receipt,responseStatus}'='completed' AND length(call.provider_receipt#>>'{receipt,id}')>0
   AND length(call.provider_receipt#>>'{receipt,requestId}')>0)
  AND (
   target.role='revise' AND target.job_key='revision' AND target.dependencies=ARRAY['review']::text[] AND target.agent_id=candidate.agent_id
   OR target.role='review' AND target.job_key='review_again' AND target.dependencies=ARRAY['revision']::text[]
    AND target.agent_id=first_review.agent_id AND NOT 'development'=ANY(worker.tools)
    AND EXISTS(SELECT 1 FROM mission_assignments revision JOIN project_worker_admissions admission ON admission.assignment_id=revision.id
     WHERE revision.mission_id=saved.id AND revision.role='revise' AND revision.job_key='revision' AND revision.status='completed'
      AND revision.agent_id=candidate.agent_id AND revision.dependencies=ARRAY['review']::text[]
      AND revision.result#>>'{specificationNormalization,operation}'='canonical-validation-and-contract-expansion'
      AND revision.result#>>'{specificationNormalization,expandedHash}'=encode(sha256(convert_to(revision.result->>'text','UTF8')),'hex')
      AND revision.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb)))) THEN
  RAISE EXCEPTION 'Deterministic specification correction commissioning cannot purchase management inference';
 END IF;
$new$);
END $patch$;
COMMIT;
