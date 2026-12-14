BEGIN;
-- A successful checkpoint can still be unusable. In run 49347552887
-- intervening director decisions exhausted the shared parent allocation.
-- The old generic proposal replaces a grant but restores no parent capacity.
-- Use the same owner, proposal, approval chain, task, WIP and budget ledger.
-- No data or entitlements change by running this migration.
CREATE OR REPLACE FUNCTION public.developer_parent_capacity_evidence(s jsonb, cp jsonb, proposal jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $proof$
DECLARE
 a benchmark_native_spending_approvals; p work_projects; f jsonb; handback jsonb;
 root project_organization_nodes; worker project_organization_nodes;
 prior jsonb; receipt project_events; win jsonb; management jsonb; extra bigint;
 resources jsonb; terms jsonb; pos jsonb:=s->'position';
BEGIN
 IF encode(sha256(convert_to(project_canonical(cp),'UTF8')),'hex') IS DISTINCT FROM
  '56643bdc7cae962efbd7f6aee95493e8bd73319fadb28edf0391f9881d4abf77'
  OR cp->>'approvalId' IS DISTINCT FROM s->>'approvalId'
  OR cp->>'taskId' IS DISTINCT FROM s#>>'{binding,taskId}'
  OR cp->>'projectId' IS DISTINCT FROM s#>>'{binding,projectId}'
  OR cp->>'checkpointSha' IS DISTINCT FROM proposal->>'checkpointSha'
  OR proposal->'current' IS DISTINCT FROM pos OR proposal->'binding' IS DISTINCT FROM s->'binding'
  OR proposal->>'snapshotHash' IS DISTINCT FROM s->>'snapshotHash'
  OR proposal ? 'renewal' OR proposal->'additions' IS DISTINCT FROM '{"tokens":0,"nativeCalls":0,"assessmentCalls":0,"completionCalls":0,"assessmentTokens":0,"developmentTokens":0}'::jsonb
 THEN RAISE EXCEPTION 'Original authenticated native preflight checkpoint required'; END IF;
 SELECT * INTO STRICT a FROM benchmark_native_spending_approvals WHERE id=(s->>'approvalId')::uuid;
 SELECT * INTO STRICT p FROM work_projects WHERE id=a.project_id;
 terms:=((a.developer_authority->'limits')-'perCallMicrousd')||jsonb_build_object(
   'windowStartsAt','unchanged','expiresAt',pos->'expiresAt','durationSeconds',NULL);
 -- Both the signed checkpoint and the previous exact decision must still
 -- exist. No extra development, completion, assessment, time or money.
 IF proposal->'proposed' IS DISTINCT FROM terms OR a.max_tokens<>(pos->>'cumulativeTokens')::bigint
  OR s->>'exposureMicrousd' IS DISTINCT FROM '348371' OR pos->>'outstandingMicrousd' IS DISTINCT FROM '0'
  OR pos->>'developmentConsumedCalls' IS DISTINCT FROM '12'
  OR p.active_mission_id::text IS DISTINCT FROM s->>'missionId'
  OR p.status<>'blocked' OR p.lease IS NOT NULL OR p.phase<>'development'
  OR s#>>'{snapshot,mission,status}' IS DISTINCT FROM 'blocked'
  OR s#>>'{snapshot,assignment,status}' IS DISTINCT FROM 'failed'
  OR s#>>'{snapshot,task,status}' IS DISTINCT FROM 'blocked'
  OR s#>>'{snapshot,task,external,receipt,outcome}' IS DISTINCT FROM 'BLOCKED'
  OR s#>>'{snapshot,task,external,receipt,run_id}' IS DISTINCT FROM cp->>'runId'
  OR s#>>'{snapshot,task,external,developerApprovalId}' IS DISTINCT FROM a.id::text
  OR s#>>'{snapshot,task,external,developerReleaseSha}' IS DISTINCT FROM cp->>'releaseSha'
  OR s#>>'{snapshot,task,external,pregrantTransportRun}' IS DISTINCT FROM '49313328182'
  OR EXISTS(SELECT FROM project_provider_requests WHERE project_id=p.id AND resolved_at IS NULL)
  OR EXISTS(SELECT FROM benchmark_budget_calls WHERE account_id=a.account_id AND state<>'settled')
  OR NOT EXISTS(SELECT FROM benchmark_execution_grants g
   JOIN benchmark_lifecycle_decisions d ON d.developer_approval_id=a.id AND d.proposal_id=a.developer_proposal_id
   WHERE d.owner_id=a.owner_id AND d.decision='approved' AND g.id::text=cp->>'grantId'
    AND g.developer_approval_id=a.id AND g.execution_epoch=5 AND g.account_id=a.account_id
    AND g.revoked_at IS NULL AND g.stopped_at IS NULL)
 THEN RAISE EXCEPTION 'Parent restoration cannot change approved native limits or history'; END IF;
 SELECT * INTO STRICT receipt FROM project_events WHERE project_id=p.id AND event='native_capacity_review_hold'
  AND data->>'approvalId'=a.id::text AND data->>'taskId'=a.task_id::text
  AND data->>'failedRunId'=cp->>'runId' AND data->>'failedJobId'='151859495740'
  AND data->>'reason'='NATIVE_OWNER_APPROVAL_REQUIRED' AND data->>'required'='275574' AND data->>'available'='153688';
 SELECT data->'parentAmendment' INTO STRICT prior FROM project_events WHERE project_id=p.id
  AND event='worker_resource_amended' AND data->>'approvalId'=a.id::text AND data->>'proposalId'=a.developer_proposal_id
  AND data->>'kind'='authenticated-retained-wip-capacity-v1' AND data->>'newOwnerConsent'='true';
 SELECT * INTO STRICT root FROM project_organization_nodes WHERE project_id=p.id AND id::text=prior#>>'{root,id}'
  AND token_limit=(prior#>>'{root,proposed}')::bigint AND token_limit=p.token_allowance AND parent_id IS NULL;
 SELECT * INTO STRICT worker FROM project_organization_nodes WHERE project_id=p.id AND id::text=prior#>>'{worker,id}'
  AND token_limit=(prior#>>'{worker,proposed}')::bigint AND parent_id=root.id;
 f:=developer_package_forecast_snapshot(a.task_id)->'delegatedForecast';
 IF f IS DISTINCT FROM '{"taskId":"1801a8de-17d4-4707-a0d8-de22cc98cd0c","version":"ordinary-delegated-forecast-v1","packageId":"a5a5b658-8170-4a20-a56e-92f8c37c6b9e","smartLimit":512211,"packageLimit":572211,"projectLimit":1950309,"smartRemaining":318937,"nativeRemaining":153688,"parentRemaining":193909,"smartEncumbered":193274,"workerRemaining":261576,"packageRemaining":318937,"projectRemaining":153688,"packageEncumbered":193274,"projectEncumbered":1676621,"otherWorkerCommitments":52333,"packageMoneyRemainingMicrousd":"6294164"}'::jsonb
 THEN RAISE EXCEPTION 'Previously measured package, reserves or parent accounting changed'; END IF;
 win:=project_retained_wip_window_proof(jsonb_build_object('projectId',p.id,'approvalId',a.id,'taskId',a.task_id,
  'ownerId',a.owner_id,'sourceMissionId',p.active_mission_id,'packageId',f->>'packageId'));
 IF p.deadline<=clock_timestamp()+make_interval(secs=>(win->>'minimumSeconds')::integer)
 THEN RAISE EXCEPTION 'Original execution window no longer covers the authorized work'; END IF;
 handback:=project_retained_wip_owner_exception_handoff(p.id,root.id);
 SELECT jsonb_agg(jsonb_build_object('assignmentId',j.id,'calls',u.n,'actualTokens',u.actual,
   'encumberedTokens',u.held) ORDER BY j.id),sum(u.held)
 INTO management,extra FROM mission_assignments j
 JOIN agent_missions m ON m.id=j.mission_id AND m.project_id=p.id AND m.project_kind='management'
 JOIN LATERAL (SELECT count(*) n,sum(c.actual_tokens) actual,sum(greatest(c.reserved_tokens,c.actual_tokens)) held
   FROM mission_calls c WHERE c.job_id=j.id AND c.created_at>a.created_at AND c.created_at<receipt.created_at
   HAVING count(*)=3 AND bool_and(c.status='completed' AND c.actual_tokens IS NOT NULL)) u ON true
 WHERE j.id::text IN (SELECT h#>>'{escalation,assignmentId}' FROM jsonb_array_elements(handback) h);
 IF jsonb_array_length(handback) IS DISTINCT FROM 4 OR jsonb_array_length(management) IS DISTINCT FROM 4
  OR extra IS DISTINCT FROM 165249 OR extra+(f->>'nativeRemaining')::bigint<>(f->>'smartRemaining')::bigint
 THEN RAISE EXCEPTION 'Exact intervening management encumbrances required'; END IF;
 resources:=jsonb_build_object('developmentTokens',f->'smartLimit','packageTokens',f->'packageLimit');
 RETURN jsonb_build_object('kind','native-parent-capacity-v1','packageId',f->'packageId',
  'holdId',receipt.id,'windowProof',win,'ownerExceptionHandoff',handback,'management',management,
  'nativePreflight','{"status":"blocked","method":"measured_peak_request_times_bounded_remaining_stage_calls","planned":[{"stage":"implementation","calls":5},{"stage":"initial_review","calls":3},{"stage":"repair","calls":2},{"stage":"final_review","calls":3}],"peakRequestTokens":21198,"requiredCalls":13,"requiredTokens":275574,"requiredMoneyMicrousd":3858036,"remainingCalls":16,"remainingTokens":153688,"remainingMoneyMicrousd":6294164,"contingencyTokens":0,"flexibleCalls":3,"shortages":["nativeTokens"],"guaranteed":false}'::jsonb,
  'delegatedForecast',f,'restoredNativeRemaining',extra+(f->>'nativeRemaining')::bigint,
  'currentDelegated',resources,'resources',resources,'parentAmendment',jsonb_build_object(
   'projectTokens',jsonb_build_object('current',p.token_allowance,'proposed',p.token_allowance+extra),
   'root',jsonb_build_object('id',root.id,'current',root.token_limit,'proposed',root.token_limit+extra),
   'worker',jsonb_build_object('id',worker.id,'current',worker.token_limit,'proposed',worker.token_limit)));
END $proof$;
REVOKE ALL ON FUNCTION public.developer_parent_capacity_evidence(jsonb,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Apply only inside the ordinary decision transaction. Preserve each prior
-- row and return unresolved exceptions to their existing director as OPEN.
CREATE OR REPLACE FUNCTION public.developer_apply_parent_capacity(
 fresh public.benchmark_native_spending_approvals, proof jsonb)
RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $apply$
DECLARE
 change jsonb:=proof->'parentAmendment'; entry jsonb; financial jsonb; stamp timestamptz;
 root project_organization_nodes; updated project_organization_nodes; capacity jsonb;
BEGIN
 SELECT * INTO STRICT root FROM project_organization_nodes WHERE project_id=fresh.project_id
  AND id::text=change#>>'{root,id}' AND parent_id IS NULL AND token_limit=(change#>>'{root,current}')::bigint;
 updated:=root;
 updated.token_limit:=(change#>>'{root,proposed}')::bigint;
 SELECT e.data INTO STRICT financial FROM project_events e JOIN project_organization_authority org
  ON org.project_id=e.project_id AND org.created_at=e.created_at AND org.owner_id=fresh.owner_id
  WHERE e.project_id=fresh.project_id AND e.id::text=proof#>>'{windowProof,financialEventId}'
   AND e.event='organization_financial_authority' AND e.data#>'{terms,limits,modelTokens}'=change#>'{projectTokens,current}';
 INSERT INTO project_events(project_id,event,data) VALUES(fresh.project_id,'worker_resource_amended',jsonb_build_object(
  'kind','native-parent-capacity-v1','transactionId',txid_current()::text,'newOwnerConsent',true,
  'ownerId',fresh.owner_id,'approvalId',fresh.id,'proposalId',fresh.developer_proposal_id,
  'assignmentId',fresh.task_id,'previousApprovalId',fresh.previous_developer_approval_id,'parentAmendment',change,
  'nodeChanges',jsonb_build_array(jsonb_build_object('prior',to_jsonb(root),'next',to_jsonb(updated))),
  'ownerExceptionHandoff',proof->'ownerExceptionHandoff','holdId',proof->'holdId'));
 FOR entry IN SELECT value FROM jsonb_array_elements(proof->'ownerExceptionHandoff') LOOP
  UPDATE project_organization_exceptions x SET status='open' WHERE x.project_id=fresh.project_id
   AND x.id::text=entry#>>'{exception,id}' AND x.owner_id=root.id AND x.status='owner_required'
   AND to_jsonb(x)=entry->'exception';
  IF NOT FOUND THEN RAISE EXCEPTION 'Owner escalation changed during parent amendment'; END IF;
 END LOOP;
 UPDATE project_organization_nodes SET token_limit=updated.token_limit WHERE id=root.id
  AND token_limit=root.token_limit;
 IF NOT FOUND THEN RAISE EXCEPTION 'Director allocation changed'; END IF;
 UPDATE work_projects SET token_allowance=updated.token_limit,progress_since=clock_timestamp()
  WHERE id=fresh.project_id AND token_allowance=root.token_limit AND deadline=fresh.deadline;
 IF NOT FOUND THEN RAISE EXCEPTION 'Parent allocation changed'; END IF;
 stamp:=clock_timestamp();
 UPDATE project_organization_authority SET created_at=stamp WHERE project_id=fresh.project_id;
 INSERT INTO project_events(project_id,event,created_at,data) VALUES(fresh.project_id,'organization_financial_authority',
  stamp,jsonb_set(financial,'{terms,limits,modelTokens}',change#>'{projectTokens,proposed}'));
 UPDATE agent_tasks SET external=external-'pregrantTransportRun'
  WHERE id=fresh.task_id AND external->>'developerApprovalId'=fresh.id::text AND external->>'pregrantTransportRun'='49313328182';
 IF NOT FOUND THEN RAISE EXCEPTION 'Original transport receipt changed'; END IF;
 capacity:=developer_package_forecast_snapshot(fresh.task_id)->'delegatedForecast';
 IF capacity->>'nativeRemaining' IS DISTINCT FROM '318937' OR capacity->>'projectEncumbered' IS DISTINCT FROM '1676621'
  OR capacity->>'packageMoneyRemainingMicrousd' IS DISTINCT FROM '6294164'
 THEN RAISE EXCEPTION 'Protected native capacity was not restored'; END IF;
END $apply$;
REVOKE ALL ON FUNCTION public.developer_apply_parent_capacity(public.benchmark_native_spending_approvals,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;

-- Extend the deployed definitions only at the narrow existing hooks. Abort
-- on drift. Retain all other authorization, rejection and idempotency checks.
DO $migration$
DECLARE src text; anchor text; patch text;
BEGIN
 src:=pg_get_functiondef('public.benchmark_lifecycle_offer(uuid,jsonb,jsonb)'::regprocedure);
 anchor:=$old$ v_fingerprint:=encode(sha256$old$;
 IF strpos(src,anchor)=0 THEN RAISE EXCEPTION 'Lifecycle offer hook changed'; END IF;
 patch:=$new$ IF p_checkpoint->>'runId'='49347552887' THEN
  p_proposal:=p_proposal||jsonb_build_object(
    'shortages',jsonb_build_array('executionAuthority','projectTokens','directorTokens'),
    'conservativeIncrementalMicrousd',((s#>>'{position,ceilingMicrousd}')::bigint-(s->>'exposureMicrousd')::bigint)::text,
    'evidence',jsonb_build_array(public.developer_parent_capacity_evidence(s,p_checkpoint,p_proposal))
       ||coalesce(p_proposal->'evidence','[]'::jsonb));
 END IF;
$new$;
 EXECUTE replace(src,anchor,patch||anchor);

 src:=pg_get_functiondef('public.project_org_identity_guard()'::regprocedure);
 anchor:=$old$AND e.data->>'kind'='authenticated-retained-wip-capacity-v1' AND e.data->>'newOwnerConsent'='true'
   AND e.data->>'transactionId'=txid_current()::text
   AND o.checkpoint#>>'{latestFailure,kind}'='authenticated-rejected-checkpoint'$old$;
 IF strpos(src,anchor)=0 THEN RAISE EXCEPTION 'Director authorization guard changed'; END IF;
 patch:=$new$AND e.data->>'newOwnerConsent'='true' AND e.data->>'transactionId'=txid_current()::text
   AND ((e.data->>'kind'='authenticated-retained-wip-capacity-v1'
         AND o.checkpoint#>>'{latestFailure,kind}'='authenticated-rejected-checkpoint')
     OR (e.data->>'kind'='native-parent-capacity-v1' AND old.parent_id IS NULL AND old.kind='project_director'
         AND old.token_limit=1950309 AND new.token_limit=2115558
         AND o.checkpoint->>'runId'='49347552887' AND o.checkpoint=a.developer_authority->'checkpoint'
         AND o.checkpoint->>'approvalId'=a.previous_developer_approval_id::text AND a.developer_proposal_id=o.id
         AND o.proposal#>>'{evidence,0,kind}'='native-parent-capacity-v1'
         AND o.proposal#>>'{evidence,0,holdId}'=e.data->>'holdId'
         AND o.proposal#>'{evidence,0,ownerExceptionHandoff}'=e.data->'ownerExceptionHandoff'
         AND a.developer_authority->>'parentCapacityProposal'=o.id))$new$;
 EXECUTE replace(src,anchor,patch);

 src:=pg_get_functiondef('public.developer_lifecycle_decide(uuid,uuid,text,text,text)'::regprocedure);
 anchor:=' financial_data jsonb;';
 IF strpos(src,anchor)=0 THEN RAISE EXCEPTION 'Ordinary decision locals changed'; END IF;
 src:=replace(src,anchor,anchor||' parent_proof jsonb;');
 anchor:=$old$ insert into benchmark_native_spending_approvals(owner_id,$old$;
 IF strpos(src,anchor)=0 THEN RAISE EXCEPTION 'Ordinary successor hook changed'; END IF;
 patch:=$new$ IF o.checkpoint->>'runId'='49347552887' THEN
  PERFORM 1 FROM project_organization_exceptions WHERE project_id=a.project_id AND status='owner_required' ORDER BY id FOR UPDATE;
  parent_proof:=public.developer_parent_capacity_evidence(s,o.checkpoint,o.proposal);
  IF parent_proof IS DISTINCT FROM o.proposal#>'{evidence,0}'
   OR o.proposal->'shortages' IS DISTINCT FROM '["executionAuthority","projectTokens","directorTokens"]'::jsonb
   OR o.proposal->>'conservativeIncrementalMicrousd' IS DISTINCT FROM '8502583'
   OR limits IS DISTINCT FROM a.developer_authority->'limits' OR deadline IS DISTINCT FROM a.deadline
  THEN RAISE EXCEPTION 'Fresh owner review of the exact parent amendment required'; END IF;
 END IF;
$new$;
 src:=replace(src,anchor,patch||anchor);
 anchor:=$old$a.developer_authority||jsonb_build_object('limits',limits,'checkpoint',o.checkpoint$old$;
 IF strpos(src,anchor)=0 THEN RAISE EXCEPTION 'Ordinary checkpoint binding changed'; END IF;
 patch:=$new$(CASE WHEN parent_proof IS NOT NULL THEN
   (a.developer_authority-'retainedCapacityAmendment'-'retainedCapacityEvidence')||jsonb_build_object('parentCapacityProposal',o.id)
   ELSE a.developer_authority-'parentCapacityProposal' END)||jsonb_build_object('limits',limits,'checkpoint',o.checkpoint$new$;
 src:=replace(src,anchor,patch);
 anchor:=$old$ return jsonb_build_object('state','approved','proposalId',o.id,'approvalId',fresh.id,$old$;
 IF strpos(src,anchor)=0 THEN RAISE EXCEPTION 'Ordinary decision return changed'; END IF;
 EXECUTE replace(src,anchor,$new$ IF parent_proof IS NOT NULL THEN
  PERFORM public.developer_apply_parent_capacity(fresh,parent_proof);
 END IF;
$new$||anchor);
END $migration$;
COMMIT;
