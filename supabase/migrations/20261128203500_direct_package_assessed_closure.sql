-- An ordinary Director may own one complete package directly. Its actual
-- package decision and independent final assessment are sufficient; do not
-- manufacture accepted organization nodes or another management assessment.
CREATE FUNCTION public.project_org_direct_package_evidence(p_project uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE p work_projects; w project_work_packages; a project_work_package_attempts;
 root project_organization_nodes; developer project_organization_nodes; reviewer project_organization_nodes;
 j mission_assignments; m agent_missions; t agent_tasks; r project_runs; v jsonb; receipt jsonb;
BEGIN
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 IF p.organization_version IS DISTINCT FROM 1 OR p.status<>'running' OR p.deadline<=now()
  OR p.phase NOT IN('development','delivery','browser_check','assessment')
  OR p.approved_hash IS NULL OR p.approved_hash IS DISTINCT FROM p.approval_hash
  OR EXISTS(SELECT 1 FROM project_provider_execution WHERE project_id=p.id)
  OR EXISTS(SELECT 1 FROM project_package_checkpoint_continuations WHERE project_id=p.id)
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
 IF NOT COALESCE((
  w.status='accepted' AND w.scope_hash=p.approved_hash AND w.milestone_index=0
  AND w.contract->'milestone'->'contract'=p.spec->'finalContract'
  AND root.project_id=p.id AND root.kind='project_director' AND root.parent_id IS NULL
  AND root.status IN('active','accepted') AND root.deadline>now()
  AND (SELECT count(*) FROM project_organization_nodes WHERE project_id=p.id)=3
  AND developer.project_id=p.id AND developer.parent_id=root.id AND developer.kind='worker'
  AND reviewer.project_id=p.id AND reviewer.parent_id=root.id AND reviewer.kind='worker'
  AND developer.status IN('active','accepted') AND reviewer.status IN('active','accepted')
  AND developer.deadline>now() AND reviewer.deadline>now()
  AND w.writer_id=developer.id AND reviewer.agent_id<>developer.agent_id
  AND array['development','analysis']::text[]<@developer.tools
  AND 'analysis'=ANY(reviewer.tools) AND NOT 'development'=ANY(reviewer.tools)
  AND m.project_id=p.id AND m.project_kind='development' AND m.status='completed'
  AND j.status='completed' AND j.agent_id=developer.agent_id
  AND w.evidence->>'assignmentId'=j.id::text AND w.evidence->'result'=j.result
  AND w.evidence->>'head'=v->>'testedHeadSha' AND w.evidence->>'contractHash'=w.contract_hash
  AND EXISTS(SELECT 1 FROM project_organization_decisions d
   JOIN mission_assignments dj ON dj.id=d.assignment_id AND dj.agent_id=root.agent_id AND dj.status='completed'
   JOIN agent_missions dm ON dm.id=dj.mission_id AND dm.project_id=p.id AND dm.project_kind='management' AND dm.status='completed'
   WHERE d.project_id=p.id AND d.node_id=root.id AND d.assignment_id::text=w.evidence->>'decisionAssignment'
   AND EXISTS(SELECT 1 FROM jsonb_array_elements(d.decision) command
    WHERE command->>'action'='evaluate_package' AND command->>'packageId'=w.id::text
     AND command->>'assignmentId'=j.id::text AND command->'accepted'='true'::jsonb
     AND command->'checks'=w.evidence->'checks'))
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
  AND (receipt#>>'{checks,repair}'='skipped' AND receipt#>>'{checks,test}'='true'
    AND receipt#>>'{checks,review}'='pass' AND receipt#>>'{checks,retest}' IN('','skipped')
    AND receipt#>>'{checks,final_review}' IN('','skipped')
   OR receipt#>>'{checks,repair}'='success' AND receipt#>>'{checks,retest}'='true' AND receipt#>>'{checks,final_review}'='pass')
  AND receipt->>'tested_head_sha'=v->>'testedHeadSha' AND receipt->>'reviewed_head_sha'=v->>'testedHeadSha'
  AND v->>'testedHeadSha'~'^[a-f0-9]{40}$' AND v->>'observedHeadSha'=v->>'testedHeadSha'
  AND v->>'reviewedHeadSha'=v->>'testedHeadSha' AND receipt->'projectAcceptance'=v->'projectAcceptance'
  AND v#>'{projectAcceptance,passed}'='true'::jsonb
  AND v#>>'{projectAcceptance,projectId}'=p.id::text AND v#>>'{projectAcceptance,headSha}'=v->>'testedHeadSha'
  AND v#>>'{projectAcceptance,contractHash}'=r.binding->>'contractHash'
  AND jsonb_array_length(v#>'{projectAcceptance,checks}')=jsonb_array_length(p.spec#>'{finalContract,scenarios}')
  AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v#>'{projectAcceptance,checks}') WITH ORDINALITY ck(value,n)
   WHERE ck.value->'passed' IS DISTINCT FROM 'true'::jsonb OR ck.value->>'name' IS DISTINCT FROM p.spec#>>ARRAY['finalContract','scenarios',(ck.n-1)::text,'name'])
  AND v#>>'{packageDelta,baseSha}'=a.base_sha AND v#>>'{packageDelta,headSha}'=v->>'testedHeadSha'
  AND jsonb_array_length(v#>'{packageDelta,changedFiles}')>0
  AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v#>'{packageDelta,changedFiles}') f
   WHERE NOT EXISTS(SELECT 1 FROM unnest(w.paths) prefix WHERE f->>'path'=prefix OR right(prefix,1)='/' AND starts_with(f->>'path',prefix)))
  AND NOT EXISTS(SELECT 1 FROM project_organization_exceptions WHERE project_id=p.id AND status<>'resolved')
  AND NOT EXISTS(SELECT 1 FROM project_organization_work WHERE project_id=p.id AND status IN('queued','running','blocked'))
  AND (p.phase='development' AND p.milestone_index=0 AND p.active_mission_id=m.id
   OR p.phase IN('delivery','browser_check','assessment') AND p.milestone_index=1 AND p.verified_sha=v->>'testedHeadSha'
    AND (p.active_mission_id IS NULL OR EXISTS(SELECT 1 FROM agent_missions am WHERE am.id=p.active_mission_id
      AND am.project_id=p.id AND am.project_kind='assessment')))
 ),false) THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('packageId',w.id,'developmentMissionId',m.id,'assignmentId',j.id,
  'decisionAssignmentId',w.evidence->>'decisionAssignment','head',v->>'testedHeadSha',
  'writerAgentId',developer.agent_id,'reviewerAgentId',reviewer.agent_id,
  'approvedScopeHash',p.approved_hash,'finalContract',p.spec->'finalContract','nativeReceipt',receipt);
END $$;
REVOKE ALL ON FUNCTION public.project_org_direct_package_evidence(uuid) FROM PUBLIC,anon,authenticated,service_role;

DO $patch$
DECLARE body text; anchor text;
BEGIN
 -- The same evidence gate is used both before lifecycle progression and at
 -- closure. Pending SMART work still goes through its actual management owner.
 body:=pg_get_functiondef('public.project_org_schedule(uuid,uuid)'::regprocedure);
 anchor:=' IF project_org_package_execution_required(p_project) THEN';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Direct package scheduler anchor changed'; END IF;
 EXECUTE replace(body,anchor,$new$
 IF project_org_direct_package_evidence(p_project) IS NOT NULL THEN
  IF NOT EXISTS(SELECT 1 FROM work_projects WHERE id=p_project AND lease=p_lease AND p_lease IS NOT NULL
   AND lease_until>now() AND status='running' AND deadline>now()) THEN RAISE EXCEPTION 'Project lease required'; END IF;
  IF NOT EXISTS(SELECT 1 FROM work_projects WHERE id=p_project AND active_mission_id IS NOT NULL
    AND project_smart_pending(active_mission_id)) THEN RETURN NULL; END IF;
 END IF;
 IF project_org_package_execution_required(p_project) THEN$new$);
 body:=pg_get_functiondef('public.project_org_closure_guard()'::regprocedure);
 anchor:='  SELECT * INTO c FROM project_package_checkpoint_continuations WHERE project_id=new.id;';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Direct package closure anchor changed'; END IF;
 EXECUTE replace(body,anchor,$new$
  e:=project_org_direct_package_evidence(new.id);
  IF e IS NOT NULL THEN
   SELECT * INTO m FROM agent_missions WHERE id=new.active_mission_id;
   -- Ordinary bounded review may legitimately revise once. Select the actual
   -- final pass and its target, not the superseded initial composition.
   SELECT * INTO reviewer FROM mission_assignments WHERE mission_id=m.id AND role='review'
    AND job_key IN('review','review_again')
    ORDER BY CASE job_key WHEN 'review_again' THEN 0 ELSE 1 END LIMIT 1;
   SELECT * INTO composer FROM mission_assignments WHERE mission_id=m.id
    AND job_key=CASE reviewer.job_key WHEN 'review_again' THEN 'revision' ELSE 'compose' END;
   IF NOT COALESCE((
    new.verified_sha=e->>'head' AND new.approved_hash=e->>'approvedScopeHash'
    AND new.spec->'finalContract'=e->'finalContract'
    AND m.project_id=new.id AND m.project_kind='assessment' AND m.status='completed'
    AND composer.status='completed' AND composer.role=CASE reviewer.job_key WHEN 'review_again' THEN 'revise' ELSE 'compose' END
    AND composer.agent_id::text=e->>'writerAgentId' AND reviewer.agent_id::text=e->>'reviewerAgentId'
    AND composer.agent_id<>reviewer.agent_id AND composer.job_key=ANY(reviewer.dependencies)
    AND jsonb_typeof(composer.result->'text')='string' AND length(btrim(composer.result->>'text'))>0
    AND m.result=composer.result->>'text'
    AND reviewer.status='completed' AND reviewer.result->>'verdict'='pass' AND jsonb_array_length(reviewer.result->'checks')=6
    AND (NOT reviewer.result ? 'clarification' OR reviewer.result->'clarification'='null'::jsonb
     OR jsonb_typeof(reviewer.result->'clarification')='object'
      AND jsonb_typeof(reviewer.result#>'{clarification,question}')='string'
      AND length(btrim(reviewer.result#>>'{clarification,question}'))>0
      AND jsonb_typeof(reviewer.result#>'{clarification,missingFact}')='string'
      AND length(btrim(reviewer.result#>>'{clarification,missingFact}'))>0
      AND reviewer.result#>'{clarification,essential}'='false'::jsonb)
    AND (SELECT count(DISTINCT x->>'id') FROM jsonb_array_elements(reviewer.result->'checks') x)=6
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(reviewer.result->'checks') x
     WHERE x->'passed' IS DISTINCT FROM 'true'::jsonb
      OR x->>'id' NOT IN('requirement:assigned-outcome','criterion:1','criterion:2','overall-objective','factual-support','prior-findings')
      OR jsonb_typeof(x->'evidence') IS DISTINCT FROM 'string' OR length(btrim(coalesce(x->>'evidence','')))=0)
    AND NOT EXISTS(SELECT 1 FROM mission_assignments WHERE mission_id=m.id AND status<>'completed')
    AND NOT EXISTS(SELECT 1 FROM unnest(array[composer.id,reviewer.id]) selected(id) WHERE NOT EXISTS(
     SELECT 1 FROM mission_calls call JOIN benchmark_budget_calls paid ON paid.legacy_mission_call_id=call.id
      JOIN benchmark_mission_bindings binding ON binding.mission_id=m.id AND binding.account_id=paid.account_id
     WHERE call.job_id=selected.id AND call.status='completed' AND call.actual_tokens IS NOT NULL
      AND binding.developer_project_id=new.id AND paid.state='settled'
      AND paid.actual_tokens=call.actual_tokens AND paid.model=call.model
      AND call.model='openai:'||(CASE selected.id WHEN composer.id THEN composer.result ELSE reviewer.result END->>'model')
      AND length(coalesce(paid.provider_request_id,''))>0 AND paid.provider_namespace='openai-responses'
      AND paid.provider_usage IS NOT NULL AND paid.pricing_snapshot IS NOT NULL AND paid.provider_receipt_at IS NOT NULL))
    AND NOT project_provider_request_pending(new.id)
   ),false) THEN RAISE EXCEPTION 'Actual independent direct-package final assessment required'; END IF;
   IF EXISTS(SELECT 1 FROM mission_calls call JOIN mission_assignments j ON j.id=call.job_id
      JOIN agent_missions mm ON mm.id=j.mission_id WHERE mm.project_id=new.id AND call.status<>'completed')
    OR EXISTS(SELECT 1 FROM benchmark_budget_calls paid JOIN benchmark_budget_accounts account ON account.id=paid.account_id
      WHERE account.developer_project_id=new.id AND paid.state<>'settled')
   THEN RAISE EXCEPTION 'Closure evidence or financial position changed'; END IF;
   INSERT INTO project_events(project_id,event,data) VALUES(new.id,'single_package_project_accepted',e||jsonb_build_object(
    'source','actual independent whole-project assessment of accepted direct package',
    'assessmentMissionId',m.id,'composeAssignmentId',composer.id,'reviewAssignmentId',reviewer.id,
    'review',reviewer.result,'assessmentResult',m.result,
    'assessmentCallIds',(SELECT jsonb_agg(id ORDER BY id) FROM mission_calls WHERE job_id IN(composer.id,reviewer.id)),
    'browserAcceptance',new.preview->'browserAcceptance','historicalHierarchyUnchanged',true));
   RETURN new;
  END IF;
  SELECT * INTO c FROM project_package_checkpoint_continuations WHERE project_id=new.id;$new$);
END $patch$;
