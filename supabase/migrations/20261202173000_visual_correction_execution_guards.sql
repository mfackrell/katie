BEGIN;

-- Ordinary package execution, restricted by the new owner's exact fifth-attempt
-- receipt. The historical checkpoint remains unchanged and authorizes no repair.
CREATE FUNCTION public.project_org_package_visual_correction_assignment(p_job uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM mission_assignments j JOIN agent_missions m ON m.id=j.mission_id
 JOIN work_projects p ON p.id=m.project_id AND p.active_mission_id=m.id
 JOIN project_package_checkpoint_continuations c ON c.project_id=p.id
 JOIN project_work_packages w ON w.id=c.package_id
 JOIN project_organization_nodes n ON n.id=CASE j.role WHEN 'development' THEN w.worker_id WHEN 'compose' THEN w.writer_id WHEN 'review' THEN w.reviewer_id END
 CROSS JOIN LATERAL (SELECT project_org_package_visual_correction_window(p.id) value) authority
 WHERE j.id=p_job AND authority.value->'activated' IS NOT DISTINCT FROM 'true'::jsonb
 AND p.status='running' AND m.status='running' AND m.deadline>clock_timestamp()
 AND m.deadline<=(authority.value->>'cutoff')::timestamptz
 AND m.created_at>=(authority.value->>'activatedAt')::timestamptz
 AND project_provider_continued_assignment(j.id)
 AND j.attempts BETWEEN 0 AND 1 AND n.project_id=p.id AND n.kind='worker'
 AND n.agent_id=j.agent_id AND n.status IN('active','accepted')
 AND j.role IN('development','compose','review')
 AND (j.role='development' AND j.job_key='implement' OR j.role IN('compose','review') AND j.job_key=j.role)
 AND m.project_evidence->>'visualCorrectionAuthorizationId'=authority.value->>'authorizationId'
 AND m.project_evidence->>'packageExecutionAuthorizationId'=(SELECT authorization_id::text FROM project_package_execution_receipts WHERE project_id=p.id)
 AND (m.project_kind='development' AND p.phase='development' AND p.milestone_index=0
   AND w.status IN('running','review') AND p.cycles=5
   AND EXISTS(SELECT 1 FROM project_work_package_attempts a WHERE a.package_id=w.id AND a.mission_id=m.id
    AND a.attempt=5 AND a.base_sha=authority.value->>'sourceCandidateSha')
   OR m.project_kind='assessment' AND p.phase='assessment' AND p.milestone_index=1 AND p.cycles=5
    AND j.role IN('compose','review') AND w.status='accepted'
    AND w.evidence->>'source'='owner-authorized-visual-correction'
    AND w.evidence->>'authorizationId'=authority.value->>'authorizationId'
    AND w.evidence->>'head'=p.verified_sha
    AND m.project_evidence->>'approvedScopeHash'=p.approved_hash
    AND m.project_evidence->'approvedFinalContract'=p.spec->'finalContract'
    AND m.project_evidence->'preview'=p.preview
    AND m.project_evidence#>>'{finalIntegratedEvidence,head}'=p.verified_sha
    AND m.project_evidence#>>'{finalIntegratedEvidence,taskId}'=w.evidence->>'assignmentId'
    AND (SELECT count(*) FROM agent_missions WHERE project_id=p.id AND project_kind='assessment')=1))
$$;

-- Consume the actual ordinary composition and independent review, with their
-- immutable captured responses. No manager conclusion is manufactured.
CREATE FUNCTION public.project_org_package_visual_correction_review(p_mission uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE m agent_missions;p work_projects;w project_work_packages;c project_package_checkpoint_continuations;
 authority jsonb;composer mission_assignments;reviewer mission_assignments;
 composed project_package_paid_responses;reviewed project_package_paid_responses;body jsonb;review_body jsonb;
BEGIN
 SELECT * INTO m FROM agent_missions WHERE id=p_mission;
 SELECT * INTO p FROM work_projects WHERE id=m.project_id;
 authority:=project_org_package_visual_correction_window(p.id);
 SELECT * INTO c FROM project_package_checkpoint_continuations WHERE project_id=p.id;
 SELECT * INTO w FROM project_work_packages WHERE id=c.package_id;
 SELECT * INTO composer FROM mission_assignments WHERE mission_id=m.id AND role='compose' AND job_key='compose';
 SELECT * INTO reviewer FROM mission_assignments WHERE mission_id=m.id AND role='review' AND job_key='review';
 SELECT * INTO composed FROM project_package_paid_responses WHERE assignment_id=composer.id;
 SELECT * INTO reviewed FROM project_package_paid_responses WHERE assignment_id=reviewer.id;
 IF authority->'activated' IS DISTINCT FROM 'true'::jsonb OR m.status IS DISTINCT FROM 'completed'
  OR m.project_evidence->>'visualCorrectionAuthorizationId' IS DISTINCT FROM authority->>'authorizationId'
  OR composer.status IS DISTINCT FROM 'completed' OR reviewer.status IS DISTINCT FROM 'completed'
  OR composer.attempts IS DISTINCT FROM 1 OR reviewer.attempts IS DISTINCT FROM 1
  OR composer.agent_id IS DISTINCT FROM (SELECT agent_id FROM project_organization_nodes WHERE id=w.writer_id)
  OR reviewer.agent_id IS DISTINCT FROM (SELECT agent_id FROM project_organization_nodes WHERE id=w.reviewer_id)
  OR reviewer.agent_id=composer.agent_id
  OR EXISTS(SELECT 1 FROM mission_assignments WHERE mission_id=m.id AND status<>'completed')
  OR composed.project_id IS DISTINCT FROM p.id OR reviewed.project_id IS DISTINCT FROM p.id
  OR composed.mission_id IS DISTINCT FROM m.id OR reviewed.mission_id IS DISTINCT FROM m.id
  OR composed.response->>'status' IS DISTINCT FROM 'completed' OR reviewed.response->>'status' IS DISTINCT FROM 'completed'
  OR composed.response_hash IS DISTINCT FROM encode(sha256(convert_to(project_canonical(composed.response),'UTF8')),'hex')
  OR reviewed.response_hash IS DISTINCT FROM encode(sha256(convert_to(project_canonical(reviewed.response),'UTF8')),'hex')
  OR EXISTS(SELECT 1 FROM (VALUES(composer.id,composed.request_id,composed.execution_attempt,composed.request_hash,composed.provider_receipt),
     (reviewer.id,reviewed.request_id,reviewed.execution_attempt,reviewed.request_hash,reviewed.provider_receipt)) paid(job,request,attempt,hash,receipt)
    WHERE (SELECT count(*) FROM project_provider_requests WHERE assignment_id=paid.job AND operation='inference')<>1
     OR NOT EXISTS(SELECT 1 FROM project_provider_requests q JOIN mission_assignments j ON j.id=q.assignment_id
      WHERE q.id=paid.request AND q.assignment_id=paid.job AND q.project_id=p.id AND q.mission_id=m.id
       AND q.worker_id=j.agent_id AND q.operation='inference' AND q.resolved_at IS NOT NULL
       AND q.request_hash=paid.hash AND q.execution_attempt=paid.attempt AND q.provider_receipt=paid.receipt))
 THEN RETURN NULL;END IF;
 body:=regexp_replace(regexp_replace(btrim(composed.response->>'text'),'^\x60\x60\x60(json)?[[:space:]]*',''),'[[:space:]]*\x60\x60\x60$','')::jsonb;
 review_body:=regexp_replace(regexp_replace(btrim(reviewed.response->>'text'),'^\x60\x60\x60(json)?[[:space:]]*',''),'[[:space:]]*\x60\x60\x60$','')::jsonb;
 IF NOT coalesce((jsonb_typeof(body)='object' AND jsonb_typeof(body->'deliverable')='string'
  AND length(btrim(body->>'deliverable'))>0 AND composer.result->>'text'=body->>'deliverable'
  AND composer.result->>'composerNotes'=body->>'composerNotes' AND m.result=composer.result->>'text'
  AND composer.result->>'model'=composed.response->>'model' AND reviewer.result->>'model'=reviewed.response->>'model'
  AND reviewer.result->>'verdict'='pass' AND review_body->>'verdict' IN('approve','revise')
  AND length(btrim(review_body->>'findings'))>0
  AND (review_body#>'{clarification,essential}' IS NULL OR review_body#>'{clarification,essential}'='false'::jsonb)
  AND review_body->'checks'=reviewer.result->'checks' AND jsonb_array_length(review_body->'checks')=6
  AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['requirement:assigned-outcome','criterion:1','criterion:2','overall-objective','factual-support','prior-findings']) required(id)
   WHERE (SELECT count(*) FROM jsonb_array_elements(review_body->'checks') check_row
    WHERE check_row->>'id'=required.id AND check_row->'passed'='true'::jsonb AND length(btrim(check_row->>'evidence'))>0)<>1)
 ),false) THEN RETURN NULL;END IF;
 RETURN jsonb_build_object('composeAssignmentId',composer.id,'reviewAssignmentId',reviewer.id,'review',reviewer.result,
  'composeProviderRequestId',composed.request_id,'reviewProviderRequestId',reviewed.request_id);
EXCEPTION WHEN invalid_text_representation OR invalid_parameter_value THEN RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.project_org_package_visual_correction_evidence(p_project uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE p work_projects; w project_work_packages; a project_work_package_attempts;
 root project_organization_nodes; developer project_organization_nodes; reviewer project_organization_nodes;
 j mission_assignments; m agent_missions; t agent_tasks; r project_runs; v jsonb; receipt jsonb; authority jsonb; review_proof jsonb;
BEGIN
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 authority:=project_org_package_visual_correction_window(p_project);
 IF authority->'activated' IS DISTINCT FROM 'true'::jsonb OR p.organization_version IS DISTINCT FROM 1 OR p.status<>'running' OR p.deadline<=now()
  OR p.phase NOT IN('development','delivery','browser_check','assessment')
  OR p.approved_hash IS NULL OR p.approved_hash IS DISTINCT FROM p.approval_hash
  OR (SELECT count(*) FROM project_work_packages WHERE project_id=p.id)<>1
  OR jsonb_array_length(p.spec->'milestones') IS DISTINCT FROM 1
  OR p.spec->'milestones'->0->'contract' IS DISTINCT FROM p.spec->'finalContract'
 THEN RETURN NULL; END IF;
 SELECT * INTO w FROM project_work_packages WHERE project_id=p.id;
 SELECT * INTO root FROM project_organization_nodes WHERE id=w.manager_id;
 SELECT * INTO developer FROM project_organization_nodes WHERE id=w.worker_id;
 SELECT * INTO reviewer FROM project_organization_nodes WHERE id=w.reviewer_id;
 SELECT * INTO a FROM project_work_package_attempts WHERE package_id=w.id ORDER BY attempt DESC LIMIT 1;
 SELECT * INTO j FROM mission_assignments WHERE mission_id=a.mission_id AND role='development';
 SELECT * INTO m FROM agent_missions WHERE id=a.mission_id;
 SELECT * INTO t FROM agent_tasks WHERE id=j.id;
 SELECT * INTO r FROM project_runs WHERE mission_id=m.id;
 v:=j.result->'verification'; receipt:=t.external->'receipt';
 review_proof:=project_org_package_visual_correction_review(m.id);
 IF NOT COALESCE((
  w.status IN('running','review','accepted') AND w.scope_hash=p.approved_hash AND w.milestone_index=0
  AND w.contract->'milestone'->'contract'=p.spec->'finalContract'
  AND root.project_id=p.id AND root.kind IN('manager','project_director')
  AND root.status IN('active','accepted') 
  AND developer.project_id=p.id AND developer.parent_id=root.id AND developer.kind='worker'
  AND reviewer.project_id=p.id AND reviewer.parent_id=root.id AND reviewer.kind='worker'
  AND developer.status IN('active','accepted') AND reviewer.status IN('active','accepted')
  AND w.writer_id=developer.id AND reviewer.agent_id<>developer.agent_id
  AND array['development','analysis']::text[]<@developer.tools
  AND 'analysis'=ANY(reviewer.tools) AND NOT 'development'=ANY(reviewer.tools)
  AND m.project_id=p.id AND m.project_kind='development' AND m.status='completed'
  AND j.status='completed' AND j.agent_id=developer.agent_id
  AND a.attempt=5 AND a.base_sha=authority->>'sourceCandidateSha'
  AND (SELECT count(*) FROM project_work_package_attempts WHERE package_id=w.id)=5
  AND m.project_evidence->>'visualCorrectionAuthorizationId'=authority->>'authorizationId'
  AND review_proof IS NOT NULL
  AND r.project_id=p.id AND r.kind='development' AND r.binding->>'projectId'=p.id::text
  AND r.binding->>'scopeHash'=p.approved_hash
  AND r.binding->'contract'=p.spec->'finalContract'
  AND r.binding->>'contractHash'=encode(sha256(convert_to(project_canonical(p.spec->'finalContract'),'UTF8')),'hex')
  AND t.status='ready' AND t.kind='development' AND t.agent_id=j.agent_id AND t.repository_id=m.repository_id
  AND t.repository_id=p.repository_id AND t.repository_full_name=p.repository_full_name
  AND t.initial_input=j.payload->>'development_input'
  AND EXISTS(SELECT 1 FROM jsonb_array_elements(m.team) member WHERE member->>'id'=j.agent_id::text
   AND member->'config'=t.snapshot AND (member->>'version')::integer=t.definition_version)
  AND j.result#>'{external,receipt}'=receipt
  AND EXISTS(SELECT 1 FROM managed_agents agent JOIN chats chat ON chat.actor_id=agent.actor_id
   WHERE agent.id=t.agent_id AND agent.actor_id=t.actor_id AND chat.id=t.chat_id)
  AND receipt->'version'='1'::jsonb AND receipt->>'outcome'='READY'
  AND receipt->>'repository'=t.repository_full_name AND receipt->'issue_number'=t.external->'issueNumber'
  AND receipt->>'run_id'~'^[1-9][0-9]*$' AND receipt->>'pr_url'=t.external->>'prUrl'
  AND receipt->>'pr_url'=v->>'pullRequest' AND v->'draft'='true'::jsonb
  AND starts_with(receipt->>'pr_url','https://github.com/'||t.repository_full_name||'/pull/')
  AND receipt->>'pr_url'~'/pull/[1-9][0-9]*$'
  AND receipt#>>'{checks,build}'='success'
  AND receipt#>>'{checks,repair}'='skipped' AND receipt#>>'{checks,test}'='true'
  AND receipt#>>'{checks,review}'='pass' AND receipt#>>'{checks,retest}' IN('','skipped')
  AND receipt#>>'{checks,final_review}' IN('','skipped')
  AND receipt->>'tested_head_sha'=v->>'testedHeadSha' AND receipt->>'reviewed_head_sha'=v->>'testedHeadSha'
  AND v->>'testedHeadSha'~'^[a-f0-9]{40}$' AND v->>'observedHeadSha'=v->>'testedHeadSha'
  AND v->>'reviewedHeadSha'=v->>'testedHeadSha' AND receipt->'projectAcceptance'=v->'projectAcceptance'
  AND v#>'{projectAcceptance,passed}'='true'::jsonb
  AND v#>>'{projectAcceptance,projectId}'=p.id::text AND v#>>'{projectAcceptance,headSha}'=v->>'testedHeadSha'
  AND v#>>'{projectAcceptance,contractHash}'=r.binding->>'contractHash'
  AND jsonb_array_length(v#>'{projectAcceptance,checks}')=jsonb_array_length(p.spec#>'{finalContract,scenarios}')
  AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v#>'{projectAcceptance,checks}') WITH ORDINALITY ck(value,n)
   WHERE ck.value->'passed' IS DISTINCT FROM 'true'::jsonb OR ck.value->>'name' IS DISTINCT FROM p.spec#>>ARRAY['finalContract','scenarios',(ck.n-1)::text,'name'])
  AND v->>'testedHeadSha'<>authority->>'sourceCandidateSha'
  AND receipt->'visualReview'=v->'visualReview' AND v#>'{visualReview,passed}'='true'::jsonb
  AND v#>>'{visualReview,projectId}'=p.id::text AND v#>>'{visualReview,headSha}'=v->>'testedHeadSha'
  AND v#>>'{visualReview,contractHash}'=r.binding->>'contractHash'
  AND v#>>'{visualReview,manifestHash}'~'^[a-f0-9]{64}$'
  AND jsonb_array_length(v#>'{visualReview,profiles}')=6
  AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['mobile-390-light','mobile-390-dark','mobile-430-light','mobile-430-dark','desktop-light','desktop-dark']) profile(id)
   WHERE (SELECT count(*) FROM jsonb_array_elements(v#>'{visualReview,profiles}') vp WHERE vp->>'id'=profile.id
    AND vp->'passed'='true'::jsonb AND vp->>'screenshotSha256'~'^[a-f0-9]{64}$'
    AND vp->>'reviewImageSha256'~'^[a-f0-9]{64}$' AND length(btrim(vp->>'findings'))>0
    AND (v#>>'{visualReview,previousHeadSha}' IS NULL AND vp->'comparison'='null'::jsonb
     OR v#>>'{visualReview,previousHeadSha}'=authority->>'sourceCandidateSha'
      AND vp->>'previousScreenshotSha256'~'^[a-f0-9]{64}$' AND vp#>'{comparison,regression}'='false'::jsonb))<>1)
  AND v#>>'{packageDelta,baseSha}'=a.base_sha AND v#>>'{packageDelta,headSha}'=v->>'testedHeadSha'
  AND jsonb_array_length(v#>'{packageDelta,changedFiles}')>0
  AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v#>'{packageDelta,changedFiles}') f
   WHERE NOT EXISTS(SELECT 1 FROM unnest(w.paths) prefix WHERE f->>'path'=prefix OR right(prefix,1)='/' AND starts_with(f->>'path',prefix)))
  AND (p.phase='development' AND p.milestone_index=0 AND p.active_mission_id=m.id
   OR p.phase IN('delivery','browser_check','assessment') AND p.milestone_index=1 AND p.verified_sha=v->>'testedHeadSha'
    AND (p.active_mission_id IS NULL OR EXISTS(SELECT 1 FROM agent_missions am WHERE am.id=p.active_mission_id
      AND am.project_id=p.id AND am.project_kind='assessment')))
 ),false) THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('packageId',w.id,'developmentMissionId',m.id,'assignmentId',j.id,
  'source','owner-authorized-visual-correction','authorizationId',authority->>'authorizationId','independentReview',review_proof,'head',v->>'testedHeadSha',
  'writerAgentId',developer.agent_id,'reviewerAgentId',reviewer.agent_id,
  'approvedScopeHash',p.approved_hash,'finalContract',p.spec->'finalContract','nativeReceipt',receipt,'result',j.result,'contractHash',w.contract_hash);
END $function$;
DO $patch$
DECLARE body text; anchor text:=$old$SELECT (project_org_accepted_assessment_window(p_project) IS NOT NULL$old$;
BEGIN
 body:=pg_get_functiondef('public.project_org_package_checkpoint_live(uuid)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected visual correction boundary in public.project_org_package_checkpoint_live(uuid)';END IF;
 EXECUTE replace(body,anchor,$new$SELECT (project_org_package_visual_correction_window(p_project)->'activated' IS NOT DISTINCT FROM 'true'::jsonb AND EXISTS(SELECT 1 FROM work_projects WHERE id=p_project AND status='running')) OR (project_org_accepted_assessment_window(p_project) IS NOT NULL$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$select case when exists(select 1 from project_package_checkpoint_continuations$old$;
BEGIN
 body:=pg_get_functiondef('public.project_org_package_execution_live(uuid)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected visual correction boundary in public.project_org_package_execution_live(uuid)';END IF;
 EXECUTE replace(body,anchor,$new$select case when project_org_package_visual_correction_window(p_project)->'activated' IS NOT DISTINCT FROM 'true'::jsonb then exists(select 1 from work_projects where id=p_project and status='running') when exists(select 1 from project_package_checkpoint_continuations$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$select case when exists(select 1 from project_package_checkpoint_continuations$old$;
BEGIN
 body:=pg_get_functiondef('public.project_org_package_release_matches(uuid,text,bigint,text)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected visual correction boundary in public.project_org_package_release_matches(uuid,text,bigint,text)';END IF;
 EXECUTE replace(body,anchor,$new$select case when project_org_package_visual_correction_window(p_project)->'activated' IS NOT DISTINCT FROM 'true'::jsonb then
 exists(select 1 from project_retest_production_release_gate g where g.project_id=p_project and g.state='active'
  and g.alias_name='katie-mu.vercel.app' and g.release_sha=p_release and g.generation=p_generation and g.deployment_id=p_deployment
  and g.release_sha=project_org_package_visual_correction_window(p_project)->>'releaseSha'
  and g.generation=(project_org_package_visual_correction_window(p_project)->>'releaseGeneration')::bigint
  and g.deployment_id=project_org_package_visual_correction_window(p_project)->>'deploymentId')
 when exists(select 1 from project_package_checkpoint_continuations$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$c.cutoff>clock_timestamp() or project_org_accepted_assessment_window(p_project) IS NOT NULL$old$;
BEGIN
 body:=pg_get_functiondef('public.project_org_package_completion_limit(uuid,text,integer)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected visual correction boundary in public.project_org_package_completion_limit(uuid,text,integer)';END IF;
 EXECUTE replace(body,anchor,$new$c.cutoff>clock_timestamp() or project_org_accepted_assessment_window(p_project) IS NOT NULL or project_org_package_visual_correction_window(p_project)->'activated' IS NOT DISTINCT FROM 'true'::jsonb$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$select exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id$old$;
BEGIN
 body:=pg_get_functiondef('public.project_org_package_execution_assignment(uuid)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected visual correction boundary in public.project_org_package_execution_assignment(uuid)';END IF;
 EXECUTE replace(body,anchor,$new$select project_org_package_visual_correction_assignment(p_job) OR exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$project_org_accepted_assessment_assignment(j.id)$old$;
BEGIN
 body:=pg_get_functiondef('public.project_smart_admit(uuid,bigint)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>2 THEN RAISE EXCEPTION 'Unexpected visual correction boundary in public.project_smart_admit(uuid,bigint)';END IF;
 EXECUTE replace(body,anchor,$new$(project_org_accepted_assessment_assignment(j.id) or project_org_package_visual_correction_assignment(j.id))$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$c.deadline>clock_timestamp()$old$;
BEGIN
 body:=pg_get_functiondef('public.project_org_package_coding_authorized(uuid,uuid)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected visual correction boundary in public.project_org_package_coding_authorized(uuid,uuid)';END IF;
 EXECUTE replace(body,anchor,$new$(c.deadline>clock_timestamp() or project_org_package_visual_correction_assignment(j.id))$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$and p.deadline>now() and m.deadline>now() and a.deadline>now() and w.deadline>now() and n.deadline>now() and contract.deadline>now()$old$;
BEGIN
 body:=pg_get_functiondef('public.project_provider_dispatch_live(uuid,text)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected visual correction boundary in public.project_provider_dispatch_live(uuid,text)';END IF;
 EXECUTE replace(body,anchor,$new$and p.deadline>now() and m.deadline>now() and a.deadline>now() and ((w.deadline>now() and n.deadline>now() and contract.deadline>now()) or project_org_package_visual_correction_assignment(j.id))$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$if exists(select 1 from project_package_checkpoint_continuations c where c.project_id=r.project_id) then$old$;
BEGIN
 body:=pg_get_functiondef('public.project_org_package_execution_request(uuid,text,text,text)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected visual correction boundary in public.project_org_package_execution_request(uuid,text,text,text)';END IF;
 EXECUTE replace(body,anchor,$new$if project_org_package_visual_correction_assignment(j.id) and j.role='development'
  and (select count(*) from project_provider_requests q join mission_assignments x on x.id=q.assignment_id
   where q.project_id=r.project_id and q.operation='inference' and x.role='development')>=project_org_package_completion_limit(r.project_id,'nativeInferenceLimit',36)
 then return false;end if;
 if exists(select 1 from project_package_checkpoint_continuations c where c.project_id=r.project_id)
  and not project_org_package_visual_correction_assignment(j.id) then$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$if n.id is null then raise exception 'Execution mission requires appointed workers';end if;$old$;
BEGIN
 body:=pg_get_functiondef('public.project_org_mission_binding()'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected visual correction boundary in public.project_org_mission_binding()';END IF;
 EXECUTE replace(body,anchor,$new$if n.id is null and new.project_kind in('development','assessment') and p.active_mission_id is null
  and new.project_evidence->>'visualCorrectionAuthorizationId'=project_org_package_visual_correction_window(p.id)->>'authorizationId'
  and project_org_package_visual_correction_window(p.id)->'activated' IS NOT DISTINCT FROM 'true'::jsonb
  and j.role='plan' and j.job_key='plan' and j.attempts=0 then
  select x.* into n from project_organization_nodes x join project_work_packages w on w.writer_id=x.id
   join project_package_checkpoint_continuations c on c.package_id=w.id
   where c.project_id=p.id and x.project_id=p.id and x.agent_id=j.agent_id and x.kind='worker' and x.status in('active','accepted');
 end if;
 if n.id is null then raise exception 'Execution mission requires appointed workers';end if;$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$if (n.deadline<=now() and not exists($old$;
BEGIN
 body:=pg_get_functiondef('public.project_org_bind_assignment()'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected visual correction boundary in public.project_org_bind_assignment()';END IF;
 EXECUTE replace(body,anchor,$new$if (n.deadline<=now() and not (
  TG_OP='UPDATE' AND new.id=old.id
   AND ROW(new.mission_id,new.agent_id,new.role,new.job_key) IS NOT DISTINCT FROM ROW(old.mission_id,old.agent_id,old.role,old.job_key)
   AND new.attempts BETWEEN old.attempts AND 1
   AND project_org_package_visual_correction_assignment(old.id)
 ) and not exists(
  select 1 from agent_missions m join work_projects p on p.id=m.project_id
  join project_package_checkpoint_continuations c on c.project_id=p.id join project_work_packages w on w.id=c.package_id
  where m.id=new.mission_id and m.project_kind in('development','assessment') and p.active_mission_id is null
   and p.status='running' and p.phase=m.project_kind
   and project_org_package_visual_correction_window(p.id)->'activated' IS NOT DISTINCT FROM 'true'::jsonb
   and m.project_evidence->>'visualCorrectionAuthorizationId'=project_org_package_visual_correction_window(p.id)->>'authorizationId'
   and new.attempts=0 and (new.role='development' and new.job_key='implement'
    or new.role in('compose','review') and new.job_key=new.role)
   and n.id=case new.role when 'development' then w.worker_id when 'compose' then w.writer_id when 'review' then w.reviewer_id end
 ) and not exists($new$);
END $patch$;

-- The native dispatch freezes the ordinary objective, assignment and dependencies.
-- Carry every authenticated measured issue into that same bounded input; identical
-- issue objects are grouped only by the profiles that observed them, never omitted.
DO $patch$
DECLARE body text; anchor text:=$old$if length(package)>least(16000,(a->'config'->>'maxInputChars')::integer)$old$;
BEGIN
 body:=pg_get_functiondef('public.prepare_mission_development(uuid,uuid)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected visual correction native input boundary';END IF;
 EXECUTE replace(body,anchor,$new$if project_org_package_visual_correction_assignment(j.id) then
  package:=package||E'\n\nAUTHENTICATED VISUAL CORRECTION FINDINGS (measured source evidence; preserve the approved scope):\n'||(
   WITH authority AS (SELECT project_org_package_visual_correction_window(m.project_id) value),
   observations AS (
    SELECT profile->>'id' profile_id,issue
    FROM authority CROSS JOIN LATERAL jsonb_array_elements(value#>'{visualFailure,profiles}') profile
    CROSS JOIN LATERAL jsonb_array_elements(profile->'issues') issue
   ), grouped AS (
    SELECT issue,jsonb_agg(profile_id ORDER BY profile_id) profiles FROM observations GROUP BY issue
   )
   SELECT project_canonical(jsonb_build_object(
    'authorizationId',value->>'authorizationId','sourceCandidateSha',value->>'sourceCandidateSha',
    'cutoff',value->>'cutoff','developmentAttempt',value#>'{terms,developmentAttempt}',
    'findings',(SELECT jsonb_agg(jsonb_build_object('issue',issue,'profiles',profiles) ORDER BY issue::text) FROM grouped)))
   FROM authority
  );
 end if;
 if length(package)>least(16000,(a->'config'->>'maxInputChars')::integer)$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$if exists(select 1 from project_package_checkpoint_continuations where project_id=p.id) then$old$;
BEGIN
 body:=pg_get_functiondef('public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>2 THEN RAISE EXCEPTION 'Unexpected visual correction boundary in public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)';END IF;
 EXECUTE replace(body,anchor,$new$if exists(select 1 from project_package_checkpoint_continuations where project_id=p.id) and project_org_package_visual_correction_window(p.id)->'activated' IS DISTINCT FROM 'true'::jsonb then$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$if p_action='child' then$old$;
BEGIN
 body:=pg_get_functiondef('public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected visual correction boundary in public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)';END IF;
 EXECUTE replace(body,anchor,$new$if p_action='child' then
  if project_org_package_visual_correction_window(p.id)->'activated' IS NOT DISTINCT FROM 'true'::jsonb then
   if p_data->>'kind' IS DISTINCT FROM p.phase OR p.phase not in('development','assessment')
    or (p.phase='development' and (p.cycles<>4 or p.milestone_index<>0 or p.verified_sha IS DISTINCT FROM project_org_package_visual_correction_window(p.id)->>'sourceCandidateSha'
     or not exists(select 1 from project_work_packages w join project_package_checkpoint_continuations c on c.package_id=w.id
      where c.project_id=p.id and w.status='queued' and (select count(*) from project_work_package_attempts where package_id=w.id)=4)))
    or (p.phase='assessment' and (p.cycles<>5 or p.milestone_index<>1 or project_org_package_visual_correction_evidence(p.id) IS NULL
     or exists(select 1 from agent_missions where project_id=p.id and project_kind='assessment')))
   then raise exception 'Exact fifth visual correction or its first independent assessment required';end if;
   p_data:=p_data||jsonb_build_object('evidence',coalesce(p_data->'evidence','{}'::jsonb)||jsonb_build_object(
    'packageExecutionAuthorizationId',(select authorization_id from project_package_execution_receipts where project_id=p.id),
    'checkpointRecoveryAuthorizationId',(select authorization_id from project_package_checkpoint_continuations where project_id=p.id),
    'visualCorrectionAuthorizationId',project_org_package_visual_correction_window(p.id)->>'authorizationId',
    'visualCorrectionSource',project_org_package_visual_correction_window(p.id)->>'sourceCandidateSha',
    'visualCorrectionFindings',project_org_package_visual_correction_window(p.id)->'visualFailure'));
  end if;$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$elsif project_org_package_execution_required(p.id) then$old$;
BEGIN
 body:=pg_get_functiondef('public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected visual correction boundary in public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)';END IF;
 EXECUTE replace(body,anchor,$new$elsif project_org_package_execution_required(p.id) and not (p.phase='assessment' and project_org_package_visual_correction_window(p.id)->'activated' IS NOT DISTINCT FROM 'true'::jsonb) then$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$wp.id is null or wp.deadline<=now()$old$;
BEGIN
 body:=pg_get_functiondef('public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected visual correction boundary in public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)';END IF;
 EXECUTE replace(body,anchor,$new$wp.id is null or (wp.deadline<=now() and project_org_package_visual_correction_window(p.id)->'activated' IS DISTINCT FROM 'true'::jsonb)$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$update agent_missions set deadline=least(p.deadline,coalesce(wp.deadline,p.deadline)) where id=mid;$old$;
BEGIN
 body:=pg_get_functiondef('public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected visual correction boundary in public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)';END IF;
 EXECUTE replace(body,anchor,$new$update agent_missions set deadline=case when project_org_package_visual_correction_window(p.id)->'activated' IS NOT DISTINCT FROM 'true'::jsonb then p.deadline else least(p.deadline,coalesce(wp.deadline,p.deadline)) end where id=mid;$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$if not project_org_package_execution_live(p.id) then return jsonb_build_object('blocked','Package execution authorization expired or changed');end if;$old$;
BEGIN
 body:=pg_get_functiondef('public.project_org_package_execution_schedule(uuid,uuid)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected visual correction boundary in public.project_org_package_execution_schedule(uuid,uuid)';END IF;
 EXECUTE replace(body,anchor,$new$if project_org_package_visual_correction_window(p.id)->'activated' IS NOT DISTINCT FROM 'true'::jsonb then
  if project_provider_request_pending(p.id) then return jsonb_build_object('waiting',true,'detail','Awaiting the existing correction provider receipt');end if;
  if p.phase<>'development' then return null;end if;
  if p.active_mission_id is null and w.status='queued' and p.cycles=4
   and (select count(*) from project_work_package_attempts where package_id=w.id)=4 then return null;end if;
  select * into m from agent_missions where id=p.active_mission_id and project_id=p.id and project_kind='development';
  if m.id is null or m.project_evidence->>'visualCorrectionAuthorizationId' IS DISTINCT FROM project_org_package_visual_correction_window(p.id)->>'authorizationId'
   then return jsonb_build_object('blocked','The authorized fifth correction mission is unavailable');end if;
  if m.status in('blocked','failed','stopped') then return jsonb_build_object('blocked','The single visual correction did not complete; no retry is authorized');end if;
  if m.status<>'completed' then return null;end if;
  schedule_result:=project_org_package_visual_correction_evidence(p.id);
  if schedule_result IS NULL then return jsonb_build_object('blocked','The fifth correction lacks complete same-head native tests, six-profile visual review and settled independent package review');end if;
  if w.status='accepted' then
   if w.evidence IS DISTINCT FROM schedule_result then return jsonb_build_object('blocked','Accepted visual correction evidence changed');end if;
   return null;
  end if;
  if w.status not in('running','review') then return jsonb_build_object('blocked','The fifth correction is not ready for deterministic evidence acceptance');end if;
  insert into project_events(project_id,event,data) values(p.id,'visual_correction_package_accepted',jsonb_build_object(
   'authorizationId',project_org_package_visual_correction_window(p.id)->>'authorizationId',
   'projectLease',p_lease,'priorPackage',to_jsonb(w),'evidence',schedule_result,'additionalManagementInference',0));
  update project_work_packages set status='accepted',evidence=schedule_result where id=w.id;
  return null;
 end if;
 if not project_org_package_execution_live(p.id) then return jsonb_build_object('blocked','Package execution authorization expired or changed');end if;$new$);
END $patch$;

DO $patch$
DECLARE body text; anchor text:=$old$or (e.event='mission_provider_availability_recovered'$old$;
BEGIN
 body:=pg_get_functiondef('public.finish_work_project(uuid,uuid,text,jsonb)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected visual correction boundary in public.finish_work_project(uuid,uuid,text,jsonb)';END IF;
 EXECUTE replace(body,anchor,$new$or (e.event='package_visual_correction_activated'
    and e.data->>'authorizationId'=project_org_package_visual_correction_window(p.id)->>'authorizationId'
    and project_org_package_visual_correction_window(p.id)->'activated' IS NOT DISTINCT FROM 'true'::jsonb)
   or (e.event='mission_provider_availability_recovered'$new$);
END $patch$;

CREATE FUNCTION public.project_org_package_visual_correction_closure(p_project uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE p work_projects;m agent_missions;w project_work_packages;authority jsonb;technical jsonb;assessment jsonb;visual jsonb;browser jsonb;
BEGIN
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 authority:=project_org_package_visual_correction_window(p_project);
 technical:=project_org_package_visual_correction_evidence(p_project);
 SELECT * INTO m FROM agent_missions WHERE id=p.active_mission_id;
 SELECT * INTO w FROM project_work_packages WHERE id=(technical->>'packageId')::uuid;
 assessment:=project_org_package_visual_correction_review(m.id);
 browser:=p.preview->'browserAcceptance';
 visual:=coalesce(m.project_evidence->'visualAcceptance',browser->'visualAcceptance');
 IF NOT coalesce((authority->'activated'='true'::jsonb AND technical IS NOT NULL AND assessment IS NOT NULL
  AND p.status='running' AND p.phase='assessment' AND p.milestone_index=1 AND p.cycles=5
  AND w.status='accepted' AND w.evidence=technical AND p.verified_sha=technical->>'head'
  AND m.project_id=p.id AND m.project_kind='assessment' AND m.status='completed'
  AND m.created_at>=(authority->>'activatedAt')::timestamptz
  AND m.project_evidence->>'visualCorrectionAuthorizationId'=authority->>'authorizationId'
  AND (SELECT count(*) FROM agent_missions WHERE project_id=p.id AND project_kind='assessment')=1
  AND m.project_evidence->>'approvedScopeHash'=p.approved_hash
  AND m.project_evidence->'approvedFinalContract'=p.spec->'finalContract'
  AND m.project_evidence->'preview'=p.preview
  AND m.project_evidence#>>'{finalIntegratedEvidence,taskId}'=technical->>'assignmentId'
  AND m.project_evidence#>>'{finalIntegratedEvidence,head}'=p.verified_sha
  AND m.project_evidence#>>'{finalIntegratedEvidence,verification,observedHeadSha}'=p.verified_sha
  AND m.project_evidence#>>'{finalIntegratedEvidence,verification,testedHeadSha}'=p.verified_sha
  AND m.project_evidence#>>'{finalIntegratedEvidence,verification,reviewedHeadSha}'=p.verified_sha
  AND p.preview->'immutable'='true'::jsonb AND p.preview->>'headSha'=p.verified_sha
  AND browser->'passed'='true'::jsonb AND browser->>'projectId'=p.id::text
  AND browser->>'headSha'=p.verified_sha AND browser->>'url'=p.preview->>'url'
  AND browser->'deploymentId'=p.preview->'deploymentId' AND browser->'statusId'=p.preview->'statusId'
  AND browser->>'contractHash'=encode(sha256(convert_to(project_canonical(p.spec->'finalContract'),'UTF8')),'hex')
  AND jsonb_array_length(browser->'checks')=jsonb_array_length(p.spec#>'{finalContract,scenarios}')
  AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(browser->'checks') WITH ORDINALITY ck(v,n)
   WHERE ck.v->'passed' IS DISTINCT FROM 'true'::jsonb OR ck.v->>'name' IS DISTINCT FROM p.spec#>>ARRAY['finalContract','scenarios',(ck.n-1)::text,'name'])
  AND visual->'version'='1'::jsonb AND visual->'passed'='true'::jsonb AND visual->'independentReviewRequired'='true'::jsonb
  AND visual->>'projectId'=p.id::text AND visual->>'headSha'=p.verified_sha
  AND visual->>'contractHash'=browser->>'contractHash' AND visual->>'url'=p.preview->>'url'
  AND visual->'deploymentId'=p.preview->'deploymentId' AND visual->'statusId'=p.preview->'statusId'
  AND (visual->>'checkedAt')::timestamptz>=(authority->>'activatedAt')::timestamptz
  AND (visual->>'checkedAt')::timestamptz<=clock_timestamp()
  AND jsonb_array_length(visual->'profiles')=6
  AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['mobile-390-light','mobile-390-dark','mobile-430-light','mobile-430-dark','desktop-light','desktop-dark']) expected(id)
   WHERE (SELECT count(*) FROM jsonb_array_elements(visual->'profiles') capture WHERE capture->>'id'=expected.id
    AND capture->'passed'='true'::jsonb AND capture->'issues'='[]'::jsonb
    AND capture#>>'{screenshot,sha256}'~'^[a-f0-9]{64}$' AND (capture#>>'{screenshot,bytes}')::int>0)<>1)
  AND NOT project_provider_request_pending(p.id)
  AND NOT EXISTS(SELECT 1 FROM agent_missions WHERE project_id=p.id AND status IN('draft','running','awaiting_approval'))
 ),false) THEN RETURN NULL;END IF;
 RETURN jsonb_build_object('authorizationId',authority->>'authorizationId','source','verified-fifth-visual-correction',
  'technical',technical,'assessment',assessment,'assessmentMissionId',m.id,'head',p.verified_sha,
  'browserAcceptance',browser,'visualAcceptance',visual,'additionalManagementInference',0);
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR invalid_parameter_value THEN RETURN NULL;
END $$;

DO $patch$
DECLARE body text;anchor text:='if p_scope is null then';
BEGIN
 body:=pg_get_functiondef('public.project_org_package_execution_request(uuid,text,text,text)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected visual correction inference fence';END IF;
 EXECUTE replace(body,anchor,$new$if project_org_package_visual_correction_assignment(j.id) and p_operation='inference'
  and (select count(*) from project_provider_requests q where q.project_id=r.project_id and q.operation='inference'
   and q.started_at>=(project_org_package_visual_correction_window(r.project_id)->>'activatedAt')::timestamptz)>=16
 then return false;end if;
 if p_scope is null then$new$);
END $patch$;

-- Both state-changing paths consume real evidence, never caller assertions.
DO $patch$
DECLARE body text;anchor text:='IF new.organization_version=1 AND new.status=''completed'' AND old.status IS DISTINCT FROM ''completed'' THEN';
BEGIN
 body:=pg_get_functiondef('public.project_org_closure_guard()'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected visual correction closure boundary';END IF;
 EXECUTE replace(body,anchor,anchor||$new$
  IF EXISTS(SELECT 1 FROM project_events WHERE project_id=new.id AND event='package_visual_correction_authorized') THEN
   e:=project_org_package_visual_correction_closure(new.id);
   IF e IS NULL OR new.verified_sha IS DISTINCT FROM e->>'head'
    OR NOT EXISTS(SELECT 1 FROM project_runs r WHERE r.project_id=new.id AND r.mission_id=new.active_mission_id
     AND r.kind='assessment' AND r.outcome->>'result'=new.result
     AND r.outcome#>>'{receipt,projectId}'=new.id::text AND r.outcome#>>'{receipt,verifiedSha}'=new.verified_sha
     AND r.outcome#>>'{receipt,approvedScopeHash}'=new.approved_hash
     AND r.outcome#>>'{receipt,taskId}'=e#>>'{technical,assignmentId}')
   THEN RAISE EXCEPTION 'Actual independently verified visual correction and first assessment required';END IF;
   INSERT INTO project_events(project_id,event,data) VALUES(new.id,'visual_correction_project_accepted',e);
   RETURN new;
  END IF;
$new$);
END $patch$;

DO $patch$
DECLARE body text;anchor text:='perform pg_advisory_xact_lock(hashtextextended(''katie.mission.state'',0));';
BEGIN
 body:=pg_get_functiondef('public.claim_work_project()'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected pending visual correction claim boundary';END IF;
 EXECUTE replace(body,anchor,anchor||$new$
 perform project_org_package_visual_correction_activate(e.project_id) from project_events e
  where e.event='package_visual_correction_authorized'
   and (e.data#>>'{window,cutoff}')::timestamptz>clock_timestamp()
   and not exists(select 1 from project_events activated where activated.project_id=e.project_id and activated.event='package_visual_correction_activated');
$new$);
END $patch$;

CREATE FUNCTION public.project_org_visual_correction_evidence_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF (TG_OP<>'INSERT' AND OLD.event IN('visual_correction_package_accepted','visual_correction_project_accepted'))
  OR (TG_OP<>'DELETE' AND NEW.event IN('visual_correction_package_accepted','visual_correction_project_accepted')) THEN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Visual correction evidence is immutable';END IF;
  IF current_user<>'postgres' THEN RAISE EXCEPTION 'Native visual correction evidence settlement required';END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER visual_correction_evidence_guard BEFORE INSERT OR UPDATE OR DELETE ON project_events
 FOR EACH ROW EXECUTE FUNCTION project_org_visual_correction_evidence_guard();
REVOKE ALL ON FUNCTION public.project_org_package_visual_correction_assignment(uuid),
 public.project_org_package_visual_correction_review(uuid),public.project_org_package_visual_correction_evidence(uuid),
 public.project_org_package_visual_correction_closure(uuid),public.project_org_visual_correction_evidence_guard()
 FROM PUBLIC,anon,authenticated,service_role;
-- The existing lifecycle is invoker-scoped and reads this bounded proof only.
GRANT EXECUTE ON FUNCTION public.project_org_package_visual_correction_evidence(uuid) TO service_role;
DO $patch$
DECLARE body text;anchor text:='if p_action=''child'' then';
BEGIN
 body:=pg_get_functiondef('public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)'::regprocedure);
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected visual correction no-retry boundary';END IF;
 EXECUTE replace(body,anchor,$new$if p_action='retry' and project_org_package_visual_correction_window(p.id)->'activated' IS NOT DISTINCT FROM 'true'::jsonb
 then raise exception 'No automatic retry or sixth correction attempt is authorized';end if;
 if p_action='child' then$new$);
END $patch$;
COMMIT;





