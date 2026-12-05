BEGIN;

-- Expired, unused *approved WIP continuation*, not a new attempt or grant.
-- This read-only eligibility proof is private to the existing lifecycle RPCs.
CREATE FUNCTION public.developer_expired_unused_renewal(p_task uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=public,pg_temp AS $f$
DECLARE a benchmark_native_spending_approvals; src benchmark_native_spending_approvals;
 o benchmark_lifecycle_proposals; d benchmark_lifecycle_decisions; g benchmark_execution_grants;
 b benchmark_budget_accounts; t agent_tasks; j mission_assignments; m agent_missions; p work_projects;
 c jsonb; cutoff timestamptz; k text; organization_window jsonb; prior_window jsonb;
 financial jsonb; financial_event jsonb; package jsonb; contracts jsonb; nodes jsonb; attempts jsonb; org boolean;
BEGIN
 SELECT * INTO a FROM benchmark_native_spending_approvals x WHERE x.task_id=p_task
  AND x.developer_authority IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM benchmark_native_spending_approvals n WHERE n.previous_developer_approval_id=x.id);
 IF a.id IS NULL OR a.consumed_at IS NOT NULL OR a.revoked_at IS NOT NULL
  OR a.deadline>clock_timestamp() OR a.previous_developer_approval_id IS NULL
  OR a.trial_id IS NOT NULL OR a.continuation_id IS NOT NULL
  OR a.project_id='6d1c29f1-b31e-47a5-aabb-cbcf1326f388'::uuid
  OR a.developer_authority ? 'task4aContinuationId' OR a.developer_authority ? 'task4aCapacityRenewal'
  OR a.developer_authority->>'version' IS DISTINCT FROM 'ordinary-developer-v1' THEN RETURN NULL; END IF;
 c:=a.developer_authority->'checkpoint';
 IF NOT coalesce(c->>'kind'='native-unverified-wip' AND c->>'verification'='unverified'
   AND c->>'authorityKind'='ordinary-developer' AND c->>'taskId'=a.task_id::text
   AND c->>'projectId'=a.project_id::text AND c->>'scopeHash'=a.developer_authority->>'scopeHash'
   AND c->>'checkpointSha'~'^[a-f0-9]{40}$' AND c->>'runId'~'^[1-9][0-9]*$'
   AND c->>'approvalId'~'^[a-f0-9-]{36}$' AND c->>'grantId'~'^[a-f0-9-]{36}$',false)
 THEN RETURN NULL; END IF;
 SELECT * INTO p FROM work_projects WHERE id=a.project_id;
 SELECT * INTO t FROM agent_tasks WHERE id=p_task;
 SELECT * INTO j FROM mission_assignments WHERE id=p_task;
 SELECT * INTO m FROM agent_missions WHERE id=j.mission_id;
 SELECT * INTO o FROM benchmark_lifecycle_proposals WHERE id=a.developer_proposal_id;
 SELECT * INTO d FROM benchmark_lifecycle_decisions WHERE proposal_id=o.id;
 SELECT * INTO b FROM benchmark_budget_accounts WHERE id=a.account_id;
 SELECT * INTO src FROM benchmark_native_spending_approvals WHERE id::text=c->>'approvalId';
 SELECT * INTO g FROM benchmark_execution_grants WHERE id::text=c->>'grantId';
 cutoff:=least(p.deadline,m.deadline);
 org:=coalesce(to_jsonb(p)->>'organization_version'='1',false);
 IF NOT coalesce(
  p.id=a.project_id AND p.phase='development' AND p.active_mission_id=m.id
  AND p.approved_hash=a.developer_authority->>'scopeHash' AND p.approval_hash=p.approved_hash
  AND p.lease IS NULL AND p.lease_until IS NULL AND (org OR cutoff>clock_timestamp())
  AND (p.status='running' OR (p.status='blocked'
   AND p.detail='No new completed artifact or external execution transition for 02:00:00 in development. Work is blocked; saved results and charges are retained.'
   AND p.impediment->>'kind'='blocked' AND p.impediment->>'step'='development'
   AND EXISTS(SELECT 1 FROM project_events e WHERE e.project_id=p.id AND e.event='block' AND e.data->>'detail'=p.detail))
   OR (org AND p.status='blocked' AND p.deadline<=clock_timestamp()
    AND p.detail='Project deadline reached; partial work and charges are preserved.'))
  AND m.project_id=p.id AND m.project_kind='development'
  AND (m.status='running' OR (org AND m.status='blocked' AND m.deadline<=clock_timestamp()
    AND m.detail='Mission deadline reached. Inspect partial results; no new work will start.'))
  AND j.id=t.id AND j.role='development' AND j.status IN ('queued','waiting_external')
  AND j.lease IS NULL AND j.lease_until IS NULL
  AND t.kind='development' AND t.status='dispatching' AND t.repository_full_name=a.repository
  AND t.external->>'developerApprovalId'=a.id::text
  AND t.external->>'developerDispatchSince' IS NULL AND t.external->>'developerReleaseSha' IS NULL
  AND t.external#>>'{receipt,outcome}'='BLOCKED' AND t.external#>>'{receipt,run_id}'=c->>'runId'
  AND o.owner_id=a.owner_id AND o.project_id=a.project_id AND o.task_id=a.task_id
  AND o.proposal->>'version'='lifecycle-owner-proposal-v1' AND o.proposal->>'kind'='proposal_not_authorization'
  AND o.snapshot_hash=a.developer_authority->>'snapshotHash' AND o.checkpoint=c
  AND d.owner_id=a.owner_id AND d.decision='approved' AND d.developer_approval_id=a.id
  AND b.arm='developer' AND b.frozen_at IS NULL AND b.developer_project_id=p.id AND b.developer_task_id=t.id
  AND b.owner_actor_id=a.actor_id
  AND src.id IS NOT NULL AND src.consumed_at IS NOT NULL AND src.revoked_at IS NULL
  AND src.owner_id=a.owner_id AND src.actor_id=a.actor_id AND src.account_id=a.account_id
  AND src.project_id=p.id AND src.task_id=t.id AND src.model=a.model AND src.repository=a.repository
  AND src.developer_authority->'binding'=a.developer_authority->'binding'
  AND g.developer_approval_id=src.id AND g.account_id=a.account_id AND g.project_id=p.id
  AND g.mission_assignment_id=t.id AND g.owner_actor_id=a.actor_id AND g.model=a.model AND g.repository=a.repository
  AND g.protocol_digest=src.protocol_digest AND g.stopped_at IS NOT NULL AND g.revoked_at IS NULL
  AND EXISTS(
   WITH RECURSIVE lineage(id,parent,depth) AS (
    SELECT a.id,a.previous_developer_approval_id,0
    UNION ALL SELECT x.id,x.previous_developer_approval_id,l.depth+1
     FROM lineage l JOIN benchmark_native_spending_approvals x ON x.id=l.parent
     WHERE l.depth<64 AND x.task_id=a.task_id AND x.project_id=a.project_id AND x.account_id=a.account_id AND x.owner_id=a.owner_id AND x.revoked_at IS NULL
   ) SELECT 1 FROM lineage WHERE id=src.id AND depth>0)
  AND NOT EXISTS(SELECT 1 FROM benchmark_execution_grants x WHERE x.developer_approval_id=a.id
    OR (x.account_id=a.account_id AND x.stopped_at IS NULL AND x.revoked_at IS NULL))
  AND NOT EXISTS(SELECT 1 FROM project_events e WHERE e.project_id=p.id AND e.event='developer_native_dispatch_claimed' AND e.data->>'approvalId'=a.id::text)
  AND NOT EXISTS(SELECT 1 FROM benchmark_budget_calls x WHERE x.account_id=a.account_id AND x.state<>'settled')
  AND NOT EXISTS(SELECT 1 FROM mission_assignments x JOIN agent_missions q ON q.id=x.mission_id
    WHERE q.project_id=p.id AND (x.lease IS NOT NULL OR x.lease_until IS NOT NULL OR x.status='running'))
 ,false) THEN RETURN NULL; END IF;
 IF EXISTS(SELECT 1 FROM public.project_provider_requests WHERE project_id=p.id AND resolved_at IS NULL) THEN RETURN NULL; END IF;
 FOREACH k IN ARRAY ARRAY['cumulativeTokens','developmentTokens','developmentCalls','completionTokens','completionCalls','assessmentTokens','assessmentCalls','ceilingMicrousd'] LOOP
  IF o.proposal->'proposed'->>k IS DISTINCT FROM a.developer_authority->'limits'->>k THEN RETURN NULL; END IF;
 END LOOP;

 -- Reuse the existing execution-window and delegated-contract amendment
 -- ledgers. This is the same retained ordinary package, not a management
 -- retry, replacement package or new financial delegation.
 IF org THEN
  IF p.deadline IS DISTINCT FROM m.deadline OR project_provider_mode(p.id)
   OR (a.developer_authority#>>'{limits,durationSeconds}')::int NOT BETWEEN 1800 AND 86400
   OR p.deadline>=clock_timestamp()+make_interval(secs=>(a.developer_authority#>>'{limits,durationSeconds}')::int)
  THEN RETURN NULL; END IF;
  SELECT to_jsonb(w) INTO prior_window FROM project_execution_windows w
   JOIN project_organization_decisions d0 ON d0.id=w.decision_id AND d0.project_id=p.id
   WHERE w.project_id=p.id AND w.owner_id=a.owner_id AND w.cutoff=p.deadline
   ORDER BY w.authorized_at DESC LIMIT 1;
  SELECT to_jsonb(f) INTO financial FROM project_organization_authority f WHERE f.project_id=p.id;
  SELECT to_jsonb(e) INTO financial_event FROM project_events e WHERE e.project_id=p.id
   AND e.event='organization_financial_authority' AND e.created_at=(financial->>'created_at')::timestamptz;
  SELECT to_jsonb(w) INTO package FROM project_work_packages w
   JOIN project_work_package_attempts pa ON pa.package_id=w.id AND pa.mission_id=m.id
   WHERE w.project_id=p.id AND w.scope_hash=p.approved_hash AND w.deadline=p.deadline
    AND w.status IN ('running','review') AND w.evidence IS NULL AND w.findings IS NULL;
  SELECT jsonb_agg(to_jsonb(n) ORDER BY n.id) INTO nodes FROM project_organization_nodes n WHERE n.project_id=p.id;
  SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) INTO contracts FROM project_worker_contracts x
   WHERE x.package_id::text=package->>'id' AND x.project_id=p.id;
  SELECT jsonb_agg(to_jsonb(x) ORDER BY x.attempt) INTO attempts FROM project_work_package_attempts x
   WHERE x.package_id::text=package->>'id';
  IF NOT coalesce(prior_window IS NOT NULL AND financial->>'owner_id'=a.owner_id::text
   AND financial->>'autonomous_execution'='true'
   AND financial_event->'data'->>'owner'=a.owner_id::text
   AND financial_event#>>'{data,objectiveHash}'=financial->>'objective_hash'
   AND financial_event#>>'{data,ceilingMicrousd}'=financial->>'ceiling_microusd'
   AND financial_event#>>'{data,perCallMicrousd}'=financial->>'per_call_microusd'
   AND financial_event#>>'{data,terms,deadline}'=to_jsonb(p.deadline)#>>'{}'
   AND financial_event#>'{data,terms,limits}'=jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance)
   AND package IS NOT NULL AND jsonb_array_length(attempts)>0 AND jsonb_array_length(contracts)=3
   AND NOT EXISTS(SELECT 1 FROM project_work_packages w WHERE w.project_id=p.id AND w.id::text<>package->>'id' AND w.status<>'accepted')
   AND NOT EXISTS(SELECT 1 FROM project_work_package_attempts x WHERE x.package_id::text=package->>'id'
      AND x.attempt>(SELECT y.attempt FROM project_work_package_attempts y WHERE y.package_id=x.package_id AND y.mission_id=m.id))
   AND EXISTS(SELECT 1 FROM project_worker_admissions z JOIN project_worker_contracts x ON x.id=z.contract_id
      WHERE z.assignment_id=t.id AND x.package_id::text=package->>'id' AND x.role='development')
   AND jsonb_array_length(nodes)>0
   AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(nodes) n WHERE n->>'status' NOT IN ('active','accepted')
      OR (n->>'deadline')::timestamptz IS DISTINCT FROM p.deadline)
   AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(contracts) x WHERE (x->>'deadline')::timestamptz IS DISTINCT FROM p.deadline
      OR x->>'scope_hash' IS DISTINCT FROM p.approved_hash)
  ,false) THEN RETURN NULL; END IF;
  organization_window:=jsonb_build_object('priorWindowId',prior_window->>'id','priorDecisionId',prior_window->>'decision_id',
    'priorReleaseSha',prior_window->>'release_sha','priorCutoff',p.deadline,'packageId',package->>'id',
    'financialEventId',financial_event->>'id','stateHash',encode(sha256(convert_to(project_canonical(
      jsonb_build_object('window',prior_window,'financial',financial,'financialEvent',financial_event,
       'package',package,'nodes',nodes,'contracts',contracts,'attempts',attempts)),'UTF8')),'hex'));
 END IF;
 RETURN jsonb_build_object('kind','expired-unused-ordinary-v1','approvalId',a.id,'sourceApprovalId',src.id,
  'sourceGrantId',g.id,'checkpointSha',c->>'checkpointSha','cutoffMs',floor(extract(epoch from cutoff)*1000)::bigint)
  ||CASE WHEN organization_window IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('projectWindow',organization_window) END;
END $f$;
REVOKE ALL ON FUNCTION public.developer_expired_unused_renewal(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Extend the exact locked snapshot and decision, preserving all prior clauses,
-- privileges, Task4A guards and later installed wrappers.
DO $patch$
DECLARE body text; anchor text; replacement text;
BEGIN
 body:=pg_get_functiondef('public.developer_lifecycle_snapshot(uuid)'::regprocedure);
 anchor:=$a$'grantRenewable',g.id is not null,'model',a.model$a$;
 IF length(body)-length(replace(body,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'Unexpected ordinary snapshot anchor'; END IF;
 EXECUTE replace(body,anchor,$b$'grantRenewable',g.id is not null,'expiredUnusedRenewal',public.developer_expired_unused_renewal(p_task),'model',a.model$b$);

 body:=pg_get_functiondef('public.developer_lifecycle_decide(uuid,uuid,text,text,text)'::regprocedure);
 anchor:=$a$fresh benchmark_native_spending_approvals;n jsonb;limits jsonb;deadline timestamptz;k text;task agent_tasks;mission uuid;$a$;
 IF length(body)-length(replace(body,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'Unexpected decision declaration'; END IF;
 body:=replace(body,anchor,anchor||' unused jsonb; window_proof jsonb; window_stamp timestamptz; financial_data jsonb;');

 anchor:=$a$ s:=developer_lifecycle_snapshot(p_task);$a$;
 IF length(body)-length(replace(body,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'Unexpected lifecycle snapshot read'; END IF;
 body:=replace(body,anchor,$b$ PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.claim',0));
 IF EXISTS(SELECT 1 FROM work_projects x WHERE x.id=o.project_id AND to_jsonb(x)->>'organization_version'='1') THEN
  PERFORM 1 FROM project_organization_authority WHERE project_id=o.project_id FOR UPDATE;
  PERFORM 1 FROM project_organization_nodes WHERE project_id=o.project_id ORDER BY id FOR UPDATE;
  PERFORM 1 FROM project_work_packages WHERE project_id=o.project_id ORDER BY id FOR UPDATE;
  PERFORM 1 FROM project_worker_contracts WHERE project_id=o.project_id ORDER BY id FOR UPDATE;
 END IF;
 s:=developer_lifecycle_snapshot(p_task);$b$);
 anchor:=$a$ if task.status<>'blocked' or task.external->'receipt'->>'outcome' is distinct from 'BLOCKED'$a$;
 IF length(body)-length(replace(body,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'Unexpected decision task guard'; END IF;
 body:=replace(body,anchor,$b$ unused:=s->'expiredUnusedRenewal';
 if unused='null'::jsonb then unused:=null; end if;
 if (unused is null and o.proposal ? 'renewal')
  or (unused is not null and (o.proposal->'renewal' is distinct from unused
     or o.checkpoint is distinct from a.developer_authority->'checkpoint')) then
  raise exception 'Exact expired unused owner renewal required';
 end if;
 if (unused is null and task.status<>'blocked') or task.external->'receipt'->>'outcome' is distinct from 'BLOCKED'$b$);
 anchor:=$a$or o.checkpoint->>'approvalId' is distinct from a.id::text$a$;
 IF length(body)-length(replace(body,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'Unexpected checkpoint authority guard'; END IF;
 body:=replace(body,anchor,$b$or o.checkpoint->>'approvalId' is distinct from (case when unused is null then a.id::text else unused->>'sourceApprovalId' end)$b$);
 anchor:=$a$or not exists(select 1 from benchmark_execution_grants where developer_approval_id=a.id)$a$;
 IF length(body)-length(replace(body,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'Unexpected prior grant guard'; END IF;
 body:=replace(body,anchor,$b$or (unused is null and not exists(select 1 from benchmark_execution_grants where developer_approval_id=a.id))$b$);
 anchor:=$a$  if n->>k is null or (n->>k)::numeric<(s->'position'->>k)::numeric then raise exception 'Ordinary proposal reduces protected authority';end if;$a$;
 IF length(body)-length(replace(body,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'Unexpected limit guard'; END IF;
 body:=replace(body,anchor,anchor||$b$
  if unused is not null and n->>k is distinct from a.developer_authority->'limits'->>k then
   raise exception 'Expired unused renewal cannot change resource ceilings';end if;$b$);
 anchor:=$a$ if deadline<=clock_timestamp() or deadline<a.deadline then raise exception 'Invalid ordinary continuation window';end if;$a$;
 IF length(body)-length(replace(body,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'Unexpected deadline guard'; END IF;
 body:=replace(body,anchor,$b$ if unused is not null then
  window_proof:=unused->'projectWindow';
  if n->>'windowStartsAt' is distinct from 'authenticated_commit'
   or n->'expiresAt' is distinct from (case when window_proof is null then unused->'cutoffMs' else 'null'::jsonb end)
   or n->'durationSeconds' is distinct from a.developer_authority->'limits'->'durationSeconds'
   then raise exception 'Renewal must keep the existing native window and exact project terms';end if;
  if window_proof is null then
   deadline:=least(deadline,to_timestamp((unused->>'cutoffMs')::numeric/1000));
  elsif deadline<=(window_proof->>'priorCutoff')::timestamptz then
   raise exception 'Consolidated owner window must extend the retained project cutoff';
  end if;
 end if;
$b$||anchor);

 anchor:=$a$ update benchmark_execution_grants set stopped_at=coalesce(stopped_at,clock_timestamp()) where account_id=a.account_id and stopped_at is null;$a$;
 IF length(body)-length(replace(body,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'Unexpected grant retirement guard';END IF;
 body:=replace(body,anchor,$b$ IF window_proof IS NOT NULL THEN
  -- One authenticated lifecycle decision is also the existing owner-window
  -- receipt. All original contract documents, limits and attempt rows remain.
  window_stamp:=clock_timestamp();
  INSERT INTO project_execution_windows(id,project_id,owner_id,release_sha,decision_id,prior_cutoff,cutoff,prior_release_sha,authorized_at)
   VALUES(fresh.id,a.project_id,p_owner,p_release,(window_proof->>'priorDecisionId')::uuid,
    (window_proof->>'priorCutoff')::timestamptz,deadline,window_proof->>'priorReleaseSha',window_stamp);
  INSERT INTO project_organization_contract_changes(project_id,node_id,window_id,prior_deadline,deadline,prior_tools,tools,prior_submission,transaction_id)
   SELECT project_id,id,fresh.id,project_organization_nodes.deadline,developer_lifecycle_decide.deadline,tools,tools,completion_submission,txid_current()
   FROM project_organization_nodes WHERE project_id=a.project_id;
  UPDATE project_organization_nodes SET deadline=developer_lifecycle_decide.deadline WHERE project_id=a.project_id;
  UPDATE project_worker_contracts SET deadline=developer_lifecycle_decide.deadline
   WHERE package_id=(window_proof->>'packageId')::uuid AND project_id=a.project_id;
  UPDATE project_work_packages SET deadline=developer_lifecycle_decide.deadline,status='running'
   WHERE id=(window_proof->>'packageId')::uuid AND project_id=a.project_id;
  UPDATE agent_missions SET deadline=developer_lifecycle_decide.deadline WHERE id=mission AND project_id=a.project_id;
  SELECT e.data INTO financial_data FROM project_events e WHERE e.id=(window_proof->>'financialEventId')::uuid AND e.project_id=a.project_id;
  IF financial_data IS NULL THEN RAISE EXCEPTION 'Original financial authority receipt unavailable'; END IF;
  UPDATE project_organization_authority SET created_at=window_stamp WHERE project_id=a.project_id;
  INSERT INTO project_events(project_id,event,created_at,data) VALUES(a.project_id,'organization_financial_authority',window_stamp,
   jsonb_set(financial_data,'{terms,deadline}',to_jsonb(deadline)));
 END IF;
 $b$||anchor);
 anchor:=$a$  detail='Owner amendment committed; original Developer task awaiting verified continuation.',updated_at=now() where id=a.project_id;$a$;
 IF length(body)-length(replace(body,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'Unexpected project continuation update'; END IF;
 body:=replace(body,anchor,$b$  progress_since=case when unused is not null then clock_timestamp() else progress_since end,
  detail='Owner amendment committed; original Developer task awaiting verified continuation.',updated_at=now() where id=a.project_id;$b$);
 anchor:=$a
COMMIT;
previousApprovalId',a.id,'limits',limits));$a$;
 IF length(body)-length(replace(body,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'Unexpected lifecycle receipt'; END IF;
 body:=replace(body,anchor,$b
COMMIT;
previousApprovalId',a.id,'limits',limits)||CASE WHEN window_proof IS NULL THEN '{}'::jsonb ELSE
  jsonb_build_object('windowId',fresh.id,'renewal',unused,'priorProject',s->'snapshot'->'project','projectDeadline',deadline) END);$b$);
 EXECUTE body;
END $patch$;
COMMIT;
