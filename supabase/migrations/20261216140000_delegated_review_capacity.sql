BEGIN;
-- One decision covers the same failed, committed candidate and every layer
-- of its allocation. No replay, extra grant, reserve transfer or pricing change.
-- Mirror boundedRetainedNativePlan for a failed first verification. Recompute
-- from settled reservations, not the lower actual usage in the account view.
CREATE OR REPLACE FUNCTION public.developer_review_terms(s jsonb, cp jsonb, proposed_offer jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $fn$
DECLARE
 task uuid:=(s#>>'{binding,taskId}')::uuid;
 pos jsonb:=s->'position'; snap jsonb; f jsonb; price jsonb; proof jsonb;
 root project_organization_nodes; worker project_organization_nodes;
 w project_work_packages; c project_worker_contracts; financial uuid;
 peak bigint; rate numeric; remaining bigint; available integer; delta bigint; extra integer;
 calls integer:=3+2+3; -- initial review, one repair, final review
 target bigint; money numeric; clock_ms bigint; source jsonb; changed jsonb;
BEGIN
 IF s->>'authorityKind' IS DISTINCT FROM 'ordinary-developer'
    OR cp->>'kind' IS DISTINCT FROM 'native-unverified-wip'
    OR cp#>>'{lastCompleted,adaptiveRepair,nextAction}' IS DISTINCT FROM 'review'
    OR cp#>>'{lastCompleted,verification,passed}' IS DISTINCT FROM 'false'
    OR cp#>>'{lastCompleted,verification,pending}'='true'
    OR s->'expiredUnusedRenewal' IS NOT NULL AND s->'expiredUnusedRenewal'<>'null'::jsonb
    OR NOT EXISTS(SELECT 1 FROM work_projects WHERE id=(s#>>'{binding,projectId}')::uuid AND organization_version=1)
 THEN RETURN proposed_offer; END IF;
 snap:=public.developer_package_forecast_snapshot(task);
 f:=snap->'delegatedForecast'; price:=snap->'pricing';
 clock_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF NOT coalesce((snap->>'snapshotHash'=s->>'snapshotHash' AND snap->'position'=pos
    AND cp->>'approvalId'=s->>'approvalId' AND cp->>'taskId'=task::text
    AND cp->>'projectId'=s#>>'{binding,projectId}' AND cp->>'scopeHash'=s#>>'{binding,scopeHash}'
    AND cp#>>'{approvedScope,contractHash}'=s#>>'{binding,contractHash}'
    AND cp->>'phase'='review' AND cp->>'completedCheckpointSha'=cp#>>'{lastCompleted,verification,head}'
    AND cp->>'completedCheckpointSha'=cp#>>'{lastCompleted,adaptiveRepair,candidateHead}'
    AND cp->>'completedCheckpointSha'~'^[0-9a-f]{40}$'
    AND proposed_offer->>'currentPhase'='initial_review' AND proposed_offer->'completed'='["implementation"]'::jsonb
    AND f->>'version'='ordinary-delegated-forecast-v1'
    AND price->>'status'='verified' AND price->>'serviceTier'='default'
    AND clock_ms-(price->>'verifiedAt')::bigint BETWEEN 0 AND 86400000
    AND (pos->>'expiresAt')::bigint>clock_ms
    AND (pos->>'outstandingMicrousd')::numeric=0
    AND EXISTS(SELECT FROM benchmark_execution_grants g WHERE g.id::text=cp->>'grantId'
      AND g.mission_assignment_id=task AND g.developer_approval_id::text=cp->>'approvalId'
      AND g.revoked_at IS NULL)
    AND EXISTS(SELECT FROM agent_tasks t WHERE id=task AND status='blocked' AND t.external#>>'{receipt,outcome}'='BLOCKED'
      AND t.external#>>'{receipt,run_id}'=cp->>'runId' AND t.external->>'developerReleaseSha'=cp->>'releaseSha')
 ),false) THEN RAISE EXCEPTION 'Current authenticated delegated review evidence required'; END IF;
 SELECT max((b->>'reserved_tokens')::bigint) INTO peak FROM jsonb_array_elements(snap#>'{snapshot,calls}') b
 HAVING bool_and(b->>'state' IS NOT DISTINCT FROM 'settled' AND coalesce((b->>'reserved_tokens')::bigint,0)>0)
 AND count(*)=(pos->>'developmentConsumedCalls')::integer;
 rate:=greatest((price->>'inputUsdPerMillion')::numeric,(price->>'outputUsdPerMillion')::numeric);
 money:=least((f->>'packageMoneyRemainingMicrousd')::numeric,(pos->>'ceilingMicrousd')::numeric-(s->>'exposureMicrousd')::numeric);
 IF peak IS NULL OR peak>120000 OR rate IS NULL OR rate<=0 OR money IS NULL OR money<ceil(peak*calls*rate)
 THEN RAISE EXCEPTION 'Review cannot fit verified prices and existing monetary limits'; END IF;
 -- Preserve two peak reservations for inspection and regression testing when
 -- affordable. Two additional small calls may share those tokens. The hard
 -- meter enforces every call, every reservation and both monetary limits.
 target:=peak*least(calls+2,floor(money/(peak*rate))::integer);
 remaining:=least((f->>'nativeRemaining')::bigint,
   (pos->>'developmentTokens')::bigint-(pos->>'developmentEncumberedTokens')::bigint-(pos->>'completionTokens')::bigint,
   (pos->>'cumulativeTokens')::bigint-(pos->>'accountEncumberedTokens')::bigint-(pos->>'assessmentTokens')::bigint-(pos->>'completionTokens')::bigint);
 available:=(pos->>'developmentCalls')::integer-(pos->>'developmentConsumedCalls')::integer-(pos->>'completionCalls')::integer;
 IF remaining>=peak*calls AND available>=calls THEN RETURN proposed_offer; END IF;
 delta:=greatest(0,target-remaining);
 extra:=greatest(0,calls+4-available);
 SELECT * INTO STRICT w FROM project_work_packages WHERE id=(f->>'packageId')::uuid AND project_id=(cp->>'projectId')::uuid;
 SELECT * INTO STRICT c FROM project_worker_contracts WHERE package_id=w.id AND role='development'
   AND id=(SELECT contract_id FROM project_worker_admissions WHERE assignment_id=task);
 SELECT * INTO STRICT root FROM project_organization_nodes WHERE id=w.manager_id AND project_id=w.project_id AND parent_id IS NULL AND kind='project_director';
 SELECT * INTO STRICT worker FROM project_organization_nodes WHERE id=w.worker_id AND parent_id=root.id AND project_id=w.project_id AND kind='worker';
 SELECT e.id INTO STRICT financial FROM project_events e JOIN project_organization_authority a
   ON a.project_id=e.project_id AND a.created_at=e.created_at AND a.owner_id=(s->>'ownerId')::uuid
   WHERE e.project_id=w.project_id AND e.event='organization_financial_authority'
    AND (e.data#>>'{terms,limits,modelTokens}')::bigint=root.token_limit;
 IF root.token_limit IS DISTINCT FROM (f->>'projectLimit')::bigint OR c.token_limit IS DISTINCT FROM (f->>'smartLimit')::bigint
   OR w.token_limit IS DISTINCT FROM (pos->>'developmentTokens')::bigint
   OR w.token_limit-c.token_limit IS DISTINCT FROM (pos->>'completionTokens')::bigint
   OR (pos->>'cumulativeTokens')::bigint-w.token_limit IS DISTINCT FROM (pos->>'assessmentTokens')::bigint
   OR remaining<0 OR available<0 OR delta>1200000 OR extra>12
 THEN RAISE EXCEPTION 'Current linked allocations required'; END IF;
 source:=jsonb_build_object('developmentTokens',c.token_limit,'packageTokens',w.token_limit);
 changed:=jsonb_build_object('developmentTokens',c.token_limit+delta,'packageTokens',w.token_limit+delta);
 proof:=jsonb_build_object('kind','delegated-review-capacity-v1','packageId',w.id,'contractId',c.id,
   'financialEventId',financial,'candidate',cp->>'completedCheckpointSha',
   'sourceHash',encode(sha256(convert_to(project_canonical(jsonb_build_array(to_jsonb(w),to_jsonb(c),to_jsonb(root),to_jsonb(worker),f,price)),'UTF8')),'hex'),
   'nativePreflight',jsonb_build_object('requiredCalls',calls,'requiredTokens',calls*peak,'remainingTokens',remaining,
     'remainingCalls',available,'peakRequestTokens',peak,'guaranteed',false),
   'restoredNativeRemaining',remaining+delta,'currentDelegated',source,'resources',changed,
   'parentAmendment',jsonb_build_object(
    'projectTokens',jsonb_build_object('current',root.token_limit,'proposed',root.token_limit+delta),
    'root',jsonb_build_object('id',root.id,'current',root.token_limit,'proposed',root.token_limit+delta),
    'worker',jsonb_build_object('id',worker.id,'current',worker.token_limit,'proposed',worker.token_limit+delta)));
 RETURN proposed_offer||jsonb_build_object(
   'evidence',jsonb_build_array(proof)||coalesce((SELECT jsonb_agg(x ORDER BY i) FROM jsonb_array_elements(proposed_offer->'evidence') WITH ORDINALITY a(x,i)
     WHERE x->>'kind' IS DISTINCT FROM 'delegated-review-capacity-v1'),'[]'::jsonb),
   'proposed',jsonb_build_object('cumulativeTokens',(pos->>'cumulativeTokens')::bigint+delta,'developmentTokens',w.token_limit+delta,
     'developmentCalls',(pos->>'developmentCalls')::integer+extra,'completionCalls',pos->'completionCalls','completionTokens',pos->'completionTokens',
     'assessmentCalls',pos->'assessmentCalls','assessmentTokens',pos->'assessmentTokens','ceilingMicrousd',pos->'ceilingMicrousd',
     'windowStartsAt','unchanged','expiresAt',pos->'expiresAt','durationSeconds',NULL),
   'additions',jsonb_build_object('tokens',delta,'nativeCalls',extra,'developmentTokens',delta,'assessmentCalls',0,'completionCalls',0,'assessmentTokens',0),
   'shortages','["executionAuthority"]'::jsonb||CASE WHEN available<calls THEN '["nativeCalls"]'::jsonb ELSE '[]'::jsonb END
     ||CASE WHEN remaining<calls*peak THEN '["nativeTokens"]'::jsonb ELSE '[]'::jsonb END,
   'conservativeIncrementalMicrousd',money::text);
END $fn$;
REVOKE ALL ON FUNCTION public.developer_review_terms(jsonb,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;
-- Called only inside the existing decision transaction after its owner,
-- release, checkpoint and account checks and the immutable decision insert.
CREATE OR REPLACE FUNCTION public.developer_apply_review_terms(fresh benchmark_native_spending_approvals, proof jsonb)
RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $fn$
DECLARE
 change jsonb:=proof->'parentAmendment'; r project_organization_nodes; n project_organization_nodes;
 w project_work_packages; c project_worker_contracts; nc jsonb; nw jsonb;
 stamp timestamptz; prior jsonb; observed jsonb;
BEGIN
 SELECT e.data INTO STRICT prior FROM project_events e JOIN project_organization_authority a
  ON a.project_id=e.project_id AND a.created_at=e.created_at AND a.owner_id=fresh.owner_id
  WHERE e.project_id=fresh.project_id AND e.id::text=proof->>'financialEventId' AND e.event='organization_financial_authority';
 SELECT * INTO STRICT r FROM project_organization_nodes WHERE project_id=fresh.project_id AND id::text=change#>>'{root,id}';
 SELECT * INTO STRICT n FROM project_organization_nodes WHERE project_id=fresh.project_id AND id::text=change#>>'{worker,id}' AND parent_id=r.id;
 SELECT * INTO STRICT w FROM project_work_packages WHERE project_id=fresh.project_id AND id::text=proof->>'packageId' AND worker_id=n.id;
 SELECT * INTO STRICT c FROM project_worker_contracts WHERE package_id=w.id AND id::text=proof->>'contractId' AND worker_id=n.id;
 nc:=jsonb_set(c.contract,'{tokens}',proof#>'{resources,developmentTokens}');
 nw:=jsonb_set(w.contract,'{tokens}',proof#>'{resources,packageTokens}');
 INSERT INTO project_events(project_id,event,data) VALUES(fresh.project_id,'worker_resource_amended',jsonb_build_object(
  'kind','delegated-review-capacity-v1','transactionId',txid_current()::text,'newOwnerConsent',true,
  'ownerId',fresh.owner_id,'approvalId',fresh.id,'proposalId',fresh.developer_proposal_id,'assignmentId',fresh.task_id,
  'previousApprovalId',fresh.previous_developer_approval_id,'parentAmendment',change,
  'priorContract',to_jsonb(c),'contract',nc,'priorPackage',to_jsonb(w),'packageContract',nw,
  'nodeChanges',jsonb_build_array(
    jsonb_build_object('prior',to_jsonb(r),'next',jsonb_set(to_jsonb(r),'{token_limit}',change#>'{root,proposed}')),
    jsonb_build_object('prior',to_jsonb(n),'next',jsonb_set(to_jsonb(n),'{token_limit}',change#>'{worker,proposed}')))));
 UPDATE project_organization_nodes SET token_limit=(change#>>'{root,proposed}')::bigint WHERE id=r.id;
 UPDATE project_organization_nodes SET token_limit=(change#>>'{worker,proposed}')::bigint WHERE id=n.id;
 UPDATE project_worker_contracts SET token_limit=(nc->>'tokens')::bigint,contract=nc WHERE id=c.id;
 UPDATE project_work_packages SET token_limit=(nw->>'tokens')::bigint,contract=nw,
   contract_hash=encode(sha256(convert_to(project_canonical(nw),'UTF8')),'hex') WHERE id=w.id;
 -- The ordinary transaction already applied the cumulative token difference.
 -- Never add the project allocation twice.
 UPDATE work_projects SET progress_since=clock_timestamp() WHERE id=fresh.project_id
   AND token_allowance=(change#>>'{projectTokens,proposed}')::bigint AND deadline=fresh.deadline;
 IF NOT FOUND THEN RAISE EXCEPTION 'Review project limit or deadline changed'; END IF;
 stamp:=clock_timestamp();
 UPDATE project_organization_authority SET created_at=stamp WHERE project_id=fresh.project_id;
 INSERT INTO project_events(project_id,event,created_at,data) VALUES(fresh.project_id,'organization_financial_authority',stamp,
   jsonb_set(prior,'{terms,limits,modelTokens}',change#>'{projectTokens,proposed}'));
 observed:=public.developer_package_forecast_snapshot(fresh.task_id)->'delegatedForecast';
 IF NOT coalesce(((observed->>'nativeRemaining')::bigint>=(proof->>'restoredNativeRemaining')::bigint
   AND observed->'smartLimit'=nc->'tokens' AND observed->'packageLimit'=nw->'tokens'
   AND observed->'projectLimit'=change#>'{projectTokens,proposed}'),false)
 THEN RAISE EXCEPTION 'Delegated review allocation did not reconcile'; END IF;
END $fn$;
REVOKE ALL ON FUNCTION public.developer_apply_review_terms(benchmark_native_spending_approvals,jsonb) FROM PUBLIC,anon,authenticated,service_role;

DO $migration$
DECLARE src text; anchor text;
BEGIN
 src:=pg_get_functiondef('public.benchmark_lifecycle_offer(uuid,jsonb,jsonb)'::regprocedure);
 anchor:=$old$ v_fingerprint:=encode($old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Unexpected benchmark_lifecycle_offer definition'; END IF;
 EXECUTE replace(src,anchor,$new$ IF p_proposal#>>'{evidence,0,kind}'='delegated-review-capacity-v1' THEN RAISE EXCEPTION 'Server-calculated review terms required'; END IF;
 p_proposal:=public.developer_review_terms(s,p_checkpoint,p_proposal);
 v_fingerprint:=encode($new$);
 src:=pg_get_functiondef('public.benchmark_lifecycle_offer(uuid,jsonb,jsonb)'::regprocedure);
 anchor:=$old$'shortages',p_proposal->'shortages')),'UTF8'$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Unexpected benchmark_lifecycle_offer definition'; END IF;
 EXECUTE replace(src,anchor,$new$'shortages',p_proposal->'shortages')||
  CASE WHEN p_proposal#>>'{evidence,0,kind}'='delegated-review-capacity-v1'
   THEN jsonb_build_object('reviewEvidence',p_proposal#>'{evidence,0}') ELSE '{}'::jsonb END),'UTF8'$new$);
 src:=pg_get_functiondef('public.project_org_identity_guard()'::regprocedure);
 anchor:=$old$     OR (e.data->>'kind'='native-parent-capacity-v1'$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Unexpected project_org_identity_guard definition'; END IF;
 EXECUTE replace(src,anchor,$new$     OR (e.data->>'kind'='delegated-review-capacity-v1'
         AND o.proposal#>>'{evidence,0,kind}'='delegated-review-capacity-v1'
         AND o.checkpoint->>'kind'='native-unverified-wip' AND o.checkpoint=a.developer_authority->'checkpoint'
         AND o.checkpoint->>'approvalId'=a.previous_developer_approval_id::text AND a.developer_proposal_id=o.id
         AND o.checkpoint->>'completedCheckpointSha'=o.proposal#>>'{evidence,0,candidate}'
         AND e.data->>'assignmentId'=a.task_id::text AND e.data->>'ownerId'=d.owner_id::text
         AND new.token_limit-old.token_limit=(o.proposal#>>'{additions,tokens}')::bigint
         AND ((old.parent_id IS NULL AND old.kind='project_director' AND old.id::text=e.data#>>'{parentAmendment,root,id}')
           OR (old.kind='worker' AND old.parent_id::text=e.data#>>'{parentAmendment,root,id}' AND old.id::text=e.data#>>'{parentAmendment,worker,id}')))
     OR (e.data->>'kind'='native-parent-capacity-v1'$new$);
 src:=pg_get_functiondef('public.developer_lifecycle_decide(uuid,uuid,text,text,text)'::regprocedure);
 anchor:=$old$ n:=o.proposal->'proposed';$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Unexpected developer_lifecycle_decide definition'; END IF;
 EXECUTE replace(src,anchor,$new$ -- Refuse the prior minimum-only offer, or a changed ledger, even when
 -- the generic account snapshot happens to match. Never trust a client proof.
 IF public.developer_review_terms(s,o.checkpoint,
    CASE WHEN o.proposal#>>'{evidence,0,kind}'='delegated-review-capacity-v1'
     THEN o.proposal#-'{evidence,0}' ELSE o.proposal END) IS DISTINCT FROM o.proposal
 THEN RAISE EXCEPTION 'Review allocation changed, refresh before approving'; END IF;
 n:=o.proposal->'proposed';$new$);
 src:=pg_get_functiondef('public.developer_lifecycle_decide(uuid,uuid,text,text,text)'::regprocedure);
 anchor:=$old$  PERFORM public.developer_apply_parent_capacity(fresh,parent_proof);$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Unexpected developer_lifecycle_decide definition'; END IF;
 EXECUTE replace(src,anchor,$new$  PERFORM public.developer_apply_parent_capacity(fresh,parent_proof);
 ELSIF o.proposal#>>'{evidence,0,kind}'='delegated-review-capacity-v1' THEN
  PERFORM public.developer_apply_review_terms(fresh,o.proposal#>'{evidence,0}');$new$);
END $migration$;
-- A lease changes the project row covered by the approval digest even when
-- project_org_schedule can only return waiting. Use the same pending predicate
-- before claim. Leave deadline processing, dispatch and final authority checks
-- intact. The scheduler runs as service_role without EXECUTE on the private
-- predicate, so embed its reviewed SQL under invoker rights. No new privileges.
DO $park$
DECLARE src text; pending text;
 anchor text:=$old$select * into p from work_projects where status='running' and (lease_until is null or lease_until<=now()) order by updated_at limit 1 for update skip locked;$old$;
BEGIN
 SELECT prosrc INTO STRICT pending FROM pg_proc WHERE oid='public.project_org_native_owner_proposal_pending(uuid)'::regprocedure
    AND prolang=(SELECT oid FROM pg_language WHERE lanname='sql') AND provolatile='s';
 IF md5(pending)<>'0e6f852fdde705ebaf433a0edf166191' THEN RAISE EXCEPTION 'Review updated native pending predicate before changing claim'; END IF;
 -- Avoid conflict with the local project row variable p.
 pending:=replace(replace(trim(trailing ';' from btrim(pending,E' \n\t\r')),'p_project','candidate.id'),'FROM work_projects p','FROM work_projects waiting_project');
 pending:=regexp_replace(pending,'\mp\.','waiting_project.','g');
 src:=pg_get_functiondef('public.claim_work_project()'::regprocedure);
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Unexpected work claim definition'; END IF;
 EXECUTE replace(src,anchor,$before$select candidate.* into p from work_projects candidate
  where candidate.status='running' and (candidate.lease_until is null or candidate.lease_until<=now())
   and not ($before$||pending||$after$)
  order by candidate.updated_at limit 1 for update of candidate skip locked;$after$);
END $park$;
COMMIT;
