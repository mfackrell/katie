BEGIN;
-- Returning a historical owner escalation to its existing Director is not
-- resolution. Bind the exact prior escalation and row to the SAME owner
-- proposal, then require the normal evidence-bound resolve command after
-- the original work completes. No new public endpoint or authority rail.
CREATE FUNCTION public.project_retained_wip_owner_exception_handoff(p_project uuid,p_root uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $function$
DECLARE inventory jsonb; required_count bigint;
BEGIN
 SELECT count(*) INTO required_count FROM project_organization_exceptions
 WHERE project_id=p_project AND status='owner_required';
 SELECT coalesce(jsonb_agg(jsonb_build_object('exception',to_jsonb(e),'escalation',escalation.proof) ORDER BY e.id),'[]'::jsonb)
 INTO inventory
 FROM project_organization_exceptions e
 JOIN project_organization_nodes root ON root.id=p_root AND root.project_id=e.project_id
  AND root.kind='project_director' AND root.parent_id IS NULL AND root.status='active'
 JOIN LATERAL (
  SELECT jsonb_build_object('decisionId',d.id,'assignmentId',j.id,'missionId',m.id,'createdAt',d.created_at,
   'command',command.value) proof
  FROM project_organization_decisions d
  JOIN mission_assignments j ON j.id=d.assignment_id AND j.agent_id=root.agent_id AND j.status='completed'
  JOIN agent_missions m ON m.id=j.mission_id AND m.project_id=e.project_id AND m.project_kind='management' AND m.status='completed'
  CROSS JOIN LATERAL jsonb_array_elements(d.decision) command(value)
  WHERE d.project_id=e.project_id AND d.node_id=root.id AND d.created_at>=e.created_at
   AND command.value->>'action'='escalate' AND command.value->>'exceptionId'=e.id::text
  ORDER BY d.created_at DESC,d.id DESC LIMIT 1
 ) escalation ON true
 WHERE e.project_id=p_project AND e.status='owner_required'
  AND e.owner_id=root.id AND e.origin_id=root.id AND e.resolution IS NULL
  AND e.reason IN('resources','authority');
 IF jsonb_array_length(inventory)<>required_count OR required_count>100
 THEN RAISE EXCEPTION 'Historical owner escalation requires separate exact authority or evidence';END IF;
 RETURN inventory;
END $function$;
REVOKE ALL ON FUNCTION public.project_retained_wip_owner_exception_handoff(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

DO $patch$
DECLARE body text;anchor text;
BEGIN
 body:=pg_get_functiondef('public.project_retained_wip_capacity_inspect(uuid,uuid,uuid,uuid,text)'::regprocedure);
 anchor:='position:=position||jsonb_build_object(''rejectedReentry'',reentry);';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1
 THEN RAISE EXCEPTION 'Unexpected rejected retained inspection predecessor';END IF;
 EXECUTE replace(body,anchor,$new$
  reentry:=reentry||jsonb_build_object('ownerExceptionHandoff',
   project_retained_wip_owner_exception_handoff((source->>'projectId')::uuid,(source->>'principalId')::uuid));
  position:=position||jsonb_build_object('rejectedReentry',reentry);$new$);
END $patch$;
-- Existing authenticated retained owner transaction: rejected dirty checkpoint,
-- exact previous completion plan, minimum parent token adjustment and one
-- original task successor. No existing limits are changed by installation.
-- Shared, private validation for a future authenticated retained-WIP offer
-- and its owner decision. Neither this function nor its migration writes
-- authority, records a decision, changes a pointer or dispatches a worker.
-- Callers must take the canonical lock and obtain p_state from
-- project_retained_wip_capacity_inspect, never from browser input.
CREATE OR REPLACE FUNCTION public.project_retained_wip_validate_proposal(p_state jsonb,p_proposal jsonb,p_checkpoint jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $function$
DECLARE cap jsonb:=p_state->'capacity'; s jsonb:=p_state->'lifecycle'; source jsonb:=p_state->'source';
 pos jsonb:=s->'position'; proposed jsonb:=p_proposal->'proposed';
 wip jsonb:=p_checkpoint->'retainedWip'; failure jsonb:=p_checkpoint->'latestFailure'; admission jsonb:=failure->'admission';
 evidence jsonb:=p_proposal#>'{evidence,0}'; resources jsonb:=evidence->'resources'; plan jsonb:=evidence->'plan';
 history jsonb:=s#>'{snapshot,calls}'; prior_receipt jsonb:=s#>'{snapshot,task,external,receipt}';
 development bigint; package_tokens bigint; native_calls bigint; completion bigint; assessment bigint;
 completion_calls bigint; assessment_calls bigint; consumed bigint; smart bigint; actual bigint; conservative bigint;
 n_calls bigint; max_request bigint; requested bigint; planned bigint; flexible bigint; available bigint; contingency bigint;
 ceiling numeric; committed numeric; rate numeric; key text; call_count bigint; distinct_count bigint;
 window_proof jsonb:=cap->'window'; renew_window boolean:=coalesce(proposed->>'windowStartsAt'='authenticated_commit',false);
 rejected boolean:=coalesce(source->>'inspectionKind'='rejected-checkpoint-inspection',false);
 reentry jsonb:=cap->'rejectedReentry'; prior_plan jsonb:=reentry->'priorPlan'; parent_amendment jsonb;
 requests jsonb:=failure#>'{history,requests}'; project_delta bigint;worker_delta bigint;demand bigint;
 request_count bigint; matched_count bigint; request_max bigint;
BEGIN
 IF NOT coalesce((s->>'authorityKind'='ordinary-developer' AND s->>'revoked'='false' AND s->>'frozen'='false'
  AND source->>'ownerId'=s->>'ownerId' AND source->>'taskId'=s#>>'{binding,taskId}'
  AND source->>'projectId'=s#>>'{binding,projectId}' AND source->>'sourceMissionId'=s->>'missionId'
  AND source->>'approvalId'=s->>'approvalId' AND source->>'packageId'=cap->>'packageId'
  AND cap->>'approvalId'=s->>'approvalId' AND cap->>'accountId'=s->>'accountId'
  AND cap->>'taskId'=s#>>'{binding,taskId}' AND cap->>'scopeHash'=s#>>'{binding,scopeHash}'
  AND cap->>'sourceStateHash'~'^[a-f0-9]{64}$'
  AND p_proposal->>'version'='lifecycle-owner-proposal-v1' AND p_proposal->>'kind'='proposal_not_authorization'
  AND p_proposal->'guaranteedCompletion'='false'::jsonb AND p_proposal->'binding'=s->'binding'
  AND p_proposal->'current'=pos AND p_proposal->>'snapshotHash'=s->>'snapshotHash'
  AND p_proposal->'scope'=s->'scope' AND p_proposal->'acceptance'=s->'acceptance'
  AND p_proposal->'completed'='[]'::jsonb AND p_proposal->>'currentPhase'='implementation'
  AND p_proposal->'remaining'='["implementation","initial_review","repair","verification","final_review","do_completion","assessment","browser_delivery"]'::jsonb
  AND p_proposal->'shortages'=CASE WHEN renew_window THEN '["nativeTokens","executionAuthority","time"]'::jsonb ELSE '["nativeTokens","executionAuthority"]'::jsonb END
  AND jsonb_array_length(p_proposal->'evidence')=1 AND evidence->>'source'='authenticated-retained-wip-capacity'
  AND evidence->>'sourceStateHash'=cap->>'sourceStateHash' AND evidence->>'packageId'=cap->>'packageId'
  AND evidence->'checkpoint'=p_checkpoint AND evidence->'pricing'=cap->'pricing' AND evidence->'protectedReserves'=cap->'reserves'
  AND p_checkpoint->>'kind'='authenticated-retained-wip-capacity' AND p_checkpoint->>'version'='1'
  AND p_checkpoint->>'capacitySourceStateHash'=cap->>'sourceStateHash' AND p_checkpoint->>'retainedDiagnosticsDigest'~'^[a-f0-9]{64}$'
  AND wip=s#>'{snapshot,approval,developer_authority,checkpoint}' AND wip->>'kind'='native-unverified-wip'
  AND wip->>'verification'='unverified' AND wip->>'authorityKind'='ordinary-developer' AND wip->>'phase'='implementation'
  AND wip->>'taskId'=cap->>'taskId' AND wip->>'projectId'=source->>'projectId'
  AND wip->>'scopeHash'=cap->>'scopeHash' AND wip->>'approvedScopeHash'=cap->>'scopeHash'
  AND wip->>'completedCheckpointSha'=s#>>'{binding,baselineSha}'
  AND wip->>'checkpointSha'~'^[a-f0-9]{40}$' AND wip->>'checkpointSha'<>wip->>'completedCheckpointSha'
  AND wip->>'runId'<>cap->>'failedRunId' AND p_proposal->>'checkpointSha'=wip->>'checkpointSha'
  AND failure->>'kind'=CASE WHEN rejected THEN 'authenticated-rejected-checkpoint' ELSE 'authenticated-clean-baseline' END AND failure->>'taskId'=cap->>'taskId'
  AND failure->>'projectId'=source->>'projectId' AND failure->>'accountId'=cap->>'accountId'
  AND failure->>'approvalId'=cap->>'approvalId' AND failure->>'runId'=cap->>'failedRunId'
  AND failure->>'scopeHash'=cap->>'scopeHash' AND failure->>'baselineSha'=wip->>'completedCheckpointSha'
  AND failure->>'releaseSha'=s#>>'{snapshot,task,external,developerReleaseSha}'
  AND failure->>'receiptHash'=encode(sha256(convert_to(project_canonical(prior_receipt),'UTF8')),'hex')
  AND prior_receipt->>'run_id'=failure->>'runId' AND prior_receipt->>'outcome'='BLOCKED'
  AND failure->>'accountingDigest'~'^[a-f0-9]{64}$'
  AND (CASE WHEN rejected THEN failure#>>'{diagnostic,diagnosticsDigest}' ELSE failure->>'diagnosticsDigest' END)~'^[a-f0-9]{64}$'
  AND failure->>'sourceTreeSha'~'^[a-f0-9]{40}$'
  AND EXISTS(SELECT 1 FROM jsonb_array_elements(s#>'{snapshot,grants}') g
   WHERE g->>'id'=failure->>'grantId' AND g->>'developer_approval_id'=cap->>'approvalId'
    AND g->>'account_id'=cap->>'accountId' AND g->>'mission_assignment_id'=cap->>'taskId' AND g->>'revoked_at' IS NULL)
  AND (CASE WHEN rejected THEN
   renew_window AND jsonb_typeof(reentry)='object' AND jsonb_typeof(prior_plan)='object'
   AND failure->>'version'='1' AND NOT (failure ? 'admission')
   AND p_checkpoint#>>'{lineage,kind}'='consumed-retained-owner-lineage'
   AND p_checkpoint#>>'{lineage,approvalId}'=cap->>'approvalId'
   AND p_checkpoint#>>'{lineage,retainedCheckpointSha}'=wip->>'checkpointSha'
   AND p_checkpoint#>>'{lineage,lineageDigest}'~'^[a-f0-9]{64}$'
   AND failure#>>'{diagnostic,kind}'='rejected-retained-checkpoint-diagnostic'
   AND failure#>>'{diagnostic,runId}'=failure->>'runId'
   AND failure#>>'{diagnostic,releaseSha}'=failure->>'releaseSha'
   AND failure#>>'{diagnostic,baselineSha}'=failure->>'baselineSha'
   AND failure#>>'{diagnostic,retainedCheckpointSha}'=wip->>'checkpointSha'
   AND failure#>>'{diagnostic,artifactSha256}'~'^[a-f0-9]{64}$'
   AND jsonb_typeof(failure#>'{diagnostic,unauthorized}')='array'
   AND jsonb_array_length(failure#>'{diagnostic,unauthorized}') BETWEEN 1 AND 200
   AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(failure#>'{diagnostic,unauthorized}') x
    WHERE NOT coalesce(x->>'path'~'^[A-Za-z0-9_./-]+$' AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements_text(wip#>'{approvedScope,allowedPaths}') path WHERE x->>'path'=path OR right(path,1)='/' AND starts_with(x->>'path',path)),false))
   AND failure#>>'{history,code}'='NATIVE_WIP_CHECKPOINT_DENIED' AND failure#>>'{history,runId}'=failure->>'runId'
   AND failure#>>'{history,jobId}'~'^[1-9][0-9]*$' AND failure#>>'{history,logDigest}'~'^[a-f0-9]{64}$'
   AND failure#>>'{history,maxObservedReservation}'~'^[1-9][0-9]{0,5}$'
   AND jsonb_typeof(requests)='array' AND jsonb_array_length(requests) BETWEEN 1 AND 1000
   ELSE admission->>'code'='GATEWAY_ADMISSION_DENIED' AND admission->>'runId'=cap->>'failedRunId'
   AND admission->>'jobId'~'^[1-9][0-9]*$' AND admission->>'requestHash'~'^[a-f0-9]{64}$' AND admission->>'logDigest'~'^[a-f0-9]{64}$'
   AND admission->>'reservationTokens'~'^[1-9][0-9]{0,5}$' AND admission->>'inputTokens'~'^[0-9]{1,6}$'
   AND admission->>'opaqueTokens'~'^[0-9]{1,6}$' AND admission->>'outputTokens'~'^[1-9][0-9]{0,5}$' AND admission->>'protocolTokens'='1024' END)
  AND resources->>'previousContractHash'=cap->>'developmentContractHash'
  AND resources->>'previousPackageHash'=cap->>'packageContractHash'
  AND resources-'previousContractHash'-'previousPackageHash'-'developmentTokens'-'developmentCalls'-'packageTokens'-'reason'='{}'::jsonb
  AND length(trim(resources->>'reason')) BETWEEN 1 AND 2000
  AND jsonb_typeof(history)='array' AND pos->>'outstandingMicrousd'='0'),false)
 THEN RAISE EXCEPTION 'Retained proposal differs from authenticated source or immutable evidence';END IF;
 FOREACH key IN ARRAY ARRAY['developmentTokens','developmentCalls','packageTokens'] LOOP
  IF jsonb_typeof(resources->key) IS DISTINCT FROM 'number' OR coalesce(resources->>key,'')!~'^[1-9][0-9]{0,8}$'
  THEN RAISE EXCEPTION 'Exact cumulative delegated limits required';END IF;
 END LOOP;
 FOREACH key IN ARRAY ARRAY['implementation','initialReview','repair','finalReview','flexibleCalls'] LOOP
  IF jsonb_typeof(plan->key) IS DISTINCT FROM 'number' OR coalesce(plan->>key,'')!~'^[0-9]{1,5}$'
    OR (plan->>key)::bigint>10000 OR (key<>'flexibleCalls' AND (plan->>key)::bigint<1)
  THEN RAISE EXCEPTION 'Explicit bounded remaining-stage plan required';END IF;
 END LOOP;
 development:=(resources->>'developmentTokens')::bigint;package_tokens:=(resources->>'packageTokens')::bigint;
 native_calls:=(resources->>'developmentCalls')::bigint;completion:=(cap#>>'{reserves,completionTokens}')::bigint;
 assessment:=(cap#>>'{reserves,assessmentTokens}')::bigint;completion_calls:=(cap#>>'{reserves,completionCalls}')::bigint;
 assessment_calls:=(cap#>>'{reserves,assessmentCalls}')::bigint;smart:=(cap#>>'{usage,smartTokens}')::bigint;
 consumed:=(cap#>>'{usage,calls}')::bigint;requested:=CASE WHEN rejected THEN (failure#>>'{history,maxObservedReservation}')::bigint ELSE (admission->>'reservationTokens')::bigint END;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(history) h WHERE NOT coalesce((h->>'state'='settled' AND h->>'id' IS NOT NULL
  AND h->>'reserved_tokens'~'^[1-9][0-9]{0,8}$' AND h->>'actual_tokens'~'^[1-9][0-9]{0,8}$'
  AND (h->>'actual_tokens')::bigint<=(h->>'reserved_tokens')::bigint),false))
 THEN RAISE EXCEPTION 'Complete settled request inventory required';END IF;
 SELECT count(*),count(DISTINCT h->>'id'),sum((h->>'actual_tokens')::bigint),sum((h->>'reserved_tokens')::bigint),
  greatest(requested,max((h->>'reserved_tokens')::bigint))
 INTO call_count,distinct_count,actual,conservative,max_request FROM jsonb_array_elements(history) h;
 IF rejected THEN
  -- Every latest request must match a settled ledger row linked to the
  -- consumed historical grant. Older calls remain in the conservative total.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(requests) req WHERE NOT coalesce(
   req->>'callId'~'^[a-f0-9-]{36}$' AND req->>'requestHash'~'^[a-f0-9]{64}$'
   AND req->>'reservationTokens'~'^[1-9][0-9]{0,5}$' AND req->>'actualTokens'~'^[1-9][0-9]{0,5}$'
   AND req->>'inputTokens'~'^[0-9]{1,6}$' AND req->>'opaqueTokens'~'^[0-9]{1,6}$' AND req->>'outputTokens'~'^[1-9][0-9]{0,5}$'
   AND req->>'protocolTokens'='1024'
   AND (req->>'reservationTokens')::bigint=(req->>'inputTokens')::bigint+(req->>'opaqueTokens')::bigint+(req->>'outputTokens')::bigint+1024
   AND (req->>'reservationTokens')::bigint<=120000
   AND EXISTS(SELECT 1 FROM jsonb_array_elements(history) call JOIN mission_calls mc ON mc.id::text=call->>'legacy_mission_call_id'
    WHERE call->>'id'=req->>'callId' AND call->>'reserved_tokens'=req->>'reservationTokens' AND call->>'actual_tokens'=req->>'actualTokens'
    AND mc.job_id::text=cap->>'taskId' AND mc.lease::text=failure->>'grantId'),false))
  THEN RAISE EXCEPTION 'Rejected checkpoint requests differ from settled source history';END IF;
  SELECT count(*),count(DISTINCT req->>'callId'),max((req->>'reservationTokens')::bigint) INTO request_count,matched_count,request_max FROM jsonb_array_elements(requests) req;
  IF request_count<>matched_count OR request_count<>(SELECT count(DISTINCT req->>'requestHash') FROM jsonb_array_elements(requests) req)
   OR request_max<>requested OR request_count<>(SELECT count(*) FROM jsonb_array_elements(history) call JOIN mission_calls mc ON mc.id::text=call->>'legacy_mission_call_id' WHERE mc.lease::text=failure->>'grantId')
   OR (SELECT jsonb_agg(req->>'callId' ORDER BY req->>'callId') FROM jsonb_array_elements(requests) req) IS DISTINCT FROM failure->'settledCallIds'
  THEN RAISE EXCEPTION 'Complete rejected checkpoint request history required';END IF;
  -- Reconstitute the exact previously authorized remaining plan, not the
  -- previous consumed ceilings. All historic receipts remain charged.
  demand:=package_tokens+assessment-(cap#>>'{usage,smartTokens}')::bigint;
  project_delta:=greatest(0,demand-(cap#>>'{remaining,projectTokens}')::bigint);
  -- Final assessment uses separate SMART contracts after package acceptance.
  -- Preserve the shared assessment reserve in the worker's cumulative
  -- delegation as well as the existing native/project protected envelope.
  worker_delta:=greatest(0,development+(reentry->>'otherWorkerContractTokens')::bigint+assessment-(reentry->>'workerTokens')::bigint,
   development-smart+(cap#>>'{commitments,otherWorkerUnspentTokens}')::bigint+assessment-(cap#>>'{remaining,workerTokens}')::bigint);
  parent_amendment:=jsonb_build_object('projectTokens',jsonb_build_object('current',(reentry->>'projectTokens')::bigint,'proposed',(reentry->>'projectTokens')::bigint+project_delta),
   'root',jsonb_build_object('id',reentry->>'rootId','current',(reentry->>'rootTokens')::bigint,'proposed',(reentry->>'rootTokens')::bigint+project_delta),
   'worker',jsonb_build_object('id',reentry->>'workerId','current',(reentry->>'workerTokens')::bigint,'proposed',(reentry->>'workerTokens')::bigint+worker_delta));
  IF NOT coalesce((plan=prior_plan AND development-smart=(prior_plan->>'availableTokens')::bigint
   AND native_calls-consumed=(prior_plan->>'availableCalls')::bigint AND package_tokens=development+completion
   AND reentry->>'rootId'=source->>'principalId' AND reentry->>'rootId'<>reentry->>'workerId'
   AND (reentry->>'rootTokens')::bigint=(reentry->>'projectTokens')::bigint
   AND (cap#>>'{usage,packageTokens}')::bigint=smart
   AND evidence->'parentAmendment'=parent_amendment AND evidence->'currentDelegated'=cap->'current'
   AND jsonb_typeof(coalesce(reentry->'ownerExceptionHandoff','[]'::jsonb))='array'
   AND coalesce(evidence->'ownerExceptionHandoff','[]'::jsonb)=coalesce(reentry->'ownerExceptionHandoff','[]'::jsonb)
   AND package_tokens+(reentry->>'otherPackageTokens')::bigint<=(reentry->>'rootTokens')::bigint+project_delta
   AND (reentry->>'otherChildTokens')::bigint>=0
   AND (reentry->>'workerTokens')::bigint+worker_delta+(reentry->>'otherChildTokens')::bigint<=(reentry->>'rootTokens')::bigint+project_delta
   AND demand<=(cap#>>'{remaining,parentTokens}')::bigint+project_delta
   AND (prior_plan->>'contingencyTokens')::bigint>=max_request),false)
  THEN RAISE EXCEPTION 'Rejected retained completion plan or minimum parent adjustment differs';END IF;
 END IF;
 planned:=(plan->>'implementation')::bigint+(plan->>'initialReview')::bigint+(plan->>'repair')::bigint+(plan->>'finalReview')::bigint;
 flexible:=(plan->>'flexibleCalls')::bigint;n_calls:=native_calls-consumed;available:=development-smart;contingency:=available-planned*max_request;
 IF NOT coalesce((call_count>0 AND call_count=distinct_count AND call_count=consumed
  AND actual=(cap#>>'{usage,nativeTokens}')::bigint AND actual=(failure->>'settledTokens')::bigint
  AND actual=(pos->>'accountEncumberedTokens')::bigint AND consumed=(pos->>'developmentConsumedCalls')::bigint
  AND conservative<=smart AND requested<=120000
  AND (rejected OR (requested=(admission->>'inputTokens')::bigint+(admission->>'opaqueTokens')::bigint+(admission->>'outputTokens')::bigint+1024
  AND (requested+smart>(cap#>>'{current,developmentTokens}')::bigint
    OR requested+actual>(cap#>>'{limits,developmentTokens}')::bigint-(cap#>>'{limits,completionTokens}')::bigint)))
  AND development>(cap#>>'{current,developmentTokens}')::bigint AND (rejected OR development<=(cap#>>'{bounds,maxDevelopmentTokens}')::bigint)
  AND package_tokens>=(cap#>>'{current,packageTokens}')::bigint AND (rejected OR package_tokens<= (cap#>>'{bounds,maxPackageTokens}')::bigint)
  AND package_tokens>=development+completion AND requested+smart<=development AND requested+actual<=development
  AND native_calls>=(cap#>>'{current,nativeCalls}')::bigint AND native_calls<=10000-completion_calls
  AND n_calls=planned+flexible AND contingency>=0
  AND plan->'maxReservation'=to_jsonb(max_request) AND plan->'plannedCalls'=to_jsonb(planned)
  AND plan->'plannedTokens'=to_jsonb(planned*max_request) AND plan->'availableCalls'=to_jsonb(n_calls)
  AND plan->'availableTokens'=to_jsonb(available) AND plan->'contingencyTokens'=to_jsonb(contingency)
  AND completion=(pos->>'completionTokens')::bigint AND assessment=(pos->>'assessmentTokens')::bigint
  AND completion_calls=(pos->>'completionCalls')::bigint AND assessment_calls=(pos->>'assessmentCalls')::bigint),false)
 THEN RAISE EXCEPTION 'Retained proposal exceeds locked delegated capacity or protected reserves';END IF;
 rate:=(cap#>>'{pricing,rateMicrousdPerToken}')::numeric;
 ceiling:=greatest((pos->>'ceilingMicrousd')::numeric,ceil((development+completion+assessment)*rate));
 committed:=(pos->>'committedMicrousd')::numeric;
 IF NOT coalesce((rate>0 AND ceiling<=(cap#>>'{pricing,maxCeilingMicrousd}')::numeric AND committed>=0 AND committed<=ceiling
  AND proposed->'cumulativeTokens'=to_jsonb(development+completion+assessment)
  AND proposed->'developmentTokens'=to_jsonb(development+completion)
  AND proposed->'developmentCalls'=to_jsonb(native_calls+completion_calls)
  AND proposed->'completionTokens'=to_jsonb(completion) AND proposed->'assessmentTokens'=to_jsonb(assessment)
  AND proposed->'completionCalls'=to_jsonb(completion_calls) AND proposed->'assessmentCalls'=to_jsonb(assessment_calls)
  AND (proposed->>'ceilingMicrousd')::numeric=ceiling
  AND (p_proposal->>'conservativeIncrementalMicrousd')::numeric=ceiling-committed
  AND (CASE WHEN renew_window THEN
    window_proof IS NOT NULL AND evidence->'window'=window_proof
    AND window_proof->>'kind'='retained-wip-window-v1' AND window_proof->'priorCutoffMs'=pos->'expiresAt'
    AND window_proof->'durationSeconds'='86400'::jsonb AND (window_proof->>'minimumSeconds')::bigint BETWEEN 1 AND 86399
    AND (pos->>'expiresAt')::numeric-extract(epoch from clock_timestamp())*1000<(window_proof->>'minimumSeconds')::bigint*1000
    AND proposed->'durationSeconds'=window_proof->'durationSeconds' AND proposed->'expiresAt'='null'::jsonb
   ELSE proposed->>'windowStartsAt'='unchanged' AND proposed->'durationSeconds'='null'::jsonb
    AND NOT (evidence ? 'window') AND proposed->'expiresAt'=pos->'expiresAt'
    AND (pos->>'expiresAt')::numeric>extract(epoch from clock_timestamp())*1000
    AND (window_proof IS NULL OR (pos->>'expiresAt')::numeric-extract(epoch from clock_timestamp())*1000>=(window_proof->>'minimumSeconds')::bigint*1000)
    AND (p_proposal->>'expiresAt')::numeric<= (pos->>'expiresAt')::numeric END)
  AND (p_proposal->>'expiresAt')::numeric>extract(epoch from clock_timestamp())*1000
  AND (p_proposal->>'expiresAt')::numeric<=extract(epoch from clock_timestamp()+interval '1 hour')*1000
  AND p_proposal#>'{additions,tokens}'=to_jsonb(development+completion+assessment-(pos->>'cumulativeTokens')::bigint)
  AND p_proposal#>'{additions,developmentTokens}'=to_jsonb(development+completion-(pos->>'developmentTokens')::bigint)
  AND p_proposal#>'{additions,nativeCalls}'=to_jsonb(native_calls+completion_calls-(pos->>'developmentCalls')::bigint)
  AND p_proposal#>'{additions,completionCalls}'='0'::jsonb AND p_proposal#>'{additions,assessmentCalls}'='0'::jsonb
  AND p_proposal#>'{additions,assessmentTokens}'='0'::jsonb),false)
 THEN RAISE EXCEPTION 'Retained proposal changes existing window, reserves, or monetary envelope';END IF;
 RETURN jsonb_build_object('resources',resources,'plan',plan,'ceilingMicrousd',ceiling,'incrementalMicrousd',ceiling-committed)
 ||CASE WHEN renew_window THEN jsonb_build_object('window',window_proof) ELSE '{}'::jsonb END
 ||CASE WHEN rejected THEN jsonb_build_object('parentAmendment',parent_amendment,
  'ownerExceptionHandoff',coalesce(reentry->'ownerExceptionHandoff','[]'::jsonb)) ELSE '{}'::jsonb END;
END $function$;
REVOKE ALL ON FUNCTION public.project_retained_wip_validate_proposal(jsonb,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;
-- Offer creation is not authorization. Only the server's authenticated
-- retained-capacity path may supply the independently verified GitHub proof.
-- Recompute the authoritative state inside the same state/claim locks.
CREATE OR REPLACE FUNCTION public.project_retained_wip_store_offer(p_state jsonb,p_proposal jsonb,p_checkpoint jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $function$
DECLARE s jsonb:=p_state->'lifecycle'; source jsonb:=p_state->'source';
 existing benchmark_lifecycle_proposals; fingerprint_value text; proposal_hash text; expires timestamptz;
 owner_id_value uuid; task_id_value uuid; project_id_value uuid;
BEGIN
 PERFORM project_retained_wip_validate_proposal(p_state,p_proposal,p_checkpoint);
 IF p_proposal ? 'renewal' OR (p_proposal->'proposed')-'cumulativeTokens'-'developmentTokens'-'developmentCalls'
   -'completionTokens'-'completionCalls'-'assessmentTokens'-'assessmentCalls'-'ceilingMicrousd'
   -'expiresAt'-'durationSeconds'-'windowStartsAt'<>'{}'::jsonb
 THEN RAISE EXCEPTION 'Retained proposal must not add renewal or parent authority terms';END IF;
 owner_id_value:=(source->>'ownerId')::uuid;
 task_id_value:=(source->>'taskId')::uuid;
 project_id_value:=(source->>'projectId')::uuid;
 expires:=to_timestamp((p_proposal->>'expiresAt')::numeric/1000);
 proposal_hash:=encode(sha256(convert_to(project_canonical(p_proposal-'id'),'UTF8')),'hex');
 IF p_proposal ? 'id' AND p_proposal->>'id' IS DISTINCT FROM proposal_hash
 THEN RAISE EXCEPTION 'Retained proposal digest differs';END IF;
 fingerprint_value:=encode(sha256(convert_to(project_canonical(jsonb_build_object(
  'source',source,'snapshot',s->>'snapshotHash','proposal',p_proposal-'id'-'expiresAt','checkpoint',p_checkpoint)),'UTF8')),'hex');
 -- The exact same decision can never be solicited again after rejection.
 -- An unexpired identical offer is returned even if refreshed by the browser.
 SELECT o.* INTO existing FROM benchmark_lifecycle_proposals o
 WHERE o.owner_id=owner_id_value AND o.task_id=task_id_value AND o.project_id=project_id_value
 AND o.fingerprint=fingerprint_value AND (o.expires_at>clock_timestamp() OR EXISTS(
  SELECT 1 FROM benchmark_lifecycle_decisions d WHERE d.proposal_id=o.id))
 ORDER BY o.created_at DESC LIMIT 1;
 IF FOUND THEN RETURN to_jsonb(existing);END IF;
 IF EXISTS(SELECT 1 FROM benchmark_lifecycle_proposals o
  WHERE o.owner_id=owner_id_value AND o.task_id=task_id_value AND o.project_id=project_id_value
   AND o.expires_at>clock_timestamp() AND NOT EXISTS(SELECT 1 FROM benchmark_lifecycle_decisions d WHERE d.proposal_id=o.id))
 THEN RAISE EXCEPTION 'An existing undecided owner proposal must be resolved first';END IF;
 INSERT INTO benchmark_lifecycle_proposals(id,owner_id,task_id,project_id,snapshot_hash,fingerprint,proposal,checkpoint,expires_at)
 VALUES(proposal_hash,owner_id_value,task_id_value,project_id_value,s->>'snapshotHash',fingerprint_value,
   (p_proposal-'id')||jsonb_build_object('id',proposal_hash),p_checkpoint,expires)
 RETURNING * INTO existing;
 INSERT INTO project_events(project_id,event,data) VALUES(project_id_value,'lifecycle_owner_approval_requested',
   jsonb_build_object('proposalId',proposal_hash,'taskId',task_id_value,'kind','authenticated-retained-wip-capacity',
    'sourceMissionId',source->>'sourceMissionId','failedManagerAssignmentId',source->>'assignmentId',
    'packageId',source->>'packageId','previousApprovalId',source->>'approvalId'));
 RETURN to_jsonb(existing);
END $function$;
REVOKE ALL ON FUNCTION public.project_retained_wip_store_offer(jsonb,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.project_retained_wip_offer(p_owner uuid,p_task uuid,p_job uuid,p_package uuid,p_proposal jsonb,p_checkpoint jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE state jsonb;project uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.claim',0));
 state:=CASE WHEN p_checkpoint#>>'{latestFailure,kind}'='authenticated-rejected-checkpoint'
  THEN project_retained_wip_capacity_inspect(p_owner,p_task,p_job,p_package,'rejected-checkpoint-inspection')
  ELSE project_retained_wip_capacity_inspect(p_owner,p_task,p_job,p_package) END;
 project:=(state#>>'{source,projectId}')::uuid;
 PERFORM 1 FROM project_organization_authority WHERE project_id=project FOR UPDATE;
 PERFORM 1 FROM project_organization_nodes WHERE project_id=project ORDER BY id FOR UPDATE;
 PERFORM 1 FROM project_work_packages WHERE project_id=project ORDER BY id FOR UPDATE;
 PERFORM 1 FROM project_worker_contracts WHERE project_id=project ORDER BY id FOR UPDATE;
 -- The final inspected state, not the caller's copy, governs the offer.
 state:=CASE WHEN p_checkpoint#>>'{latestFailure,kind}'='authenticated-rejected-checkpoint'
  THEN project_retained_wip_capacity_inspect(p_owner,p_task,p_job,p_package,'rejected-checkpoint-inspection')
  ELSE project_retained_wip_capacity_inspect(p_owner,p_task,p_job,p_package) END;
 RETURN project_retained_wip_store_offer(state,p_proposal,p_checkpoint);
END $function$;
REVOKE ALL ON FUNCTION public.project_retained_wip_offer(uuid,uuid,uuid,uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.project_retained_wip_offer(uuid,uuid,uuid,uuid,jsonb,jsonb) TO service_role;
-- Exact owner-authorized retained-WIP recovery. The existing manager's failed
-- assignment remains evidence, not a newly invented management decision.
-- This private transaction helper is reachable only through the locked service
-- RPC below; the application must authenticate the owner and reverify GitHub
-- evidence before invoking an approval.
CREATE OR REPLACE FUNCTION public.project_retained_wip_commit_decision(p_state jsonb,p_offer benchmark_lifecycle_proposals,
 p_owner uuid,p_task uuid,p_decision text,p_release text,p_checkpoint jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $function$
DECLARE source jsonb:=p_state->'source'; cap jsonb:=p_state->'capacity'; s jsonb:=p_state->'lifecycle';
 validated jsonb; resources jsonb; limits jsonb; k text; marker jsonb;
 p work_projects; w project_work_packages; c project_worker_contracts;
 j mission_assignments; m agent_missions; t agent_tasks;
 a benchmark_native_spending_approvals; fresh benchmark_native_spending_approvals;
 new_contract jsonb;new_package jsonb; window_proof jsonb; new_deadline timestamptz; window_stamp timestamptz; financial_data jsonb;
 parent_amendment jsonb;node_changes jsonb;node_change jsonb; new_parent_tokens bigint;
 exception_handoff jsonb; exception_entry jsonb;
BEGIN
 IF NOT coalesce((p_offer.owner_id=p_owner AND p_offer.task_id=p_task
  AND p_offer.project_id::text=source->>'projectId' AND p_offer.snapshot_hash=s->>'snapshotHash'
  AND p_offer.checkpoint->>'kind'='authenticated-retained-wip-capacity'
  AND p_offer.expires_at>clock_timestamp() AND p_decision IN ('approved','rejected')
  AND source->>'ownerId'=p_owner::text AND source->>'taskId'=p_task::text
  AND NOT EXISTS(SELECT 1 FROM benchmark_lifecycle_decisions WHERE proposal_id=p_offer.id)),false)
 THEN RAISE EXCEPTION 'Exact undecided retained owner proposal required';END IF;
 validated:=project_retained_wip_validate_proposal(p_state,p_offer.proposal,p_offer.checkpoint);
 IF p_decision='rejected' THEN
  INSERT INTO benchmark_lifecycle_decisions(proposal_id,owner_id,decision) VALUES(p_offer.id,p_owner,'rejected');
  INSERT INTO project_events(project_id,event,data) VALUES(p_offer.project_id,'lifecycle_owner_rejected',
    jsonb_build_object('proposalId',p_offer.id,'taskId',p_task,'kind','authenticated-retained-wip-capacity'));
  RETURN jsonb_build_object('state','rejected','proposalId',p_offer.id,'authorityKind','ordinary-developer');
 END IF;
 IF p_checkpoint IS DISTINCT FROM p_offer.checkpoint OR coalesce(p_release,'')!~'^[a-f0-9]{40}$'
 THEN RAISE EXCEPTION 'Fresh authenticated retained checkpoint and qualified release required';END IF;
 SELECT * INTO p FROM work_projects WHERE id=p_offer.project_id FOR UPDATE;
 SELECT * INTO w FROM project_work_packages WHERE id=(source->>'packageId')::uuid FOR UPDATE;
 SELECT * INTO c FROM project_worker_contracts WHERE package_id=w.id AND role='development' FOR UPDATE;
 SELECT * INTO j FROM mission_assignments WHERE id=p_task FOR UPDATE;
 SELECT * INTO m FROM agent_missions WHERE id=j.mission_id FOR UPDATE;
 SELECT * INTO t FROM agent_tasks WHERE id=p_task FOR UPDATE;
 SELECT * INTO a FROM benchmark_native_spending_approvals WHERE id=(source->>'approvalId')::uuid FOR UPDATE;
 IF NOT coalesce((p.status='blocked' AND p.phase='development' AND p.active_mission_id::text=source->>'missionId'
  AND p.lease IS NULL AND p.lease_until IS NULL AND p.deadline>=a.deadline AND (a.deadline>clock_timestamp() OR validated ? 'window')
  AND m.id::text=source->>'sourceMissionId' AND m.project_id=p.id AND m.status='blocked'
  AND j.status='failed' AND j.lease IS NULL AND j.lease_until IS NULL AND t.status='blocked'
  AND t.external->>'developerApprovalId'=a.id::text AND t.external#>>'{receipt,run_id}'=cap->>'failedRunId'
  AND a.owner_id=p_owner AND a.task_id=p_task AND a.project_id=p.id AND a.consumed_at IS NOT NULL AND a.revoked_at IS NULL
  AND a.developer_authority->'checkpoint'=p_offer.checkpoint->'retainedWip'
  AND w.project_id=p.id AND w.status IN ('review','rejected') AND c.project_id=p.id AND c.package_id=w.id
  AND w.contract_hash=cap->>'packageContractHash'
  AND encode(sha256(convert_to(project_canonical(c.contract),'UTF8')),'hex')=cap->>'developmentContractHash'
  AND c.token_limit=(cap#>>'{current,developmentTokens}')::bigint AND w.token_limit=(cap#>>'{current,packageTokens}')::bigint
  AND EXISTS(SELECT 1 FROM project_work_package_attempts attempt WHERE attempt.package_id=w.id AND attempt.mission_id=m.id)
  AND NOT EXISTS(SELECT 1 FROM benchmark_native_spending_approvals successor WHERE successor.previous_developer_approval_id=a.id)
  AND NOT EXISTS(SELECT 1 FROM benchmark_budget_calls call WHERE call.account_id=a.account_id AND call.state<>'settled')),false)
 THEN RAISE EXCEPTION 'Retained original attempt, accounting or delegated contract changed';END IF;
 window_proof:=validated->'window';new_deadline:=a.deadline;
 IF window_proof IS NOT NULL THEN
  IF project_retained_wip_window_proof(source) IS DISTINCT FROM window_proof THEN RAISE EXCEPTION 'Retained execution window changed'; END IF;
  window_stamp:=clock_timestamp();
  new_deadline:=window_stamp+make_interval(secs=>(window_proof->>'durationSeconds')::integer);
  IF new_deadline<=p.deadline THEN RAISE EXCEPTION 'Retained execution window must extend the previous cutoff'; END IF;
 END IF;
 resources:=validated->'resources';parent_amendment:=validated->'parentAmendment';new_parent_tokens:=p.token_allowance;
 IF parent_amendment IS NOT NULL THEN
  IF window_proof IS NULL OR p.token_allowance<>(parent_amendment#>>'{projectTokens,current}')::bigint THEN
   RAISE EXCEPTION 'Retained parent amendment changed';END IF;
  exception_handoff:=validated->'ownerExceptionHandoff';
  PERFORM 1 FROM project_organization_exceptions WHERE project_id=p.id AND status='owner_required' ORDER BY id FOR UPDATE;
  IF exception_handoff IS DISTINCT FROM project_retained_wip_owner_exception_handoff(p.id,(source->>'principalId')::uuid)
  THEN RAISE EXCEPTION 'Historical owner escalation changed; refresh the exact proposal';END IF;
  new_parent_tokens:=(parent_amendment#>>'{projectTokens,proposed}')::bigint;
  SELECT jsonb_agg(jsonb_build_object('prior',to_jsonb(n),'next',jsonb_set(to_jsonb(n),'{token_limit}',v->'proposed')) ORDER BY n.id)
  INTO node_changes FROM jsonb_array_elements(jsonb_build_array(parent_amendment->'root',parent_amendment->'worker')) v
  JOIN project_organization_nodes n ON n.id::text=v->>'id' AND n.project_id=p.id AND n.token_limit=(v->>'current')::bigint;
  IF jsonb_array_length(node_changes) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Retained parent node position changed';END IF;
 END IF;
 limits:=a.developer_authority->'limits';
 FOREACH k IN ARRAY ARRAY['cumulativeTokens','developmentTokens','developmentCalls','completionTokens','completionCalls','assessmentTokens','assessmentCalls','ceilingMicrousd'] LOOP
  IF p_offer.proposal#>ARRAY['proposed',k] IS NULL
   OR (p_offer.proposal#>>ARRAY['proposed',k])::numeric<(limits->>k)::numeric
  THEN RAISE EXCEPTION 'Retained owner decision reduces existing protected authority';END IF;
  limits:=jsonb_set(limits,ARRAY[k],p_offer.proposal#>ARRAY['proposed',k]);
 END LOOP;
 IF NOT coalesce(developer_validate_limits(limits),false) THEN RAISE EXCEPTION 'Retained owner limits invalid';END IF;
 new_contract:=jsonb_set(c.contract,'{tokens}',resources->'developmentTokens');
 new_package:=jsonb_set(w.contract,'{tokens}',resources->'packageTokens');
 marker:=jsonb_build_object('version','authenticated-retained-wip-capacity-v1','packageId',w.id,
  'failedManagerAssignmentId',source->>'assignmentId','failedManagerMissionId',source->>'missionId',
  'previousContractHash',resources->>'previousContractHash','previousPackageHash',resources->>'previousPackageHash',
  'capacitySourceStateHash',cap->>'sourceStateHash','proposalId',p_offer.id);
 -- The original approval/checkpoint and all failed-manager records remain
 -- immutable. The newly consented approval retains the actual earlier WIP
 -- separately from the authenticated latest unchanged-source failure.
 INSERT INTO benchmark_native_spending_approvals(owner_id,actor_id,chat_id,trial_id,account_id,repository,model,protocol_digest,
  max_tokens,deadline,project_id,mission_assignment_id,task_id,developer_authority,previous_developer_approval_id,developer_proposal_id)
 VALUES(a.owner_id,a.actor_id,a.chat_id,NULL,a.account_id,a.repository,a.model,a.protocol_digest,
  (limits->>'cumulativeTokens')::bigint,new_deadline,p.id,p_task,p_task,
  a.developer_authority||jsonb_build_object('limits',limits,'checkpoint',p_offer.checkpoint->'retainedWip',
   'retainedCapacityEvidence',p_offer.checkpoint,'retainedCapacityAmendment',marker,
   'releaseSha',p_release,'snapshotHash',p_offer.snapshot_hash),a.id,p_offer.id) RETURNING * INTO fresh;
 INSERT INTO benchmark_lifecycle_decisions(proposal_id,owner_id,decision,developer_approval_id)
 VALUES(p_offer.id,p_owner,'approved',fresh.id);
 INSERT INTO project_events(project_id,event,data) VALUES(p.id,'worker_resource_amended',jsonb_build_object(
  'kind','authenticated-retained-wip-capacity-v1','ownerId',p_owner,'proposalId',p_offer.id,'assignmentId',j.id,
  'failedManagerAssignmentId',source->>'assignmentId','priorContract',to_jsonb(c),'contract',new_contract,
  'priorPackage',to_jsonb(w),'packageContract',new_package,'priorAssignment',to_jsonb(j),'priorMission',to_jsonb(m),
  'priorTask',to_jsonb(t),'priorApproval',to_jsonb(a),'checkpoint',p_offer.checkpoint,'sourceStateHash',cap->>'sourceStateHash',
  'newOwnerConsent',true)||CASE WHEN parent_amendment IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('parentAmendment',parent_amendment,'nodeChanges',node_changes,'transactionId',txid_current()::text,'approvalId',fresh.id,'ownerExceptionHandoff',exception_handoff) END);
 IF parent_amendment IS NOT NULL THEN
  -- The immutable worker_resource_amended event retains the complete prior
  -- owner_required rows and escalation decisions. An authenticated owner
  -- return to the Director leaves every exception OPEN, never resolved.
  FOR exception_entry IN SELECT value FROM jsonb_array_elements(exception_handoff) LOOP
   UPDATE project_organization_exceptions e SET status='open'
   WHERE e.project_id=p.id AND e.id::text=exception_entry#>>'{exception,id}'
    AND e.status='owner_required' AND e.owner_id=(source->>'principalId')::uuid
    AND to_jsonb(e)=exception_entry->'exception';
   IF NOT FOUND THEN RAISE EXCEPTION 'Historical owner escalation changed';END IF;
  END LOOP;
  FOR node_change IN SELECT value FROM jsonb_array_elements(node_changes) LOOP
   UPDATE project_organization_nodes SET token_limit=(node_change#>>'{next,token_limit}')::bigint
   WHERE id=(node_change#>>'{prior,id}')::uuid AND to_jsonb(project_organization_nodes)=node_change->'prior';
   IF NOT FOUND THEN RAISE EXCEPTION 'Retained parent node amendment changed';END IF;
  END LOOP;
 END IF;
 UPDATE project_worker_contracts SET token_limit=(resources->>'developmentTokens')::bigint,contract=new_contract WHERE id=c.id;
 UPDATE project_work_packages SET token_limit=(resources->>'packageTokens')::bigint,contract=new_package,
  contract_hash=encode(sha256(convert_to(project_canonical(new_package),'UTF8')),'hex'),status='running' WHERE id=w.id;
 IF window_proof IS NOT NULL THEN
  INSERT INTO project_execution_windows(id,project_id,owner_id,release_sha,decision_id,prior_cutoff,cutoff,prior_release_sha,authorized_at)
  VALUES(fresh.id,p.id,p_owner,p_release,(window_proof->>'priorDecisionId')::uuid,p.deadline,new_deadline,window_proof->>'priorReleaseSha',window_stamp);
  INSERT INTO project_organization_contract_changes(project_id,node_id,window_id,prior_deadline,deadline,prior_tools,tools,prior_submission,transaction_id)
  SELECT project_id,id,fresh.id,project_organization_nodes.deadline,new_deadline,tools,tools,completion_submission,txid_current()
  FROM project_organization_nodes WHERE project_id=p.id;
  UPDATE project_organization_nodes SET deadline=new_deadline WHERE project_id=p.id;
  UPDATE project_worker_contracts SET deadline=new_deadline WHERE project_id=p.id AND package_id=w.id;
  UPDATE project_work_packages SET deadline=new_deadline WHERE id=w.id;
  UPDATE agent_missions SET deadline=new_deadline WHERE id=m.id;
  SELECT e.data INTO financial_data FROM project_events e WHERE e.id=(window_proof->>'financialEventId')::uuid AND e.project_id=p.id;
  IF financial_data IS NULL THEN RAISE EXCEPTION 'Original financial authority receipt unavailable';END IF;
  UPDATE project_organization_authority SET created_at=window_stamp WHERE project_id=p.id;
  INSERT INTO project_events(project_id,event,created_at,data) VALUES(p.id,'organization_financial_authority',window_stamp,jsonb_set(jsonb_set(financial_data,'{terms,deadline}',to_jsonb(new_deadline)),'{terms,limits,modelTokens}',to_jsonb(new_parent_tokens)));
  UPDATE work_projects SET deadline=new_deadline,progress_since=window_stamp,token_allowance=new_parent_tokens WHERE id=p.id;
 END IF;
 UPDATE benchmark_execution_grants SET stopped_at=coalesce(stopped_at,clock_timestamp()) WHERE account_id=a.account_id AND stopped_at IS NULL;
 UPDATE agent_tasks SET status='dispatching',external=(external-'developerDispatchSince'-'developerReleaseSha')||
  jsonb_build_object('developerApprovalId',fresh.id,'lifecycleProposalId',p_offer.id),updated_at=now() WHERE id=j.id;
 UPDATE mission_assignments SET status='waiting_external',lease=NULL,lease_until=NULL,available_at=now(),updated_at=now() WHERE id=j.id;
 UPDATE agent_missions SET status='running',updated_at=now() WHERE id=m.id;
 -- No parent financial, mission/cycle ceiling or budget source is amended.
 -- Any necessary parent token increase is the exact authenticated amendment above.
 -- Restore only the original active development mission.
 UPDATE work_projects SET status='running',active_mission_id=m.id,lease=NULL,lease_until=NULL,impediment=NULL,
  detail='Owner approved retained delegated capacity; original Developer task awaiting verified continuation.',updated_at=now() WHERE id=p.id;
 INSERT INTO project_events(project_id,event,data) VALUES(p.id,'lifecycle_amendment_authorized',jsonb_build_object(
  'kind','authenticated-retained-wip-capacity-v1','ownerId',p_owner,'proposalId',p_offer.id,'taskId',p_task,
  'approvalId',fresh.id,'previousApprovalId',a.id,'limits',limits,'failedManagerAssignmentId',source->>'assignmentId')||CASE WHEN window_proof IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('windowId',fresh.id,'window',window_proof,'projectDeadline',new_deadline) END);
 RETURN jsonb_build_object('state','approved','proposalId',p_offer.id,'approvalId',fresh.id,
  'authorityKind','ordinary-developer','deadline',new_deadline);
END $function$;
REVOKE ALL ON FUNCTION public.project_retained_wip_commit_decision(jsonb,benchmark_lifecycle_proposals,uuid,uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.project_retained_wip_decide(p_owner uuid,p_task uuid,p_job uuid,p_package uuid,
 p_proposal text,p_decision text,p_release text,p_checkpoint jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE o benchmark_lifecycle_proposals;d benchmark_lifecycle_decisions;state jsonb;project uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.claim',0));
 SELECT * INTO o FROM benchmark_lifecycle_proposals WHERE id=p_proposal FOR UPDATE;
 IF NOT coalesce((o.owner_id=p_owner AND o.task_id=p_task AND p_decision IN ('approved','rejected')
  AND o.checkpoint->>'kind'='authenticated-retained-wip-capacity'
  AND o.proposal#>>'{evidence,0,packageId}'=p_package::text),false)
 THEN RAISE EXCEPTION 'Exact retained proposal ownership denied';END IF;
 SELECT * INTO d FROM benchmark_lifecycle_decisions WHERE proposal_id=o.id;
 IF FOUND THEN
  IF d.owner_id IS DISTINCT FROM p_owner OR d.decision IS DISTINCT FROM p_decision
  THEN RAISE EXCEPTION 'Retained owner decision already committed';END IF;
  RETURN jsonb_build_object('state',d.decision,'proposalId',o.id,'approvalId',d.developer_approval_id,'authorityKind','ordinary-developer');
 END IF;
 project:=o.project_id;
 PERFORM 1 FROM project_organization_authority WHERE project_id=project FOR UPDATE;
 PERFORM 1 FROM project_organization_nodes WHERE project_id=project ORDER BY id FOR UPDATE;
 PERFORM 1 FROM project_work_packages WHERE project_id=project ORDER BY id FOR UPDATE;
 PERFORM 1 FROM project_worker_contracts WHERE project_id=project ORDER BY id FOR UPDATE;
 state:=CASE WHEN o.checkpoint#>>'{latestFailure,kind}'='authenticated-rejected-checkpoint'
  THEN project_retained_wip_capacity_inspect(p_owner,p_task,p_job,p_package,'rejected-checkpoint-inspection')
  ELSE project_retained_wip_capacity_inspect(p_owner,p_task,p_job,p_package) END;
 RETURN project_retained_wip_commit_decision(state,o,p_owner,p_task,p_decision,p_release,p_checkpoint);
END $function$;
REVOKE ALL ON FUNCTION public.project_retained_wip_decide(uuid,uuid,uuid,uuid,text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.project_retained_wip_decide(uuid,uuid,uuid,uuid,text,text,text,jsonb) TO service_role;

DO $guard_patch$
DECLARE body text; anchor text;
BEGIN
 body:=pg_get_functiondef('public.project_org_identity_guard()'::regprocedure);
 anchor:=$old$and (current_user in ('service_role','anon','authenticated') or not exists($old$;
 IF length(body)-length(replace(body,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'Unexpected token allocation guard predecessor';END IF;
 EXECUTE replace(body,anchor,$new$and not (
  current_user not in ('service_role','anon','authenticated') AND
  (to_jsonb(new)-'token_limit')=(to_jsonb(old)-'token_limit') AND EXISTS(
   SELECT 1 FROM project_events e
   JOIN benchmark_lifecycle_decisions d ON d.proposal_id=e.data->>'proposalId' AND d.decision='approved'
   JOIN benchmark_lifecycle_proposals o ON o.id=d.proposal_id AND o.project_id=e.project_id AND o.owner_id=d.owner_id
   JOIN benchmark_native_spending_approvals a ON a.id=d.developer_approval_id AND a.id::text=e.data->>'approvalId'
    AND a.owner_id=d.owner_id AND a.project_id=e.project_id AND a.task_id=o.task_id
   WHERE e.project_id=old.project_id AND e.event='worker_resource_amended'
   AND e.data->>'kind'='authenticated-retained-wip-capacity-v1' AND e.data->>'newOwnerConsent'='true'
   AND e.data->>'transactionId'=txid_current()::text
   AND o.checkpoint#>>'{latestFailure,kind}'='authenticated-rejected-checkpoint'
   AND o.proposal#>'{evidence,0,parentAmendment}'=e.data->'parentAmendment'
   AND EXISTS(SELECT 1 FROM jsonb_array_elements(e.data->'nodeChanges') c WHERE c->'prior'=to_jsonb(old) AND c->'next'=to_jsonb(new))
   AND EXISTS(SELECT 1 FROM jsonb_array_elements(jsonb_build_array(e.data#>'{parentAmendment,root}',e.data#>'{parentAmendment,worker}')) v
    WHERE v->>'id'=old.id::text AND (v->>'current')::bigint=old.token_limit AND (v->>'proposed')::bigint=new.token_limit)
  )
 ) and (current_user in ('service_role','anon','authenticated') or not exists($new$);
END $guard_patch$;

COMMIT;
