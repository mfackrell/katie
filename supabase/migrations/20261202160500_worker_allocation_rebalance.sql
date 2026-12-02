BEGIN;

-- A manager may redistribute unused worker allocations inside its existing
-- owner-authorized envelope. Original grants and every charge/SMART ceiling
-- remain recorded; neither project authority nor any deadline is increased.
DO $patch$
DECLARE body text; anchor text; replacement text;
BEGIN
 body:=pg_get_functiondef('public.project_org_amend_delegation(uuid,uuid,jsonb)'::regprocedure);
 anchor:='until_at timestamptz;tree uuid[];';
 replacement:=anchor||' allocation bigint; floor_tokens bigint; charged_tokens bigint; manager_charged bigint; authority project_organization_authority; decision project_organization_decisions; manager_job mission_assignments; live_principal project_organization_nodes; next_grant jsonb;';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected delegation amendment declarations';END IF;
 body:=replace(body,anchor,replacement);
 anchor:=$old$then raise exception 'Amendment requires an active direct subordinate and authenticated management decision';end if;$old$;
 replacement:=anchor||$allocation$
 if c ? 'tokens' then
  if c-'action'-'nodeId'-'expectedTokens'-'tokens'-'reason'<>'{}'::jsonb
   or c->>'action' is distinct from 'amend_delegation' or ch.kind<>'worker'
   or n.kind not in ('manager','project_director') or ch.deadline<=now()
   or jsonb_typeof(c->'tokens') is distinct from 'number'
   or jsonb_typeof(c->'expectedTokens') is distinct from 'number'
   or coalesce(c->>'tokens','')!~'^[1-9][0-9]{0,11}$'
   or coalesce(c->>'expectedTokens','')!~'^[1-9][0-9]{0,11}$'
   or length(trim(coalesce(c->>'reason',''))) not between 1 and 2000
  then raise exception 'Exact token-only direct-worker amendment required';end if;
  allocation:=(c->>'tokens')::bigint;
  if (c->>'expectedTokens')::bigint<>ch.token_limit or allocation=ch.token_limit
  then raise exception 'Worker allocation changed or no amendment requested';end if;
  select * into decision from project_organization_decisions where id=p_decision and node_id=n.id and project_id=p.id;
  select * into manager_job from mission_assignments where id=decision.assignment_id;
  live_principal:=project_org_principal(manager_job.id,manager_job.lease);
  if live_principal.id is distinct from n.id or not decision.decision @> jsonb_build_array(c)
  then raise exception 'Current management lease and exact amendment decision required';end if;
  select * into authority from project_organization_authority where project_id=p.id;
  if not coalesce((not project_provider_mode(p.id) and authority.autonomous_execution
   and authority.ceiling_microusd>0 and authority.per_call_microusd>0
   and authority.per_call_microusd<=authority.ceiling_microusd
   and standalone_authorize_scope(authority.owner_id,p.actor_id,p.chat_id)
   and authority.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
   and exists(select 1 from project_events e where e.project_id=p.id and e.event='organization_financial_authority'
    and e.created_at=authority.created_at and e.data=jsonb_build_object('owner',authority.owner_id,'objectiveHash',authority.objective_hash,
     'ceilingMicrousd',authority.ceiling_microusd,'perCallMicrousd',authority.per_call_microusd,'autonomousExecution',true,
     'terms',jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,'repositoryId',p.repository_id,
      'repository',p.repository_full_name,'deadline',e.data#>>'{terms,deadline}',
      'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance)))
    and (e.data#>>'{terms,deadline}')::timestamptz=p.deadline)
   and not project_provider_request_pending(p.id)
   and not exists(select 1 from mission_calls call join mission_assignments assignment on assignment.id=call.job_id
    join agent_missions mission on mission.id=assignment.mission_id where mission.project_id=p.id
     and (call.status<>'completed' or call.actual_tokens is null or call.organization_exposure_microusd is null))
   and not exists(select 1 from benchmark_budget_accounts where developer_project_id=p.id)
   and (select coalesce(sum(call.organization_exposure_microusd),0) from mission_calls call
    join mission_assignments assignment on assignment.id=call.job_id join agent_missions mission on mission.id=assignment.mission_id
    where mission.project_id=p.id)<authority.ceiling_microusd
  ),false) then raise exception 'Live authenticated owner financial authority and settled usage required';end if;
  if exists(select 1 from mission_assignments assignment join project_organization_assignments binding on binding.assignment_id=assignment.id
   where binding.node_id=ch.id and (assignment.lease is not null or assignment.lease_until is not null
    or assignment.status in ('running','waiting_external')))
  then raise exception 'Worker must be idle before reallocating its unused authority';end if;
  -- Match the existing native zero-usage settlement rule; never replace a
  -- charged reservation by a smaller estimate or discard historical contracts.
  select coalesce(sum(case when call.status='completed' and call.actual_tokens=0 then 0
   else greatest(call.reserved_tokens,coalesce(call.actual_tokens,0)) end),0) into charged_tokens
   from mission_calls call join project_organization_assignments binding on binding.assignment_id=call.job_id where binding.node_id=ch.id;
  select greatest(coalesce(sum(token_limit),0),charged_tokens+project_worker_unspent_commitments(ch.id,null,0)) into floor_tokens
   from project_worker_contracts where worker_id=ch.id;
  select coalesce(sum(case when call.status='completed' and call.actual_tokens=0 then 0
   else greatest(call.reserved_tokens,coalesce(call.actual_tokens,0)) end),0) into manager_charged
   from mission_calls call join project_organization_assignments binding on binding.assignment_id=call.job_id where binding.node_id=n.id;
  if allocation<floor_tokens
   or allocation+(select coalesce(sum(token_limit),0) from project_organization_nodes where parent_id=n.id and id<>ch.id)+manager_charged>n.token_limit
   or allocation-charged_tokens>project_org_remaining_tokens(n.id)
  then raise exception 'Worker allocation must preserve all charges and commitments within remaining parent authority';end if;
  next_grant:=jsonb_set(to_jsonb(ch),'{token_limit}',to_jsonb(allocation));
  insert into project_events(project_id,event,data) values(p.id,'worker_allocation_rebalanced',jsonb_build_object(
   'nodeId',ch.id,'parentId',n.id,'decisionId',p_decision,'assignmentId',manager_job.id,'transactionId',txid_current(),
   'priorGrant',to_jsonb(ch),'grant',next_grant,'minimumTokens',floor_tokens,'managerChargedTokens',manager_charged,'reason',c->>'reason'));
  update project_organization_nodes set token_limit=allocation where id=ch.id;
  return;
 end if;
$allocation$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected delegation amendment authorization boundary';END IF;
 EXECUTE replace(body,anchor,replacement);
END $patch$;

-- Keep every identity field immutable. Only the exact grant recorded by the
-- authenticated amendment in this transaction may change the token allocation.
DO $patch$
DECLARE body text; anchor text; replacement text;
BEGIN
 body:=pg_get_functiondef('public.project_org_identity_guard()'::regprocedure);
 anchor:='(new.project_id,new.kind,new.token_limit,new.scope_paths,new.objective,new.acceptance,new.area,new.management_contract)';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected new organization identity tuple';END IF;
 body:=replace(body,anchor,'(new.project_id,new.kind,new.scope_paths,new.objective,new.acceptance,new.area,new.management_contract)');
 anchor:='(old.project_id,old.kind,old.token_limit,old.scope_paths,old.objective,old.acceptance,old.area,old.management_contract)';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected prior organization identity tuple';END IF;
 body:=replace(body,anchor,'(old.project_id,old.kind,old.scope_paths,old.objective,old.acceptance,old.area,old.management_contract)');
 anchor:='return new;';
 replacement:=$guard$if new.token_limit is distinct from old.token_limit and (current_user in ('service_role','anon','authenticated') or not exists(
  select 1 from public.project_events e join public.project_organization_decisions d on d.id::text=e.data->>'decisionId'
   and d.project_id=e.project_id and d.node_id=old.parent_id
  where e.project_id=old.project_id and e.event='worker_allocation_rebalanced'
   and e.data->>'nodeId'=old.id::text and e.data->>'parentId'=old.parent_id::text
   and e.data->>'transactionId'=txid_current()::text
   and e.data->'priorGrant'=to_jsonb(old) and e.data->'grant'=to_jsonb(new)
   and e.data->>'assignmentId'=d.assignment_id::text))
 then raise exception 'Token allocation amendment requires its exact authenticated immutable receipt';end if;
 return new;$guard$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected organization identity return';END IF;
 EXECUTE replace(body,anchor,replacement);
END $patch$;

CREATE TRIGGER project_worker_allocation_rebalance_immutable
 BEFORE UPDATE OR DELETE ON public.project_events
 FOR EACH ROW WHEN (old.event='worker_allocation_rebalanced')
 EXECUTE FUNCTION public.project_org_change_immutable();

-- Project the same native ledger into a deterministic command batch. This RPC
-- writes no grants or contracts; the existing leased command executor must
-- authenticate and apply every returned amendment atomically.
CREATE FUNCTION public.project_org_review_token_plan(p_job uuid,p_lease uuid,p_worker uuid,p_tokens bigint)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE n project_organization_nodes; w project_organization_nodes; sibling project_organization_nodes;
 p work_projects; charged bigint; target_charged bigint; floor_tokens bigint; target_floor bigint;
 manager_charged bigint; other_allocated bigint:=0; other_unused bigint:=0; proposed bigint;
 target_allocation bigint; available bigint; commands jsonb:='[]'::jsonb; authority project_organization_authority;
BEGIN
 n:=project_org_principal(p_job,p_lease);
 SELECT * INTO p FROM work_projects WHERE id=n.project_id;
 SELECT * INTO w FROM project_organization_nodes WHERE id=p_worker AND parent_id=n.id AND project_id=p.id
  AND kind='worker' AND status='active' AND deadline>now() AND 'analysis'=ANY(tools);
 SELECT * INTO authority FROM project_organization_authority WHERE project_id=p.id;
 IF w.id IS NULL OR n.kind NOT IN ('manager','project_director') OR p_tokens IS NULL OR p_tokens<1
  OR project_provider_mode(p.id) OR NOT coalesce(authority.autonomous_execution,false)
  OR NOT standalone_authorize_scope(authority.owner_id,p.actor_id,p.chat_id)
  OR authority.objective_hash IS DISTINCT FROM encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
  OR EXISTS(SELECT 1 FROM benchmark_budget_accounts WHERE developer_project_id=p.id)
  OR project_provider_request_pending(p.id)
  OR EXISTS(SELECT 1 FROM mission_assignments assignment JOIN project_organization_assignments binding ON binding.assignment_id=assignment.id
   WHERE binding.node_id=w.id AND (assignment.lease IS NOT NULL OR assignment.lease_until IS NOT NULL OR assignment.status IN ('running','waiting_external')))
 THEN RETURN NULL;END IF;
 SELECT coalesce(sum(CASE WHEN call.status='completed' AND call.actual_tokens=0 THEN 0
  ELSE greatest(call.reserved_tokens,coalesce(call.actual_tokens,0)) END),0) INTO target_charged
  FROM mission_calls call JOIN project_organization_assignments binding ON binding.assignment_id=call.job_id WHERE binding.node_id=w.id;
 SELECT greatest(coalesce(sum(token_limit),0),target_charged+project_worker_unspent_commitments(w.id,null,0)) INTO target_floor
  FROM project_worker_contracts WHERE worker_id=w.id;
 available:=least(w.token_limit-target_floor,project_org_remaining_tokens(n.id)-project_worker_unspent_commitments(w.id,null,0));
 IF available>=p_tokens THEN RETURN jsonb_build_object('commands',commands,'availableTokens',available);END IF;
 SELECT coalesce(sum(CASE WHEN call.status='completed' AND call.actual_tokens=0 THEN 0
  ELSE greatest(call.reserved_tokens,coalesce(call.actual_tokens,0)) END),0) INTO manager_charged
  FROM mission_calls call JOIN project_organization_assignments binding ON binding.assignment_id=call.job_id WHERE binding.node_id=n.id;
 FOR sibling IN SELECT * FROM project_organization_nodes WHERE parent_id=n.id AND id<>w.id ORDER BY token_limit DESC,id LOOP
  SELECT coalesce(sum(CASE WHEN call.status='completed' AND call.actual_tokens=0 THEN 0
   ELSE greatest(call.reserved_tokens,coalesce(call.actual_tokens,0)) END),0) INTO charged
   FROM mission_calls call JOIN project_organization_assignments binding ON binding.assignment_id=call.job_id WHERE binding.node_id=sibling.id;
  proposed:=sibling.token_limit;
  IF sibling.kind='worker' AND sibling.status='active' AND sibling.deadline>now()
   AND NOT EXISTS(SELECT 1 FROM mission_assignments assignment JOIN project_organization_assignments binding ON binding.assignment_id=assignment.id
    WHERE binding.node_id=sibling.id AND (assignment.lease IS NOT NULL OR assignment.lease_until IS NOT NULL OR assignment.status IN ('running','waiting_external')))
  THEN
   SELECT greatest(1,coalesce(sum(token_limit),0),charged+project_worker_unspent_commitments(sibling.id,null,0)) INTO floor_tokens
    FROM project_worker_contracts WHERE worker_id=sibling.id;
   IF floor_tokens<sibling.token_limit THEN
    proposed:=floor_tokens;
    commands:=commands||jsonb_build_array(jsonb_build_object('action','amend_delegation','nodeId',sibling.id,
     'expectedTokens',sibling.token_limit,'tokens',proposed,'reason','Retain all prior worker charges and SMART ceilings while reallocating unused authority to the existing independent review.'));
   END IF;
  END IF;
  other_allocated:=other_allocated+proposed;
  other_unused:=other_unused+greatest(proposed-charged,0);
 END LOOP;
 target_allocation:=least(n.token_limit-manager_charged-other_allocated,
  target_charged+project_org_remaining_tokens(n.id)-other_unused);
 available:=target_allocation-target_floor;
 IF available<p_tokens OR target_allocation<=w.token_limit THEN RETURN NULL;END IF;
 commands:=commands||jsonb_build_array(jsonb_build_object('action','amend_delegation','nodeId',w.id,
  'expectedTokens',w.token_limit,'tokens',target_allocation,'reason','Commission the already-appointed independent reviewer inside the unchanged parent and owner token authority.'));
 RETURN jsonb_build_object('commands',commands,'availableTokens',available);
END $function$;
REVOKE ALL ON FUNCTION public.project_org_review_token_plan(uuid,uuid,uuid,bigint) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.project_org_review_token_plan(uuid,uuid,uuid,bigint) TO service_role;

COMMIT;
