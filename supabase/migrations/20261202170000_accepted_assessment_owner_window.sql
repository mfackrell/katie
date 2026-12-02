-- Renew only an accepted package's never-started final assessment. The original
-- package, SMART contracts, principals, settlement and their fingerprint remain
-- unchanged. Consent appends an existing owner execution window and an immutable
-- receipt; it does not replenish any counter or authorize implementation replay.
BEGIN;

CREATE FUNCTION public.project_org_accepted_assessment_terms() RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('checkpointTerms',project_org_package_checkpoint_terms(),
  'mode','accepted-first-assessment','assessmentMissions',1,'compositionInferences',1,
  'independentReviewInferences',1,'visualProfiles',6,'codingDispatches',0,
  'technicalReviewDispatches',0,'additionalTokens',0,'additionalPaidRetries',0,
  'automaticRetries',0,'preserveAcceptedPackage',true,'stopAt','verified-protected-preview')
$$;

-- This read-only snapshot is also the existing release operator's drained
-- checkpoint. A failed/expired project may be qualified, but remains unexecutable
-- until the authenticated owner signs the new window.
CREATE FUNCTION public.project_org_accepted_assessment_snapshot(p_project uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE p work_projects; c project_package_checkpoint_continuations; r project_package_execution_receipts;
 w project_work_packages; a project_provider_execution; s project_package_corrective_receipts;
 e jsonb; consumed jsonb; completed jsonb; requests jsonb; checkpoint jsonb;
BEGIN
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 SELECT * INTO c FROM project_package_checkpoint_continuations WHERE project_id=p_project;
 IF c.project_id IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO r FROM project_package_execution_receipts WHERE project_id=p_project;
 SELECT * INTO w FROM project_work_packages WHERE id=c.package_id AND project_id=p_project;
 SELECT * INTO a FROM project_provider_execution WHERE project_id=p_project;
 e:=project_development_review_settlement(c.assignment_id);
 IF e IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO s FROM project_package_corrective_receipts WHERE receipt_id=(e->>'receiptId')::uuid;
 SELECT data INTO consumed FROM project_events WHERE project_id=p_project
  AND event='development_review_settlement_consumed' AND data->>'receiptId'=e->>'receiptId';
 SELECT data INTO completed FROM project_events WHERE project_id=p_project
  AND event='single_package_development_completed' AND data->>'receiptId'=e->>'receiptId';
 SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY q.started_at,q.id),'[]'::jsonb) INTO requests
  FROM project_provider_requests q WHERE q.project_id=p_project AND q.started_at>=c.authorized_at;
 IF NOT coalesce((p.status='failed' AND p.phase='assessment' AND p.active_mission_id IS NULL
  AND p.lease IS NULL AND p.lease_until IS NULL AND p.deadline=c.cutoff AND c.cutoff<=clock_timestamp()
  AND a.deadline=c.cutoff AND a.window_id=c.authorization_id AND w.deadline=c.cutoff
  AND c.owner_id=r.owner_id AND a.owner_id=c.owner_id AND r.package_id=c.package_id
  AND c.terms=project_org_package_checkpoint_terms() AND project_provider_continued(p_project)
  AND p.organization_version=1 AND p.milestone_index=1 AND p.cycles=4 AND p.max_cycles=5
  AND p.max_missions=(c.terms->>'maxMissions')::int AND p.token_allowance=(c.terms->>'tokenAllowance')::int
  AND jsonb_array_length(p.spec->'milestones')=1
  AND p.spec->'milestones'->0->'contract'=p.spec->'finalContract'
  AND p.spec->'finalContract'=e->'binding'->'contract'
  AND p.approved_hash=r.scope_hash AND p.approval_hash=r.scope_hash
  AND w.scope_hash=r.scope_hash AND a.approved_scope=r.scope_hash
  AND w.status='accepted' AND p.verified_sha=e->>'candidateSha'
  AND project_org_package_execution_fingerprint(w.id)=c.renewed_fingerprint
  AND w.writer_id<>w.reviewer_id
  AND EXISTS(SELECT 1 FROM project_organization_nodes writer JOIN project_organization_nodes reviewer
    ON reviewer.id=w.reviewer_id AND reviewer.project_id=p_project
    WHERE writer.id=w.writer_id AND writer.project_id=p_project AND writer.agent_id<>reviewer.agent_id)
  AND p.preview=(consumed#>'{verification,preview}')||jsonb_build_object('browserAcceptance',consumed->'browserAcceptance')
  AND consumed->>'authorizationId'=c.authorization_id::text AND consumed->>'assignmentId'=c.assignment_id::text
  AND consumed->'result'->>'consumed'='true' AND consumed->'result'->>'additionalPaidInference'='0'
  AND consumed->'verification'->>'observedHeadSha'=e->>'candidateSha'
  AND consumed->'browserAcceptance'->>'passed'='true'
  AND consumed->'browserAcceptance'->>'headSha'=e->>'candidateSha'
  AND consumed->'browserAcceptance'->>'contractHash'=e->>'contractHash'
  AND completed->>'authorizationId'=c.authorization_id::text AND completed->>'packageId'=w.id::text
  AND completed->>'missionId'=c.mission_id::text AND completed->>'assignmentId'=c.assignment_id::text
  AND completed->>'head'=e->>'candidateSha' AND completed->>'additionalPaidInference'='0'
  AND completed->>'source'='consumed-independent-native-review-and-deployed-browser'
  AND EXISTS(SELECT 1 FROM agent_missions WHERE id=c.mission_id AND project_id=p_project
    AND status='completed' AND result=completed->>'summary')
  AND EXISTS(SELECT 1 FROM mission_assignments WHERE id=c.assignment_id AND mission_id=c.mission_id
    AND status='completed' AND result->'verification'=consumed->'verification'
    AND w.evidence=jsonb_build_object('source','consumed-independent-native-review-and-deployed-browser',
      'head',e->>'candidateSha','assignmentId',c.assignment_id,'result',result,
      'receiptId',e->>'receiptId','authorizationId',c.authorization_id))
  AND EXISTS(SELECT 1 FROM project_execution_windows x WHERE x.id=c.authorization_id
    AND x.project_id=p_project AND x.owner_id=c.owner_id AND x.cutoff=c.cutoff)
  AND (SELECT count(*) FROM agent_missions WHERE project_id=p_project AND id=ANY(r.historical_mission_ids))=104
  AND (SELECT count(*) FROM agent_missions WHERE project_id=p_project)=116
  AND (SELECT count(*) FROM project_work_packages WHERE project_id=p_project)=1
  AND (SELECT count(*) FROM project_work_package_attempts WHERE package_id=w.id)=4
  AND NOT EXISTS(SELECT 1 FROM agent_missions WHERE project_id=p_project AND (project_kind='assessment' OR status IN('running','awaiting_approval')))
  AND NOT EXISTS(SELECT 1 FROM mission_assignments j JOIN agent_missions m ON m.id=j.mission_id
    WHERE m.project_id=p_project AND (j.lease IS NOT NULL OR j.lease_until IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM agent_tasks t JOIN mission_assignments j ON j.id=t.id JOIN agent_missions m ON m.id=j.mission_id
    WHERE m.project_id=p_project AND t.status IN('dispatching','submitted'))
  AND NOT project_provider_request_pending(p_project) AND requests=s.checkpoint->'providerRequests'
  AND (SELECT count(*) FROM project_provider_requests q WHERE q.project_id=p_project AND q.operation='inference'
    AND NOT q.mission_id=ANY(r.historical_mission_ids))<=(c.terms->>'paidInferenceLimit')::int-2
  AND p.repeated_errors>=2 AND p.detail LIKE 'Project coordination error:%'
  AND EXISTS(SELECT 1 FROM project_events WHERE project_id=p_project AND event='failed'
    AND data#>>'{cause,detail}'=p.detail)
  AND NOT EXISTS(SELECT 1 FROM project_events WHERE project_id=p_project AND event='accepted_assessment_window_authorized')
 ),false) THEN RETURN NULL; END IF;
 checkpoint:=jsonb_build_object('authorizationId',c.authorization_id,'settlementId',s.receipt_id,
  'projectId',p_project,'packageId',c.package_id,'ownerId',c.owner_id,'scopeHash',r.scope_hash,
  'candidateSha',e->>'candidateSha','sourceTreeSha',e->>'sourceTreeSha','cutoff',c.cutoff,'additionalPaidInference',0);
 RETURN jsonb_build_object('checkpoint',checkpoint,'project',to_jsonb(p),'providerAuthority',to_jsonb(a),
  'contractFingerprint',c.renewed_fingerprint,'package',to_jsonb(w),'terms',project_org_accepted_assessment_terms(),
  'paidInferences',(SELECT count(*) FROM project_provider_requests q WHERE q.project_id=p_project
    AND q.operation='inference' AND NOT q.mission_id=ANY(r.historical_mission_ids)));
END $$;

CREATE FUNCTION public.project_org_accepted_assessment_offer(p_owner uuid,p_project uuid,p_release text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s jsonb; g project_retest_production_release_gate; r project_package_execution_receipts;
 w project_work_packages; p work_projects; cutoff timestamptz; h text;
BEGIN
 s:=project_org_accepted_assessment_snapshot(p_project);
 IF s IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 SELECT * INTO r FROM project_package_execution_receipts WHERE project_id=p_project;
 SELECT * INTO w FROM project_work_packages WHERE id=r.package_id;
 SELECT * INTO g FROM project_retest_production_release_gate WHERE project_id=p_project;
 IF p_owner IS NULL OR p_owner IS DISTINCT FROM r.owner_id OR standalone_verify_scope(p_owner,p.actor_id,p.chat_id) IS DISTINCT FROM true
  OR g.state IS DISTINCT FROM 'active' OR g.alias_name IS DISTINCT FROM 'katie-mu.vercel.app' OR g.release_sha IS DISTINCT FROM p_release
  OR NOT EXISTS(SELECT 1 FROM project_events WHERE project_id=p_project AND event='package_nonbillable_release_qualified'
    AND data->'checkpoint'=s->'checkpoint' AND data->>'releaseSha'=p_release
    AND data->>'generation'=g.generation::text AND data->>'deploymentId'=g.deployment_id
    AND data->'qualification'->>'conclusion'='success')
 THEN RAISE EXCEPTION 'Authenticated owner and qualified accepted assessment release required'; END IF;
 cutoff:=date_trunc('hour',clock_timestamp())+interval '24 hours';
 h:=encode(sha256(convert_to(project_canonical(jsonb_build_object('snapshot',s,'gate',to_jsonb(g),'cutoff',cutoff)),'UTF8')),'hex');
 RETURN jsonb_build_object('stage','authorize','projectId',p.id,'packageId',w.id,
  'priorAuthorizationId',s#>>'{checkpoint,authorizationId}','releaseSha',g.release_sha,'releaseGeneration',g.generation,
  'deploymentId',g.deployment_id,'scopeHash',w.scope_hash,'cutoff',cutoff,'stateHash',h,
  'contractFingerprint',s->>'contractFingerprint','managerId',w.manager_id,'coderId',w.worker_id,
  'writerId',w.writer_id,'reviewerId',w.reviewer_id,'paths',w.paths,
  'developmentPaths',(SELECT contract->'paths' FROM project_worker_contracts WHERE package_id=w.id AND role='development'),
  'terms',r.terms,'acceptedAssessment',jsonb_build_object('priorCutoff',s#>>'{checkpoint,cutoff}',
    'checkpointAuthorizationId',s#>>'{checkpoint,authorizationId}','settlementId',s#>>'{checkpoint,settlementId}',
    'candidateSha',p.verified_sha,'usedMissions',116,'usedAttempts',4,'paidInferences',s->'paidInferences',
    'terms',project_org_accepted_assessment_terms()));
END $$;

-- The event is an authority receipt. Runtime INSERT privilege on ordinary
-- project events must never allow fabricated consent or an altered window.
CREATE FUNCTION public.project_org_accepted_assessment_event_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF (TG_OP<>'INSERT' AND OLD.event='accepted_assessment_window_authorized')
  OR (TG_OP<>'DELETE' AND NEW.event='accepted_assessment_window_authorized') THEN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Accepted assessment owner receipt is immutable'; END IF;
  IF current_user<>'postgres' THEN RAISE EXCEPTION 'Authenticated owner window procedure required'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER accepted_assessment_event_guard BEFORE INSERT OR UPDATE OR DELETE ON public.project_events
FOR EACH ROW EXECUTE FUNCTION public.project_org_accepted_assessment_event_guard();

CREATE FUNCTION public.project_org_accepted_assessment_window(p_project uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE e project_events; x project_execution_windows; c project_package_checkpoint_continuations;
 p work_projects; a project_provider_execution; g project_retest_production_release_gate; o jsonb;
BEGIN
 SELECT * INTO e FROM project_events WHERE project_id=p_project AND event='accepted_assessment_window_authorized';
 IF e.id IS NULL THEN RETURN NULL; END IF;
 o:=e.data->'offer';
 SELECT * INTO x FROM project_execution_windows WHERE id=(e.data->>'authorizationId')::uuid AND project_id=p_project;
 SELECT * INTO c FROM project_package_checkpoint_continuations WHERE project_id=p_project;
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 SELECT * INTO a FROM project_provider_execution WHERE project_id=p_project;
 SELECT * INTO g FROM project_retest_production_release_gate WHERE project_id=p_project;
 IF NOT coalesce((x.owner_id=c.owner_id AND x.id=a.window_id AND x.cutoff>clock_timestamp()
  AND x.prior_cutoff=c.cutoff AND x.cutoff=p.deadline AND x.cutoff=a.deadline
  AND x.release_sha=a.continuation_release_sha AND x.decision_id=a.continuation_decision_id
  AND a.owner_id=c.owner_id AND e.data->'window'=to_jsonb(x)
  AND o->>'projectId'=p_project::text AND o->>'packageId'=c.package_id::text
  AND o->>'priorAuthorizationId'=c.authorization_id::text
  AND o->'acceptedAssessment'->>'checkpointAuthorizationId'=c.authorization_id::text
  AND o->'acceptedAssessment'->'terms'=project_org_accepted_assessment_terms()
  AND o->>'contractFingerprint'=c.renewed_fingerprint
  AND project_org_package_execution_fingerprint(c.package_id)=c.renewed_fingerprint
  AND o->>'scopeHash'=p.approved_hash AND p.approved_hash=p.approval_hash AND a.approved_scope=p.approved_hash
  AND o->'acceptedAssessment'->>'candidateSha'=p.verified_sha
  AND (o->>'cutoff')::timestamptz=x.cutoff
  AND g.state='active' AND g.alias_name='katie-mu.vercel.app'
  AND g.release_sha=o->>'releaseSha' AND g.generation=(o->>'releaseGeneration')::bigint AND g.deployment_id=o->>'deploymentId'
  AND EXISTS(SELECT 1 FROM project_events q WHERE q.project_id=p_project AND q.event='package_nonbillable_release_qualified'
    AND q.data->'checkpoint'=e.data->'snapshot'->'checkpoint' AND q.data->>'releaseSha'=g.release_sha
    AND q.data->>'generation'=g.generation::text AND q.data->>'deploymentId'=g.deployment_id
    AND q.data->'qualification'->>'conclusion'='success')
  AND c.terms=project_org_package_checkpoint_terms() AND p.max_missions=(c.terms->>'maxMissions')::int
  AND p.token_allowance=(c.terms->>'tokenAllowance')::int AND p.max_cycles=5 AND p.cycles=4
  AND p.milestone_index=1 AND p.phase IN('assessment','delivery','browser_check')
  AND EXISTS(SELECT 1 FROM project_work_packages WHERE id=c.package_id AND project_id=p_project
    AND status='accepted' AND deadline=c.cutoff)
 ),false) THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('authorizationId',x.id,'checkpointAuthorizationId',c.authorization_id,'cutoff',x.cutoff,
  'releaseSha',g.release_sha,'releaseGeneration',g.generation,'deploymentId',g.deployment_id,
  'settlementId',o#>>'{acceptedAssessment,settlementId}','candidateSha',p.verified_sha,
  'scopeHash',p.approved_hash,'contractFingerprint',c.renewed_fingerprint);
END $$;

CREATE FUNCTION public.project_org_accepted_assessment_authorize(p_owner uuid,p_project uuid,p_package uuid,p_release text,p_generation bigint,p_deployment text,p_authorization uuid,p_state_hash text,p_terms jsonb,p_cutoff timestamptz,p_consent boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE o jsonb; s jsonb; a project_provider_execution; x project_execution_windows; stamp timestamptz;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.claim',0));
 PERFORM 1 FROM work_projects WHERE id=p_project FOR UPDATE;
 PERFORM 1 FROM project_retest_production_release_gate WHERE project_id=p_project FOR UPDATE;
 o:=project_org_accepted_assessment_offer(p_owner,p_project,p_release);
 IF o IS NULL OR p_consent IS DISTINCT FROM true OR p_authorization IS NULL
  OR p_package::text IS DISTINCT FROM o->>'packageId' OR p_generation IS DISTINCT FROM (o->>'releaseGeneration')::bigint
  OR p_deployment IS DISTINCT FROM o->>'deploymentId' OR p_state_hash IS DISTINCT FROM o->>'stateHash'
  OR p_terms IS DISTINCT FROM project_org_accepted_assessment_terms()
  OR p_cutoff IS DISTINCT FROM (o->>'cutoff')::timestamptz OR p_cutoff<=clock_timestamp()+interval '5 minutes'
 THEN RAISE EXCEPTION 'Stale, changed or unsigned accepted assessment authorization'; END IF;
 s:=project_org_accepted_assessment_snapshot(p_project);
 SELECT * INTO a FROM project_provider_execution WHERE project_id=p_project FOR UPDATE;
 stamp:=clock_timestamp();
 INSERT INTO project_execution_windows(id,project_id,owner_id,release_sha,decision_id,prior_cutoff,cutoff,prior_release_sha,authorized_at)
 VALUES(p_authorization,p_project,p_owner,a.continuation_release_sha,a.continuation_decision_id,a.deadline,p_cutoff,a.continuation_release_sha,stamp)
 RETURNING * INTO x;
 INSERT INTO project_events(project_id,event,data) VALUES(p_project,'accepted_assessment_window_authorized',
  jsonb_build_object('authorizationId',p_authorization,'authorizationTxid',txid_current(),'authorizedAt',stamp,
    'offer',o,'snapshot',s,'window',to_jsonb(x)));
 UPDATE project_provider_execution SET deadline=p_cutoff,window_id=p_authorization WHERE project_id=p_project;
 UPDATE work_projects SET deadline=p_cutoff,updated_at=stamp WHERE id=p_project;
 IF project_org_accepted_assessment_window(p_project) IS NULL THEN RAISE EXCEPTION 'Accepted assessment receipt failed native validation'; END IF;
 PERFORM control_work_project(p_project,(s#>>'{project,actor_id}')::uuid,(s#>>'{project,chat_id}')::uuid,
  'resume','Authenticated owner renewed only visual acceptance, first assessment and protected preview delivery.');
 RETURN o||jsonb_build_object('stage','authorized','authorizationId',p_authorization,'authorizedAt',stamp);
END $$;

-- Visual capture reads the already accepted immutable preview. Only the first
-- independent assessment reviewer may transport its six captured images.
CREATE FUNCTION public.project_org_accepted_assessment_visual_context(p_project uuid,p_job uuid DEFAULT NULL,p_lease uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE authority jsonb; p work_projects; c project_package_checkpoint_continuations; j mission_assignments; m agent_missions;
BEGIN
 authority:=project_org_accepted_assessment_window(p_project);
 IF authority IS NULL OR NOT project_org_package_checkpoint_live(p_project) THEN RETURN NULL; END IF;
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 SELECT * INTO c FROM project_package_checkpoint_continuations WHERE project_id=p_project;
 IF p.status IS DISTINCT FROM 'running' OR p.phase IS DISTINCT FROM 'assessment' THEN RETURN NULL; END IF;
 IF p_job IS NOT NULL OR p_lease IS NOT NULL THEN
  SELECT * INTO j FROM mission_assignments WHERE id=p_job;
  SELECT * INTO m FROM agent_missions WHERE id=j.mission_id;
  IF p_job IS NULL OR p_lease IS NULL OR j.status IS DISTINCT FROM 'running' OR j.lease IS DISTINCT FROM p_lease
   OR j.lease_until IS NULL OR j.lease_until<=clock_timestamp() OR j.attempts IS DISTINCT FROM 1 OR j.role IS DISTINCT FROM 'review'
   OR j.job_key IS DISTINCT FROM 'review' OR m.project_id IS DISTINCT FROM p_project OR m.id IS DISTINCT FROM p.active_mission_id
   OR m.project_kind IS DISTINCT FROM 'assessment' OR m.status IS DISTINCT FROM 'running'
   OR m.project_evidence->>'acceptedAssessmentAuthorizationId' IS DISTINCT FROM authority->>'authorizationId'
   OR NOT project_org_package_execution_assignment(j.id)
  THEN RETURN NULL; END IF;
 END IF;
 RETURN authority||jsonb_build_object('projectId',p_project,'packageId',c.package_id,'preview',p.preview,'contract',p.spec->'finalContract');
END $$;

-- Closure consumes the new first-assessment receipt without rewriting the
-- accepted technical verification or treating rendered heuristics as review.
CREATE FUNCTION public.project_org_accepted_assessment_visual_receipt(p_project uuid,p_receipt jsonb)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE context jsonb; p work_projects; j mission_assignments; m agent_missions;
 q project_provider_requests; paid project_package_paid_responses; v jsonb; review jsonb; receipt jsonb; decision jsonb;
 expected jsonb; capture jsonb; checked jsonb; original jsonb; item integer; manifest_hash text; contract_hash text;
BEGIN
 context:=project_org_accepted_assessment_visual_context(p_project);
 IF context IS NULL OR jsonb_typeof(p_receipt) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 SELECT * INTO m FROM agent_missions WHERE id=p.active_mission_id;
 SELECT * INTO j FROM mission_assignments WHERE id=(p_receipt->>'assignmentId')::uuid AND mission_id=m.id;
 v:=p_receipt->'visualAcceptance'; review:=p_receipt->'visualReview'; receipt:=p_receipt->'visualReviewReceipt';
 contract_hash:=encode(sha256(convert_to(project_canonical(p.spec->'finalContract'),'UTF8')),'hex');
 manifest_hash:=encode(sha256(convert_to(project_canonical(v),'UTF8')),'hex');
 IF NOT coalesce((m.project_kind='assessment' AND m.status='completed'
  AND m.project_evidence->>'acceptedAssessmentAuthorizationId'=context->>'authorizationId'
  AND j.role='review' AND j.job_key='review' AND j.status='completed' AND j.attempts=1 AND j.result->>'verdict'='pass'
  AND p_receipt=jsonb_build_object('assignmentId',j.id,'visualAcceptance',j.result->'visualAcceptance',
    'visualReview',j.result->'visualReview','visualReviewReceipt',j.result->'visualReviewReceipt')
  AND receipt->>'authorizationId'=context->>'authorizationId' AND receipt->>'projectId'=p_project::text
  AND receipt->>'assignmentId'=j.id::text AND receipt->>'requestHash'~'^[a-f0-9]{64}$'
  AND receipt->>'manifestHash'=manifest_hash AND jsonb_array_length(receipt->'imageHashes')=6
  AND v->'version'='1'::jsonb AND v->>'projectId'=p_project::text AND v->>'headSha'=p.verified_sha
  AND v->>'contractHash'=contract_hash AND v->'passed'='true'::jsonb AND v->'independentReviewRequired'='true'::jsonb
  AND v->'deploymentId'=p.preview->'deploymentId' AND v->'statusId'=p.preview->'statusId' AND v->>'url'=p.preview->>'url'
  AND jsonb_array_length(v->'profiles')=6 AND NOT v ? 'previousHeadSha'
  AND review->'version'='1'::jsonb AND review->>'projectId'=p_project::text AND review->>'headSha'=p.verified_sha
  AND review->>'contractHash'=contract_hash AND review->>'manifestHash'=manifest_hash AND review->'passed'='true'::jsonb
  AND jsonb_array_length(review->'profiles')=6 AND NOT review ? 'previousHeadSha'
 ),false) THEN RETURN false; END IF;
 SELECT * INTO q FROM project_provider_requests WHERE project_id=p_project AND mission_id=m.id AND assignment_id=j.id
  AND worker_id=j.agent_id AND operation='inference' AND request_hash=receipt->>'requestHash'
  AND provider_receipt=receipt->>'providerReceipt' AND resolved_at IS NOT NULL;
 SELECT * INTO paid FROM project_package_paid_responses WHERE request_id=q.id;
 IF q.id IS NULL OR paid.assignment_id IS DISTINCT FROM j.id OR paid.project_id IS DISTINCT FROM p_project
  OR paid.mission_id IS DISTINCT FROM m.id OR paid.request_hash IS DISTINCT FROM q.request_hash
  OR paid.provider_receipt IS DISTINCT FROM q.provider_receipt OR paid.execution_attempt IS DISTINCT FROM q.execution_attempt
  OR paid.response->'visualInput' IS DISTINCT FROM jsonb_build_object('authorizationId',context->>'authorizationId',
    'manifestHash',manifest_hash,'imageHashes',receipt->'imageHashes')
  OR paid.response->>'status' IS DISTINCT FROM 'completed'
  OR paid.response_hash IS DISTINCT FROM encode(sha256(convert_to(project_canonical(paid.response),'UTF8')),'hex')
 THEN RETURN false; END IF;
 decision:=(paid.response->>'text')::jsonb;
 IF coalesce(decision->>'verdict','') NOT IN('approve','revise')
  OR decision#>>'{visualReview,headSha}' IS DISTINCT FROM p.verified_sha
  OR jsonb_array_length(decision#>'{visualReview,profiles}') IS DISTINCT FROM 6
  OR jsonb_array_length(decision->'checks') IS DISTINCT FROM 6
  OR decision#>'{clarification,essential}'='true'::jsonb
  OR EXISTS(SELECT 1 FROM unnest(ARRAY['requirement:assigned-outcome','criterion:1','criterion:2','overall-objective','factual-support','prior-findings']) required(id)
    WHERE (SELECT count(*) FROM jsonb_array_elements(decision->'checks') ck
      WHERE ck->>'id'=required.id AND ck->'passed'='true'::jsonb AND length(btrim(ck->>'evidence'))>0)<>1)
 THEN RETURN false; END IF;
 FOR item IN 0..5 LOOP
  expected:=('[{"id":"mobile-390-light","width":390,"height":844,"colorScheme":"light","isMobile":true},'
   ||'{"id":"mobile-390-dark","width":390,"height":844,"colorScheme":"dark","isMobile":true},'
   ||'{"id":"mobile-430-light","width":430,"height":932,"colorScheme":"light","isMobile":true},'
   ||'{"id":"mobile-430-dark","width":430,"height":932,"colorScheme":"dark","isMobile":true},'
   ||'{"id":"desktop-light","width":1280,"height":900,"colorScheme":"light","isMobile":false},'
   ||'{"id":"desktop-dark","width":1280,"height":900,"colorScheme":"dark","isMobile":false}]')::jsonb->item;
  capture:=v->'profiles'->item; checked:=review->'profiles'->item; original:=decision#>'{visualReview,profiles}'->item;
  IF NOT coalesce((capture@>expected AND capture->'passed'='true'::jsonb AND capture->'issues'='[]'::jsonb
   AND capture#>>'{screenshot,file}'=(expected->>'id')||'.jpg' AND capture#>>'{screenshot,mimeType}'='image/jpeg'
   AND (capture#>>'{screenshot,bytes}')::integer BETWEEN 1 AND 250000
   AND capture#>>'{screenshot,sha256}'~'^[a-f0-9]{64}$'
   AND NOT capture ? 'reviewScreenshot' AND NOT capture ? 'previousScreenshot'
   AND receipt->'imageHashes'->>item=capture#>>'{screenshot,sha256}'
   AND checked->>'id'=expected->>'id' AND checked->'passed'='true'::jsonb
   AND checked->>'screenshotSha256'=capture#>>'{screenshot,sha256}'
   AND checked->>'reviewImageSha256'=capture#>>'{screenshot,sha256}' AND checked->'comparison'='null'::jsonb
   AND original->>'id'=expected->>'id' AND original->'passed'='true'::jsonb AND original->'comparison'='null'::jsonb
   AND length(btrim(original->>'findings')) BETWEEN 1 AND 1200 AND checked->>'findings'=btrim(original->>'findings')
   AND NOT checked ? 'previousScreenshotSha256'
  ),false) THEN RETURN false; END IF;
 END LOOP;
 RETURN true;
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR invalid_parameter_value THEN RETURN false;
END $$;

DO $patch$
DECLARE d text; anchor text;
BEGIN
 d:=pg_get_functiondef('public.project_org_package_checkpoint_offer(uuid,uuid,text)'::regprocedure);
 anchor:='s:=project_org_package_checkpoint_snapshot(p_project);';
 IF (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected checkpoint offer predecessor'; END IF;
 EXECUTE replace(d,anchor,'s:=project_org_accepted_assessment_offer(p_owner,p_project,p_release); IF s IS NOT NULL THEN RETURN s; END IF; '||anchor);
 d:=pg_get_functiondef('public.project_org_package_checkpoint_authorize(uuid,uuid,uuid,text,bigint,text,uuid,text,jsonb,timestamptz,boolean)'::regprocedure);
 anchor:='PERFORM pg_advisory_xact_lock(hashtextextended(''katie.mission.state'',0));';
 IF (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected checkpoint authorization predecessor'; END IF;
 EXECUTE replace(d,anchor,'IF p_terms=project_org_accepted_assessment_terms() THEN RETURN project_org_accepted_assessment_authorize(p_owner,p_project,p_package,p_release,p_generation,p_deployment,p_authorization,p_state_hash,p_terms,p_cutoff,p_consent); END IF; '||anchor);
 d:=pg_get_functiondef('public.project_org_package_nonbillable_checkpoint(uuid)'::regprocedure);
 anchor:='SELECT * INTO c FROM project_package_checkpoint_continuations WHERE project_id=p_project;';
 IF (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected nonbillable checkpoint predecessor'; END IF;
 EXECUTE replace(d,anchor,'e:=project_org_accepted_assessment_snapshot(p_project); IF e IS NOT NULL THEN RETURN e->''checkpoint''; END IF; '||anchor);
 d:=pg_get_functiondef('public.project_org_coding_capacity_resource_guard()'::regprocedure);
 anchor:='THEN RAISE EXCEPTION ''Original commissioning resources require the exact one-time owner receipt''; END IF;';
 IF (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected original resource guard'; END IF;
 EXECUTE replace(d,anchor,$guard$
 AND NOT (OLD.status='failed' AND OLD.phase='assessment' AND OLD.active_mission_id IS NULL
  AND (to_jsonb(NEW)-ARRAY['deadline','updated_at'])=(to_jsonb(OLD)-ARRAY['deadline','updated_at'])
  AND EXISTS(SELECT 1 FROM project_events e JOIN project_execution_windows x
    ON x.id=(e.data->>'authorizationId')::uuid AND x.project_id=OLD.id
    WHERE e.project_id=OLD.id AND e.event='accepted_assessment_window_authorized'
    AND e.data->>'authorizationTxid'=txid_current()::text
    AND e.data->'snapshot'->'project'=to_jsonb(OLD) AND e.data->'window'=to_jsonb(x)
    AND x.prior_cutoff=OLD.deadline AND x.cutoff=NEW.deadline))
$guard$||anchor);
END $patch$;

REVOKE ALL ON FUNCTION public.project_org_accepted_assessment_terms(),public.project_org_accepted_assessment_snapshot(uuid),
 public.project_org_accepted_assessment_offer(uuid,uuid,text),public.project_org_accepted_assessment_event_guard(),
 public.project_org_accepted_assessment_window(uuid),public.project_org_accepted_assessment_visual_context(uuid,uuid,uuid),
 public.project_org_accepted_assessment_visual_receipt(uuid,jsonb),
 public.project_org_accepted_assessment_authorize(uuid,uuid,uuid,text,bigint,text,uuid,text,jsonb,timestamptz,boolean)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.project_org_accepted_assessment_visual_context(uuid,uuid,uuid),
 public.project_org_accepted_assessment_window(uuid),public.project_org_accepted_assessment_visual_receipt(uuid,jsonb) TO service_role;
COMMIT;
