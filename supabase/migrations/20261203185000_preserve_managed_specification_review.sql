-- Legacy resource recovery predates managed organizations. It must not discard
-- an organization's saved execution pointer or restart its failure accounting.
BEGIN;
DO $patch$
DECLARE body text; anchor text;
BEGIN
 body:=pg_get_functiondef('public.resume_authorized_game_project(uuid)'::regprocedure);
 anchor:=$old$if not found or p.status<>'blocked' or p.profile<>'game' or p.phase<>'specification'$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected legacy game resource recovery';END IF;
 EXECUTE replace(body,anchor,anchor||' or p.organization_version<>0');
END $patch$;

-- Restore only the existing zero-call coordinator displaced by that legacy
-- writer. Both failed coordinators and the completed technical work are retained.
-- The ordinary authenticated context-preparation resume remains required next.
DO $patch$
DECLARE body text; anchor text;
BEGIN
 body:=pg_get_functiondef('public.recover_game_specification_checkpoint(uuid)'::regprocedure);
 anchor:=$old$  -- An active mission must have finished or expired; never steal a live lease.$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected managed checkpoint recovery entry';END IF;
 EXECUTE replace(body,anchor,$new$
  IF p.organization_version=1 AND NOT project_provider_mode(p.id) AND project_management_context_preparation_failed(p.active_mission_id) THEN
   DECLARE
    detached agent_missions; original agent_missions; saved agent_missions;
    legacy project_events; prior_checkpoint project_events; authority project_organization_authority; financial project_events;
    compose_job mission_assignments; review_job mission_assignments; contract project_worker_contracts;
    director project_organization_nodes; developer project_organization_nodes; reviewer project_organization_nodes;
   BEGIN
    SELECT * INTO detached FROM agent_missions WHERE id=p.active_mission_id;
    SELECT * INTO legacy FROM project_events WHERE project_id=p.id AND event='developer_budget_recovery_started' ORDER BY created_at DESC,id DESC LIMIT 1;
    SELECT * INTO original FROM agent_missions WHERE id::text=legacy.data->>'originalMissionId' AND project_id=p.id;
    SELECT * INTO saved FROM agent_missions WHERE id::text=original.project_evidence->>'previousMissionId' AND project_id=p.id;
    SELECT * INTO prior_checkpoint FROM project_events WHERE project_id=p.id AND event='game_specification_checkpoint_recovered'
     AND data->>'recoveryType'='retained_rejected_specification_correction' AND data->>'missionId'=saved.id::text;
    SELECT * INTO compose_job FROM mission_assignments WHERE id::text=prior_checkpoint.data->>'composeAssignmentId' AND mission_id=saved.id;
    SELECT * INTO review_job FROM mission_assignments WHERE mission_id=saved.id AND job_key='review' AND role='review';
    SELECT * INTO contract FROM project_worker_contracts WHERE target_assignment=compose_job.id;
    SELECT * INTO director FROM project_organization_nodes WHERE id::text=original.project_evidence->>'organizationNodeId' AND project_id=p.id;
    SELECT * INTO developer FROM project_organization_nodes WHERE id=contract.worker_id;
    SELECT n.* INTO reviewer FROM project_organization_nodes n JOIN project_organization_assignments b ON b.node_id=n.id WHERE b.assignment_id=review_job.id;
    SELECT * INTO authority FROM project_organization_authority WHERE project_id=p.id;
    SELECT * INTO financial FROM project_events WHERE project_id=p.id AND event='organization_financial_authority' AND created_at=authority.created_at ORDER BY id LIMIT 1;
    IF coalesce((
     p.lease IS NULL AND p.lease_until IS NULL AND p.spec IS NULL AND p.approval_hash IS NULL AND p.approved_hash IS NULL AND p.cycles=0
     AND detached.id<>original.id AND detached.project_id=p.id AND detached.deadline>now() AND detached.deadline<=p.deadline
     AND detached.project_evidence=jsonb_build_object('organizationNodeId',director.id,'previousMissionId',NULL)
     AND project_management_context_preparation_failed(original.id) AND original.deadline>now() AND original.deadline<=p.deadline
     AND (SELECT attempts FROM mission_assignments WHERE mission_id=original.id)=1
     AND legacy.id IS NOT NULL AND legacy.created_at>=original.updated_at AND legacy.created_at<detached.created_at
     AND legacy.data->'codingApproved'='false'::jsonb
     AND EXISTS(SELECT 1 FROM project_events WHERE project_id=p.id AND event='resource_authorization'
      AND data->>'approvalRef'=legacy.data->>'approvalRef' AND created_at<=legacy.created_at)
     AND director.kind='project_director' AND director.parent_id IS NULL AND director.status='active' AND director.decision_needed
     AND director.deadline>now() AND director.deadline<=p.deadline
     AND saved.project_kind='specification' AND saved.status='running' AND saved.result IS NULL
     AND saved.deadline>now()+interval '10 minutes' AND saved.deadline<=p.deadline AND saved.created_at<original.created_at
     AND saved.project_evidence->>'projectProfile'='game' AND saved.project_evidence#>>'{specificationBudget,version}'='1'
     AND prior_checkpoint.id IS NOT NULL AND prior_checkpoint.data->'independentReviewRequired'='true'::jsonb
     AND prior_checkpoint.data->>'authorizationEventId'=financial.id::text
     AND compose_job.role='compose' AND compose_job.job_key='compose' AND compose_job.status='completed' AND compose_job.attempts>0
     AND compose_job.lease IS NULL AND compose_job.lease_until IS NULL AND compose_job.updated_at<=original.created_at
     AND length(compose_job.result->>'text') BETWEEN 100 AND 200000
     AND compose_job.result#>>'{specificationNormalization,operation}'='canonical-validation-and-contract-expansion'
     AND compose_job.result#>>'{specificationNormalization,expandedHash}'=encode(sha256(convert_to(compose_job.result->>'text','UTF8')),'hex')
     AND compose_job.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb
     AND EXISTS(SELECT 1 FROM mission_calls WHERE job_id=compose_job.id AND status='completed' AND actual_tokens>0 AND organization_exposure_microusd>0
      AND provider_receipt#>>'{receipt,operation}'='execution' AND provider_receipt#>>'{receipt,responseStatus}'='completed'
      AND length(provider_receipt#>>'{receipt,id}')>0 AND length(provider_receipt#>>'{receipt,requestId}')>0)
     AND contract.project_id=p.id AND contract.role='compose' AND contract.manager_id=director.id AND contract.deadline>now()
     AND contract.scope_hash IS NOT DISTINCT FROM p.approved_hash AND contract.parent_hash=encode(sha256(convert_to(director.objective,'UTF8')),'hex')
     AND contract.agent_version=(SELECT version FROM managed_agents WHERE id=compose_job.agent_id AND NOT archived)
     AND EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=compose_job.id AND contract_id=contract.id
      AND fingerprint=encode(sha256(convert_to(jsonb_build_object('mission',compose_job.mission_id,'worker',compose_job.agent_id,'role',compose_job.role,
       'instruction',compose_job.instruction,'payload',compose_job.payload-'development_input'-'reviewModelCheckpoint','dependencies',compose_job.dependencies)::text,'UTF8')),'hex'))
     AND developer.project_id=p.id AND developer.parent_id=director.id AND developer.agent_id=compose_job.agent_id AND developer.kind='worker'
     AND reviewer.project_id=p.id AND reviewer.parent_id=director.id AND reviewer.agent_id=review_job.agent_id AND reviewer.kind='worker'
     AND reviewer.id<>developer.id AND reviewer.status='active' AND reviewer.deadline>now() AND reviewer.deadline<=p.deadline
     AND 'analysis'=ANY(reviewer.tools) AND NOT 'development'=ANY(reviewer.tools)
     AND review_job.status='queued' AND review_job.attempts=0 AND review_job.result IS NULL AND review_job.payload='{}'::jsonb
     AND review_job.lease IS NULL AND review_job.lease_until IS NULL AND review_job.dependencies=ARRAY['compose']::text[]
     AND EXISTS(SELECT 1 FROM project_organization_assignments WHERE assignment_id=review_job.id AND node_id=reviewer.id
      AND contract_hash=encode(sha256(convert_to(project_canonical(reviewer.acceptance),'UTF8')),'hex'))
     AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE target_assignment=review_job.id)
     AND NOT EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=review_job.id)
     AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=review_job.id)
     AND NOT EXISTS(SELECT 1 FROM mission_assignments WHERE mission_id=saved.id AND role='revise')
     AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(saved.team) member WHERE NOT EXISTS(SELECT 1 FROM managed_agents a
      WHERE a.id::text=member->>'id' AND NOT a.archived AND member->'config'=a.config AND (member->>'version')::integer=a.version))
     AND authority.autonomous_execution AND authority.ceiling_microusd>0 AND authority.per_call_microusd>0
     AND standalone_authorize_scope(authority.owner_id,p.actor_id,p.chat_id)
     AND authority.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
     AND financial.data=jsonb_build_object('owner',authority.owner_id,'objectiveHash',authority.objective_hash,
      'ceilingMicrousd',authority.ceiling_microusd,'perCallMicrousd',authority.per_call_microusd,'autonomousExecution',true,
      'terms',jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,'repositoryId',p.repository_id,
       'repository',p.repository_full_name,'deadline',financial.data#>>'{terms,deadline}',
       'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance)))
     AND (financial.data#>>'{terms,deadline}')::timestamptz=p.deadline
     AND p.token_allowance-spent>=saved.token_allowance-greatest(saved.reserved_tokens,saved.actual_tokens)+(saved.project_evidence#>>'{specificationBudget,futureTokens}')::bigint
     AND NOT EXISTS(SELECT 1 FROM agent_missions WHERE project_id=p.id AND id<>saved.id AND status IN('draft','running','awaiting_approval'))
     AND NOT EXISTS(SELECT 1 FROM mission_assignments j JOIN agent_missions m ON m.id=j.mission_id WHERE m.project_id=p.id
      AND (j.lease IS NOT NULL OR j.lease_until IS NOT NULL OR j.status IN('running','waiting_external')))
     AND NOT EXISTS(SELECT 1 FROM agent_tasks t JOIN mission_assignments j ON j.id=t.id JOIN agent_missions m ON m.id=j.mission_id
      WHERE m.project_id=p.id AND t.status IN('dispatching','submitted'))
     AND NOT EXISTS(SELECT 1 FROM mission_calls c JOIN mission_assignments j ON j.id=c.job_id JOIN agent_missions m ON m.id=j.mission_id
      WHERE m.project_id=p.id AND (c.status<>'completed' OR c.actual_tokens IS NULL OR c.organization_exposure_microusd IS NULL))
     AND NOT EXISTS(SELECT 1 FROM benchmark_budget_accounts WHERE developer_project_id=p.id) AND NOT project_provider_request_pending(p.id)
     AND (SELECT coalesce(sum(c.organization_exposure_microusd),0) FROM mission_calls c JOIN mission_assignments j ON j.id=c.job_id
      JOIN agent_missions m ON m.id=j.mission_id WHERE m.project_id=p.id)<authority.ceiling_microusd
     AND NOT EXISTS(SELECT 1 FROM project_events WHERE project_id=p.id AND event='game_specification_checkpoint_recovered'
      AND data->>'recoveryType'='restore_displaced_management_checkpoint' AND data->>'detachedMissionId'=detached.id::text)
    ),false) THEN
     INSERT INTO project_events(project_id,event,data) VALUES(p.id,'game_specification_checkpoint_recovered',jsonb_build_object(
      'recoveryType','restore_displaced_management_checkpoint','detachedMissionId',detached.id,'restoredManagerId',original.id,
      'missionId',saved.id,'composeAssignmentId',compose_job.id,'reviewAssignmentId',review_job.id,
      'candidateHash',compose_job.result#>>'{specificationNormalization,expandedHash}','budgetRecoveryEventId',legacy.id,
      'authorizationEventId',financial.id,'chargedTokens',spent,'providerCallsDispatched',0,'independentReviewRequired',true));
     UPDATE work_projects SET active_mission_id=original.id,updated_at=now(),detail='The original saved coordinator and completed specification are restored for deterministic independent review commissioning.' WHERE id=p.id;
     PERFORM project_publish(p.id,'The completed specification is preserved. The existing authenticated continuation can resume its independent reviewer without another management inference.');
     RETURN true;
    END IF;
   END;
  END IF;
  -- An active mission must have finished or expired; never steal a live lease.$new$);
 -- A managed context preparation failure with a live child belongs to its
 -- existing controller. The old validated-draft branch must not fork that child.
 body:=pg_get_functiondef('public.recover_game_specification_checkpoint(uuid)'::regprocedure);
 anchor:=$old$  -- Source must be a persisted, completed specification composition, never a$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected completed specification fallback';END IF;
 EXECUTE replace(body,anchor,$new$  IF p.organization_version=1 AND project_management_context_preparation_failed(p.active_mission_id) THEN RETURN false; END IF;
  -- Source must be a persisted, completed specification composition, never a$new$);
END $patch$;
CREATE UNIQUE INDEX project_displaced_management_one_restore ON public.project_events(project_id,(data->>'detachedMissionId'))
 WHERE event='game_specification_checkpoint_recovered' AND data->>'recoveryType'='restore_displaced_management_checkpoint';
CREATE TRIGGER project_displaced_management_restore_immutable BEFORE UPDATE OR DELETE ON public.project_events
 FOR EACH ROW WHEN(old.event='game_specification_checkpoint_recovered' AND old.data->>'recoveryType'='restore_displaced_management_checkpoint')
 EXECUTE FUNCTION public.project_org_change_immutable();

-- Retain the normal authenticated context resume and its immutable prior-state
-- receipt. Its fixed first specification reviewer is deterministic work.
-- Match the existing TypeScript eligibility exactly: dynamic executive/audit
-- evidence and nonempty retained review findings use the existing model path.
-- Explicit ASCII word boundaries preserve JavaScript /\b/ semantics.
DO $patch$
DECLARE body text; anchor text;
BEGIN
 body:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
 anchor:='  update mission_assignments set status=''queued'',available_at=now(),updated_at=now() where id=preparation_job.id;';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected context preparation assignment resume';END IF;
 EXECUTE replace(body,anchor,anchor||$new$
  update mission_assignments resumed set payload=resumed.payload||jsonb_build_object('deterministicReviewCommissioning',
   jsonb_build_object('assignmentId',review.id,'checkpointMissionId',saved.id))
  from mission_assignments review join project_organization_assignments binding on binding.assignment_id=review.id
   join project_organization_nodes worker on worker.id=binding.node_id
  where resumed.id=preparation_job.id and p.phase='specification' and saved.project_kind='specification'
   and saved.project_evidence->>'projectProfile'='game' and saved.project_evidence#>>'{specificationBudget,version}'='1'
   and position(E'\nExecutive source handoff: use the verified source reports supplied in projectEvidence.executiveSources.' in saved.objective)=0
   and not (saved.objective ~* '(^|[^a-z0-9_])audit([^a-z0-9_]|$)'
    and saved.objective ~* '(^|[^a-z0-9_])(workflow|operational|assignment histor|execution record)')
   and case when jsonb_typeof(saved.project_evidence#>'{specificationRecovery,priorReviews}')='array'
    then jsonb_array_length(saved.project_evidence#>'{specificationRecovery,priorReviews}')=0 else true end
   and review.mission_id=saved.id and review.role='review' and review.job_key='review' and review.status='queued'
   and review.attempts=0 and review.result is null and review.lease is null and review.lease_until is null
   and review.dependencies=array['compose']::text[] and worker.project_id=p.id and worker.parent_id=preparation_node.id
   and worker.kind='worker' and worker.status='active' and worker.deadline>now() and 'analysis'=any(worker.tools)
   and not 'development'=any(worker.tools) and worker.agent_id=review.agent_id
   and binding.contract_hash=encode(sha256(convert_to(project_canonical(worker.acceptance),'UTF8')),'hex')
   and not exists(select 1 from project_worker_contracts where target_assignment=review.id)
   and not exists(select 1 from project_worker_admissions where assignment_id=review.id)
   and not exists(select 1 from mission_calls where job_id=review.id)
   and not exists(select 1 from mission_assignments where mission_id=saved.id and (role='revise' or role='review' and id<>review.id))
   and exists(select 1 from mission_assignments candidate join project_worker_admissions admission on admission.assignment_id=candidate.id
    where candidate.mission_id=saved.id and candidate.role='compose' and candidate.job_key='compose' and candidate.status='completed'
     and candidate.agent_id<>review.agent_id and candidate.result#>>'{specificationNormalization,operation}'='canonical-validation-and-contract-expansion'
     and candidate.result#>>'{specificationNormalization,expandedHash}'=encode(sha256(convert_to(candidate.result->>'text','UTF8')),'hex')
     and candidate.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb);
$new$);
END $patch$;

-- Use the same native allocation projection, capped by the existing V1 review
-- stage. It remains a read-only plan; ordinary SMART admission grants the work.
DO $patch$
DECLARE body text; anchor text;
BEGIN
 body:=pg_get_functiondef('public.project_org_review_token_plan(uuid,uuid,uuid,bigint)'::regprocedure);
 anchor:='authority project_organization_authority;';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected initial review resource declarations';END IF;
 body:=replace(body,anchor,anchor||' stage_limit bigint;');
 anchor:=$old$ SELECT coalesce(sum(CASE WHEN call.status='completed' AND call.actual_tokens=0 THEN 0$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>3 THEN RAISE EXCEPTION 'Unexpected initial review resource ledger';END IF;
 body:=overlay(body placing $new$ IF p.phase='specification' THEN
  stage_limit:=24000;
  IF p_tokens>stage_limit OR NOT EXISTS(
   SELECT 1 FROM mission_assignments manager_job JOIN agent_missions manager_mission ON manager_mission.id=manager_job.mission_id
    JOIN agent_missions saved ON saved.id::text=manager_mission.project_evidence->>'previousMissionId'
    JOIN mission_assignments review ON review.mission_id=saved.id JOIN project_organization_assignments binding ON binding.assignment_id=review.id
   WHERE manager_job.id=p_job AND saved.project_id=p.id AND saved.project_kind='specification' AND saved.status='running' AND saved.deadline>now()
    AND saved.project_evidence#>>'{specificationBudget,version}'='1' AND saved.project_evidence->>'projectProfile'='game'
   and position(E'\nExecutive source handoff: use the verified source reports supplied in projectEvidence.executiveSources.' in saved.objective)=0
   and not (saved.objective ~* '(^|[^a-z0-9_])audit([^a-z0-9_]|$)'
    and saved.objective ~* '(^|[^a-z0-9_])(workflow|operational|assignment histor|execution record)')
   and case when jsonb_typeof(saved.project_evidence#>'{specificationRecovery,priorReviews}')='array'
    then jsonb_array_length(saved.project_evidence#>'{specificationRecovery,priorReviews}')=0 else true end
    AND binding.node_id=w.id AND review.agent_id=w.agent_id AND review.job_key='review' AND review.role='review'
    AND review.status='queued' AND review.attempts=0 AND review.result IS NULL AND review.lease IS NULL AND review.lease_until IS NULL
    AND review.dependencies=ARRAY['compose']::text[] AND NOT 'development'=ANY(w.tools)
    AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE target_assignment=review.id)
    AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=review.id)
    AND NOT EXISTS(SELECT 1 FROM mission_assignments WHERE mission_id=saved.id AND (role='revise' OR role='review' AND id<>review.id))
    AND EXISTS(SELECT 1 FROM mission_assignments candidate JOIN project_worker_admissions admission ON admission.assignment_id=candidate.id
     WHERE candidate.mission_id=saved.id AND candidate.job_key='compose' AND candidate.role='compose' AND candidate.status='completed'
      AND candidate.agent_id<>review.agent_id AND candidate.result#>>'{specificationNormalization,expandedHash}'=encode(sha256(convert_to(candidate.result->>'text','UTF8')),'hex')
      AND candidate.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb)) THEN RETURN NULL;END IF;
 END IF;
$new$ from strpos(body,anchor) for 0);
 anchor:='available:=least(w.token_limit-target_floor,project_org_remaining_tokens(n.id)-project_worker_unspent_commitments(w.id,null,0));';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected initial review available budget';END IF;
 body:=replace(body,anchor,'available:=least(w.token_limit-target_floor,project_org_remaining_tokens(n.id)-project_worker_unspent_commitments(w.id,null,0),stage_limit);');
 anchor:='available:=target_allocation-target_floor;';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected initial review rebalanced budget';END IF;
 EXECUTE replace(body,anchor,'available:=least(target_allocation-target_floor,stage_limit);');
END $patch$;
-- The first validated V1 specification review is a fixed workflow stage, not a
-- model decision. Enforce that even before a resumed coordinator gets its marker.
DO $patch$
DECLARE body text; anchor text;
BEGIN
 body:=pg_get_functiondef('public.project_org_call_guard()'::regprocedure);
 anchor:=' manager:=n.kind<>''worker'';';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected fixed specification review call guard';END IF;
 EXECUTE replace(body,anchor,anchor||$new$
 if manager and exists(select 1 from mission_assignments manager_job join agent_missions manager_mission on manager_mission.id=manager_job.mission_id
  join agent_missions saved on saved.id::text=manager_mission.project_evidence->>'previousMissionId'
  join work_projects p on p.id=saved.project_id join mission_assignments review on review.mission_id=saved.id
  join project_organization_assignments binding on binding.assignment_id=review.id join project_organization_nodes worker on worker.id=binding.node_id
  where manager_job.id=new.job_id and manager_mission.project_kind='management' and manager_mission.project_id=p.id
   and p.phase='specification' and not project_provider_mode(p.id) and saved.project_kind='specification' and saved.status='running'
   and saved.project_evidence->>'projectProfile'='game' and saved.project_evidence#>>'{specificationBudget,version}'='1'
   and position(E'\nExecutive source handoff: use the verified source reports supplied in projectEvidence.executiveSources.' in saved.objective)=0
   and not (saved.objective ~* '(^|[^a-z0-9_])audit([^a-z0-9_]|$)'
    and saved.objective ~* '(^|[^a-z0-9_])(workflow|operational|assignment histor|execution record)')
   and case when jsonb_typeof(saved.project_evidence#>'{specificationRecovery,priorReviews}')='array'
    then jsonb_array_length(saved.project_evidence#>'{specificationRecovery,priorReviews}')=0 else true end
   and review.role='review' and review.job_key='review' and review.status='queued' and review.attempts=0 and review.result is null
   and review.dependencies=array['compose']::text[] and worker.parent_id=n.id and worker.agent_id=review.agent_id
   and worker.kind='worker' and 'analysis'=any(worker.tools) and not 'development'=any(worker.tools)
   and not exists(select 1 from project_worker_contracts where target_assignment=review.id)
   and not exists(select 1 from mission_assignments where mission_id=saved.id and (role='revise' or role='review' and id<>review.id))
   and exists(select 1 from mission_assignments candidate join project_worker_admissions admission on admission.assignment_id=candidate.id
    where candidate.mission_id=saved.id and candidate.role='compose' and candidate.job_key='compose' and candidate.status='completed'
     and candidate.agent_id<>review.agent_id and candidate.result#>>'{specificationNormalization,expandedHash}'=encode(sha256(convert_to(candidate.result->>'text','UTF8')),'hex')
     and candidate.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb)) then
  raise exception 'Deterministic initial specification review cannot purchase management inference';
 end if;
$new$);
END $patch$;

COMMIT;
