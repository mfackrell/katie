-- Owner resume of a proven local admission failure must not strand completed
-- work when only its subordinate SMART deadline expired during infrastructure
-- repair. The owner, manager and worker windows remain the hard upper bounds.
BEGIN;
DO $patch$
DECLARE source text; anchor text; replacement text;
BEGIN
 source:=pg_get_functiondef('public.recover_mission_credit_failure(uuid)'::regprocedure);
 anchor:='coordinator agent_missions; authority project_organization_authority; local_admission boolean:=false;';
 replacement:=anchor||' retained_contract project_worker_contracts; resumed_deadline timestamptz; deadline_evidence jsonb;';
 IF (length(source)-length(replace(source,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected recovery declarations'; END IF;
 source:=replace(source,anchor,replacement);
 anchor:='m.id is null or m.status<>''blocked'' or m.deadline<=now() or m.calls>=m.max_calls';
 IF (length(source)-length(replace(source,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected mission expiry guard'; END IF;
 source:=replace(source,anchor,'m.id is null or m.status<>''blocked'' or m.calls>=m.max_calls');
 anchor:='and worker_contract.deadline>now() and worker_contract.deadline<=least(w.deadline,manager.deadline,p.deadline)';
 IF (length(source)-length(replace(source,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected contract expiry guard'; END IF;
 source:=replace(source,anchor,'and w.deadline>now() and manager.deadline>now() and worker_contract.deadline<=least(w.deadline,manager.deadline,p.deadline)');
 anchor:=' if not local_admission and p.organization_version=1 and j.result->>''providerFailure''=''true'' then';
 replacement:=$expiry$
 select contract.* into retained_contract from project_worker_contracts contract
  join project_worker_admissions admission on admission.contract_id=contract.id
  where admission.assignment_id=j.id and contract.target_assignment=j.id;
 if m.deadline<=now() or (p.organization_version=1 and retained_contract.deadline<=now()) then
  -- This is not a provider retry or a new execution grant. All identity,
  -- owner receipt and settled routing-only checks above must already pass.
  if not local_admission or retained_contract.id is null
   or retained_contract.package_id is not null or retained_contract.work_id is not null
   or retained_contract.max_assignments<>1
   or retained_contract.contract->>'deadline' is null
   or (retained_contract.contract->>'deadline')::timestamptz is distinct from retained_contract.deadline
   or coalesce(retained_contract.contract#>>'{estimate,seconds}','')!~'^[1-9][0-9]{0,8}$'
  then return false;end if;
  select least(p.deadline,w.deadline,n.deadline) into resumed_deadline
   from project_organization_nodes w join project_organization_nodes n on n.id=w.parent_id
   where w.id=retained_contract.worker_id and n.id=retained_contract.manager_id
    and w.project_id=p.id and n.project_id=p.id and w.status='active' and n.status='active';
  -- Preserve a still-live contract if only the enclosing mission expired.
  if retained_contract.deadline>now() then resumed_deadline:=least(resumed_deadline,retained_contract.deadline);end if;
  if resumed_deadline is null or resumed_deadline<=now()
   or resumed_deadline<greatest(m.deadline,retained_contract.deadline)
   or (retained_contract.contract#>>'{estimate,seconds}')::bigint*retained_contract.max_assignments>
      extract(epoch from resumed_deadline-now()) then return false;end if;
  deadline_evidence:=jsonb_build_object('priorContract',to_jsonb(retained_contract),
   'priorMission',to_jsonb(m),'deadline',resumed_deadline,'source','existing-parent-execution-windows');
 end if;
$expiry$||anchor;
 IF (length(source)-length(replace(source,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected local admission proof boundary'; END IF;
 source:=replace(source,anchor,replacement);
 anchor:='''retainedManagerMissionId'',coordinator.id));';
 IF (length(source)-length(replace(source,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected recovery evidence boundary'; END IF;
 source:=replace(source,anchor,'''retainedManagerMissionId'',coordinator.id,''localAdmissionDeadlineContinuity'',deadline_evidence));');
 anchor:=' update mission_assignments set status=''queued'',lease=null,lease_until=null,available_at=now(),';
 replacement:=$renew$
 -- Only after every existing one-shot, ledger and cumulative-budget guard has
 -- passed. The existing immutable recovery event contains the complete prior
 -- rows. No completed sibling, authority receipt, allocation or attempt moves.
 if deadline_evidence is not null then
  update project_worker_contracts set deadline=resumed_deadline,
   contract=jsonb_set(contract,'{deadline}',to_jsonb(resumed_deadline))
   where id=retained_contract.id and deadline is distinct from resumed_deadline;
  update agent_missions set deadline=resumed_deadline where id=m.id;
 end if;
$renew$||anchor;
 IF (length(source)-length(replace(source,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected recovery mutation boundary'; END IF;
 source:=replace(source,anchor,replacement);
 EXECUTE source;
END $patch$;
-- Recovery alone may update its verified retained contract. Runtime callers
-- retain SELECT-only table access and the existing service-only RPC privilege.
ALTER FUNCTION public.recover_mission_credit_failure(uuid) SECURITY DEFINER;
ALTER FUNCTION public.recover_mission_credit_failure(uuid) SET search_path TO public, pg_temp;
REVOKE ALL ON FUNCTION public.recover_mission_credit_failure(uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recover_mission_credit_failure(uuid) TO service_role;
COMMIT;
