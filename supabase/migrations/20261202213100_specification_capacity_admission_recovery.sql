-- Reuse the existing one-shot local-admission recovery for a specification
-- rejected before its first call because future stages were compared with the
-- current worker's smaller SMART allowance. No resource amendment is needed.
DO $patch$
DECLARE body text; anchor text; replacement text;
BEGIN
 body:=pg_get_functiondef('public.recover_mission_credit_failure(uuid)'::regprocedure);
 anchor:='local_admission boolean:=false;';
 replacement:=anchor||' specification_capacity_admission boolean:=false; specification_request bigint; specification_shared bigint; specification_worker bigint; specification_contract project_worker_contracts;';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected specification admission recovery declarations';END IF;
 body:=replace(body,anchor,replacement);

 anchor:=$old$ if not found then return false;end if;

 if p.organization_version=1 then$old$;
 replacement:=$new$ if not found then return false;end if;

 -- Classify only the recorded zero-call arithmetic defect. The unchanged
 -- owner receipt, live SMART identity, one-shot and financial guards below
 -- must still pass before the existing retained-assignment recovery writes.
 select contract.* into specification_contract from project_worker_contracts contract
  join project_worker_admissions admission on admission.contract_id=contract.id
  where admission.assignment_id=j.id and contract.target_assignment=j.id;
 if coalesce((p.organization_version=1 and p.status='blocked' and p.phase='specification'
  and p.active_mission_id=m.id and coordinator.id is null and m.project_kind='specification'
  and m.deadline>now() and m.project_evidence#>>'{specificationBudget,version}'='1'
  and m.token_allowance=120000 and m.calls=0 and m.routing_calls=0 and m.actual_tokens=0 and m.reserved_tokens=0
  and j.role='compose' and j.job_key='compose' and j.attempts=1 and j.lease is null and j.lease_until is null
  and j.detail='No eligible model request fits the remaining mission allowance. Saved work and all usage are preserved.'
  and j.result->>'detail'=j.detail and j.result->'admissionDenied'='true'::jsonb
  and j.result->'diagnostic'=jsonb_build_object('stage','compose','errorType','MissionModelFailure','acceptedIssue',false)
  and not j.result ?| array['text','partialText','output','rejectedDeliverableResponse','providerFailure','providerOutcomeUnresolved','providerAvailabilityRecovery']
  and jsonb_typeof(j.result->'attemptedModels')='array' and jsonb_array_length(j.result->'attemptedModels')>0
  and jsonb_typeof(j.result->'requestedTokens')='number' and j.result->>'requestedTokens'~'^[1-9][0-9]{0,8}$'
  and jsonb_typeof(j.result->'remainingTokens')='number' and j.result->>'remainingTokens'~'^[0-9]{1,9}$'
  and specification_contract.id is not null and specification_contract.project_id=p.id
  and specification_contract.deadline>now() and specification_contract.max_assignments=1
  and specification_contract.package_id is null and specification_contract.work_id is null
  and specification_contract.contract->>'capability' in ('analysis','writing')
  and not exists(select 1 from mission_calls mc join mission_assignments a on a.id=mc.job_id where a.mission_id=m.id)
 ),false) then
  specification_request:=(j.result->>'requestedTokens')::bigint-88000;
  specification_shared:=least(
   benchmark_effective_mission_allowance(m.id,benchmark_effective_mission_continuation(m.id))-greatest(m.reserved_tokens,m.actual_tokens),
   benchmark_effective_project_cap(p.id)-(select coalesce(sum(greatest(a.reserved_tokens,a.actual_tokens)),0) from agent_missions a where a.project_id=p.id));
  select least(project_org_remaining_tokens(specification_contract.worker_id),specification_contract.token_limit
   -coalesce((select sum(case when mc.status='completed' and mc.actual_tokens=0 then 0 else greatest(mc.reserved_tokens,coalesce(mc.actual_tokens,0)) end)
     from mission_calls mc join project_worker_admissions admission on admission.assignment_id=mc.job_id where admission.contract_id=specification_contract.id),0)
   -coalesce((select sum(greatest(bc.reserved_tokens,coalesce(bc.actual_tokens,0))) from benchmark_budget_calls bc
     join benchmark_budget_accounts account on account.id=bc.account_id join project_worker_admissions admission on admission.assignment_id=account.developer_task_id
     where admission.contract_id=specification_contract.id and bc.legacy_mission_call_id is null),0)) into specification_worker;
  specification_capacity_admission:=coalesce((specification_request>0
   and specification_request<=least(30000,specification_worker)
   and (j.result->>'remainingTokens')::bigint=least(specification_shared,specification_worker)
   and (j.result->>'requestedTokens')::bigint>(j.result->>'remainingTokens')::bigint
   and (j.result->>'requestedTokens')::bigint<=specification_shared
   and j.result->>'admissionReason'=format('Specification compose request needs %s tokens plus 0 execution-output headroom; stage allowance remaining 30000, mission allowance remaining %s, protected future stages 88000. No provider call was authorized.',specification_request,j.result->>'remainingTokens')
  ),false);
 end if;

 if p.organization_version=1 then$new$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected specification admission recovery classification';END IF;
 body:=replace(body,anchor,replacement);

 anchor:=$old$and (j.result->>'providerFailure'='true'
    or jsonb_typeof(j.result#>'{diagnostic,providerAvailability}')='array'$old$;
 replacement:=$new$and (specification_capacity_admission or j.result->>'providerFailure'='true'
    or jsonb_typeof(j.result#>'{diagnostic,providerAvailability}')='array'$new$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected specification admission recovery authority';END IF;
 body:=replace(body,anchor,replacement);

 anchor:=' local_admission:=coalesce((p.organization_version=1';
 replacement:=' local_admission:=specification_capacity_admission or coalesce((p.organization_version=1';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected specification local admission recovery';END IF;
 body:=replace(body,anchor,replacement);

 anchor:=$old$'localAdmissionRecovery',local_admission,'priorActiveMissionId'$old$;
 replacement:=$new$'localAdmissionRecovery',local_admission,'specificationCapacityRecovery',specification_capacity_admission,'priorActiveMissionId'$new$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected specification admission recovery receipt';END IF;
 body:=replace(body,anchor,replacement);
 EXECUTE body;
END $patch$;
