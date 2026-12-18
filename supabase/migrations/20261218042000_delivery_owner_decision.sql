begin;

-- General delivery authorization, part 3: one authenticated owner decision
-- applies every ledger amendment of its immutable proposal in the same
-- transaction. Nothing is keyed to a project, task or run.

-- A node token limit may change iff the change equals prior -> next recorded
-- in the approved immutable proposal of the owner decision that is being
-- committed in THIS transaction. The approval carries its commit transaction
-- and is immutable afterwards, so an older decision can never be replayed.
create or replace function public.project_org_delivery_amendment_allowed(p_old jsonb,p_new jsonb)
 returns boolean language sql stable set search_path to 'public','pg_temp' as $function$
 select current_user not in ('service_role','anon','authenticated')
  and (p_new-'token_limit')=(p_old-'token_limit')
  and exists(
   select 1 from project_events e
   join benchmark_lifecycle_decisions d on d.proposal_id=e.data->>'proposalId' and d.decision='approved'
   join benchmark_lifecycle_proposals o on o.id=d.proposal_id and o.project_id=e.project_id and o.owner_id=d.owner_id
   join benchmark_native_spending_approvals a on a.id=d.developer_approval_id and a.id::text=e.data->>'approvalId'
    and a.owner_id=d.owner_id and a.project_id=e.project_id and a.task_id=o.task_id and a.developer_proposal_id=o.id
   where e.project_id=(p_old->>'project_id')::uuid and e.event='worker_resource_amended'
    and e.data->>'kind'='delivery-authorization-v1' and e.data->>'newOwnerConsent'='true'
    and e.data->>'transactionId'=txid_current()::text
    and a.developer_authority#>>'{deliveryAuthorization,transactionId}'=txid_current()::text
    and a.developer_authority#>>'{deliveryAuthorization,proposalId}'=o.id
    and o.proposal->>'authorization'='delivery-authorization-v1'
    and e.data->>'ownerId'=d.owner_id::text and e.data->>'assignmentId'=a.task_id::text
    and exists(select 1 from jsonb_array_elements(o.proposal->'amendments') m
     where m->>'ledger'='node.tokenLimit' and m->>'id'=p_old->>'id'
      and (m->>'prior')::numeric=(p_old->>'token_limit')::numeric
      and (m->>'next')::numeric=(p_new->>'token_limit')::numeric)
    and exists(select 1 from jsonb_array_elements(e.data->'nodeChanges') c where c->'prior'=p_old and c->'next'=p_new));
$function$;

DO $patch$
DECLARE src text; anchor text;
BEGIN
 src:=pg_get_functiondef('public.project_org_identity_guard()'::regprocedure);
 anchor:=$old$ ) and (current_user in ('service_role','anon','authenticated') or not exists($old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Organization identity guard definition changed'; END IF;
 IF position('project_org_delivery_amendment_allowed' in src)>0 THEN RAISE EXCEPTION 'Organization identity guard already amended'; END IF;
 EXECUTE replace(src,anchor,$new$ ) and not public.project_org_delivery_amendment_allowed(to_jsonb(old),to_jsonb(new))
 and (current_user in ('service_role','anon','authenticated') or not exists($new$);
END
$patch$;

-- Applies the approved terms. Every UPDATE is conditional on the prior value
-- the owner saw; a mismatch aborts the whole decision.
create or replace function public.developer_apply_delivery_terms(fresh public.benchmark_native_spending_approvals,
  o public.benchmark_lifecycle_proposals,p_release text)
 returns jsonb language plpgsql set search_path to 'public','pg_temp' as $function$
declare p work_projects; au project_organization_authority; w project_work_packages; m agent_missions;
 amendments jsonb:=o.proposal->'amendments'; x jsonb; cutoff timestamptz:=fresh.deadline; stamp timestamptz:=clock_timestamp();
 decision uuid; prior_release text; d timestamptz; wid uuid; windows jsonb:='[]'::jsonb; node_changes jsonb:='[]'::jsonb;
 prior_contracts jsonb; prior_package jsonb; next_contract jsonb; touched integer; financial jsonb;
 allowance bigint; missions bigint; org_ceiling numeric; org_per_call numeric;
begin
 if o.proposal->>'authorization' is distinct from 'delivery-authorization-v1'
  or fresh.developer_proposal_id is distinct from o.id or fresh.project_id is distinct from o.project_id
  or fresh.developer_authority#>>'{deliveryAuthorization,transactionId}' is distinct from txid_current()::text
  or not exists(select 1 from benchmark_lifecycle_decisions z where z.proposal_id=o.id and z.decision='approved'
    and z.developer_approval_id=fresh.id and z.owner_id=fresh.owner_id)
 then raise exception 'Exact delivery decision required'; end if;
 select * into strict p from work_projects where id=fresh.project_id for update;
 select j.* into strict m from agent_missions j join mission_assignments t on t.mission_id=j.id where t.id=fresh.task_id;
 select (z->>'next')::bigint into allowance from jsonb_array_elements(o.proposal->'ledgers') z where z->>'ledger'='project.tokenAllowance';
 select (z->>'next')::bigint into missions from jsonb_array_elements(o.proposal->'ledgers') z where z->>'ledger'='project.maxMissions';
 if allowance is null or missions is null or allowance<p.token_allowance or missions<p.max_missions then
  raise exception 'DELIVERY_PROPOSAL_STALE'; end if;
 if p.organization_version=1 then
  select * into strict au from project_organization_authority where project_id=p.id for update;
  select z.* into strict w from project_work_packages z where z.project_id=p.id and z.id=(select (y->>'id')::uuid
   from jsonb_array_elements(o.proposal#>'{window,deadlines}') y where y->>'object'='package' limit 1) for update;
  decision:=null;
  select y.decision_id,y.release_sha into decision,prior_release from project_execution_windows y
   where y.project_id=p.id order by y.authorized_at desc,y.id limit 1;
  if decision is null then
   select z.id into decision from project_organization_decisions z
    join project_organization_nodes n on n.id=z.node_id and n.project_id=z.project_id and n.parent_id is null
    where z.project_id=p.id order by z.created_at desc,z.id limit 1;
  end if;
  if decision is null then raise exception 'DELIVERY_PROPOSAL_STALE'; end if;
  -- One general window cascade: an execution-window row per distinct prior
  -- cutoff, and a contract-change row per node, so the existing delegation
  -- guard accepts each deadline move.
  for d in select distinct z.prior from (
     select n.deadline prior from project_organization_nodes n where n.project_id=p.id and n.deadline<cutoff
     union select p.deadline where p.deadline<cutoff) z order by 1 loop
   wid:=case when d=p.deadline then fresh.id else gen_random_uuid() end;
   insert into project_execution_windows(id,project_id,owner_id,release_sha,decision_id,prior_cutoff,cutoff,prior_release_sha,authorized_at)
    values(wid,p.id,fresh.owner_id,p_release,decision,d,cutoff,prior_release,stamp);
   insert into project_organization_contract_changes(project_id,node_id,window_id,prior_deadline,deadline,prior_tools,tools,prior_submission,transaction_id)
    select n.project_id,n.id,wid,n.deadline,cutoff,n.tools,n.tools,n.completion_submission,txid_current()
    from project_organization_nodes n where n.project_id=p.id and n.deadline=d;
   windows:=windows||jsonb_build_object('id',wid,'priorCutoff',d,'cutoff',cutoff);
  end loop;
  update project_organization_nodes set deadline=cutoff where project_id=p.id and deadline<cutoff;
  -- Token amendments, each bound to its exact receipt before it is applied.
  select coalesce(jsonb_agg(jsonb_build_object('prior',to_jsonb(n),
     'next',jsonb_set(to_jsonb(n),'{token_limit}',to_jsonb((z->>'next')::bigint))) order by n.id),'[]'::jsonb),count(*)
  into node_changes,touched
  from jsonb_array_elements(amendments) z join project_organization_nodes n
   on n.id=(z->>'id')::uuid and n.project_id=p.id and n.token_limit=(z->>'prior')::bigint
  where z->>'ledger'='node.tokenLimit';
  if touched<>(select count(*) from jsonb_array_elements(amendments) z where z->>'ledger'='node.tokenLimit') then
   raise exception 'DELIVERY_PROPOSAL_STALE'; end if;
  select coalesce(jsonb_agg(to_jsonb(c) order by c.id),'[]'::jsonb) into prior_contracts
  from project_worker_contracts c where c.package_id=w.id and c.project_id=p.id;
  prior_package:=to_jsonb(w);
  insert into project_events(project_id,event,data) values(p.id,'worker_resource_amended',jsonb_build_object(
   'kind','delivery-authorization-v1','transactionId',txid_current()::text,'newOwnerConsent',true,
   'ownerId',fresh.owner_id,'approvalId',fresh.id,'proposalId',o.id,'assignmentId',fresh.task_id,
   'previousApprovalId',fresh.previous_developer_approval_id,'amendments',amendments,
   'window',jsonb_build_object('seconds',o.proposal#>'{window,seconds}','cutoff',cutoff,'windows',windows),
   'priorPackage',prior_package,'priorContracts',prior_contracts,'nodeChanges',node_changes));
  for x in select * from jsonb_array_elements(amendments) loop
   if x->>'ledger'='node.tokenLimit' then
    update project_organization_nodes set token_limit=(x->>'next')::bigint
     where id=(x->>'id')::uuid and project_id=p.id and token_limit=(x->>'prior')::bigint;
    get diagnostics touched=row_count;
   elsif x->>'ledger'='contract.tokenLimit' then
    update project_worker_contracts c set token_limit=(x->>'next')::bigint,
      contract=case when c.contract ? 'tokens' then jsonb_set(c.contract,'{tokens}',to_jsonb((x->>'next')::bigint)) else c.contract end
     where c.id=(x->>'id')::uuid and c.project_id=p.id and c.package_id=w.id and c.token_limit=(x->>'prior')::bigint;
    get diagnostics touched=row_count;
   elsif x->>'ledger'='package.tokenLimit' then
    update project_work_packages z set token_limit=(x->>'next')::bigint,
      contract=case when z.contract ? 'tokens' then jsonb_set(z.contract,'{tokens}',to_jsonb((x->>'next')::bigint)) else z.contract end
     where z.id=w.id and z.token_limit=(x->>'prior')::bigint;
    get diagnostics touched=row_count;
   elsif x->>'ledger'='package.ceilingMicrousd' then
    update project_work_packages z set ceiling_microusd=(x->>'next')::numeric,
      contract=case when z.contract ? 'ceilingMicrousd' then jsonb_set(z.contract,'{ceilingMicrousd}',to_jsonb((x->>'next')::bigint)) else z.contract end
     where z.id=w.id and z.ceiling_microusd=(x->>'prior')::numeric;
    get diagnostics touched=row_count;
   elsif x->>'ledger'='organization.ceilingMicrousd' then
    update project_organization_authority set ceiling_microusd=(x->>'next')::numeric
     where project_id=p.id and ceiling_microusd=(x->>'prior')::numeric;
    get diagnostics touched=row_count;
   elsif x->>'ledger'='organization.perCallMicrousd' then
    update project_organization_authority set per_call_microusd=(x->>'next')::numeric
     where project_id=p.id and per_call_microusd=(x->>'prior')::numeric;
    get diagnostics touched=row_count;
   else touched:=1;
   end if;
   if touched<>1 then raise exception 'DELIVERY_PROPOSAL_STALE'; end if;
  end loop;
  update project_worker_contracts set deadline=cutoff where package_id=w.id and project_id=p.id and deadline<cutoff;
  update project_work_packages z set deadline=greatest(z.deadline,cutoff),
    contract_hash=encode(sha256(convert_to(project_canonical(z.contract),'UTF8')),'hex') where z.id=w.id;
 end if;
 update agent_missions set deadline=greatest(deadline,cutoff),updated_at=now() where id=m.id;
 update work_projects set token_allowance=allowance::integer,max_missions=missions::integer,
   budget_authorization_source='user_approved',deadline=greatest(work_projects.deadline,cutoff),updated_at=now()
  where id=p.id returning * into p;
 if p.organization_version=1 then
  -- Re-stamp the financial authority receipt so every existing guard that
  -- compares it with the live authority and project terms keeps admitting.
  select e.data into financial from project_events e where e.project_id=p.id and e.event='organization_financial_authority'
   and e.created_at=au.created_at order by e.id limit 1;
  if financial is null then
   select e.data into financial from project_events e where e.project_id=p.id and e.event='organization_financial_authority'
    order by e.created_at desc,e.id desc limit 1;
  end if;
  select * into strict au from project_organization_authority where project_id=p.id;
  financial:=coalesce(financial,jsonb_build_object('owner',au.owner_id,'objectiveHash',au.objective_hash,
    'autonomousExecution',au.autonomous_execution,'terms',jsonb_build_object('objective',p.objective,
     'clarifications',p.clarifications,'repositoryId',p.repository_id,'repository',p.repository_full_name)))
   ||jsonb_build_object('ceilingMicrousd',au.ceiling_microusd,'perCallMicrousd',au.per_call_microusd);
  financial:=jsonb_set(jsonb_set(financial,'{terms,deadline}',to_jsonb(p.deadline)),'{terms,limits}',
   jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance));
  update project_organization_authority set created_at=stamp where project_id=p.id;
  insert into project_events(project_id,event,created_at,data) values(p.id,'organization_financial_authority',stamp,financial);
 end if;
 return jsonb_build_object('cutoff',cutoff,'windows',windows,'nodeChanges',jsonb_array_length(node_changes),
  'amendments',jsonb_array_length(amendments));
end $function$;

-- The single owner decision. Preconditions as before (owner, live proposal,
-- unchanged stable snapshot, task BLOCKED with the checkpoint's receipt, all
-- calls settled, no reductions, valid limits); the terms are recomputed from
-- the ledgers and must equal the stored proposal.
create or replace function public.developer_lifecycle_decide(p_owner uuid,p_task uuid,p_proposal text,p_decision text,p_release text)
 returns jsonb language plpgsql security definer set search_path to 'public' as $function$
declare o benchmark_lifecycle_proposals;d benchmark_lifecycle_decisions;s jsonb;a benchmark_native_spending_approvals;
 fresh benchmark_native_spending_approvals;n jsonb;limits jsonb;deadline timestamptz;k text;mission uuid;
 plan jsonb;authority jsonb;fresh_id uuid;applied jsonb;capacity jsonb;refusal text;superseded integer;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into o from benchmark_lifecycle_proposals where id=p_proposal for update;
 if o.id is null or o.owner_id is distinct from p_owner or o.task_id is distinct from p_task
  or o.proposal->>'version' is distinct from 'lifecycle-owner-proposal-v1'
  or p_decision is null or p_decision not in ('approved','rejected') then raise exception 'Exact ordinary owner proposal required';end if;
 if not exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id
  join work_projects p on p.id=m.project_id and p.active_mission_id=m.id where j.id=p_task)
 then raise exception 'Owner amendment requires the active original execution mission';end if;
 perform developer_task_binding(p_owner,p_task);
 select * into d from benchmark_lifecycle_decisions where proposal_id=o.id;
 if found then
  if d.decision<>p_decision then raise exception 'Owner decision already committed';end if;
  return jsonb_build_object('state',d.decision,'proposalId',o.id,'approvalId',d.developer_approval_id,'authorityKind','ordinary-developer');
 end if;
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.claim',0));
 if exists(select 1 from work_projects x where x.id=o.project_id and x.organization_version=1) then
  perform 1 from project_organization_authority where project_id=o.project_id for update;
  perform 1 from project_organization_nodes where project_id=o.project_id order by id for update;
  perform 1 from project_work_packages where project_id=o.project_id order by id for update;
  perform 1 from project_worker_contracts where project_id=o.project_id order by id for update;
 end if;
 if exists(select 1 from benchmark_lifecycle_supersessions x where x.proposal_id=o.id) then
  raise exception 'DELIVERY_PROPOSAL_SUPERSEDED';end if;
 if o.expires_at<=clock_timestamp() then raise exception 'DELIVERY_PROPOSAL_EXPIRED';end if;
 s:=developer_lifecycle_snapshot(p_task);
 if p_decision='rejected' then
  insert into benchmark_lifecycle_decisions(proposal_id,owner_id,decision) values(o.id,p_owner,'rejected');
  insert into project_events(project_id,event,data) values(o.project_id,'lifecycle_owner_rejected',jsonb_build_object('proposalId',o.id,'taskId',p_task));
  return jsonb_build_object('state','rejected','proposalId',o.id,'authorityKind','ordinary-developer');
 end if;
 -- Only a plan-carrying proposal can be approved; an older proposal without
 -- one authorizes nothing and can only be replaced.
 if o.proposal->>'authorization' is distinct from 'delivery-authorization-v1' then raise exception 'DELIVERY_PLAN_REQUIRED';end if;
 if o.snapshot_hash is distinct from s->>'snapshotHash' then raise exception 'DELIVERY_PROPOSAL_STALE';end if;
 if (s->>'revoked')::boolean or (s->>'frozen')::boolean then raise exception 'Ordinary proposal stale, expired or denied';end if;
 select * into a from benchmark_native_spending_approvals where id=(s->>'approvalId')::uuid for update;
 mission:=(s->>'missionId')::uuid;
 refusal:=public.developer_delivery_position_refusal(s,o.checkpoint);
 if refusal is not null or coalesce(p_release,'')!~'^[a-f0-9]{40}$'
  or o.checkpoint->>'checkpointSha' is distinct from o.proposal->>'checkpointSha'
  then raise exception 'Authenticated original checkpoint and reconciled history required';end if;
 -- Never trust the stored numbers: derive the terms again from the ledgers.
 plan:=o.proposal#>'{proposed,delivery}';
 if public.developer_delivery_terms(s,o.checkpoint,jsonb_build_object('version',o.proposal->'version','kind',o.proposal->'kind',
    'binding',o.proposal->'binding','snapshotHash',o.proposal->'snapshotHash','checkpointSha',o.proposal->'checkpointSha',
    'expiresAt',o.proposal->'expiresAt','delivery',plan)) is distinct from (o.proposal-'id')
 then raise exception 'DELIVERY_PROPOSAL_STALE';end if;
 n:=o.proposal->'proposed';
 foreach k in array array['cumulativeTokens','developmentTokens','developmentCalls','completionTokens','completionCalls','assessmentTokens','assessmentCalls','ceilingMicrousd'] loop
  if n->>k is null or (n->>k)::numeric<(s->'position'->>k)::numeric then raise exception 'Ordinary proposal reduces protected authority';end if;
 end loop;
 if (n->>'perCallMicrousd')::numeric<(a.developer_authority#>>'{limits,perCallMicrousd}')::numeric then
  raise exception 'Ordinary proposal reduces protected authority';end if;
 if n->>'windowStartsAt' is distinct from 'authenticated_commit' then raise exception 'Ordinary continuation window differs';end if;
 deadline:=clock_timestamp()+make_interval(secs=>(n->>'durationSeconds')::integer);
 if deadline<=clock_timestamp() or deadline<a.deadline then raise exception 'Invalid ordinary continuation window';end if;
 limits:=a.developer_authority->'limits';
 foreach k in array array['cumulativeTokens','developmentTokens','developmentCalls','completionTokens','completionCalls','assessmentTokens','assessmentCalls','ceilingMicrousd','perCallMicrousd','durationSeconds'] loop
  limits:=jsonb_set(limits,array[k],n->k);
 end loop;
 if not developer_validate_limits(limits) then raise exception 'Ordinary amendment limits invalid';end if;
 fresh_id:=gen_random_uuid();
 -- Only general keys are carried. One-off markers of earlier amendments are
 -- deliberately not inherited.
 authority:=jsonb_build_object('version','ordinary-developer-v1','binding',a.developer_authority->'binding',
   'scopeHash',a.developer_authority->'scopeHash','completionContract',a.developer_authority->'completionContract',
   'limits',limits,'checkpoint',o.checkpoint,'releaseSha',p_release,'snapshotHash',o.snapshot_hash,'delivery',plan,
   'deliveryAuthorization',jsonb_build_object('kind','delivery-authorization-v1','proposalId',o.id,'rootApprovalId',fresh_id,
     'ordinal',1,'sequence',1,'maxDispatches',(plan#>>'{native,maxDispatches}')::integer,'windowSeconds',(n->>'durationSeconds')::bigint,
     'planDigest',encode(sha256(convert_to(project_canonical(plan),'UTF8')),'hex'),'transactionId',txid_current()::text))
  ||case when a.developer_authority ? 'originalTaskId' then jsonb_build_object('originalTaskId',a.developer_authority->'originalTaskId') else '{}'::jsonb end;
 insert into benchmark_native_spending_approvals(id,owner_id,actor_id,chat_id,trial_id,account_id,repository,model,protocol_digest,max_tokens,deadline,project_id,mission_assignment_id,task_id,developer_authority,previous_developer_approval_id,developer_proposal_id)
 values(fresh_id,p_owner,a.actor_id,a.chat_id,null,a.account_id,a.repository,a.model,a.protocol_digest,(n->>'cumulativeTokens')::bigint,deadline,a.project_id,p_task,p_task,authority,a.id,o.id)
 returning * into fresh;
 insert into benchmark_lifecycle_decisions(proposal_id,owner_id,decision,developer_approval_id) values(o.id,p_owner,'approved',fresh.id);
 applied:=public.developer_apply_delivery_terms(fresh,o,p_release);
 update benchmark_execution_grants set stopped_at=coalesce(stopped_at,clock_timestamp()) where account_id=a.account_id and stopped_at is null;
 update agent_tasks set status='dispatching',external=(external-'developerDispatchSince'-'developerReleaseSha')||jsonb_build_object('developerApprovalId',fresh.id,'lifecycleProposalId',o.id),updated_at=now() where id=p_task;
 update mission_assignments set status='waiting_external',lease=null,lease_until=null,available_at=now(),updated_at=now() where id=p_task;
 update agent_missions set status='running',updated_at=now() where id=mission;
 -- The stall clock starts afresh with the owner's commit.
 update work_projects set status='running',lease=null,lease_until=null,impediment=null,progress_since=clock_timestamp(),
  detail='Owner delivery authorization committed; original Developer task awaiting verified continuation.',updated_at=now() where id=a.project_id;
 if to_regprocedure('public.project_org_supersede_exceptions(uuid)') is not null then
  execute 'select public.project_org_supersede_exceptions($1)' into superseded using a.project_id;
 end if;
 insert into project_events(project_id,event,data) values(a.project_id,'lifecycle_amendment_authorized',jsonb_build_object(
  'ownerId',p_owner,'proposalId',o.id,'taskId',p_task,'approvalId',fresh.id,'previousApprovalId',a.id,'limits',limits,
  'authorization','delivery-authorization-v1','windowId',fresh.id,'windowSeconds',n->'durationSeconds','projectDeadline',deadline,
  'priorProject',s->'snapshot'->'project','applied',applied,'supersededExceptions',superseded));
 -- Nothing may be authorized that is not guaranteed. A shortage that only
 -- waits for routine price re-verification does not void the decision.
 capacity:=public.developer_delivery_capacity(p_task);
 if exists(select 1 from jsonb_array_elements(capacity->'shortages') x where coalesce((x->>'transient')::boolean,false) is false) then
  raise exception 'DELIVERY_CAPACITY_NOT_GUARANTEED: %',capacity-'plan';
 end if;
 return jsonb_build_object('state','approved','proposalId',o.id,'approvalId',fresh.id,'authorityKind','ordinary-developer',
  'deadline',deadline,'windowEndsAt',floor(extract(epoch from deadline)*1000)::bigint,'capacity',capacity-'plan');
end $function$;

revoke all on function public.project_org_delivery_amendment_allowed(jsonb,jsonb) from public,anon,authenticated;
revoke all on function public.developer_apply_delivery_terms(public.benchmark_native_spending_approvals,public.benchmark_lifecycle_proposals,text) from public,anon,authenticated,service_role;

commit;
