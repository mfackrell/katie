-- Restore only the unused internal interval lost to a proven zero-call
-- coordination block. This is a read-only projection of the existing resume;
-- the existing authenticated controller remains the sole writer.
BEGIN;
CREATE FUNCTION public.project_management_context_checkpoint_clock(p_project uuid,p_manager uuid,p_checkpoint uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=public,pg_temp AS $function$
DECLARE p work_projects; manager agent_missions; saved agent_missions; job mission_assignments;
 n project_organization_nodes; blocked project_events; authority project_organization_authority;
 next_deadline timestamptz; worker_deadline timestamptz; remaining interval;
BEGIN
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 SELECT * INTO manager FROM agent_missions WHERE id=p_manager AND project_id=p.id;
 SELECT * INTO saved FROM agent_missions WHERE id=p_checkpoint AND project_id=p.id;
 SELECT * INTO job FROM mission_assignments WHERE mission_id=manager.id;
 SELECT * INTO n FROM project_organization_nodes WHERE id::text=manager.project_evidence->>'organizationNodeId' AND project_id=p.id;
 SELECT * INTO authority FROM project_organization_authority WHERE project_id=p.id;
 SELECT * INTO blocked FROM project_events WHERE project_id=p.id AND event='block' AND created_at=p.updated_at ORDER BY id LIMIT 1;
 IF NOT coalesce((p.status='blocked' AND p.phase='specification' AND p.profile='game' AND p.organization_version=1
  AND p.active_mission_id=manager.id AND manager.project_evidence->>'previousMissionId'=saved.id::text
  AND project_management_context_preparation_failed(manager.id) AND job.attempts=1
  AND p.lease IS NULL AND p.lease_until IS NULL AND p.spec IS NULL AND p.approved_hash IS NULL AND p.approval_hash IS NULL AND p.cycles=0
  AND n.status='active' AND n.deadline>now() AND manager.deadline>now() AND manager.deadline<=p.deadline
  AND authority.autonomous_execution AND authority.ceiling_microusd>0 AND authority.per_call_microusd>0
  AND standalone_authorize_scope(authority.owner_id,p.actor_id,p.chat_id)
  AND authority.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
  AND p.deadline>now()+interval '180 seconds' AND saved.deadline<=now()+interval '180 seconds'
  AND blocked.id IS NOT NULL AND (SELECT count(*) FROM project_events WHERE project_id=p.id AND event='block' AND created_at=p.updated_at)=1
  AND blocked.data=jsonb_build_object('detail','Management evidence could not be prepared within its existing input limit. Saved work and unused inference authority are preserved.')
  AND p.detail=blocked.data->>'detail' AND p.impediment->>'impediment'=p.detail AND p.impediment->>'step'=p.phase
  AND blocked.created_at>=manager.updated_at AND blocked.created_at>=job.updated_at
  AND blocked.created_at>=saved.created_at AND blocked.created_at>=authority.created_at
  AND saved.deadline>blocked.created_at AND saved.deadline<=p.deadline AND saved.max_minutes>0
  AND saved.deadline-blocked.created_at<=make_interval(mins=>saved.max_minutes)
  AND saved.result IS NULL AND saved.repository_id IS NULL
  AND (saved.status='running' AND saved.detail IS NULL AND saved.updated_at<=blocked.created_at
   OR saved.status='blocked' AND saved.deadline<=now() AND saved.detail='Mission deadline reached. Inspect partial results; no new work will start.')
  AND (SELECT count(*) FROM mission_assignments WHERE mission_id=saved.id)=5
  AND EXISTS(SELECT 1 FROM mission_assignments WHERE mission_id=saved.id AND role='plan' AND job_key='plan' AND status='completed' AND attempts=0)
  AND EXISTS(
SELECT 1 FROM mission_assignments target
 JOIN project_organization_assignments binding ON binding.assignment_id=target.id
 JOIN project_organization_nodes worker ON worker.id=binding.node_id
 JOIN mission_assignments candidate ON candidate.mission_id=target.mission_id AND candidate.job_key='compose' AND candidate.role='compose'
 JOIN mission_assignments first_review ON first_review.mission_id=target.mission_id AND first_review.job_key='review' AND first_review.role='review'
 WHERE target.mission_id=saved.id AND saved.project_id=p.id AND saved.project_kind='specification' AND saved.status IN ('running','blocked') AND saved.deadline>blocked.created_at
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
      AND revision.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb)))
  AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(saved.team) member WHERE NOT EXISTS(SELECT 1 FROM managed_agents a
   WHERE a.id::text=member->>'id' AND NOT a.archived AND member->'config'=a.config AND (member->>'version')::integer=a.version))
  AND NOT EXISTS(SELECT 1 FROM mission_assignments j JOIN agent_missions m ON m.id=j.mission_id WHERE m.project_id=p.id
   AND (j.created_at>blocked.created_at OR j.updated_at>blocked.created_at OR j.lease IS NOT NULL OR j.lease_until IS NOT NULL OR j.status IN ('running','waiting_external')))
  AND NOT EXISTS(SELECT 1 FROM mission_calls c JOIN mission_assignments j ON j.id=c.job_id JOIN agent_missions m ON m.id=j.mission_id
   WHERE m.project_id=p.id AND (c.created_at>blocked.created_at OR c.status<>'completed' OR c.actual_tokens IS NULL OR c.organization_exposure_microusd IS NULL
    OR (c.provider_receipt->>'observedAt')::timestamptz>blocked.created_at))
  AND NOT EXISTS(SELECT 1 FROM project_worker_admissions a JOIN mission_assignments j ON j.id=a.assignment_id JOIN agent_missions m ON m.id=j.mission_id
   WHERE m.project_id=p.id AND a.created_at>blocked.created_at)
  AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE project_id=p.id AND created_at>blocked.created_at)
  AND NOT EXISTS(SELECT 1 FROM project_organization_decisions WHERE project_id=p.id AND created_at>blocked.created_at)
  AND NOT EXISTS(SELECT 1 FROM project_organization_nodes WHERE project_id=p.id AND created_at>blocked.created_at)
  AND NOT EXISTS(SELECT 1 FROM project_organization_contract_changes WHERE project_id=p.id AND changed_at>blocked.created_at)
  AND NOT EXISTS(SELECT 1 FROM project_organization_plans plan JOIN project_organization_nodes node ON node.id=plan.node_id WHERE node.project_id=p.id AND plan.updated_at>blocked.created_at)
  AND NOT EXISTS(SELECT 1 FROM project_events WHERE project_id=p.id AND event='resume' AND data->>'recovery'='management-context-preparation' AND data->>'assignmentId'=job.id::text)
  AND NOT EXISTS(SELECT 1 FROM agent_tasks task JOIN mission_assignments j ON j.id=task.id JOIN agent_missions m ON m.id=j.mission_id
   WHERE m.project_id=p.id AND task.status IN ('dispatching','submitted'))
  AND NOT EXISTS(SELECT 1 FROM benchmark_budget_accounts WHERE developer_project_id=p.id)
  AND NOT project_provider_mode(p.id) AND NOT project_provider_request_pending(p.id)
 ),false) THEN RETURN NULL;END IF;
 SELECT min(worker.deadline) INTO worker_deadline FROM mission_assignments j
  JOIN project_organization_assignments binding ON binding.assignment_id=j.id JOIN project_organization_nodes worker ON worker.id=binding.node_id
  WHERE j.mission_id=saved.id AND j.role IN ('compose','review','revise');
 remaining:=saved.deadline-blocked.created_at;
 next_deadline:=least(p.deadline,manager.deadline,n.deadline,worker_deadline,now()+remaining,now()+make_interval(mins=>saved.max_minutes));
 IF worker_deadline IS NULL OR next_deadline<=now()+interval '180 seconds' OR next_deadline<=saved.deadline THEN RETURN NULL;END IF;
 RETURN jsonb_build_object('checkpointMissionId',saved.id,'blockEventId',blocked.id,'previousDeadline',saved.deadline,
  'deadline',next_deadline,'unusedMilliseconds',extract(epoch FROM remaining)*1000);
END $function$;
REVOKE ALL ON FUNCTION public.project_management_context_checkpoint_clock(uuid,uuid,uuid) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.project_management_context_checkpoint_clock(uuid,uuid,uuid) TO service_role;

DO $patch$
DECLARE body text;anchor text;
BEGIN
 body:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
 anchor:='preparation_deadline timestamptz;';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected preparation clock declarations';END IF;
 body:=replace(body,anchor,'preparation_deadline timestamptz; preparation_clock jsonb;');
 anchor:=$old$  if not coalesce((
   project_management_context_preparation_failed(coordinator.id)$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected preparation clock admission';END IF;
 body:=replace(body,anchor,$new$  preparation_clock:=project_management_context_checkpoint_clock(p.id,coordinator.id,saved.id);
  IF preparation_clock IS NOT NULL THEN preparation_deadline:=(preparation_clock->>'deadline')::timestamptz;END IF;
$new$||anchor);
 anchor:='or preparation_pause.id is not null and preparation_deadline>saved.deadline and preparation_deadline>now()';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected preparation clock eligibility';END IF;
 body:=replace(body,anchor,'or (preparation_pause.id is not null or preparation_clock is not null) and preparation_deadline>saved.deadline and preparation_deadline>now()');
 anchor:=$old$'previousCheckpointDeadline',saved.deadline,'checkpointDeadline',preparation_deadline,$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected preparation clock receipt';END IF;
 body:=replace(body,anchor,anchor||$new$
   'checkpointBlockEventId',preparation_clock->>'blockEventId','unusedCheckpointMilliseconds',preparation_clock->'unusedMilliseconds',
$new$);
 anchor:=$old$   update agent_missions set status='running',deadline=preparation_deadline,updated_at=now() where id=saved.id;$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected preparation clock writer';END IF;
 -- The receipt above captured the prior row; subsequent existing deterministic
 -- marker checks must use the newly committed internal deadline.
 body:=replace(body,anchor,$new$   update agent_missions set status='running',deadline=preparation_deadline,
    detail=case when preparation_clock is not null and detail='Mission deadline reached. Inspect partial results; no new work will start.' then null else detail end,
    updated_at=now() where id=saved.id;
   saved.status:='running';saved.deadline:=preparation_deadline;
   IF preparation_clock IS NOT NULL AND saved.detail='Mission deadline reached. Inspect partial results; no new work will start.' THEN saved.detail:=NULL;END IF;
$new$);
 EXECUTE body;
END $patch$;
COMMIT;
