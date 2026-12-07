BEGIN;
-- Shared, private validation for a future authenticated retained-WIP offer
-- and its owner decision. Neither this function nor its migration writes
-- authority, records a decision, changes a pointer or dispatches a worker.
-- Callers must take the canonical lock and obtain p_state from
-- project_retained_wip_capacity_inspect, never from browser input.
CREATE FUNCTION public.project_retained_wip_validate_proposal(p_state jsonb,p_proposal jsonb,p_checkpoint jsonb)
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
  AND failure->>'kind'='authenticated-clean-baseline' AND failure->>'taskId'=cap->>'taskId'
  AND failure->>'projectId'=source->>'projectId' AND failure->>'accountId'=cap->>'accountId'
  AND failure->>'approvalId'=cap->>'approvalId' AND failure->>'runId'=cap->>'failedRunId'
  AND failure->>'scopeHash'=cap->>'scopeHash' AND failure->>'baselineSha'=wip->>'completedCheckpointSha'
  AND failure->>'releaseSha'=s#>>'{snapshot,task,external,developerReleaseSha}'
  AND failure->>'receiptHash'=encode(sha256(convert_to(project_canonical(prior_receipt),'UTF8')),'hex')
  AND prior_receipt->>'run_id'=failure->>'runId' AND prior_receipt->>'outcome'='BLOCKED'
  AND failure->>'accountingDigest'~'^[a-f0-9]{64}$' AND failure->>'diagnosticsDigest'~'^[a-f0-9]{64}$'
  AND failure->>'sourceTreeSha'~'^[a-f0-9]{40}$'
  AND EXISTS(SELECT 1 FROM jsonb_array_elements(s#>'{snapshot,grants}') g
   WHERE g->>'id'=failure->>'grantId' AND g->>'developer_approval_id'=cap->>'approvalId'
    AND g->>'account_id'=cap->>'accountId' AND g->>'mission_assignment_id'=cap->>'taskId' AND g->>'revoked_at' IS NULL)
  AND admission->>'code'='GATEWAY_ADMISSION_DENIED' AND admission->>'runId'=cap->>'failedRunId'
  AND admission->>'jobId'~'^[1-9][0-9]*$' AND admission->>'requestHash'~'^[a-f0-9]{64}$' AND admission->>'logDigest'~'^[a-f0-9]{64}$'
  AND admission->>'reservationTokens'~'^[1-9][0-9]{0,5}$' AND admission->>'inputTokens'~'^[0-9]{1,6}$'
  AND admission->>'opaqueTokens'~'^[0-9]{1,6}$' AND admission->>'outputTokens'~'^[1-9][0-9]{0,5}$' AND admission->>'protocolTokens'='1024'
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
 consumed:=(cap#>>'{usage,calls}')::bigint;requested:=(admission->>'reservationTokens')::bigint;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(history) h WHERE NOT coalesce((h->>'state'='settled' AND h->>'id' IS NOT NULL
  AND h->>'reserved_tokens'~'^[1-9][0-9]{0,8}$' AND h->>'actual_tokens'~'^[1-9][0-9]{0,8}$'
  AND (h->>'actual_tokens')::bigint<=(h->>'reserved_tokens')::bigint),false))
 THEN RAISE EXCEPTION 'Complete settled request inventory required';END IF;
 SELECT count(*),count(DISTINCT h->>'id'),sum((h->>'actual_tokens')::bigint),sum((h->>'reserved_tokens')::bigint),
  greatest(requested,max((h->>'reserved_tokens')::bigint))
 INTO call_count,distinct_count,actual,conservative,max_request FROM jsonb_array_elements(history) h;
 planned:=(plan->>'implementation')::bigint+(plan->>'initialReview')::bigint+(plan->>'repair')::bigint+(plan->>'finalReview')::bigint;
 flexible:=(plan->>'flexibleCalls')::bigint;n_calls:=native_calls-consumed;available:=development-smart;contingency:=available-planned*max_request;
 IF NOT coalesce((call_count>0 AND call_count=distinct_count AND call_count=consumed
  AND actual=(cap#>>'{usage,nativeTokens}')::bigint AND actual=(failure->>'settledTokens')::bigint
  AND actual=(pos->>'accountEncumberedTokens')::bigint AND consumed=(pos->>'developmentConsumedCalls')::bigint
  AND conservative<=smart AND requested<=120000
  AND requested=(admission->>'inputTokens')::bigint+(admission->>'opaqueTokens')::bigint+(admission->>'outputTokens')::bigint+1024
  AND (requested+smart>(cap#>>'{current,developmentTokens}')::bigint
    OR requested+actual>(cap#>>'{limits,developmentTokens}')::bigint-(cap#>>'{limits,completionTokens}')::bigint)
  AND development>(cap#>>'{current,developmentTokens}')::bigint AND development<=(cap#>>'{bounds,maxDevelopmentTokens}')::bigint
  AND package_tokens>=(cap#>>'{current,packageTokens}')::bigint AND package_tokens<= (cap#>>'{bounds,maxPackageTokens}')::bigint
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
 RETURN jsonb_build_object('resources',resources,'plan',plan,'ceilingMicrousd',ceiling,'incrementalMicrousd',ceiling-committed)||CASE WHEN renew_window THEN jsonb_build_object('window',window_proof) ELSE '{}'::jsonb END;
END $function$;
REVOKE ALL ON FUNCTION public.project_retained_wip_validate_proposal(jsonb,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
