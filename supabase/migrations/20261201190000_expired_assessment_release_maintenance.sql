-- A settled, expired project must not deadlock application maintenance.
-- Change only the existing privileged release predicate. No execution authority,
-- deadline, receipt, budget, provider predicate or release-setter ACL is changed.
BEGIN;
DO $patch$
DECLARE d text; anchor text;
BEGIN
 d:=pg_get_functiondef('public.project_org_package_corrective_gate_allowed(uuid,text,text,text,bigint)'::regprocedure);
 anchor:=' old_release text; old_deployment text; old_generation bigint;';
 IF (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected corrective release declarations'; END IF;
 d:=replace(d,anchor,anchor||$declarations$
 c project_package_checkpoint_continuations; p work_projects; w project_work_packages;
 r project_package_execution_receipts; a project_provider_execution;
 e jsonb; consumed jsonb; completed jsonb; requests jsonb;
$declarations$);
 anchor:=' if project_org_package_nonbillable_gate_allowed(p_project,p_action,p_release,p_deployment,p_generation) then return true;end if;';
 IF (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected corrective release predecessor'; END IF;
 d:=replace(d,anchor,anchor||$maintenance$
 -- Expiry never authorizes another inference. This branch permits only the
 -- existing compare-and-swap release transition on a fully drained checkpoint.
 select * into p from work_projects where id=p_project;
 if p.status='failed' and p.phase='assessment' and p.deadline<=clock_timestamp()
  and p.active_mission_id is null and p.lease is null and p.lease_until is null then
  select * into c from project_package_checkpoint_continuations where project_id=p_project;
  if c.project_id is not null then
   e:=project_development_review_settlement(c.assignment_id);
   select * into w from project_work_packages where id=c.package_id and project_id=p_project;
   select * into r from project_package_execution_receipts where project_id=p_project;
   select * into a from project_provider_execution where project_id=p_project;
   select * into last_receipt from project_package_corrective_receipts where receipt_id=(e->>'receiptId')::uuid;
   select * into g from project_retest_production_release_gate where project_id=p_project;
   select data into consumed from project_events where project_id=p_project
    and event='development_review_settlement_consumed' and data->>'receiptId'=e->>'receiptId';
   select data into completed from project_events where project_id=p_project
    and event='single_package_development_completed' and data->>'receiptId'=e->>'receiptId';
   select coalesce(jsonb_agg(to_jsonb(q) order by q.started_at,q.id),'[]'::jsonb) into requests
    from project_provider_requests q where q.project_id=p_project and q.started_at>=c.authorized_at;
   if coalesce((
    e->>'projectId'=p_project::text and e->>'authorizationId'=c.authorization_id::text
    and c.cutoff=p.deadline and c.cutoff>c.authorized_at
    and c.terms=project_org_package_checkpoint_terms()
    and c.terms->>'stopAt'='verified-protected-preview' and c.terms->>'additionalPaidRetries'='0'
    and c.owner_id=r.owner_id and r.package_id=c.package_id
    and a.owner_id=c.owner_id and a.window_id=c.authorization_id
    and a.deadline=c.cutoff and w.deadline=c.cutoff
    and p.approved_hash=r.scope_hash and p.approval_hash=r.scope_hash
    and w.scope_hash=r.scope_hash and a.approved_scope=r.scope_hash
    and p.max_missions=(c.terms->>'maxMissions')::int
    and p.max_cycles=(c.terms->>'developmentAttempts')::int and p.cycles=4
    and p.token_allowance=(c.terms->>'tokenAllowance')::int
    and project_org_package_execution_fingerprint(w.id)=c.renewed_fingerprint
    and project_provider_continued(p_project)
    and exists(select 1 from project_execution_windows x where x.id=c.authorization_id
      and x.project_id=p_project and x.owner_id=c.owner_id and x.cutoff=c.cutoff)
    and p.milestone_index=1 and p.verified_sha=e->>'candidateSha' and w.status='accepted'
    and p.spec->'finalContract'=e->'binding'->'contract'
    and exists(select 1 from agent_missions m where m.id=c.mission_id and m.project_id=p_project
      and m.status='completed' and m.result=completed->>'summary')
    and exists(select 1 from mission_assignments j where j.id=c.assignment_id and j.mission_id=c.mission_id
      and j.status='completed' and j.result->'verification'=consumed->'verification'
      and w.evidence=jsonb_build_object('source','consumed-independent-native-review-and-deployed-browser',
       'head',e->>'candidateSha','assignmentId',c.assignment_id,'result',j.result,
       'receiptId',e->>'receiptId','authorizationId',c.authorization_id))
    and completed->>'authorizationId'=c.authorization_id::text and completed->>'packageId'=w.id::text
    and completed->>'missionId'=c.mission_id::text and completed->>'assignmentId'=c.assignment_id::text
    and completed->>'head'=e->>'candidateSha' and completed->>'additionalPaidInference'='0'
    and completed->>'source'='consumed-independent-native-review-and-deployed-browser'
    and consumed->>'assignmentId'=c.assignment_id::text and consumed->>'authorizationId'=c.authorization_id::text
    and consumed->'result'->>'consumed'='true' and consumed->'result'->>'additionalPaidInference'='0'
    and consumed->'verification'->>'observedHeadSha'=e->>'candidateSha'
    and requests=last_receipt.checkpoint->'providerRequests'
    and not exists(select 1 from project_provider_requests q where q.project_id=p_project
      and (q.resolved_at is null or q.provider_receipt is null))
    and not exists(select 1 from agent_missions m where m.project_id=p_project
      and (m.status in('draft','running','awaiting_approval') or m.project_kind='assessment'))
    and not exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id
      where m.project_id=p_project and (j.lease is not null or j.lease_until is not null or j.status in('running','waiting_external')))
    and not exists(select 1 from agent_tasks t join mission_assignments j on j.id=t.id
      join agent_missions m on m.id=j.mission_id where m.project_id=p_project and t.status in('dispatching','submitted'))
    and g.alias_name='katie-mu.vercel.app' and g.generation=p_generation
    and ((p_action='closed' and g.state='active' and p_release=g.release_sha and p_deployment=g.deployment_id)
      or (p_action='active' and g.state='closed' and p_release<>g.release_sha and p_deployment<>g.deployment_id))
   ),false) then return true; end if;
  end if;
 end if;
$maintenance$);
 EXECUTE d;
END $patch$;
COMMIT;
