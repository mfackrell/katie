BEGIN;
-- Price the complete retained game, independently of the one-round admission
-- floor. This calculator runs on offer and again inside the existing locked
-- owner transaction. It issues no decision, dispatch, payment or new job.
CREATE OR REPLACE FUNCTION public.developer_delivery_terms(s jsonb,cp jsonb,offer jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $fn$
DECLARE
 base jsonb; proof jsonb; pos jsonb:=s->'position'; task uuid:=(s#>>'{binding,taskId}')::uuid;
 p work_projects; w project_work_packages; a project_organization_authority;
 writer project_worker_contracts; reviewer project_worker_contracts; original project_worker_contracts;
 plan jsonb; levels jsonb; pre jsonb; extras jsonb; available bigint; remaining integer;
 unit_price numeric; director_price numeric; prior_cost numeric; current_cost numeric; package_cost numeric;
 maximum numeric; package_max numeric; director_max numeric; live_at timestamptz;
 missions integer; unresolved integer; cases text; schedule integer; allowance bigint;
 source_calls constant integer:=5+2*11; visual_calls constant integer:=2*6;
 native_calls constant integer:=source_calls+visual_calls;
 native_tokens constant bigint:=source_calls*28000+visual_calls*47000;
 -- One composition, independent check, revision and independent recheck
 -- in EACH of development closure and final outcome assessment.
 stage_tokens constant bigint:=4*30000; extra_native bigint; extra_dev bigint; extra_account bigint;
 director_tokens bigint; extra_project bigint; extra_worker bigint; extra_calls integer;
BEGIN
 base:=public.developer_review_terms(s,cp,offer);
 IF cp->>'runId' IS DISTINCT FROM '49810453834' THEN RETURN base; END IF;
 proof:=base#>'{evidence,0}'; pre:=proof->'nativePreflight';
 IF proof->>'kind' IS DISTINCT FROM 'delegated-review-capacity-v1'
    OR s->>'authorityKind' IS DISTINCT FROM 'ordinary-developer'
    OR cp->>'completedCheckpointSha' IS DISTINCT FROM proof->>'candidate'
    OR s->>'model' IS DISTINCT FROM 'gpt-5.3-codex'
    OR (pre->>'peakRequestTokens')::bigint>28000
    OR (s#>>'{snapshot,approval,developer_authority,limits,perCallMicrousd}')::numeric<1680000
    OR (s#>>'{snapshot,approval,consumed_at}') IS NULL
    OR (pos->>'completionCalls')::int<>4 OR (pos->>'assessmentCalls')::int<>4
    OR (pos->>'assessmentConsumedCalls')::int<>0
    OR (pos->>'developmentConsumedCalls')::int<>23
    OR (pos->>'completionTokens')::bigint<>60000 OR (pos->>'assessmentTokens')::bigint<>60000
    OR (s->>'revoked')::boolean IS DISTINCT FROM false OR (s->>'frozen')::boolean IS DISTINCT FROM false
 THEN RAISE EXCEPTION 'Complete retained game history required'; END IF;
 SELECT * INTO STRICT p FROM work_projects WHERE id=(s#>>'{binding,projectId}')::uuid AND organization_version=1
  AND phase='development' AND status IN ('blocked','running') AND active_mission_id=(s->>'missionId')::uuid
  AND approved_hash=approval_hash AND approved_hash=s#>>'{binding,scopeHash}' AND profile='game';
 SELECT * INTO STRICT a FROM project_organization_authority WHERE project_id=p.id AND owner_id=(s->>'ownerId')::uuid AND autonomous_execution;
 SELECT * INTO STRICT w FROM project_work_packages WHERE project_id=p.id AND id=(proof->>'packageId')::uuid
   AND status='running' AND worker_id=writer_id AND reviewer_id<>writer_id AND deadline=p.deadline
   AND (contract->>'ceilingMicrousd')::numeric=ceiling_microusd;
 SELECT * INTO STRICT original FROM project_worker_contracts WHERE id=(proof->>'contractId')::uuid AND package_id=w.id AND role='development';
 SELECT * INTO STRICT writer FROM project_worker_contracts WHERE package_id=w.id AND role='compose' AND worker_id=w.writer_id;
 SELECT * INTO STRICT reviewer FROM project_worker_contracts WHERE package_id=w.id AND role='review' AND worker_id=w.reviewer_id;
 SELECT count(*) INTO missions FROM agent_missions WHERE project_id=p.id;
 SELECT count(*),encode(sha256(convert_to(coalesce(string_agg(project_canonical(to_jsonb(e)),'' ORDER BY e.id),''),'UTF8')),'hex')
 INTO unresolved,cases FROM project_organization_exceptions e WHERE project_id=p.id AND status<>'resolved';
 -- Real director turns: separate exception batches, evaluation, one combined
 -- development revision authorization, three assessment stages, two rechecks.
 schedule:=(unresolved+15)/16+1+1+3+2;
 IF unresolved<>26 OR p.max_missions-missions<schedule+1 OR p.cycles>=p.max_cycles
  OR EXISTS(SELECT FROM project_organization_exceptions WHERE project_id=p.id AND status<>'resolved'
      AND (status<>'open' OR owner_id IS DISTINCT FROM w.manager_id))
  OR (SELECT count(*) FROM project_worker_contracts WHERE package_id=w.id)<>3
  OR (SELECT count(*) FROM project_worker_contracts c
    JOIN mission_assignments j ON j.mission_id=p.active_mission_id AND j.role=c.role
    JOIN project_organization_nodes n ON n.id=c.worker_id AND n.parent_id=w.manager_id AND n.agent_id=j.agent_id
    JOIN managed_agents agent ON agent.id=n.agent_id AND agent.version=c.agent_version
    WHERE c.package_id=w.id AND c.id IN(writer.id,reviewer.id) AND j.status='queued'
      AND j.attempts=0 AND j.instruction=c.contract->>'instruction' AND n.status='active'
      AND c.max_assignments=1 AND c.token_limit BETWEEN 1 AND 30000 AND c.token_limit=(c.contract->>'tokens')::bigint
      AND c.deadline=p.deadline AND n.deadline=p.deadline
      AND NOT EXISTS(SELECT FROM project_worker_admissions WHERE assignment_id=j.id OR contract_id=c.id))<>2
 THEN RAISE EXCEPTION 'Original director, queued workers, exceptions or remaining mission slots changed'; END IF;
 live_at:=clock_timestamp();
 -- Two hours for the native build, the unchanged six-hour SMART admission
 -- floor, and one hour of dispatch margin. Also require seven hours of live pricing.
 unit_price:=greatest((s#>>'{pricing,inputUsdPerMillion}')::numeric,(s#>>'{pricing,outputUsdPerMillion}')::numeric);
 SELECT max(greatest(pricing_input_per_1m,pricing_output_per_1m)) INTO director_price FROM model_registry
 WHERE provider_name IN ('openai','anthropic') AND reasoning_tier='high' AND capability_status='verified'
  AND is_active AND routing_eligibility='verified' AND pricing_status='verified'
  AND least(pricing_verified_at,capability_verified_at)>=live_at-interval '17 hours'
  AND pricing_verified_at<=live_at AND capability_verified_at<=live_at
  AND pricing_input_per_1m IS NOT NULL AND pricing_output_per_1m IS NOT NULL;
 IF p.deadline<live_at+interval '9 hours' OR (pos->>'expiresAt')::bigint<extract(epoch FROM live_at+interval '9 hours')*1000
  OR (s#>>'{pricing,verifiedAt}')::bigint<extract(epoch FROM live_at-interval '17 hours')*1000
  OR (original.contract#>>'{estimate,seconds}')::int IS DISTINCT FROM 21600
  OR unit_price IS DISTINCT FROM 14 OR director_price IS NULL OR director_price<=0
  OR a.per_call_microusd<greatest(director_price*60000,unit_price*120000)
 THEN RAISE EXCEPTION 'Fresh pricing and sufficient execution window required for delivery'; END IF;
 available:=(pre->>'remainingTokens')::bigint; remaining:=(pre->>'remainingCalls')::int;
 extra_native:=native_tokens-available; extra_calls:=native_calls-remaining;
 extra_dev:=extra_native+stage_tokens-(pos->>'completionTokens')::bigint;
 extra_account:=extra_dev+stage_tokens-(pos->>'assessmentTokens')::bigint;
 director_tokens:=schedule*60000;
 extra_project:=extra_account+director_tokens;
 -- Preserve outstanding commitments. The additional 60k on the coder covers
 -- larger synthesis, optional revision, and assessment commissioning.
 extra_worker:=extra_native+60000;
 allowance:=p.token_allowance+extra_project;
 IF extra_native NOT BETWEEN 0 AND 1200000 OR extra_calls NOT BETWEEN 0 AND 39
   OR allowance>10000000 OR p.token_allowance<>(proof#>>'{parentAmendment,root,current}')::bigint
   OR w.token_limit<>original.token_limit+60000 OR w.token_limit<> (pos->>'developmentTokens')::bigint
   OR (pos->>'cumulativeTokens')::bigint<>w.token_limit+60000
   OR (SELECT n.token_limit+CASE WHEN n.id=w.worker_id THEN extra_worker ELSE 0 END
        -coalesce((SELECT sum(c.token_limit) FROM project_worker_contracts c WHERE c.worker_id=n.id),0)
        FROM project_organization_nodes n WHERE n.id=w.worker_id)<extra_native+(30000-writer.token_limit)+100000
   OR (SELECT n.token_limit-coalesce((SELECT sum(c.token_limit) FROM project_worker_contracts c WHERE c.worker_id=n.id),0)
        FROM project_organization_nodes n WHERE n.id=w.reviewer_id)<(30000-reviewer.token_limit)+100000
 THEN RAISE EXCEPTION 'Insufficient delegated headroom for rework and assessment'; END IF;
 prior_cost:=(s->>'exposureMicrousd')::numeric;
 package_cost:=(project_package_usage(w.id)->>'cost')::numeric;
 SELECT coalesce(sum(c.organization_exposure_microusd),0) INTO current_cost FROM mission_calls c
  JOIN mission_assignments j ON c.job_id=j.id JOIN agent_missions m ON j.mission_id=m.id WHERE m.project_id=p.id;
 current_cost:=current_cost+(SELECT coalesce(sum(e.exposure_microusd),0) FROM benchmark_dollar_exposures e
  JOIN benchmark_budget_calls c ON c.id=e.call_id JOIN benchmark_budget_accounts b ON b.id=c.account_id
  WHERE b.developer_project_id=p.id AND c.legacy_mission_call_id IS NULL);
 maximum:=ceil((native_tokens+stage_tokens*2)*unit_price);
 package_max:=ceil(package_cost+(native_tokens+stage_tokens)*unit_price);
 director_max:=ceil(director_tokens*director_price);
 IF prior_cost IS NULL OR package_cost IS NULL OR package_max<w.ceiling_microusd
  OR current_cost+maximum+director_max>a.ceiling_microusd OR prior_cost+maximum<(pos->>'ceilingMicrousd')::numeric
  OR EXISTS(SELECT FROM mission_calls c JOIN mission_assignments j ON j.id=c.job_id JOIN agent_missions m ON m.id=j.mission_id
   WHERE m.project_id=p.id AND (c.organization_exposure_microusd IS NULL OR c.status<>'completed'))
 THEN RAISE EXCEPTION 'Settled history and full organization coverage required'; END IF;
 levels:=jsonb_build_object('cumulativeTokens',(pos->>'cumulativeTokens')::bigint+extra_account,
    'developmentTokens',w.token_limit+extra_dev,'developmentCalls',(pos->>'developmentCalls')::int+extra_calls+4,
    'completionCalls',8,'assessmentCalls',8,'completionTokens',stage_tokens,'assessmentTokens',stage_tokens,
    'ceilingMicrousd',(prior_cost+maximum)::text,'expiresAt',pos->'expiresAt','windowStartsAt','unchanged','durationSeconds',NULL);
 extras:=jsonb_build_object('tokens',extra_account,'nativeCalls',extra_calls,'developmentTokens',extra_dev,
    'completionTokens',stage_tokens-(pos->>'completionTokens')::bigint,'assessmentTokens',stage_tokens-(pos->>'assessmentTokens')::bigint,
    'completionCalls',4,'assessmentCalls',4);
 plan:=jsonb_build_object('version','delivery-capacity-v2',
    'initialReviewCalls',5,'repairRounds',2,'repairCallsPerRound',11,'visualCallsPerRound',6,
    'sourceReservation',28000,'visualReservation',47000,'visualProfiles',6,'nativeCalls',native_calls,'nativeTokens',native_tokens,
    'maximumNativeMicrousd',ceil(native_tokens*unit_price)::text,'packageCurrentMicrousd',w.ceiling_microusd::text,
    'packageProposedMicrousd',package_max::text,'packageHeldMicrousd',package_cost::text,
    'composer',jsonb_build_object('id',writer.id,'current',writer.token_limit,'proposed',30000),
    'reviewer',jsonb_build_object('id',reviewer.id,'current',reviewer.token_limit,'proposed',30000),
    'assessmentPlanning','nonbillable','assignmentTokens',30000,'callsPerAssignment',2,
    'directorTurns',schedule,'directorTokens',director_tokens,'openExceptions',unresolved,'resolutionBatches',(unresolved+15)/16,
    'missionSlots',p.max_missions-missions,'slotsRequired',schedule+1,'organizationCeilingMicrousd',a.ceiling_microusd::text,
    'organizationHeldMicrousd',current_cost::text,'directorPricingHigh',director_price::text,'directorExposureAtCurrentRates',director_max::text,
    'minimumWindowSeconds',32400,'minimumPriceValiditySeconds',25200,
    'steps',jsonb_build_array('saved_review','repair_and_verify_twice_if_needed','independent_visual_review',
      'development_composition_and_review','revision_and_recheck_if_needed','evidence_based_exception_resolution',
      'package_evaluation','independent_outcome_assessment','assessment_revision_and_recheck_if_needed',
      'exact_draft_preview_and_browser_acceptance','release_checks','production_promotion','live_game_verification'),
    'deliveryBoundary','The existing project finishes on a verified preview. Publish only after independent acceptance and release checks.',
    'financialBinding',encode(sha256(convert_to(project_canonical(jsonb_build_array(to_jsonb(a),cases,
      to_jsonb(writer),to_jsonb(reviewer),p.max_missions,missions,p.max_cycles,p.cycles,unit_price)),'UTF8')),'hex'));
 proof:=proof||jsonb_build_object('plan',plan,'restoredNativeRemaining',native_tokens,
  'nativePreflight',pre||jsonb_build_object('requiredCalls',native_calls,'requiredTokens',native_tokens),
  'resources',jsonb_build_object('developmentTokens',original.token_limit+extra_native,'packageTokens',w.token_limit+extra_dev),
  'parentAmendment',jsonb_build_object(
    'projectTokens',jsonb_build_object('current',p.token_allowance,'proposed',allowance),
    'root',(proof#>'{parentAmendment,root}')||jsonb_build_object('proposed',allowance),
    'worker',(proof#>'{parentAmendment,worker}')||jsonb_build_object('proposed',(proof#>>'{parentAmendment,worker,current}')::bigint+extra_worker)));
 RETURN jsonb_set(base,'{evidence,0}',proof)||jsonb_build_object('proposed',levels,'additions',extras,
   'shortages','["executionAuthority","nativeCalls","nativeTokens","completion","assessment","directorTokens","packageMoney","accountMoney"]'::jsonb,
   'conservativeIncrementalMicrousd',maximum::text,'estimatedIncrementalMicrousd',NULL);
END $fn$;
REVOKE ALL ON FUNCTION public.developer_delivery_terms(jsonb,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- No standalone mutation entry point. Keep the locked receipt check, previous
-- grant lineage, one dispatch and stale snapshot rejection in the original RPC.
DO $install$
DECLARE src text; anchor text; operation regprocedure;
BEGIN
 FOREACH operation IN ARRAY ARRAY['public.benchmark_lifecycle_offer(uuid,jsonb,jsonb)'::regprocedure,
    'public.developer_lifecycle_decide(uuid,uuid,text,text,text)'::regprocedure]
 LOOP
  src:=pg_get_functiondef(operation);
  anchor:='public.developer_review_terms(s,';
  IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Review changed lifecycle contract %',operation; END IF;
  EXECUTE replace(src,anchor,'public.developer_delivery_terms(s,');
 END LOOP;
 -- Compare each node to its own authenticated delta. Only the director has
 -- additional director funds. No other branch or ownership check changes.
 src:=pg_get_functiondef('public.project_org_identity_guard()'::regprocedure);
 anchor:=$old$AND new.token_limit-old.token_limit=(o.proposal#>>'{additions,tokens}')::bigint$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Review changed identity guard'; END IF;
 EXECUTE replace(src,anchor,$new$AND new.token_limit-old.token_limit=(o.proposal#>>'{additions,tokens}')::bigint+
   CASE WHEN o.proposal#>>'{evidence,0,plan,version}'='delivery-capacity-v2'
         AND o.checkpoint->>'runId'='49810453834' AND e.data->'plan'=o.proposal#>'{evidence,0,plan}'
    THEN CASE WHEN old.parent_id IS NULL THEN (o.proposal#>>'{evidence,0,plan,directorTokens}')::bigint
              ELSE -(o.proposal#>>'{additions,assessmentTokens}')::bigint END
    ELSE 0 END$new$);
END $install$;
CREATE OR REPLACE FUNCTION public.developer_apply_review_terms(fresh benchmark_native_spending_approvals, proof jsonb)
RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $fn$
DECLARE
 change jsonb:=proof->'parentAmendment'; r project_organization_nodes; n project_organization_nodes;
 w project_work_packages; c project_worker_contracts; nc jsonb; nw jsonb;
 stamp timestamptz; prior jsonb; observed jsonb; plan jsonb:=proof->'plan';
 delivery boolean:=coalesce(proof#>>'{plan,version}'='delivery-capacity-v2',false); previous_workers jsonb; touched integer;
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
 IF delivery THEN
  IF NOT EXISTS(SELECT 1 FROM benchmark_lifecycle_proposals o JOIN benchmark_lifecycle_decisions d ON d.proposal_id=o.id
    WHERE o.id=fresh.developer_proposal_id AND d.decision='approved' AND d.developer_approval_id=fresh.id
      AND o.owner_id=fresh.owner_id AND o.task_id=fresh.task_id AND o.project_id=fresh.project_id
      AND o.proposal#>'{evidence,0}'=proof AND o.checkpoint->>'runId'='49810453834')
    OR w.ceiling_microusd IS DISTINCT FROM (plan->>'packageCurrentMicrousd')::numeric
  THEN RAISE EXCEPTION 'Exact delivery decision required'; END IF;
  nw:=jsonb_set(nw,'{ceilingMicrousd}',to_jsonb((plan->>'packageProposedMicrousd')::bigint));
  SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) INTO previous_workers FROM project_worker_contracts t
   WHERE t.package_id=w.id AND t.role IN ('compose','review');
  UPDATE project_worker_contracts t SET token_limit=30000,contract=jsonb_set(t.contract,'{tokens}','30000'::jsonb)
   WHERE t.package_id=w.id AND t.project_id=fresh.project_id
    AND ((t.role='compose' AND t.id=(plan#>>'{composer,id}')::uuid AND t.token_limit=(plan#>>'{composer,current}')::bigint)
     OR (t.role='review' AND t.id=(plan#>>'{reviewer,id}')::uuid AND t.token_limit=(plan#>>'{reviewer,current}')::bigint))
    AND NOT EXISTS(SELECT 1 FROM project_worker_admissions x WHERE x.contract_id=t.id);
  GET DIAGNOSTICS touched=ROW_COUNT;
  IF touched<>2 THEN RAISE EXCEPTION 'Queued development contracts changed'; END IF;
  -- The existing decision has already increased this by the ACCOUNT delta.
  UPDATE work_projects SET token_allowance=token_allowance+(plan->>'directorTokens')::integer
    WHERE id=fresh.project_id AND token_allowance+(plan->>'directorTokens')::integer=(change#>>'{projectTokens,proposed}')::bigint;
  IF NOT FOUND THEN RAISE EXCEPTION 'Director allocation no longer reconciles'; END IF;
 END IF;
 INSERT INTO project_events(project_id,event,data) VALUES(fresh.project_id,'worker_resource_amended',jsonb_build_object(
  'kind','delegated-review-capacity-v1','plan',plan,'priorCompletionContracts',previous_workers,'transactionId',txid_current()::text,'newOwnerConsent',true,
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
   ceiling_microusd=CASE WHEN delivery THEN (plan->>'packageProposedMicrousd')::numeric ELSE ceiling_microusd END,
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
   AND observed->'projectLimit'=change#>'{projectTokens,proposed}'
   AND (NOT delivery OR (observed->>'packageMoneyRemainingMicrousd')::numeric>=((plan->>'nativeTokens')::bigint+120000)*14)),false)
 THEN RAISE EXCEPTION 'Delegated review allocation did not reconcile'; END IF;
END $fn$;
REVOKE ALL ON FUNCTION public.developer_apply_review_terms(benchmark_native_spending_approvals,jsonb) FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
