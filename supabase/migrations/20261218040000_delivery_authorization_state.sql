begin;

-- General delivery authorization, part 1: the supersession ledger, the
-- read-only ledger state every later function shares, and a lifecycle
-- snapshot whose hash covers only material facts. Nothing here refers to a
-- particular project, task, run or price: every number is read from the
-- ledgers of the task that is passed in.

-- A proposal row is immutable. Replacing one is recorded as a new immutable
-- row here, so exactly one undecided, unexpired, unsuperseded proposal can be
-- live for a project.
create table if not exists public.benchmark_lifecycle_supersessions(
 proposal_id text primary key references public.benchmark_lifecycle_proposals(id),
 superseded_by text not null references public.benchmark_lifecycle_proposals(id),
 project_id uuid not null references public.work_projects(id),
 task_id uuid not null references public.agent_tasks(id),
 reason text not null check (reason in ('material_change')),
 created_at timestamptz not null default clock_timestamp(),
 check (proposal_id<>superseded_by)
);
create index if not exists benchmark_lifecycle_supersessions_successor on public.benchmark_lifecycle_supersessions(superseded_by);
create index if not exists benchmark_lifecycle_proposals_project_created on public.benchmark_lifecycle_proposals(project_id,created_at desc);
alter table public.benchmark_lifecycle_supersessions enable row level security;
revoke all on table public.benchmark_lifecycle_supersessions from public,anon,authenticated;
grant select on table public.benchmark_lifecycle_supersessions to service_role;
create or replace function public.benchmark_lifecycle_supersession_immutable()
 returns trigger language plpgsql set search_path to 'public','pg_temp' as $function$
begin raise exception 'Proposal supersession records are immutable'; end $function$;
drop trigger if exists lifecycle_supersession_immutable on public.benchmark_lifecycle_supersessions;
create trigger lifecycle_supersession_immutable before delete or update on public.benchmark_lifecycle_supersessions
 for each row execute function public.benchmark_lifecycle_supersession_immutable();
drop trigger if exists lifecycle_supersession_no_truncate on public.benchmark_lifecycle_supersessions;
create trigger lifecycle_supersession_no_truncate before truncate on public.benchmark_lifecycle_supersessions
 for each statement execute function public.benchmark_lifecycle_supersession_immutable();

-- Platform bounds that existing guards already enforce. They are repeated in
-- one place so the proposal validator, the terms and the server-side planner
-- read the same values.
create or replace function public.developer_delivery_platform()
 returns jsonb language sql immutable set search_path to 'public','pg_temp' as $function$
 select jsonb_build_object(
  'maxCumulativeTokens',10000000,'maxCalls',10000,'minDurationSeconds',60,'maxDurationSeconds',31536000,
  'maxReservationTokens',120000,'maxProjectTokens',10000000,'maxDispatches',50,'maxAuthorityChainLength',200,'managementMissionTokens',60000,
  'maxLedgerMicrousdPerMillion','28000000','organizationCeilingCapMicrousd','1000000000',
  'proposalValiditySeconds',jsonb_build_object('min',259200,'max',2592000),'priceFreshnessSeconds',86400);
$function$;

-- Verified registry prices by role. VALUES only: verification timestamps are
-- deliberately excluded, so a routine re-verification never changes a hash.
-- The ledger price is the one every admission guard charges: the greater of
-- the input and output price.
create or replace function public.developer_delivery_prices(p_model text,p_project uuid)
 returns jsonb language plpgsql stable set search_path to 'public','pg_temp' as $function$
declare account jsonb; top jsonb; observed jsonb; top_ledger text;
begin
 select jsonb_build_object('provider',r.provider_name,'model',r.model_id,
   'inputMicrousdPerMillion',trunc(r.pricing_input_per_1m*1000000)::text,
   'outputMicrousdPerMillion',trunc(r.pricing_output_per_1m*1000000)::text,
   'ledgerMicrousdPerMillion',trunc(greatest(r.pricing_input_per_1m,r.pricing_output_per_1m)*1000000)::text)
 into account from model_registry r where r.provider_name='openai' and r.model_id=p_model
  and r.pricing_status='verified' and r.pricing_input_per_1m is not null and r.pricing_output_per_1m is not null
  and greatest(r.pricing_input_per_1m,r.pricing_output_per_1m)>0;
 if account is null then return null; end if;
 -- Management turns are routed among every verified high-tier model, so the
 -- maximum is the dearest eligible model, not a named one.
 select jsonb_build_object('provider',r.provider_name,'model',r.model_id,
   'inputMicrousdPerMillion',trunc(r.pricing_input_per_1m*1000000)::text,
   'outputMicrousdPerMillion',trunc(r.pricing_output_per_1m*1000000)::text,
   'ledgerMicrousdPerMillion',trunc(greatest(r.pricing_input_per_1m,r.pricing_output_per_1m)*1000000)::text)
 into top from model_registry r where r.provider_name in ('openai','anthropic') and r.reasoning_tier='high'
  and r.capability_status='verified' and r.is_active and r.routing_eligibility='verified' and r.pricing_status='verified'
  and r.pricing_input_per_1m is not null and r.pricing_output_per_1m is not null
 order by greatest(r.pricing_input_per_1m,r.pricing_output_per_1m) desc,r.provider_name,r.model_id limit 1;
 select jsonb_build_object('provider',r.provider_name,'model',r.model_id,
   'inputMicrousdPerMillion',trunc(r.pricing_input_per_1m*1000000)::text,
   'outputMicrousdPerMillion',trunc(r.pricing_output_per_1m*1000000)::text,
   'ledgerMicrousdPerMillion',trunc(greatest(r.pricing_input_per_1m,r.pricing_output_per_1m)*1000000)::text)
 into observed from model_registry r where r.provider_name in ('openai','anthropic') and r.reasoning_tier='high'
  and r.capability_status='verified' and r.is_active and r.routing_eligibility='verified' and r.pricing_status='verified'
  and r.pricing_input_per_1m is not null and r.pricing_output_per_1m is not null
  and r.provider_name||':'||r.model_id=(
   select c.model from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id
   where m.project_id=p_project and m.project_kind='management' and c.status='completed' and coalesce(c.actual_tokens,0)>0
   group by c.model order by count(*) desc,c.model limit 1);
 top_ledger:=top->>'ledgerMicrousdPerMillion';
 return jsonb_build_object(
  'native',jsonb_build_object('expected',account,'maximum',account-'inputMicrousdPerMillion'-'outputMicrousdPerMillion'),
  'completion',jsonb_build_object('expected',account,'maximum',account-'inputMicrousdPerMillion'-'outputMicrousdPerMillion'),
  'assessment',jsonb_build_object('expected',account,'maximum',account-'inputMicrousdPerMillion'-'outputMicrousdPerMillion'),
  'management',case when top is null then null else jsonb_build_object('expected',coalesce(observed,top),
    'maximum',top-'inputMicrousdPerMillion'-'outputMicrousdPerMillion') end);
end $function$;

-- Tokens a node subtree has consumed, exactly as project_org_call_guard counts them.
create or replace function public.developer_delivery_node_used(p_node uuid)
 returns bigint language sql stable set search_path to 'public','pg_temp' as $function$
 with recursive tree(id,agent_id,project_id) as (
  select n.id,n.agent_id,n.project_id from project_organization_nodes n where n.id=p_node
  union all select x.id,x.agent_id,x.project_id from project_organization_nodes x join tree t on x.parent_id=t.id)
 select (coalesce((select sum(case when c.status='completed' and c.actual_tokens=0 then 0
     else greatest(c.reserved_tokens,coalesce(c.actual_tokens,0)) end)
   from mission_calls c join project_organization_assignments b on b.assignment_id=c.job_id
   where b.node_id in (select id from tree)),0)
  +coalesce((select sum(greatest(c.reserved_tokens,coalesce(c.actual_tokens,0)))
   from benchmark_budget_calls c join benchmark_budget_accounts a on a.id=c.account_id
   join mission_assignments j on j.id=a.developer_task_id
   where a.developer_project_id=(select project_id from tree limit 1) and c.legacy_mission_call_id is null
    and j.agent_id in (select agent_id from tree)),0))::bigint;
$function$;

-- Tokens a worker contract has consumed, exactly as project_smart_admit counts them.
create or replace function public.developer_delivery_contract_used(p_contract uuid)
 returns bigint language sql stable set search_path to 'public','pg_temp' as $function$
 select coalesce(sum(tokens),0)::bigint from (
  select case when mc.status='completed' and mc.actual_tokens=0 then 0
    else greatest(mc.reserved_tokens,coalesce(mc.actual_tokens,0)) end tokens
  from mission_calls mc join project_worker_admissions b on b.assignment_id=mc.job_id where b.contract_id=p_contract
  union all
  select greatest(bc.reserved_tokens,coalesce(bc.actual_tokens,0)) from benchmark_budget_calls bc
  join benchmark_budget_accounts ba on ba.id=bc.account_id
  join project_worker_admissions b on b.assignment_id=ba.developer_task_id
  where b.contract_id=p_contract and bc.legacy_mission_call_id is null) usage;
$function$;

-- Monetary exposure the organization ceiling is charged with, exactly as
-- project_org_call_guard totals it.
create or replace function public.developer_delivery_organization_exposure(p_project uuid)
 returns numeric language sql stable set search_path to 'public','pg_temp' as $function$
 select coalesce((select sum(c.organization_exposure_microusd) from mission_calls c
   join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=p_project),0)
  +coalesce((select sum(e.exposure_microusd) from benchmark_dollar_exposures e
   join benchmark_budget_calls c on c.id=e.call_id join benchmark_budget_accounts a on a.id=c.account_id
   where a.developer_project_id=p_project and c.legacy_mission_call_id is null),0);
$function$;

-- Every ledger that can deny a call of this task's delivery, with its current
-- level and what it has already consumed. Read-only; no plan is involved.
create or replace function public.developer_delivery_state(p_task uuid)
 returns jsonb language plpgsql stable set search_path to 'public','pg_temp' as $function$
declare a benchmark_native_spending_approvals; acct benchmark_budget_accounts; j mission_assignments;
 m agent_missions; p work_projects; au project_organization_authority; w project_work_packages;
 t_node uuid; held bigint; exposure numeric; organization jsonb; nodes jsonb; contracts jsonb;
 window_decision uuid; window_release text; conflicts jsonb; floor_seconds bigint; authorized_at timestamptz;
begin
 select x.* into a from benchmark_native_spending_approvals x where x.task_id=p_task and x.developer_authority is not null
  and not exists(select 1 from benchmark_native_spending_approvals c where c.previous_developer_approval_id=x.id);
 if a.id is null then return null; end if;
 select * into acct from benchmark_budget_accounts where id=a.account_id;
 select * into j from mission_assignments where id=p_task;
 select * into m from agent_missions where id=j.mission_id;
 select * into p from work_projects where id=m.project_id;
 if acct.id is null or m.id is null or p.id is null or p.id is distinct from a.project_id then return null; end if;
 select coalesce(sum(reserved_tokens),0) into held from benchmark_budget_calls
  where account_id=acct.id and state in ('reserved','unresolved');
 select coalesce(sum(e.exposure_microusd),0) into exposure from benchmark_dollar_exposures e where e.account_id=acct.id;
 if p.organization_version=1 then
  select * into au from project_organization_authority where project_id=p.id;
  select x.node_id into t_node from project_organization_assignments x where x.assignment_id=p_task;
  select x.* into w from project_work_packages x join project_work_package_attempts t on t.package_id=x.id
   where t.mission_id=m.id and x.project_id=p.id order by t.attempt desc limit 1;
  -- The assessment that follows this authorization starts at its owner decision.
  select x.created_at into authorized_at from benchmark_native_spending_approvals x
   where x.id=nullif(a.developer_authority#>>'{deliveryAuthorization,rootApprovalId}','')::uuid;
  with recursive native_set(id,parent_id) as (
    select n.id,n.parent_id from project_organization_nodes n where n.id=t_node
    union select n.id,n.parent_id from project_organization_nodes n join native_set s on n.id=s.parent_id),
   completion_set(id,parent_id) as (
    select n.id,n.parent_id from project_organization_nodes n where n.project_id=p.id and (n.id in (w.writer_id,w.reviewer_id)
     or n.id in (select b.node_id from project_organization_assignments b join mission_assignments x on x.id=b.assignment_id
       where x.mission_id=m.id and x.id<>p_task and x.status not in ('completed','cancelled')))
    union select n.id,n.parent_id from project_organization_nodes n join completion_set s on n.id=s.parent_id),
   -- The independent assessment is staffed from the project's appointed
   -- workers: the package's own, the team, or both direct reports.
   assessment_set(id,parent_id) as (
    select n.id,n.parent_id from project_organization_nodes n where n.project_id=p.id and (
      n.id in (select id from native_set) or n.id in (select id from completion_set)
      or (n.kind='worker' and n.status in ('active','accepted') and (n.agent_id=any(p.team)
        or not exists(select 1 from project_organization_nodes g where g.project_id=p.id and g.kind='manager'))))
    union select n.id,n.parent_id from project_organization_nodes n join assessment_set s on n.id=s.parent_id),
   -- Tokens a worker's other contracts still hold. The organization counts
   -- every unspent contract commitment against the worker and its superiors
   -- before it admits a new contract, exactly as
   -- project_worker_unspent_commitments does. Contracts of this work package
   -- are listed with their own rows; contracts of the assessment commissioned
   -- under this authorization draw on the plan's assessment budget.
   commitment(worker_id,tokens) as (
    select c.worker_id,sum(greatest(c.token_limit-developer_delivery_contract_used(c.id),0))
    from project_worker_contracts c where c.project_id=p.id and c.package_id is distinct from w.id
     and not exists(select 1 from mission_assignments tj join agent_missions tm on tm.id=tj.mission_id
       where tj.id=c.target_assignment and tm.project_id=p.id and tm.project_kind='assessment' and tm.created_at>=authorized_at)
    group by c.worker_id),
   line(id,ancestor) as (
    select n.id,n.id from project_organization_nodes n where n.project_id=p.id
    union select l.id,n.parent_id from line l join project_organization_nodes n on n.id=l.ancestor where n.parent_id is not null)
  select coalesce(jsonb_agg(jsonb_build_object('id',n.id,'kind',n.kind,'parentId',n.parent_id,
     'role',case when n.id=t_node then 'worker' when n.parent_id is null then 'root'
       when n.id=w.reviewer_id then 'reviewer' when n.id=w.writer_id then 'writer'
       when n.kind<>'worker' then 'manager' else 'other' end,
     'status',n.status,'tokenLimit',n.token_limit,'usedTokens',developer_delivery_node_used(n.id),
     'committedTokens',coalesce((select sum(c.tokens) from commitment c join line l on l.id=c.worker_id
       where l.ancestor=n.id and c.worker_id in (select id from assessment_set)),0)::bigint,
     'deadline',floor(extract(epoch from n.deadline)*1000)::bigint,
     'native',n.id in (select id from native_set),
     'completion',n.id in (select id from completion_set),
     'assessment',n.id in (select id from assessment_set),
     'management',n.kind<>'worker' and n.id in (select id from native_set)) order by n.depth,n.id),'[]'::jsonb)
  into nodes from project_organization_nodes n where n.project_id=p.id;
  select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'role',c.role,'workerId',c.worker_id,
     'tokenLimit',c.token_limit,'usedTokens',developer_delivery_contract_used(c.id),
     'deadline',floor(extract(epoch from c.deadline)*1000)::bigint,'maxAssignments',c.max_assignments,
     'admissions',(select count(*) from project_worker_admissions x where x.contract_id=c.id),
     'estimateSeconds',case when coalesce(c.contract#>>'{estimate,seconds}','')~'^[0-9]{1,9}$'
       then (c.contract#>>'{estimate,seconds}')::bigint else 0 end) order by c.role,c.id),'[]'::jsonb),
   coalesce(max(case when coalesce(c.contract#>>'{estimate,seconds}','')~'^[0-9]{1,9}$'
       then (c.contract#>>'{estimate,seconds}')::bigint else 0 end),0)
  into contracts,floor_seconds from project_worker_contracts c where c.package_id=w.id and c.project_id=p.id;
  select x.decision_id,x.release_sha into window_decision,window_release from project_execution_windows x
   where x.project_id=p.id order by x.authorized_at desc,x.id limit 1;
  if window_decision is null then
   select d.id into window_decision from project_organization_decisions d
    join project_organization_nodes n on n.id=d.node_id and n.project_id=d.project_id and n.parent_id is null
    where d.project_id=p.id order by d.created_at desc,d.id limit 1;
  end if;
  -- A window row is unique per prior cutoff. A cutoff that already has one
  -- cannot be extended again through the same ledger.
  select coalesce(jsonb_agg(distinct floor(extract(epoch from x.prior_cutoff)*1000)::bigint),'[]'::jsonb) into conflicts
  from project_execution_windows x where x.project_id=p.id and (x.prior_cutoff=p.deadline
   or x.prior_cutoff in (select n.deadline from project_organization_nodes n where n.project_id=p.id));
  organization:=jsonb_build_object(
   'authority',case when au.project_id is null then null else jsonb_build_object(
     'ownerId',au.owner_id,'autonomousExecution',au.autonomous_execution,
     'ceilingMicrousd',trunc(au.ceiling_microusd)::text,'perCallMicrousd',trunc(au.per_call_microusd)::text,
     'heldExposureMicrousd',ceil(developer_delivery_organization_exposure(p.id))::text) end,
   'taskNodeId',t_node,'nodes',nodes,
   'package',case when w.id is null then null else jsonb_build_object('id',w.id,'status',w.status,
     'managerId',w.manager_id,'workerId',w.worker_id,'writerId',w.writer_id,'reviewerId',w.reviewer_id,
     'tokenLimit',w.token_limit,'usedTokens',(project_package_usage(w.id)->>'tokens')::bigint,
     'ceilingMicrousd',trunc(w.ceiling_microusd)::text,
     'usedMicrousd',ceil((project_package_usage(w.id)->>'cost')::numeric)::text,
     'deadline',floor(extract(epoch from w.deadline)*1000)::bigint) end,
   'contracts',coalesce(contracts,'[]'::jsonb),'smartEstimateFloorSeconds',coalesce(floor_seconds,0),
   'window',jsonb_build_object('decisionId',window_decision,'priorReleaseSha',window_release,'usedPriorCutoffs',conflicts));
 end if;
 return jsonb_build_object(
  'account',jsonb_build_object('id',acct.id,'approvalId',a.id,'model',a.model,'limits',a.developer_authority->'limits',
   'maxTokens',a.max_tokens,'deadline',floor(extract(epoch from a.deadline)*1000)::bigint,
   'spentTokens',acct.spent_tokens,'heldTokens',held,'exposureMicrousd',ceil(exposure)::text,
   'perCallMicrousd',a.developer_authority#>>'{limits,perCallMicrousd}',
   'missionCalls',(select count(*) from mission_calls c join mission_assignments x on x.id=c.job_id where x.mission_id=m.id),
   'missionTokens',greatest(m.actual_tokens,m.reserved_tokens)),
  'mission',jsonb_build_object('id',m.id,'deadline',floor(extract(epoch from m.deadline)*1000)::bigint),
  'project',jsonb_build_object('id',p.id,'organizationVersion',p.organization_version,
   'tokenAllowance',p.token_allowance,
   'usedTokens',(select coalesce(sum(greatest(x.actual_tokens,x.reserved_tokens)),0) from agent_missions x where x.project_id=p.id),
   'maxMissions',p.max_missions,
   'missions',greatest((select count(*) from agent_missions x where x.project_id=p.id),
     (select count(*) from project_runs x where x.project_id=p.id)),
   'maxCycles',p.max_cycles,'cycles',p.cycles,
   'deadline',floor(extract(epoch from p.deadline)*1000)::bigint),
  'organization',organization);
end $function$;

-- Settled history the planner sizes the remaining work from. Facts only.
create or replace function public.developer_delivery_history(p_task uuid)
 returns jsonb language sql stable set search_path to 'public','pg_temp' as $function$
 with job as (select j.id,j.mission_id,m.project_id from mission_assignments j join agent_missions m on m.id=j.mission_id where j.id=p_task),
 calls as (
  select c.*,x.id=p_task as native,m.project_kind,m.id as mission
  from mission_calls c join mission_assignments x on x.id=c.job_id join agent_missions m on m.id=x.mission_id
  where m.project_id=(select project_id from job)),
 usage as (
  select b.legacy_mission_call_id call_id,
   case when coalesce(b.provider_usage->>'input_tokens','')~'^[0-9]{1,12}$' then (b.provider_usage->>'input_tokens')::bigint else 0 end input_tokens,
   case when coalesce(b.provider_usage->>'output_tokens','')~'^[0-9]{1,12}$' then (b.provider_usage->>'output_tokens')::bigint else 0 end output_tokens
  from benchmark_budget_calls b where b.legacy_mission_call_id in (select id from calls)),
 stage as (
  select case when c.native then 'native' when c.mission=(select mission_id from job) then 'completion'
    when c.project_kind='management' then 'management' when c.project_kind='assessment' then 'assessment' else null end as stage,c.*
  from calls c)
 select jsonb_build_object(
  'native',(select jsonb_build_object('calls',count(*),'reservedTokens',coalesce(sum(s.reserved_tokens),0),
     'actualTokens',coalesce(sum(s.actual_tokens),0),'peakReservedTokens',coalesce(max(s.reserved_tokens),0),
     'peakActualTokens',coalesce(max(s.actual_tokens),0),
     'inputTokens',coalesce(sum(u.input_tokens),0),'outputTokens',coalesce(sum(u.output_tokens),0))
    from stage s left join usage u on u.call_id=s.id where s.stage='native')
   ||jsonb_build_object('runs',(select coalesce(jsonb_agg(jsonb_build_object('executionEpoch',r.execution_epoch,'calls',r.calls,
       'reservedTokens',r.reserved,'actualTokens',r.actual,'peakReservedTokens',r.peak) order by r.execution_epoch),'[]'::jsonb)
     from (select g.execution_epoch,count(*) calls,coalesce(sum(s.reserved_tokens),0) reserved,
        coalesce(sum(s.actual_tokens),0) actual,coalesce(max(s.reserved_tokens),0) peak
       from stage s join benchmark_execution_grants g on g.id=s.lease where s.stage='native' group by g.execution_epoch) r)),
  'completion',(select jsonb_build_object('calls',count(*),'reservedTokens',coalesce(sum(s.reserved_tokens),0),
     'actualTokens',coalesce(sum(s.actual_tokens),0),'peakCallReservedTokens',coalesce(max(s.reserved_tokens),0),
     'peakActualTokens',coalesce(max(s.actual_tokens),0)) from stage s where s.stage='completion'),
  'assessment',(select jsonb_build_object('calls',count(*),'reservedTokens',coalesce(sum(s.reserved_tokens),0),
     'actualTokens',coalesce(sum(s.actual_tokens),0),'peakCallReservedTokens',coalesce(max(s.reserved_tokens),0),
     'peakActualTokens',coalesce(max(s.actual_tokens),0)) from stage s where s.stage='assessment'),
  'management',(select jsonb_build_object('missions',count(*),'paidMissions',count(*) filter (where t.calls>0),
     'calls',coalesce(sum(t.calls),0),'reservedTokens',coalesce(sum(t.reserved),0),'actualTokens',coalesce(sum(t.actual),0),
     'peakMissionTokens',coalesce(max(greatest(t.reserved,t.actual)),0),'peakMissionActualTokens',coalesce(max(t.actual),0),
     'peakMissionCalls',coalesce(max(t.calls),0),'peakCallReservedTokens',coalesce(max(t.peak),0),
     'lastModel',(select s.model from stage s where s.stage='management' and s.status='completed' and coalesce(s.actual_tokens,0)>0
        order by s.created_at desc,s.id desc limit 1))
    from (select m.id,count(s.id) calls,coalesce(sum(s.reserved_tokens),0) reserved,coalesce(sum(s.actual_tokens),0) actual,
        coalesce(max(s.reserved_tokens),0) peak
      from agent_missions m left join stage s on s.mission=m.id and s.stage='management'
      where m.project_id=(select project_id from job) and m.project_kind='management' group by m.id) t));
$function$;

-- Lineage of one owner delivery decision, read from the immutable approval.
create or replace function public.developer_delivery_lineage(p_approval uuid)
 returns jsonb language sql stable set search_path to 'public','pg_temp' as $function$
 select case when a.developer_authority#>>'{delivery,kind}'='delivery-plan-v1'
   and a.developer_authority#>>'{deliveryAuthorization,kind}'='delivery-authorization-v1'
  then jsonb_build_object('approvalId',a.id,
   'rootApprovalId',a.developer_authority#>>'{deliveryAuthorization,rootApprovalId}',
   'rootProposalId',a.developer_authority#>>'{deliveryAuthorization,proposalId}',
   'ordinal',(a.developer_authority#>>'{deliveryAuthorization,ordinal}')::integer,
   'sequence',(a.developer_authority#>>'{deliveryAuthorization,sequence}')::integer,
   'maxDispatches',(a.developer_authority#>>'{delivery,native,maxDispatches}')::integer,
   'windowSeconds',(a.developer_authority#>>'{delivery,window,seconds}')::bigint,
   'plan',a.developer_authority->'delivery') else null end
 from benchmark_native_spending_approvals a where a.id=p_approval;
$function$;

-- The single live proposal of a project: undecided, unexpired, unsuperseded.
create or replace function public.developer_delivery_live_proposal(p_project uuid)
 returns text language sql stable set search_path to 'public','pg_temp' as $function$
 select o.id from benchmark_lifecycle_proposals o where o.project_id=p_project and o.expires_at>clock_timestamp()
  and o.proposal->>'authorization'='delivery-authorization-v1'
  and not exists(select 1 from benchmark_lifecycle_decisions d where d.proposal_id=o.id)
  and not exists(select 1 from benchmark_lifecycle_supersessions x where x.proposal_id=o.id)
 order by o.created_at desc,o.id limit 1;
$function$;

-- The authoritative snapshot. Existing readers keep every field they use.
-- snapshotHash now covers a stable projection only: binding, approval
-- identity and limits, account and call totals, grant essentials, price
-- values, the organization allocations the terms read, and the checkpoint
-- identity. Leases, timestamps of routine upkeep and status prose never
-- enter it, so an untouched position always hashes the same.
create or replace function public.developer_lifecycle_snapshot(p_task uuid)
 returns jsonb language plpgsql security definer set search_path to 'public' as $function$
declare a benchmark_native_spending_approvals;acct benchmark_budget_accounts;g benchmark_execution_grants;
 s jsonb;limits jsonb;position jsonb;snapshot jsonb;calls jsonb;exposures jsonb;grants jsonb;pricing jsonb;
 held bigint;committed numeric;outstanding numeric;counted bigint;
 ledger_state jsonb;prices jsonb;stable jsonb;lineage jsonb;context jsonb;receipt jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into a from benchmark_native_spending_approvals x where task_id=p_task and developer_authority is not null
  and not exists(select 1 from benchmark_native_spending_approvals child where child.previous_developer_approval_id=x.id) for update;
 if a.id is null then raise exception 'Ordinary execution authority unavailable';end if;
 s:=developer_task_binding(a.owner_id,p_task);
 select * into acct from benchmark_budget_accounts where id=a.account_id for update;
 select * into g from benchmark_execution_grants where developer_approval_id=a.id;
 limits:=a.developer_authority->'limits';
 if acct.id is null or acct.arm<>'developer' or acct.developer_task_id is distinct from p_task or acct.developer_project_id is distinct from a.project_id
  or not developer_validate_limits(limits) or a.developer_authority->'binding' is distinct from s->'binding'
  or a.developer_authority->'completionContract' is distinct from s->'project'->'completion_contract'
  then raise exception 'Ordinary resource binding unavailable';end if;
 select coalesce(jsonb_agg(to_jsonb(c) order by id),'[]') into calls from benchmark_budget_calls c where account_id=acct.id;
 select coalesce(jsonb_agg(to_jsonb(e) order by call_id),'[]') into exposures from benchmark_dollar_exposures e where account_id=acct.id;
 select coalesce(jsonb_agg(to_jsonb(x)-'token_digest' order by id),'[]') into grants from benchmark_execution_grants x where account_id=acct.id;
 if jsonb_array_length(calls)>2000 or jsonb_array_length(exposures)<>jsonb_array_length(calls)
  or exists(select 1 from benchmark_budget_calls c left join benchmark_dollar_exposures e on e.call_id=c.id and e.account_id=c.account_id where c.account_id=acct.id and e.call_id is null)
  or acct.spent_tokens<>(select coalesce(sum(actual_tokens),0) from benchmark_budget_calls where account_id=acct.id and state='settled')
  then raise exception 'Ordinary accounting evidence incomplete';end if;
 select count(*) into counted from mission_calls c join mission_assignments j on j.id=c.job_id where j.mission_id=(s->'mission'->>'id')::uuid;
 if counted<>(s->'mission'->>'calls')::bigint+(s->'mission'->>'routing_calls')::bigint then raise exception 'Ordinary call counters inconsistent';end if;
 select coalesce(sum(reserved_tokens),0) into held from benchmark_budget_calls where account_id=acct.id and state in ('reserved','unresolved');
 select coalesce(sum(exposure_microusd) filter(where c.state='settled'),0),coalesce(sum(exposure_microusd) filter(where c.state<>'settled'),0)
 into committed,outstanding from benchmark_dollar_exposures e join benchmark_budget_calls c on c.id=e.call_id where e.account_id=acct.id;
 position:=jsonb_build_object('cumulativeTokens',a.max_tokens,'developmentTokens',(limits->>'developmentTokens')::bigint,
  'developmentCalls',(limits->>'developmentCalls')::integer,'completionTokens',(limits->>'completionTokens')::bigint,
  'completionCalls',(limits->>'completionCalls')::integer,'assessmentTokens',(limits->>'assessmentTokens')::bigint,
  'assessmentCalls',(limits->>'assessmentCalls')::integer,'assessmentConsumedCalls',0,
  'accountEncumberedTokens',acct.spent_tokens+held,'developmentEncumberedTokens',greatest((s->'mission'->>'actual_tokens')::bigint,(s->'mission'->>'reserved_tokens')::bigint),
  'developmentConsumedCalls',counted,'committedMicrousd',committed::text,'outstandingMicrousd',outstanding::text,
  'ceilingMicrousd',limits->>'ceilingMicrousd','expiresAt',floor(extract(epoch from least(a.deadline,(s->'project'->>'deadline')::timestamptz,g.deadline))*1000)::bigint);
 select jsonb_build_object('status',pricing_status,'source','verified_model_registry','serviceTier','default',
  'verifiedAt',floor(extract(epoch from pricing_verified_at)*1000)::bigint,'inputUsdPerMillion',pricing_input_per_1m::text,'outputUsdPerMillion',pricing_output_per_1m::text)
 into pricing from model_registry where provider_name='openai' and model_id=a.model;
 snapshot:=s||jsonb_build_object('approval',to_jsonb(a),'account',to_jsonb(acct),'calls',calls,'exposures',exposures,'grants',grants,'pricing',pricing,'position',position);
 ledger_state:=public.developer_delivery_state(p_task);
 prices:=public.developer_delivery_prices(a.model,a.project_id);
 lineage:=public.developer_delivery_lineage(a.id);
 receipt:=s->'task'->'external'->'receipt';
 stable:=jsonb_build_object('version','lifecycle-stable-snapshot-v1',
  'binding',jsonb_build_object('taskId',p_task,'projectId',a.project_id,'scopeHash',a.developer_authority->>'scopeHash',
    'baselineSha',s->'binding'->>'baselineSha','contractHash',s->'binding'->>'contractHash'),
  'approval',jsonb_build_object('id',a.id,'limits',limits,'maxTokens',a.max_tokens,'model',a.model,
    'deadline',floor(extract(epoch from a.deadline)*1000)::bigint,
    'consumed',a.consumed_at is not null,'revoked',a.revoked_at is not null,
    'delivery',case when lineage is null then null else lineage-'plan' end),
  'account',jsonb_build_object('id',acct.id,'spentTokens',acct.spent_tokens,'heldTokens',held,'frozen',acct.frozen_at is not null),
  'calls',jsonb_build_object('count',jsonb_array_length(calls),
    'unsettled',(select count(*) from benchmark_budget_calls c where c.account_id=acct.id and c.state<>'settled')),
  'exposure',jsonb_build_object('committedMicrousd',committed::text,'outstandingMicrousd',outstanding::text),
  'grant',case when g.id is null then null else jsonb_build_object('id',g.id,'executionEpoch',g.execution_epoch,
    'stopped',g.stopped_at is not null,'revoked',g.revoked_at is not null,
    'deadline',floor(extract(epoch from g.deadline)*1000)::bigint) end,
  'grants',jsonb_array_length(grants),
  'prices',prices,'ledgers',ledger_state,
  'checkpoint',jsonb_build_object('runId',a.developer_authority#>>'{checkpoint,runId}',
    'checkpointSha',a.developer_authority#>>'{checkpoint,checkpointSha}',
    'receiptOutcome',receipt->>'outcome','receiptRunId',receipt->>'run_id',
    'dispatchClaimed',exists(select 1 from project_events e where e.project_id=a.project_id
      and e.event='developer_native_dispatch_claimed' and e.data->>'approvalId'=a.id::text)));
 context:=jsonb_build_object('version','delivery-context-v1','platform',public.developer_delivery_platform(),
  'account',ledger_state->'account','mission',ledger_state->'mission','project',ledger_state->'project',
  'organization',case when ledger_state->'organization' is null or ledger_state->'organization'='null'::jsonb then null
   else (ledger_state->'organization')||jsonb_build_object('project',ledger_state->'project',
    'exceptions',(select jsonb_build_object('unresolved',count(*) filter (where e.status<>'resolved'),
       'requiringManagement',count(*) filter (where e.status='open' and exists(select 1 from project_organization_nodes n
         where n.id=e.owner_id and n.kind<>'worker')))
      from project_organization_exceptions e where e.project_id=a.project_id)) end,
  'history',public.developer_delivery_history(p_task),'prices',prices,
  'checkpoint',stable->'checkpoint');
 return jsonb_build_object('authorityKind','ordinary-developer','snapshot',snapshot,
  'snapshotHash',encode(sha256(convert_to(project_canonical(stable),'UTF8')),'hex'),
  'stable',stable,'deliveryContext',context,
  'delivery',case when lineage is null then null else lineage end,
  'liveProposalId',public.developer_delivery_live_proposal(a.project_id),
  'ownerId',a.owner_id,'actorId',a.actor_id,'chatId',a.chat_id,'accountId',acct.id,'approvalId',a.id,'missionId',s->'mission'->>'id',
  'binding',jsonb_build_object('taskId',p_task,'projectId',a.project_id,'scopeHash',a.developer_authority->>'scopeHash','baselineSha',s->'binding'->>'baselineSha','contractHash',s->'binding'->>'contractHash'),
  'scope',jsonb_build_object('specification',s->'project'->'spec','completionContract',s->'project'->'completion_contract'),
  'acceptance',s->'binding'->'contract','position',position,'originalWindowSeconds',(limits->>'durationSeconds')::integer,
  'revoked',a.revoked_at is not null or g.revoked_at is not null,'frozen',acct.frozen_at is not null,
  'grantRenewable',g.id is not null,'expiredUnusedRenewal',null,'model',a.model,'pricing',pricing,'exposureMicrousd',(committed+outstanding)::text);
end $function$;

revoke all on function public.developer_delivery_platform() from public,anon,authenticated;
revoke all on function public.developer_delivery_prices(text,uuid) from public,anon,authenticated;
revoke all on function public.developer_delivery_node_used(uuid) from public,anon,authenticated;
revoke all on function public.developer_delivery_contract_used(uuid) from public,anon,authenticated;
revoke all on function public.developer_delivery_organization_exposure(uuid) from public,anon,authenticated;
revoke all on function public.developer_delivery_state(uuid) from public,anon,authenticated;
revoke all on function public.developer_delivery_history(uuid) from public,anon,authenticated;
revoke all on function public.developer_delivery_lineage(uuid) from public,anon,authenticated;
revoke all on function public.developer_delivery_live_proposal(uuid) from public,anon,authenticated;

commit;
