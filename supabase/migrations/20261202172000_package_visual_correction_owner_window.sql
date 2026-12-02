-- The accepted implementation failed its first actual visual capture. A fresh
-- owner may authorize its last existing package attempt, after the descendant
-- modification finishes. Signing does not mutate the frozen source project.
BEGIN;
CREATE FUNCTION public.project_org_package_visual_correction_terms(p_hours integer) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
 SELECT CASE WHEN p_hours IN(48,72) THEN jsonb_build_object('checkpointTerms',project_org_package_checkpoint_terms(),
  'mode','accepted-package-visual-correction','developmentAttempt',5,'codingDispatches',1,'nativeInferencePerDispatch',12,
  'packageCompositionInferences',1,'packageReviewInferences',1,'assessmentCompositionInferences',1,'assessmentReviewInferences',1,
  'additionalPaidInferences',16,'managerInferences',0,'additionalTokens',0,'additionalPaidRetries',0,'automaticRetries',0,
  'preserveAcceptedPackage',true,'stopAt','verified-protected-preview','renewalHours',p_hours) END
$$;

CREATE FUNCTION public.project_org_package_visual_failure(p_project uuid,p_release text,p_generation bigint,p_deployment text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE p work_projects;c project_package_checkpoint_continuations;e jsonb;v jsonb;profile jsonb;i integer;expected jsonb;qualified_at timestamptz;
BEGIN
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 SELECT * INTO c FROM project_package_checkpoint_continuations WHERE project_id=p_project;
 SELECT data,created_at INTO e,qualified_at FROM project_events WHERE project_id=p_project AND event='package_nonbillable_release_qualified'
  AND data->>'releaseSha'=p_release AND data->>'generation'=p_generation::text AND data->>'deploymentId'=p_deployment
  AND data->'qualification'->>'conclusion'='success';
 v:=e#>'{qualification,visualFailure}';
 IF NOT coalesce((e#>>'{checkpoint,authorizationId}'=c.authorization_id::text
  AND e#>>'{checkpoint,candidateSha}'=c.proof->>'candidateSha' AND e#>>'{checkpoint,scopeHash}'=p.approved_hash
  AND v->'version'='1'::jsonb AND v->>'projectId'=p_project::text AND v->>'headSha'=c.proof->>'candidateSha'
  AND v->>'contractHash'=encode(sha256(convert_to(project_canonical(p.spec->'finalContract'),'UTF8')),'hex')
  AND v->'deploymentId'=p.preview->'deploymentId' AND v->'statusId'=p.preview->'statusId' AND v->>'url'=p.preview->>'url'
  AND v->'passed'='false'::jsonb AND v->'independentReviewRequired'='true'::jsonb
  AND jsonb_array_length(v->'profiles')=6 AND (v->>'checkedAt')::timestamptz<=qualified_at
 ),false) THEN RETURN NULL; END IF;
 FOR i IN 0..5 LOOP
  expected:=('[{"id":"mobile-390-light","width":390,"height":844,"colorScheme":"light","isMobile":true},'
   ||'{"id":"mobile-390-dark","width":390,"height":844,"colorScheme":"dark","isMobile":true},'
   ||'{"id":"mobile-430-light","width":430,"height":932,"colorScheme":"light","isMobile":true},'
   ||'{"id":"mobile-430-dark","width":430,"height":932,"colorScheme":"dark","isMobile":true},'
   ||'{"id":"desktop-light","width":1280,"height":900,"colorScheme":"light","isMobile":false},'
   ||'{"id":"desktop-dark","width":1280,"height":900,"colorScheme":"dark","isMobile":false}]')::jsonb->i;
  profile:=v->'profiles'->i;
  IF NOT coalesce((profile@>expected AND jsonb_typeof(profile->'passed')='boolean'
   AND jsonb_typeof(profile->'issues')='array'
   AND (profile->'passed'='true'::jsonb AND profile->'issues'='[]'::jsonb OR profile->'passed'='false'::jsonb AND jsonb_array_length(profile->'issues')>0)
   AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(profile->'issues') issue WHERE
    jsonb_typeof(issue->'code') IS DISTINCT FROM 'string' OR jsonb_typeof(issue->'element') IS DISTINCT FROM 'string'
    OR jsonb_typeof(issue->'detail') IS DISTINCT FROM 'string' OR length(btrim(issue->>'detail'))=0)
   AND profile#>>'{screenshot,sha256}'~'^[a-f0-9]{64}$' AND profile#>>'{screenshot,mimeType}'='image/jpeg'
   AND profile#>>'{screenshot,file}'=(expected->>'id')||'.jpg' AND (profile#>>'{screenshot,bytes}')::integer BETWEEN 1 AND 250000
  ),false) THEN RETURN NULL; END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v->'profiles') final_profile WHERE final_profile->'passed'='false'::jsonb) THEN RETURN NULL; END IF;
 RETURN v;
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR invalid_parameter_value OR invalid_datetime_format THEN RETURN NULL;
END $$;

CREATE FUNCTION public.project_org_package_visual_correction_offer(p_owner uuid,p_project uuid,p_release text,p_hours integer DEFAULT 48)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s jsonb;g project_retest_production_release_gate;p work_projects;w project_work_packages;r project_package_execution_receipts;
 child work_projects;renewal project_events;child_window project_execution_windows;source jsonb;visual jsonb;h text;o jsonb;native_calls integer;
BEGIN
 IF project_org_package_visual_correction_terms(p_hours) IS NULL THEN RETURN NULL; END IF;
 s:=project_org_accepted_assessment_snapshot(p_project);
 IF s IS NULL OR EXISTS(SELECT 1 FROM project_events WHERE project_id=p_project AND event='package_visual_correction_authorized') THEN RETURN NULL; END IF;
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 SELECT * INTO r FROM project_package_execution_receipts WHERE project_id=p_project;
 SELECT * INTO w FROM project_work_packages WHERE id=r.package_id;
 SELECT * INTO g FROM project_retest_production_release_gate WHERE project_id=p_project;
 SELECT * INTO child FROM work_projects WHERE id='5af9f23a-4746-475b-a7f4-87f19fb9e20a' AND actor_id=p.actor_id AND chat_id=p.chat_id;
 IF p_owner IS NULL OR p_owner IS DISTINCT FROM r.owner_id OR standalone_verify_scope(p_owner,p.actor_id,p.chat_id) IS DISTINCT FROM true
  OR g.state IS DISTINCT FROM 'active' OR g.alias_name IS DISTINCT FROM 'katie-mu.vercel.app' OR g.release_sha IS DISTINCT FROM p_release
  OR child.id IS NULL THEN RETURN NULL; END IF;
 source:=project_followup_source(child.id);
 IF source->>'sourceProjectId' IS DISTINCT FROM p.id::text OR source->>'verifiedSource' IS DISTINCT FROM 'true' THEN RETURN NULL; END IF;
 visual:=project_org_package_visual_failure(p_project,p_release,g.generation,g.deployment_id);
 IF visual IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO renewal FROM project_events WHERE project_id=child.id AND event='research_resource_authorization'
  AND data->>'ownerId'=p_owner::text ORDER BY created_at DESC,id DESC LIMIT 1;
 SELECT * INTO child_window FROM project_execution_windows WHERE id=(renewal.data->>'windowId')::uuid
  AND project_id=child.id AND owner_id=p_owner AND cutoff=child.deadline;
 IF child_window.id IS NULL OR child_window.cutoff<=clock_timestamp()+interval '5 minutes'
  OR round(extract(epoch FROM child_window.cutoff-renewal.created_at)/3600)::integer<>p_hours THEN RETURN NULL; END IF;
 SELECT count(*) INTO native_calls FROM project_provider_requests q JOIN mission_assignments j ON j.id=q.assignment_id
  WHERE q.project_id=p_project AND q.operation='inference' AND j.role='development' AND NOT q.mission_id=ANY(r.historical_mission_ids);
 IF (s->>'paidInferences')::integer+16>(project_org_package_checkpoint_terms()->>'paidInferenceLimit')::integer
  OR native_calls+12>(project_org_package_checkpoint_terms()->>'nativeInferenceLimit')::integer THEN RETURN NULL; END IF;
 o:=jsonb_build_object('stage','authorize','projectId',p.id,'packageId',w.id,'priorAuthorizationId',s#>>'{checkpoint,authorizationId}',
  'releaseSha',g.release_sha,'releaseGeneration',g.generation,'deploymentId',g.deployment_id,'scopeHash',w.scope_hash,
  'cutoff',child_window.cutoff,'contractFingerprint',s->>'contractFingerprint','managerId',w.manager_id,'coderId',w.worker_id,
  'writerId',w.writer_id,'reviewerId',w.reviewer_id,'paths',w.paths,
  'developmentPaths',(SELECT contract->'paths' FROM project_worker_contracts WHERE package_id=w.id AND role='development'),'terms',r.terms,
  'visualCorrection',jsonb_build_object('priorCutoff',s#>>'{checkpoint,cutoff}',
   'checkpointAuthorizationId',s#>>'{checkpoint,authorizationId}','settlementId',s#>>'{checkpoint,settlementId}',
   'candidateSha',p.verified_sha,'usedMissions',116,'usedAttempts',4,'paidInferences',s->'paidInferences',
   'nativeInferences',native_calls,'renewalHours',p_hours,'waitForProjectId',child.id,
   'visualFailure',visual,'childWindowId',child_window.id,'terms',project_org_package_visual_correction_terms(p_hours)));
 h:=encode(sha256(convert_to(project_canonical(jsonb_build_object('snapshot',s,'gate',to_jsonb(g),'offer',o,
  'source',source,'childWindow',to_jsonb(child_window),'childRenewal',to_jsonb(renewal))),'UTF8')),'hex');
 RETURN o||jsonb_build_object('stateHash',h);
END $$;

CREATE FUNCTION public.project_org_package_visual_correction_event_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF (TG_OP<>'INSERT' AND OLD.event IN('package_visual_correction_authorized','package_visual_correction_activated'))
  OR (TG_OP<>'DELETE' AND NEW.event IN('package_visual_correction_authorized','package_visual_correction_activated')) THEN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Visual correction owner receipts are immutable'; END IF;
  IF current_user<>'postgres' THEN RAISE EXCEPTION 'Authenticated visual correction controller required'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER package_visual_correction_event_guard BEFORE INSERT OR UPDATE OR DELETE ON public.project_events
FOR EACH ROW EXECUTE FUNCTION public.project_org_package_visual_correction_event_guard();

CREATE FUNCTION public.project_org_package_visual_correction_window(p_project uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE e project_events;activated project_events;x project_execution_windows;p work_projects;a project_provider_execution;
 c project_package_checkpoint_continuations;g project_retest_production_release_gate;child work_projects;o jsonb;active boolean;
BEGIN
 SELECT * INTO e FROM project_events WHERE project_id=p_project AND event='package_visual_correction_authorized';
 IF e.id IS NULL THEN RETURN NULL; END IF;
 o:=e.data->'offer';
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 SELECT * INTO a FROM project_provider_execution WHERE project_id=p_project;
 SELECT * INTO c FROM project_package_checkpoint_continuations WHERE project_id=p_project;
 SELECT * INTO x FROM project_execution_windows WHERE id=(e.data->>'authorizationId')::uuid AND project_id=p_project;
 SELECT * INTO g FROM project_retest_production_release_gate WHERE project_id=p_project;
 SELECT * INTO child FROM work_projects WHERE id=(o#>>'{visualCorrection,waitForProjectId}')::uuid;
 SELECT * INTO activated FROM project_events WHERE project_id=p_project AND event='package_visual_correction_activated';
 active:=activated.id IS NOT NULL;
 IF NOT coalesce((x.owner_id=c.owner_id AND x.cutoff>clock_timestamp() AND x.prior_cutoff=c.cutoff
  AND e.data->'window'=to_jsonb(x) AND (o->>'cutoff')::timestamptz=x.cutoff
  AND o->>'projectId'=p_project::text AND o->>'packageId'=c.package_id::text
  AND o->>'priorAuthorizationId'=c.authorization_id::text AND o#>>'{visualCorrection,checkpointAuthorizationId}'=c.authorization_id::text
  AND o#>'{visualCorrection,terms}'=project_org_package_visual_correction_terms((o#>>'{visualCorrection,renewalHours}')::integer)
  AND o->>'contractFingerprint'=c.renewed_fingerprint AND project_org_package_execution_fingerprint(c.package_id)=c.renewed_fingerprint
  AND p.approved_hash=o->>'scopeHash' AND p.approved_hash=p.approval_hash AND a.approved_scope=p.approved_hash
  AND p.max_missions=124 AND p.token_allowance=600000 AND p.max_cycles=5 AND p.cycles BETWEEN 4 AND 5
  AND child.actor_id=p.actor_id AND child.chat_id=p.chat_id AND child.repository_id=p.repository_id
  AND child.deadline=x.cutoff AND EXISTS(SELECT 1 FROM project_execution_windows cw WHERE cw.id=(o#>>'{visualCorrection,childWindowId}')::uuid
   AND cw.project_id=child.id AND cw.owner_id=x.owner_id AND cw.cutoff=x.cutoff)
  AND g.state='active' AND g.alias_name='katie-mu.vercel.app' AND g.release_sha=o->>'releaseSha'
  AND g.generation=(o->>'releaseGeneration')::bigint AND g.deployment_id=o->>'deploymentId'
  AND EXISTS(SELECT 1 FROM project_events qualification WHERE qualification.project_id=p_project
   AND qualification.event='package_nonbillable_release_qualified' AND qualification.data->>'releaseSha'=g.release_sha
   AND qualification.data->>'generation'=g.generation::text AND qualification.data->>'deploymentId'=g.deployment_id
   AND qualification.data->'checkpoint'=e.data#>'{snapshot,checkpoint}'
   AND qualification.data#>'{qualification,visualFailure}'=o#>'{visualCorrection,visualFailure}'
   AND qualification.data#>>'{qualification,conclusion}'='success')
  AND (NOT active AND to_jsonb(p)=e.data#>'{snapshot,project}' AND to_jsonb(a)=e.data#>'{snapshot,providerAuthority}'
    AND EXISTS(SELECT 1 FROM project_work_packages WHERE id=c.package_id AND to_jsonb(project_work_packages)=e.data#>'{snapshot,package}')
   OR active AND activated.data->>'authorizationId'=x.id::text AND activated.data->>'sourceChildProjectId'=child.id::text
    AND p.deadline=x.cutoff AND a.deadline=x.cutoff AND a.window_id=x.id
    AND x.release_sha=a.continuation_release_sha AND x.decision_id=a.continuation_decision_id
    AND p.status IN('running','blocked','failed','completed') AND p.phase IN('development','delivery','browser_check','assessment')
    AND p.milestone_index BETWEEN 0 AND 1 AND child.status='completed')
 ),false) THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('authorizationId',x.id,'checkpointAuthorizationId',c.authorization_id,'cutoff',x.cutoff,
  'releaseSha',g.release_sha,'releaseGeneration',g.generation,'deploymentId',g.deployment_id,'packageId',c.package_id,
  'settlementId',o#>>'{visualCorrection,settlementId}','sourceCandidateSha',o#>>'{visualCorrection,candidateSha}',
  'scopeHash',p.approved_hash,'contractFingerprint',c.renewed_fingerprint,'sourceChildProjectId',child.id,
  'visualFailure',o#>'{visualCorrection,visualFailure}','activated',active,'terms',o#>'{visualCorrection,terms}',
  'authorizedAt',e.created_at,'activatedAt',activated.created_at);
END $$;

CREATE FUNCTION public.project_org_package_visual_correction_authorize(p_owner uuid,p_project uuid,p_package uuid,p_release text,p_generation bigint,p_deployment text,p_authorization uuid,p_state_hash text,p_terms jsonb,p_cutoff timestamptz,p_consent boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE o jsonb;s jsonb;a project_provider_execution;x project_execution_windows;stamp timestamptz;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.claim',0));
 PERFORM 1 FROM work_projects WHERE id=p_project FOR UPDATE;
 PERFORM 1 FROM project_retest_production_release_gate WHERE project_id=p_project FOR UPDATE;
 o:=project_org_package_visual_correction_offer(p_owner,p_project,p_release,(p_terms->>'renewalHours')::integer);
 IF o IS NULL OR p_consent IS DISTINCT FROM true OR p_authorization IS NULL
  OR p_package::text IS DISTINCT FROM o->>'packageId' OR p_generation IS DISTINCT FROM (o->>'releaseGeneration')::bigint
  OR p_deployment IS DISTINCT FROM o->>'deploymentId' OR p_state_hash IS DISTINCT FROM o->>'stateHash'
  OR p_terms IS DISTINCT FROM o#>'{visualCorrection,terms}' OR p_cutoff IS DISTINCT FROM (o->>'cutoff')::timestamptz
 THEN RAISE EXCEPTION 'Exact signed visual correction and child execution window required'; END IF;
 s:=project_org_accepted_assessment_snapshot(p_project);
 SELECT * INTO a FROM project_provider_execution WHERE project_id=p_project FOR UPDATE;
 stamp:=clock_timestamp();
 INSERT INTO project_execution_windows(id,project_id,owner_id,release_sha,decision_id,prior_cutoff,cutoff,prior_release_sha,authorized_at)
 VALUES(p_authorization,p_project,p_owner,a.continuation_release_sha,a.continuation_decision_id,a.deadline,p_cutoff,a.continuation_release_sha,stamp)
 RETURNING * INTO x;
 INSERT INTO project_events(project_id,event,data) VALUES(p_project,'package_visual_correction_authorized',
  jsonb_build_object('authorizationId',p_authorization,'authorizationTxid',txid_current(),'authorizedAt',stamp,
   'offer',o,'snapshot',s,'window',to_jsonb(x),'source',project_followup_source((o#>>'{visualCorrection,waitForProjectId}')::uuid)));
 IF project_org_package_visual_correction_window(p_project) IS NULL THEN RAISE EXCEPTION 'Pending visual correction receipt did not validate'; END IF;
 RETURN o||jsonb_build_object('stage','authorized','authorizationId',p_authorization,'authorizedAt',stamp,'pendingChildDelivery',true);
END $$;

CREATE FUNCTION public.project_org_package_visual_correction_activate(p_project uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE authority jsonb;e project_events;p work_projects;child work_projects;c project_package_checkpoint_continuations;source jsonb;stamp timestamptz;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.claim',0));
 SELECT * INTO p FROM work_projects WHERE id=p_project FOR UPDATE;
 authority:=project_org_package_visual_correction_window(p_project);
 IF authority IS NULL OR authority->'activated'='true'::jsonb THEN RETURN false; END IF;
 SELECT * INTO child FROM work_projects WHERE id=(authority->>'sourceChildProjectId')::uuid FOR UPDATE;
 IF child.status IS DISTINCT FROM 'completed' OR child.lease IS NOT NULL OR child.lease_until IS NOT NULL
  OR child.verified_sha IS NULL OR child.verified_sha!~'^[a-f0-9]{40}$' OR child.approved_hash IS DISTINCT FROM child.approval_hash
  OR child.preview->'immutable' IS DISTINCT FROM 'true'::jsonb OR child.preview->>'headSha' IS DISTINCT FROM child.verified_sha
  OR child.preview#>'{browserAcceptance,passed}' IS DISTINCT FROM 'true'::jsonb
  OR child.preview#>>'{browserAcceptance,headSha}' IS DISTINCT FROM child.verified_sha
  OR project_provider_request_pending(child.id)
  OR NOT EXISTS(SELECT 1 FROM project_runs r JOIN agent_missions m ON m.id=r.mission_id
   WHERE r.project_id=child.id AND r.kind='assessment' AND m.id=child.active_mission_id AND m.status='completed'
   AND m.project_kind='assessment' AND length(m.result)>0 AND r.outcome->>'result'=child.result
   AND r.outcome#>>'{receipt,projectId}'=child.id::text AND r.outcome#>>'{receipt,verifiedSha}'=child.verified_sha
   AND r.outcome#>>'{receipt,approvedScopeHash}'=child.approved_hash)
 THEN RETURN false; END IF;
 SELECT * INTO e FROM project_events WHERE project_id=p_project AND event='package_visual_correction_authorized';
 source:=project_followup_source(child.id);
 IF source IS DISTINCT FROM e.data->'source' OR project_org_accepted_assessment_snapshot(p_project) IS DISTINCT FROM e.data->'snapshot'
  OR project_provider_request_pending(p_project) THEN RETURN false; END IF;
 SELECT * INTO c FROM project_package_checkpoint_continuations WHERE project_id=p_project;
 stamp:=clock_timestamp();
 INSERT INTO project_events(project_id,event,data) VALUES(p_project,'package_visual_correction_activated',
  jsonb_build_object('authorizationId',authority->>'authorizationId','authorizationTxid',txid_current(),'sourceChildProjectId',child.id,
   'childDelivery',jsonb_build_object('head',child.verified_sha,'scopeHash',child.approved_hash,'preview',child.preview,'assessmentMissionId',child.active_mission_id),
   'priorProject',to_jsonb(p),'sourceCandidateSha',p.verified_sha,'activatedAt',stamp));
 UPDATE project_provider_execution SET deadline=(authority->>'cutoff')::timestamptz,window_id=(authority->>'authorizationId')::uuid WHERE project_id=p_project;
 UPDATE project_work_packages SET status='queued',findings=(SELECT jsonb_agg(to_jsonb((profile->>'id')||' '||(issue->>'element')||': '||(issue->>'detail')))
  FROM jsonb_array_elements(authority#>'{visualFailure,profiles}') profile CROSS JOIN LATERAL jsonb_array_elements(profile->'issues') issue)
  WHERE id=c.package_id;
 UPDATE work_projects SET status='running',phase='development',milestone_index=0,active_mission_id=NULL,
  deadline=(authority->>'cutoff')::timestamptz,detail='Authorized fifth package attempt: repair only the captured visual failures from the accepted source; preserve approved scope and all historical evidence.',updated_at=stamp
  WHERE id=p_project;
 IF project_org_package_visual_correction_window(p_project) IS NULL THEN RAISE EXCEPTION 'Activated visual correction receipt did not validate'; END IF;
 RETURN true;
END $$;

DO $patch$
DECLARE d text;anchor text;
BEGIN
 d:=pg_get_functiondef('public.project_org_package_checkpoint_authorize(uuid,uuid,uuid,text,bigint,text,uuid,text,jsonb,timestamptz,boolean)'::regprocedure);
 anchor:='IF p_terms=project_org_accepted_assessment_terms()';
 IF (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected accepted correction owner authorization'; END IF;
 EXECUTE replace(d,anchor,'IF p_terms->>''mode''=''accepted-package-visual-correction'' THEN RETURN project_org_package_visual_correction_authorize(p_owner,p_project,p_package,p_release,p_generation,p_deployment,p_authorization,p_state_hash,p_terms,p_cutoff,p_consent); END IF; '||anchor);
 d:=pg_get_functiondef('public.project_org_accepted_assessment_offer(uuid,uuid,text)'::regprocedure);
 anchor:='s:=project_org_accepted_assessment_snapshot(p_project);';
 IF (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected assessment-only offer'; END IF;
 EXECUTE replace(d,anchor,'IF EXISTS(SELECT 1 FROM project_events WHERE project_id=p_project AND event=''package_nonbillable_release_qualified'' AND data#>''{qualification,visualFailure,passed}''=''false''::jsonb) THEN RETURN NULL; END IF; '||anchor);
 d:=pg_get_functiondef('public.project_org_coding_capacity_resource_guard()'::regprocedure);
 anchor:='THEN RAISE EXCEPTION ''Original commissioning resources require the exact one-time owner receipt''; END IF;';
 IF (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected visual correction resource guard'; END IF;
 EXECUTE replace(d,anchor,$guard$
 AND NOT (OLD.status='failed' AND OLD.phase='assessment' AND OLD.active_mission_id IS NULL
  AND NEW.status='running' AND NEW.phase='development' AND NEW.milestone_index=0 AND NEW.active_mission_id IS NULL
  AND (to_jsonb(NEW)-ARRAY['status','phase','milestone_index','active_mission_id','deadline','detail','updated_at'])
   =(to_jsonb(OLD)-ARRAY['status','phase','milestone_index','active_mission_id','deadline','detail','updated_at'])
  AND EXISTS(SELECT 1 FROM project_events e JOIN project_execution_windows x ON x.id=(e.data->>'authorizationId')::uuid
   WHERE e.project_id=OLD.id AND e.event='package_visual_correction_activated'
   AND e.data->>'authorizationTxid'=txid_current()::text AND e.data->'priorProject'=to_jsonb(OLD)
   AND x.project_id=OLD.id AND x.prior_cutoff=OLD.deadline AND x.cutoff=NEW.deadline))
$guard$||anchor);
END $patch$;
REVOKE ALL ON FUNCTION public.project_org_package_visual_correction_terms(integer),
 public.project_org_package_visual_failure(uuid,text,bigint,text),public.project_org_package_visual_correction_offer(uuid,uuid,text,integer),
 public.project_org_package_visual_correction_event_guard(),public.project_org_package_visual_correction_window(uuid),
 public.project_org_package_visual_correction_authorize(uuid,uuid,uuid,text,bigint,text,uuid,text,jsonb,timestamptz,boolean),
 public.project_org_package_visual_correction_activate(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.project_org_package_visual_correction_offer(uuid,uuid,text,integer),
 public.project_org_package_visual_correction_window(uuid),public.project_org_package_visual_correction_activate(uuid) TO service_role;
COMMIT;
