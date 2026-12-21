begin;

-- A negative outcome reaches the manager responsible for the work.
--
-- A verified negative outcome used to stop a covered project, or to repeat
-- without end: a failed final assessment or deployed browser check retried a
-- package that was still accepted and raised the same error on every pass; a
-- repair had no assignment left on its role contracts; a failed lifecycle job
-- or a lifecycle window that ran out had no lawful decision; a refused
-- contracted job was set aside without anyone being told; and a manager whose
-- decisions changed nothing was asked again on every pass.
--
-- Now the database returns the outcome to the manager responsible for it:
-- * A failed final assessment, verified here against its stored review, is
--   reopened by the scheduler itself, before any other decision and in every
--   organization shape: the accepted package that carries the verified head
--   goes back to its manager with findings derived and bounded here, and the
--   manager's reporting line is reactivated where a node of it was accepted,
--   so that the manager's own session runs within an active line. A failed
--   deployed browser check is reopened the same way from its stored
--   acceptance units. The manager decides one bounded repair with the existing
--   repair_package. The reopen spends no cycle, attempt or usage. When no
--   bounded repair remains the project stops with a named block that resumes
--   when the recorded state changes. The Project Director is not asked about
--   an outcome its package manager decides.
-- * repair_package admits the next assignment of the package's role contracts
--   within what the package already authorises: at most one more assignment,
--   within the package attempt limit; a deadline only later and never beyond
--   the package, worker, manager or project deadline; tokens never raised.
-- * A failed lifecycle job whose calls are all settled has one bounded rerun
--   decision, through the existing governed resource amendment. A failed job
--   that the existing resource correction repairs (a model request refused at
--   admission with its measured shortfall, or a research job stopped locally
--   by its own SMART token authority or an unverified management model) goes
--   to the manager of its contract for that correction. Once the rerun is
--   used, or when the job can be neither rerun nor corrected, the project
--   stops with a named block that resumes on a recorded state change; no
--   management session is started for it.
-- * A lifecycle mission stopped only by its own window is reopened by the
--   manager's governed commissioning, within the project, manager and worker
--   deadlines, with the read-only context ceiling of a running mission.
-- * Lifecycle work that waits for its manager's decision (a rerun, a
--   correction, a window to reopen or a returned assignment), and contracted
--   lifecycle work yet to run, need their reporting line active: the work's
--   worker, its manager and every node above them. Every call of the work and
--   every amendment of its contract is admitted only while each node of that
--   line is active and within its own deadline, and the manager's context
--   lists only the work of active workers. When a node of that line was
--   already accepted (the manager, the worker it certified, or a director
--   above), the line is reactivated within the work's deadlines, as the
--   release reactivates a line for a new contract: its accepted nodes become
--   active, and they and its active nodes lose their acceptance evidence and
--   component submissions, so each parent accepts the component again only
--   after a new submission; the reactivated line is recorded. Work that waits
--   for a decision is reactivated by the scheduler, which asks its manager;
--   work yet to run is reactivated by its own claim, before its admission, and
--   nobody is asked. A line with no accepted node is left as it is.
-- * Work whose assignment no deadline within its reporting line and the
--   project can hold, a node past its own deadline included, is not offered to
--   a manager and its line is not reactivated: when nothing else can be
--   decided or run, the project stops with a named block before any session,
--   and resumes when the recorded state changes.
-- * A manager whose management sessions failed twice is not asked again by
--   this release's attention: the release's own escalation to its parent is
--   decided first, also while the lifecycle mission still runs, and the
--   manager's work yet to run waits for that decision before its line is
--   reactivated; the direct shape stops within its bounded retry authority as
--   before.
-- * A contracted job refused for SMART authority reasons flags its manager
--   once per assignment, reason and contract.
-- * A management session counts as unchanged only when its committed batch
--   was nothing but ready and the recorded state did not change. A manager
--   whose last session was unchanged is skipped, its decision flag kept, until
--   the state changes, the owner acts, or (with standing authorization) the
--   existing recovery interval passes; when no other manager can decide, the
--   project stops with a named block that says which of these applies.
--
-- No limit is raised. Usage stays reserved, metered and settled as before.
-- Every new transition is lease-fenced and recorded. Functions are patched in
-- place; each patch requires its anchor exactly once and is skipped when its
-- marker is present, so applying this file again changes nothing.

do $guard$
begin
 if to_regprocedure('public.mission_claim_refused(uuid,text)') is null
  or to_regprocedure('public.project_standing_resume(uuid,jsonb)') is null
  or position('usage_over_reservation' in pg_get_functiondef(to_regprocedure('public.project_standing_resume(uuid,jsonb)')))=0 then
  raise exception 'Apply the standing recovery precision and claim admission isolation migrations first';
 end if;
end $guard$;

-- Each patch below replaces its anchor, which must occur exactly once.
create function pg_temp.negative_outcome_replace(body text,anchor text,replacement text,what text) returns text
 language plpgsql as $f$
begin
 if anchor is null or length(anchor)=0 or (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 then
  raise exception 'Live definition changed: anchor % is not present exactly once',what;
 end if;
 return replace(body,anchor,replacement);
end $f$;

-- The named stops of this release, recognised by their recorded detail.
create or replace function public.project_org_named_stop_kind(p_detail text)
 returns text language sql immutable set search_path to 'public','pg_temp' as $function$
 select case
  when p_detail like 'Project management made no change to the % work; the next decision waits for a change or %' then 'management_unchanged'
  when p_detail like 'Final package repair unavailable within its bounded authority: %' then 'repair_unavailable'
  when p_detail like 'The same acceptance failure remains after targeted repair. No identical repair was started;%' then 'repair_identical_findings'
  when p_detail like 'The % worker failed before its result could be verified: %' then 'lifecycle_job_failed'
  when p_detail like 'Worker window unavailable within its bounded authority: %' then 'window_unavailable'
  when p_detail like 'Final verified task binding is missing;%' then 'final_binding_missing'
 end
$function$;

-- The lifecycle mission a project is at: its active mission, or the one the
-- active management or organization session is deciding about.
create or replace function public.project_org_lifecycle_mission(p_project uuid)
 returns uuid language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select case when m.id is null then null
  when m.project_kind in ('management','organization_work') then
   case when coalesce(m.project_evidence->>'previousMissionId','') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then (m.project_evidence->>'previousMissionId')::uuid end
  else m.id end
 from public.work_projects p left join public.agent_missions m on m.id=p.active_mission_id and m.project_id=p.id
 where p.id=p_project
$function$;

-- What a management decision can change, as one digest: the lifecycle
-- position, the request and the project's own bounds, the given lifecycle
-- mission with its jobs and the settlement of their calls, and every record a
-- management command writes: packages, contracts, exceptions, organization
-- nodes, plans, dependencies, work, scope grants and closures, each as its
-- whole row. Per-session bookkeeping is left out: decision flags, leases and
-- claim times, the project's status and detail, and the management sessions,
-- their assignments, decisions and events.
create or replace function public.project_org_management_state(p_project uuid,p_mission uuid)
 returns text language plpgsql stable security definer set search_path to 'public','pg_temp' as $function$
declare p public.work_projects; m public.agent_missions;
begin
 select * into p from public.work_projects where id=p_project;
 if p.id is null then return null; end if;
 select * into m from public.agent_missions where id=p_mission and project_id=p.id;
 return md5(jsonb_build_object(
  'phase',p.phase,'milestone',p.milestone_index,'head',p.verified_sha,'scope',p.approved_hash,'cycles',p.cycles,
  'preview',p.preview->>'headSha','request',md5(coalesce(p.objective,'')||coalesce(p.clarifications,'')),
  'bounds',jsonb_build_array(p.deadline,p.max_cycles,p.max_missions,p.token_allowance),
  'mission',case when m.id is null then null else jsonb_build_array(m.id,m.status,m.deadline,m.detail) end,
  'jobs',(select coalesce(jsonb_agg(to_jsonb(j)-'lease'-'lease_until'-'heartbeat_at'-'available_at'-'updated_at' order by j.id),'[]'::jsonb)
   from public.mission_assignments j where j.mission_id=m.id),
  'calls',(select jsonb_build_array(count(*) filter (where mc.status<>'completed' or mc.actual_tokens is null),count(*))
   from public.mission_calls mc join public.mission_assignments j on j.id=mc.job_id where j.mission_id=m.id),
  'settlement',(select count(*) from public.benchmark_budget_calls bc join public.benchmark_budget_accounts ba on ba.id=bc.account_id
   join public.mission_assignments j on j.id=ba.developer_task_id where j.mission_id=m.id and bc.state<>'settled'),
  'packages',(select coalesce(jsonb_agg(jsonb_build_array(to_jsonb(w),
    (select count(*) from public.project_work_package_attempts a where a.package_id=w.id)) order by w.id),'[]'::jsonb)
   from public.project_work_packages w where w.project_id=p.id),
  'contracts',(select coalesce(jsonb_agg(jsonb_build_array(to_jsonb(c),
    (select count(*) from public.project_worker_admissions b where b.contract_id=c.id)) order by c.id),'[]'::jsonb)
   from public.project_worker_contracts c where c.project_id=p.id),
  'exceptions',(select coalesce(jsonb_agg(to_jsonb(e) order by e.id),'[]'::jsonb)
   from public.project_organization_exceptions e where e.project_id=p.id),
  'nodes',(select coalesce(jsonb_agg(to_jsonb(x)-'decision_needed' order by x.id),'[]'::jsonb)
   from public.project_organization_nodes x where x.project_id=p.id),
  'plans',(select coalesce(jsonb_agg(to_jsonb(l)-'updated_at' order by l.node_id),'[]'::jsonb)
   from public.project_organization_plans l join public.project_organization_nodes x on x.id=l.node_id where x.project_id=p.id),
  'dependencies',(select coalesce(jsonb_agg(jsonb_build_array(d.node_id,d.depends_on) order by d.node_id,d.depends_on),'[]'::jsonb)
   from public.project_organization_dependencies d where d.project_id=p.id),
  'work',(select coalesce(jsonb_agg(to_jsonb(o) order by o.id),'[]'::jsonb)
   from public.project_organization_work o where o.project_id=p.id),
  'grants',(select coalesce(jsonb_agg(to_jsonb(g) order by g.node_id,g.scope_hash),'[]'::jsonb)
   from public.project_organization_scope_grants g join public.project_organization_nodes x on x.id=g.node_id where x.project_id=p.id),
  'closures',(select coalesce(jsonb_agg(to_jsonb(c) order by c.created_at,c.decision_id),'[]'::jsonb)
   from public.project_organization_closures c where c.project_id=p.id)
 )::text);
end $function$;

-- A lifecycle mission stopped only because its own window ran out, while its
-- project still runs within its deadline.
create or replace function public.project_org_mission_reopenable(p_mission uuid)
 returns boolean language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select coalesce((select m.status='blocked'
   and m.detail='Mission deadline reached. Inspect partial results; no new work will start.'
   and public.benchmark_effective_mission_deadline_benchmark(m.id)<=now()
   and m.project_kind in ('research','specification','assessment') and m.project_kind=p.phase
   and p.organization_version=1 and p.status='running' and p.deadline>now()
   and not public.project_provider_mode(p.id)
   and not exists(select 1 from public.mission_assignments j where j.mission_id=m.id and j.status='failed')
  from public.agent_missions m join public.work_projects p on p.id=m.project_id where m.id=p_mission),false)
$function$;

-- A failed contracted lifecycle job that may be run once more: every call is
-- settled, the failure is not a contract, authority or policy refusal, and it
-- has not been rerun before.
create or replace function public.project_org_lifecycle_rerun_eligible(p_job uuid)
 returns boolean language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select coalesce((select j.status='failed' and j.lease is null and j.lease_until is null
   and j.role in ('plan','work','compose','review','revise')
   and m.project_kind in ('research','specification','assessment') and m.project_kind=p.phase
   and m.status in ('running','blocked')
   and p.organization_version=1 and p.status='running' and p.deadline>now()
   and not public.project_provider_mode(p.id)
   and exists(select 1 from public.project_worker_contracts c join public.project_worker_admissions a on a.contract_id=c.id and a.assignment_id=j.id
    where c.target_assignment=j.id and c.project_id=p.id and c.package_id is null and c.work_id is null)
   and not exists(select 1 from public.mission_calls mc where mc.job_id=j.id and (mc.status<>'completed' or mc.actual_tokens is null))
   and not exists(select 1 from public.benchmark_budget_calls bc join public.benchmark_budget_accounts ba on ba.id=bc.account_id
    where ba.developer_task_id=j.id and bc.state<>'settled')
   and not exists(select 1 from public.agent_tasks t where t.id=j.id)
   and not coalesce(j.result ? 'managementCommandRejection',false)
   and coalesce(j.result->'admissionDenied','false'::jsonb)<>'true'::jsonb
   and coalesce(j.result->'providerOutcomeUnresolved','false'::jsonb)<>'true'::jsonb
   and coalesce(j.result->>'detail','')||' '||coalesce(j.detail,'') !~ '(SMART |Verified authorized management model and pricing required)'
   and not exists(select 1 from public.project_events e where e.project_id=p.id and e.event='worker_resource_amended'
    and e.data->>'kind'='lifecycle-rerun-v1' and e.data->>'assignmentId'=j.id::text)
  from public.mission_assignments j join public.agent_missions m on m.id=j.mission_id join public.work_projects p on p.id=m.project_id
  where j.id=p_job),false)
$function$;

-- A failed contracted lifecycle job that the existing resource correction
-- repairs through the manager of its contract: a model request refused at
-- admission whose measured shortfall project_worker_request_correction
-- proposes, or a research job stopped locally, before any call, by its own
-- SMART token authority or by an unverified management model. The governed
-- resource amendment admits exactly these.
create or replace function public.project_org_resource_correction_eligible(p_job uuid)
 returns boolean language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select coalesce((select j.status='failed' and j.lease is null and j.lease_until is null
   and j.role in ('plan','work','compose','review','revise')
   and m.project_kind in ('research','specification','assessment') and m.project_kind=p.phase
   and m.status in ('running','blocked')
   and p.organization_version=1 and p.status='running' and p.deadline>now()
   and not public.project_provider_mode(p.id)
   and exists(select 1 from public.project_worker_contracts c where c.target_assignment=j.id and c.project_id=p.id
    and c.package_id is null and c.work_id is null)
   and (public.project_worker_request_correction(j.id) is not null
    or j.role='work' and j.detail in (
      'Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Verified authorized management model and pricing required"}',
      'Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"SMART cumulative token authority exhausted"}')
     and j.result->>'detail'=j.detail
     and not exists(select 1 from public.mission_calls mc where mc.job_id=j.id)
     and not exists(select 1 from public.agent_tasks t where t.id=j.id))
  from public.mission_assignments j join public.agent_missions m on m.id=j.mission_id join public.work_projects p on p.id=m.project_id
  where j.id=p_job),false)
$function$;

-- Why no deadline can hold a piece of lifecycle work, or null when one can:
-- the latest deadline any decision about it may set is the earliest deadline
-- of its reporting line (its worker, the manager responsible for it and every
-- node above them) and of the project, since every call of the work and every
-- amendment of its contract is admitted only while each node of that line is
-- within its own deadline. It must hold the contract's estimate for one
-- assignment; a new contract chooses its own.
create or replace function public.project_org_work_window(p_job uuid,p_contract uuid,p_worker uuid,p_manager uuid)
 returns text language sql stable security definer set search_path to 'public','pg_temp' as $function$
 with recursive line(id) as (select x.id from (values(p_worker),(p_manager)) x(id) where x.id is not null
   union select n.parent_id from line l join public.project_organization_nodes n on n.id=l.id where n.parent_id is not null),
  b as (select j.role,
    least((select min(n.deadline) from line l join public.project_organization_nodes n on n.id=l.id),p.deadline) latest,
    case when coalesce(c.contract->'estimate'->>'seconds','') ~ '^[1-9][0-9]{0,8}$' then (c.contract->'estimate'->>'seconds')::bigint else 0 end needed
   from public.mission_assignments j
   join public.agent_missions m on m.id=j.mission_id
   join public.work_projects p on p.id=m.project_id
   left join public.project_worker_contracts c on c.id=p_contract
   where j.id=p_job)
 select case when b.latest<=now() or extract(epoch from b.latest-now())<b.needed then
   'the '||b.role||' assignment needs '||b.needed||' seconds and the deadlines of its reporting line and of the project leave '
   ||floor(greatest(extract(epoch from b.latest-now()),0))::bigint end
 from b
$function$;

-- Whether the management sessions of a manager failed twice, as the release
-- counts them when it escalates the manager to its parent: failed sessions
-- since the bound restarted, a session whose evidence could not be prepared
-- not counted outside a provider-account trial, and one failure after a
-- recorded recovery resume of the given mission.
create or replace function public.project_org_manager_exhausted(p_project uuid,p_manager uuid,p_mission uuid)
 returns boolean language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select (select count(*) from public.agent_missions s where s.project_id=p_project and s.project_kind='management'
    and s.project_evidence->>'organizationNodeId'=p_manager::text and s.status in ('blocked','stopped')
    and s.created_at>public.project_management_failures_since(p_project,p_manager)
    and (public.project_provider_mode(p_project) or not public.project_management_context_preparation_failed(s.id))
    and s.created_at>=coalesce(r.at,'-infinity'::timestamptz))>=case when r.at is null then 2 else 1 end
 from (select max(e.created_at) at from public.project_events e where e.project_id=p_project and e.event='resume'
   and e.data->>'recovery'='unstarted-research-commissioning' and e.data->>'managerId'=p_manager::text
   and e.data->>'checkpointMissionId'=p_mission::text) r
$function$;

-- Work of one lifecycle mission that waits for a manager's decision, with
-- that manager: a refused contracted assignment until the manager's next
-- session, a failed job with its one rerun available or its resource
-- correction, and unexecuted work of a mission stopped only by its own window.
-- window_limit names why no deadline within its reporting line and the
-- project can hold the assignment's estimate; such work is offered to nobody.
-- exhausted: the manager's management sessions failed twice since its last
-- session that completed a change (once after a recorded recovery resume of
-- this mission), the bound at which the release escalates to the manager's
-- parent.
create or replace function public.project_org_attention_detail(p_mission uuid)
 returns table(manager_id uuid,assignment_id uuid,reason text,window_limit text,exhausted boolean)
 language sql stable security definer set search_path to 'public','pg_temp' as $function$
 with candidate(manager_id,assignment_id,reason,contract_id) as (
  select r.manager_id,r.assignment_id,'returned_assignment'::text,c.id from (
   select distinct on (j.id) j.id assignment_id,ev.created_at,ev.data->>'contractId' contract_id,ev.data->>'contractHash' contract_hash,
    case when coalesce(ev.data->>'managerId','') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (ev.data->>'managerId')::uuid end manager_id,
    m.project_id
   from public.mission_assignments j
   join public.agent_missions m on m.id=j.mission_id
   join public.project_events ev on ev.project_id=m.project_id and ev.event='assignment_returned_to_manager' and ev.data->>'assignmentId'=j.id::text
   where j.mission_id=p_mission and j.status in ('queued','waiting_external') and j.lease is null
   order by j.id,ev.created_at desc,ev.id desc) r
  join public.project_worker_contracts c on c.id::text=r.contract_id
  where r.manager_id is not null
   and encode(sha256(convert_to(public.project_canonical(c.contract),'UTF8')),'hex')=r.contract_hash
   and not exists(select 1 from public.agent_missions s where s.project_id=r.project_id and s.project_kind='management'
    and s.project_evidence->>'organizationNodeId'=r.manager_id::text and s.created_at>r.created_at)
  union all
  select c.manager_id,j.id,'lifecycle_rerun',c.id from public.mission_assignments j
   join public.project_worker_contracts c on c.target_assignment=j.id
   where j.mission_id=p_mission and j.status='failed' and public.project_org_lifecycle_rerun_eligible(j.id)
  union all
  select c.manager_id,j.id,'resource_correction',c.id from public.mission_assignments j
   join public.project_worker_contracts c on c.target_assignment=j.id
   where j.mission_id=p_mission and j.status='failed' and public.project_org_resource_correction_eligible(j.id)
  union all
  select coalesce(c.manager_id,w.parent_id),j.id,'expired_window',c.id from public.mission_assignments j
   left join public.project_worker_contracts c on c.target_assignment=j.id
   left join public.project_organization_assignments b on b.assignment_id=j.id
   left join public.project_organization_nodes w on w.id=b.node_id and w.kind='worker'
   where j.mission_id=p_mission and j.status in ('queued','awaiting_approval') and j.lease is null
    and coalesce(c.manager_id,w.parent_id) is not null and public.project_org_mission_reopenable(p_mission)
 )
 select distinct x.manager_id,x.assignment_id,x.reason,
  -- The work's worker: the worker of its contract, or the worker node its assignment is bound to.
  public.project_org_work_window(j.id,c.id,coalesce(c.worker_id,(select a.node_id from public.project_organization_assignments a
    join public.project_organization_nodes w on w.id=a.node_id and w.kind='worker' where a.assignment_id=j.id order by a.node_id limit 1)),x.manager_id),
  public.project_org_manager_exhausted(m.project_id,x.manager_id,p_mission)
 from candidate x
 join public.mission_assignments j on j.id=x.assignment_id
 join public.agent_missions m on m.id=j.mission_id
 left join public.project_worker_contracts c on c.id=x.contract_id
$function$;

-- Contracted lifecycle work whose reporting line has an accepted node, as it
-- stands for its claim: the manager of its contract, its worker, why no
-- deadline can hold it, whether its manager's sessions failed twice, and
-- whether the parent the release escalates such a manager to is active with
-- its decision open. Its reporting line is its worker, the manager of its
-- contract and every node above them, the line project_org_schedule_hierarchy
-- reactivates for listed work. Read-only.
create or replace function public.project_org_line_hold(p_job uuid)
 returns table(manager_id uuid,worker_id uuid,window_limit text,exhausted boolean,escalated boolean)
 language sql stable security definer set search_path to 'public','pg_temp' as $function$
 with recursive target as (
  select j.id,j.mission_id,p.id project_id,c.id contract_id,c.manager_id,coalesce(
    (select b.node_id from public.project_organization_assignments b join public.project_organization_nodes bound on bound.id=b.node_id
      and bound.kind='worker' and bound.project_id=p.id where b.assignment_id=j.id order by b.node_id limit 1),c.worker_id) worker_id
  from public.mission_assignments j
  join public.agent_missions m on m.id=j.mission_id
  join public.work_projects p on p.id=m.project_id
  join lateral (select x.id,x.manager_id,x.worker_id from public.project_worker_contracts x where x.target_assignment=j.id
    and x.project_id=p.id and x.package_id is null and x.work_id is null order by x.id limit 1) c on true
  where j.id=p_job and j.role in ('plan','work','compose','review','revise')
   and m.project_kind in ('research','specification','assessment') and m.project_kind=p.phase
   and p.organization_version=1 and not public.project_provider_mode(p.id)),
 line(id) as (select s.id from target t cross join lateral (values(t.manager_id),(t.worker_id)) s(id) where s.id is not null
  union select x.parent_id from line l join public.project_organization_nodes x on x.id=l.id where x.parent_id is not null)
 select t.manager_id,t.worker_id,public.project_org_work_window(t.id,t.contract_id,t.worker_id,t.manager_id),
  public.project_org_manager_exhausted(t.project_id,t.manager_id,t.mission_id),
  exists(select 1 from public.project_organization_nodes x join public.project_organization_nodes g on g.id=x.parent_id
   where x.id=t.manager_id and g.status='active' and g.decision_needed)
 from target t
 where exists(select 1 from line l join public.project_organization_nodes x on x.id=l.id where x.status='accepted')
$function$;

-- Contracted work yet to run of a running lifecycle mission whose reporting
-- line has an accepted node.
create or replace function public.project_org_held_work(p_mission uuid)
 returns table(manager_id uuid,assignment_id uuid,worker_id uuid,window_limit text,exhausted boolean,escalated boolean)
 language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select h.manager_id,j.id,h.worker_id,h.window_limit,h.exhausted,h.escalated
 from public.mission_assignments j
 join public.agent_missions m on m.id=j.mission_id and m.status='running'
 join public.work_projects p on p.id=m.project_id and p.active_mission_id=m.id
 cross join lateral public.project_org_line_hold(j.id) h
 where j.mission_id=p_mission and j.status in ('queued','waiting_external') and j.lease is null
$function$;

-- The claim of contracted lifecycle work whose reporting line has an accepted
-- node. Such work cannot run: each of its calls, and every amendment of its
-- contract, is admitted only while every node of the line is active. So its
-- claim reactivates the line before the work is admitted, as
-- project_org_schedule_hierarchy reactivates the line of listed work and under
-- the same mission-state lock: each node of the line that is accepted, or
-- active with acceptance evidence or a component submission, becomes active
-- without them, so each parent accepts its component again only after a new
-- submission, and the reactivated line is recorded. Nobody is asked: the work
-- is admitted by its contract, and its outcome reaches its manager as the
-- release reports every outcome. This runs inside the claim's admission, so a
-- refused admission leaves the line as it was. A line no deadline can hold,
-- and the line of a manager whose sessions failed twice while the parent the
-- release escalated it to is active with its decision open, are not
-- reactivated: the claim is refused, and the scheduler stops the project by
-- name or serves that parent first. A parent that is itself accepted cannot
-- be asked, so the claim does not wait for it: the line is reactivated, that
-- parent with it, which keeps its decision.
create or replace function public.project_org_claim_line(p_job uuid)
 returns void language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare h record; j public.mission_assignments; project uuid;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into h from public.project_org_line_hold(p_job);
 if not found then return; end if;
 if h.window_limit is not null then
  raise exception 'Worker window unavailable within its bounded authority: %',h.window_limit;
 end if;
 if h.exhausted and h.escalated then
  raise exception 'Lifecycle work waits for the decision of the parent its manager''s failed sessions were escalated to';
 end if;
 select * into j from public.mission_assignments where id=p_job;
 select m.project_id into project from public.agent_missions m where m.id=j.mission_id;
 with recursive line(node_id) as (select s.id from (values(h.manager_id),(h.worker_id)) s(id) where s.id is not null
   union select x.parent_id from line l join public.project_organization_nodes x on x.id=l.node_id and x.project_id=project
    where x.parent_id is not null),
  reach as (select distinct l.node_id from line l join public.project_organization_nodes x on x.id=l.node_id
   where x.status='accepted' or x.status='active' and (x.evidence is not null or x.completion_submission is not null)),
  reactivated as (update public.project_organization_nodes x set status='active',evidence=null
   from public.project_organization_nodes was where was.id=x.id and x.project_id=project and x.id in (select r.node_id from reach r)
   returning x.id,x.kind,x.depth,was.status prior_status,was.completion_submission is not null submission_cleared)
 insert into public.project_events(project_id,event,data) select project,'organization_reporting_line_reactivated',jsonb_build_object(
  'managerId',h.manager_id,'missionId',j.mission_id,
  'work',jsonb_build_array(jsonb_build_object('assignmentId',j.id,'reason','claimed_assignment','workerId',h.worker_id)),
  'nodes',(select coalesce(jsonb_agg(jsonb_build_object('nodeId',r.id,'kind',r.kind,'priorStatus',r.prior_status,
    'submissionCleared',r.submission_cleared) order by r.depth desc,r.id),'[]'::jsonb) from reactivated r),'paidInference',0);
end $function$;

-- The work a manager may decide in its session: everything above that a
-- deadline can hold.
create or replace function public.project_org_attention(p_mission uuid)
 returns table(manager_id uuid,assignment_id uuid,reason text)
 language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select distinct a.manager_id,a.assignment_id,a.reason from public.project_org_attention_detail(p_mission) a where a.window_limit is null
$function$;

-- Whether a manager will be asked about this work: work a deadline can hold,
-- for a manager whose sessions have not failed twice.
create or replace function public.project_org_manager_attention(p_mission uuid)
 returns boolean language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select p_mission is not null and exists(select 1 from public.project_org_attention_detail(p_mission) a
  where a.window_limit is null and not a.exhausted)
$function$;

-- The named stop of a failed lifecycle job that no manager decides: its one
-- bounded rerun is used, or it can be neither rerun nor corrected. The same
-- text the worker writes for it; an essential clarification before scope
-- approval still goes to the owner first.
create or replace function public.project_org_lifecycle_job_stop(p_project uuid,p_mission uuid)
 returns text language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select 'The '||p.phase||' worker failed before its result could be verified: '
   ||left(coalesce(j.result->>'detail',j.detail,'Unknown coordinator failure'),1200)
   ||'. Prior work and charges remain saved; this is not evidence that the implementation needs another coding job.'
 from public.work_projects p
 join public.agent_missions m on m.id=p_mission and m.project_id=p.id
 join lateral (select x.* from public.mission_assignments x where x.mission_id=m.id and x.status='failed' and x.role<>'development'
  order by x.created_at,x.id limit 1) j on true
 where p.id=p_project and p.organization_version=1 and not public.project_provider_mode(p.id)
  and m.status='blocked' and m.project_kind in ('research','specification','assessment') and m.project_kind=p.phase
  and not (p.approved_hash is null and exists(select 1 from public.mission_assignments q where q.mission_id=m.id
   and q.result->'clarification'->'essential'='true'::jsonb))
  and not exists(select 1 from public.project_org_attention(m.id))
$function$;

-- The named stop of a lifecycle mission that no manager can decide, before
-- any management session. A stopped mission stops so when its waiting work has
-- no window any deadline within its reporting line and the project can hold,
-- or a failed job has neither its rerun nor a correction left; a running
-- mission when its contracted work yet to run on a line with an accepted node
-- has no such window, no assignment of it runs, and none of its work on such
-- a line can still run. While any of its work can be decided, by its manager
-- or, after the manager's sessions failed twice, by the parent the release
-- escalated to, there is no stop.
create or replace function public.project_org_lifecycle_stop(p_project uuid,p_mission uuid)
 returns text language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select coalesce((select 'Worker window unavailable within its bounded authority: '
    ||string_agg(distinct a.window_limit,'; ' order by a.window_limit)
    ||'. No management session was started; saved work and usage records are retained.'
   from public.work_projects p
   join public.agent_missions m on m.id=p_mission and m.project_id=p.id
   cross join lateral (select d.window_limit from public.project_org_attention_detail(m.id) d
    union all select h.window_limit from public.project_org_held_work(m.id) h) a
   where p.id=p_project and p.organization_version=1 and not public.project_provider_mode(p.id)
    and (m.status='blocked' or m.status='running'
     and not exists(select 1 from public.mission_assignments r where r.mission_id=m.id and r.status='running')
     and not exists(select 1 from public.project_org_held_work(m.id) h where h.window_limit is null))
    and m.project_kind in ('research','specification','assessment') and m.project_kind=p.phase
    and not (p.approved_hash is null and exists(select 1 from public.mission_assignments q where q.mission_id=m.id
     and q.result->'clarification'->'essential'='true'::jsonb))
    and not exists(select 1 from public.project_org_attention(m.id))
   having count(a.window_limit)>0),
  public.project_org_lifecycle_job_stop(p_project,p_mission))
$function$;

-- A failed final assessment or deployed browser check of the verified head,
-- verified here against the stored review or deployed acceptance units, with
-- its findings derived and bounded here, and the single accepted package that
-- carries that head (or why there is none). Null when no such failure is
-- recorded, or when it has already reopened its package. Read-only.
create or replace function public.project_org_independent_failure(p_project uuid,p_source text)
 returns jsonb language plpgsql stable security definer set search_path to 'public','pg_temp' as $function$
declare p public.work_projects; m public.agent_missions; review public.mission_assignments; w public.project_work_packages;
 findings jsonb; matches integer;
begin
 select * into p from public.work_projects where id=p_project;
 if p.id is null or p.organization_version is distinct from 1 or p.status<>'running' or p.deadline<=now() or public.project_provider_mode(p.id)
  or p.approved_hash is null or p.approved_hash is distinct from p.approval_hash or coalesce(p.verified_sha,'') !~ '^[a-f0-9]{40}$'
  or p.preview->>'headSha' is distinct from p.verified_sha then return null; end if;
 -- A failure reopens its package once; the reopened package is decided by its manager.
 if exists(select 1 from public.project_work_packages x where x.project_id=p.id and x.status in ('rejected','repair')
  and x.evidence->'independentFailure'->>'head'=p.verified_sha and x.evidence->'independentFailure'->>'source'=p_source
  and (x.evidence->'independentFailure'->>'missionId') is not distinct from p.active_mission_id::text) then return null; end if;
 if p_source='assessment_review' then
  select * into m from public.agent_missions where id=p.active_mission_id and project_id=p.id;
  if p.phase is distinct from 'assessment' or m.id is null or m.project_kind is distinct from 'assessment' or m.status is distinct from 'blocked'
   or p.preview->'browserAcceptance'->>'passed' is distinct from 'true' then return null; end if;
  -- A failed job is decided as a coordinator failure, never as a verified finding.
  if exists(select 1 from public.mission_assignments j where j.mission_id=m.id and j.status='failed' and j.role<>'development') then return null; end if;
  -- The development run that produced the verified head under the approved scope.
  if not exists(select 1 from public.project_runs r where r.project_id=p.id and r.kind='development'
   and r.milestone_index=least(p.milestone_index,jsonb_array_length(p.spec->'milestones')-1)
   and r.outcome->>'head'=p.verified_sha and r.binding->>'scopeHash'=p.approved_hash) then return null; end if;
  select * into review from public.mission_assignments where mission_id=m.id and role='review' and status='completed'
   order by created_at desc,id desc limit 1;
  if review.id is null or review.result->>'verdict' is distinct from 'changes_requested' or jsonb_typeof(review.result->'checks') is distinct from 'array' then
   return null;
  end if;
  -- The failed checks as the assessment reports them, 'id: evidence', each bounded.
  select coalesce(jsonb_agg(to_jsonb(case when length(f.t)>2000 then left(f.t,1988)||' [truncated]' else f.t end) order by f.i),'[]'::jsonb) into findings
   from (select x.i,case when not (x.ck ? 'id') then 'undefined' when jsonb_typeof(x.ck->'id')='null' then 'null' else x.ck->>'id' end
     ||': '||case when jsonb_typeof(x.ck->'evidence') is null or jsonb_typeof(x.ck->'evidence')='null' then 'Failed acceptance check' else x.ck->>'evidence' end t
    from jsonb_array_elements(review.result->'checks') with ordinality x(ck,i)
    where jsonb_typeof(x.ck)='object' and x.ck->'passed'='false'::jsonb order by x.i limit 20) f;
 elsif p_source='deployed_browser' then
  if p.phase is distinct from 'browser_check' or p.active_mission_id is not null
   or coalesce(p.preview->>'deploymentId','') !~ '^[0-9]{1,18}$' or coalesce(p.preview->>'statusId','') !~ '^[0-9]{1,18}$'
   or jsonb_typeof(p.spec->'finalContract'->'scenarios') is distinct from 'array' then return null; end if;
  -- The stored scenario results of this check: complete, bound to the verified
  -- head and the deployed candidate, and present for every approved scenario
  -- in every profile the check ran in.
  if not exists(select 1 from public.deployed_acceptance_units u where u.project_id=p.id and u.purpose='browser_check'
    and u.unit ~ '^scenario-matrix:[^:]+:[0-9]+$')
   or exists(select 1 from public.deployed_acceptance_units u where u.project_id=p.id and u.purpose='browser_check'
    and u.unit ~ '^scenario-matrix:[^:]+:[0-9]+$'
    and (u.status<>'complete' or u.head_sha<>p.verified_sha or u.deployment_id<>(p.preview->>'deploymentId')::bigint
     or u.status_id<>(p.preview->>'statusId')::bigint))
   or exists(select 1 from jsonb_array_elements(p.spec->'finalContract'->'scenarios') with ordinality s(v,i)
    cross join (select distinct split_part(u.unit,':',2) profile from public.deployed_acceptance_units u
     where u.project_id=p.id and u.purpose='browser_check' and u.unit ~ '^scenario-matrix:[^:]+:[0-9]+$') x
    where not exists(select 1 from public.deployed_acceptance_units u where u.project_id=p.id and u.purpose='browser_check'
     and u.unit='scenario-matrix:'||x.profile||':'||(s.i-1)::text)) then
   return null;
  end if;
  -- One finding per approved scenario whose stored result failed, naming each
  -- profile's failure; a failed rendered visual capture is reported on the
  -- first scenario, as the check reports it. Each finding is bounded.
  select coalesce(jsonb_agg(to_jsonb(case when length(f.t)>2000 then left(f.t,1988)||' [truncated]' else f.t end) order by f.i),'[]'::jsonb) into findings
   from (select s.i,(s.v->>'name')||': '||coalesce(nullif(concat_ws('; ',
      (select string_agg(split_part(u.unit,':',2)||': '||coalesce(u.result->'check'->>'detail','Failed acceptance check'),'; ' order by u.unit)
        from public.deployed_acceptance_units u where u.project_id=p.id and u.purpose='browser_check'
         and u.unit ~ ('^scenario-matrix:[^:]+:'||(s.i-1)::text||'$')
         and (u.result->'check'->>'name' is distinct from s.v->>'name' or u.result->'check'->'passed' is distinct from 'true'::jsonb)),
      case when s.i=1 and exists(select 1 from public.deployed_acceptance_units u where u.project_id=p.id and u.purpose='browser_check'
        and u.unit ~ '^visual:[^:]+$' and u.status='complete' and u.head_sha=p.verified_sha
        and u.deployment_id=(p.preview->>'deploymentId')::bigint and u.status_id=(p.preview->>'statusId')::bigint
        and u.result->'passed'='false'::jsonb)
       then 'Rendered visual acceptance failed: '||coalesce((select string_agg(v.t,'; ') from (
         select split_part(u.unit,':',2)||' '||coalesce(issue->>'element','page')||': '||coalesce(issue->>'detail','') t
          from public.deployed_acceptance_units u
          cross join lateral jsonb_array_elements(case when jsonb_typeof(u.result->'issues')='array' then u.result->'issues' else '[]'::jsonb end) issue
          where u.project_id=p.id and u.purpose='browser_check' and u.unit ~ '^visual:[^:]+$' and u.status='complete'
           and u.head_sha=p.verified_sha and u.result->'passed'='false'::jsonb
          order by u.unit limit 8) v),'the rendered capture failed') end),''),'Failed acceptance check') t
    from jsonb_array_elements(p.spec->'finalContract'->'scenarios') with ordinality s(v,i)
    where exists(select 1 from public.deployed_acceptance_units u where u.project_id=p.id and u.purpose='browser_check'
      and u.unit ~ ('^scenario-matrix:[^:]+:'||(s.i-1)::text||'$')
      and (u.result->'check'->>'name' is distinct from s.v->>'name' or u.result->'check'->'passed' is distinct from 'true'::jsonb))
     or s.i=1 and exists(select 1 from public.deployed_acceptance_units u where u.project_id=p.id and u.purpose='browser_check'
      and u.unit ~ '^visual:[^:]+$' and u.status='complete' and u.head_sha=p.verified_sha
      and u.deployment_id=(p.preview->>'deploymentId')::bigint and u.status_id=(p.preview->>'statusId')::bigint
      and u.result->'passed'='false'::jsonb)
    order by s.i limit 20) f;
 else
  return null;
 end if;
 if findings is null or jsonb_array_length(findings)=0 then return null; end if;
 select count(*) into matches from public.project_work_packages x where x.project_id=p.id and x.scope_hash=p.approved_hash
  and x.status='accepted' and x.evidence->>'head'=p.verified_sha;
 if matches=1 then
  select x.* into w from public.project_work_packages x where x.project_id=p.id and x.scope_hash=p.approved_hash
   and x.status='accepted' and x.evidence->>'head'=p.verified_sha;
 end if;
 return jsonb_build_object('source',p_source,'phase',p.phase,'missionId',p.active_mission_id,'head',p.verified_sha,'findings',findings,
  'packageId',w.id,'managerId',w.manager_id,
  'limit',case when matches<>1 then 'no single accepted package carries the verified head' end);
end $function$;

-- Whether the outcome of a lifecycle mission is decided elsewhere than by the
-- Project Director: by the manager of a package it reopened, by the manager
-- its returned, failed or expired work waits for, by the parent the release
-- escalated the manager of its work yet to run to, or by the named stop of
-- work no manager can decide.
create or replace function public.project_org_outcome_elsewhere(p_project uuid,p_mission uuid)
 returns boolean language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select p_mission is not null and (
  public.project_org_manager_attention(p_mission)
  or exists(select 1 from public.project_work_packages w join public.work_projects p on p.id=w.project_id
   where w.project_id=p_project and w.status in ('rejected','repair') and w.evidence->'independentFailure'->>'missionId'=p_mission::text
    and w.evidence->'independentFailure'->>'head'=p.verified_sha)
  or public.project_org_independent_failure(p_project,'assessment_review') is not null
  or exists(select 1 from public.project_org_held_work(p_mission) h where h.window_limit is null and h.exhausted and h.escalated)
  or public.project_org_lifecycle_stop(p_project,p_mission) is not null)
$function$;

-- Whether the latest session of a manager about this lifecycle mission
-- changed nothing and nothing has changed since, so that another session
-- would decide about the same state again. Any owner action since, or the
-- recovery interval of the named stop under standing authorization, allows
-- one more session.
create or replace function public.project_org_management_braked(p_project uuid,p_node uuid,p_previous uuid)
 returns boolean language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select coalesce((select s.status='completed' and s.project_evidence->>'unchanged'='true'
   and (s.project_evidence->>'previousMissionId') is not distinct from p_previous::text
   and s.project_evidence->>'stateAfter'=public.project_org_management_state(p_project,p_previous)
   and not exists(select 1 from public.project_events e where e.project_id=p_project
    and e.created_at>(s.project_evidence->>'completedAt')::timestamptz
    and (e.event='standing_project_retry' and e.data->>'kind'='management_unchanged'
     or e.event in ('resume','note','context','amend','answer','approve')))
  from public.agent_missions s where s.project_id=p_project and s.project_kind='management'
   and s.project_evidence->>'organizationNodeId'=p_node::text
  order by s.created_at desc,s.id desc limit 1),false)
$function$;

-- Records what a completed management session decided about: the state after
-- its decision, and whether it changed nothing. Only a committed batch of
-- nothing but ready, after which the recorded state is the one the session
-- began with, is unchanged; any other committed command is a change, whatever
-- the digest shows.
create or replace function public.project_org_management_session_completed(p_job uuid,p_commands jsonb)
 returns void language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare m public.agent_missions; previous_mid uuid; state_after text; ready_only boolean; unchanged boolean;
begin
 select x.* into m from public.agent_missions x join public.mission_assignments j on j.mission_id=x.id where j.id=p_job;
 if m.id is null or m.project_kind is distinct from 'management' or m.status is distinct from 'completed' then return; end if;
 previous_mid:=case when coalesce(m.project_evidence->>'previousMissionId','') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  then (m.project_evidence->>'previousMissionId')::uuid end;
 state_after:=public.project_org_management_state(m.project_id,previous_mid);
 ready_only:=jsonb_typeof(p_commands)='array' and jsonb_array_length(p_commands)>0
  and not exists(select 1 from jsonb_array_elements(p_commands) c where c->>'action' is distinct from 'ready');
 unchanged:=ready_only and coalesce(m.project_evidence->>'stateBefore'=state_after,false);
 update public.agent_missions set project_evidence=coalesce(project_evidence,'{}'::jsonb)||jsonb_build_object('stateAfter',state_after,
  'unchanged',unchanged,'readyOnly',ready_only,'completedAt',clock_timestamp()) where id=m.id;
 insert into public.project_events(project_id,event,data) values(m.project_id,'management_session_completed',jsonb_build_object('missionId',m.id,
  'managerId',m.project_evidence->>'organizationNodeId','assignmentId',p_job,'previousMissionId',previous_mid,'unchanged',unchanged,
  'readyOnly',ready_only,'stateAfter',state_after));
end $function$;

-- Records that a contracted assignment was refused for an authority reason
-- and flags the manager responsible for it, once per assignment, reason and
-- contract.
create or replace function public.project_org_return_assignment(p_job uuid,p_reason text)
 returns boolean language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare j public.mission_assignments; m public.agent_missions; c public.project_worker_contracts; manager uuid; hash text;
begin
 select * into j from public.mission_assignments where id=p_job;
 select * into m from public.agent_missions where id=j.mission_id;
 if m.project_id is null or m.project_kind='management'
  or not exists(select 1 from public.work_projects where id=m.project_id and organization_version=1) then return false; end if;
 select x.* into c from public.project_worker_contracts x where x.id=(select contract_id from public.project_worker_admissions where assignment_id=j.id);
 if c.id is null then select x.* into c from public.project_worker_contracts x where x.target_assignment=j.id; end if;
 if c.id is null then
  select x.* into c from public.project_worker_contracts x join public.project_work_package_attempts t on t.package_id=x.package_id
   where t.mission_id=m.id and x.role=j.role order by x.id limit 1;
 end if;
 if c.id is null then
  select x.* into c from public.project_worker_contracts x join public.project_organization_work ow on ow.id=x.work_id
   where ow.mission_id=m.id and x.role=j.role order by x.id limit 1;
 end if;
 manager:=coalesce(c.manager_id,(select w.parent_id from public.project_organization_assignments b
  join public.project_organization_nodes w on w.id=b.node_id where b.assignment_id=j.id and w.kind='worker' limit 1));
 if manager is null then return false; end if;
 hash:=case when c.id is null then null else encode(sha256(convert_to(public.project_canonical(c.contract),'UTF8')),'hex') end;
 if exists(select 1 from public.project_events e where e.project_id=m.project_id and e.event='assignment_returned_to_manager'
  and e.data->>'assignmentId'=j.id::text and e.data->>'reason'=p_reason and (e.data->>'contractHash') is not distinct from hash) then return false; end if;
 insert into public.project_events(project_id,event,data) values(m.project_id,'assignment_returned_to_manager',jsonb_build_object(
  'assignmentId',j.id,'missionId',m.id,'role',j.role,'contractId',c.id,'managerId',manager,'reason',p_reason,
  'contractHash',hash,'paidInference',0));
 update public.project_organization_nodes set decision_needed=true where id=manager and kind<>'worker';
 return true;
end $function$;

-- Whether one more bounded repair of a package fits what the package already
-- authorises, and which limit stops it. Read-only; repair_package applies the
-- same rules.
create or replace function public.project_org_package_repair_availability(p_package uuid)
 returns jsonb language plpgsql stable security definer set search_path to 'public','pg_temp' as $function$
declare w public.project_work_packages; p public.work_projects; c public.project_worker_contracts; worker public.project_organization_nodes;
 manager public.project_organization_nodes; stop text; roles jsonb:='[]'::jsonb; attempts integer; attempt_limit integer;
 admissions integer; admission_limit integer; used bigint; remaining numeric; latest timestamptz; mid uuid; provider boolean;
begin
 select * into w from public.project_work_packages where id=p_package;
 select * into p from public.work_projects where id=w.project_id;
 if w.id is null or p.id is null then return null; end if;
 provider:=public.project_provider_mode(p.id);
 select * into manager from public.project_organization_nodes where id=w.manager_id;
 attempts:=(select count(*) from public.project_work_package_attempts where package_id=w.id);
 attempt_limit:=public.project_org_package_completion_limit(p.id,'developmentAttempts',w.max_attempts);
 select mission_id into mid from public.project_work_package_attempts where package_id=w.id order by attempt desc limit 1;
 -- The package's own bounds, as repair_package checks them.
 stop:=case
  when w.status<>'rejected' then 'the package is not awaiting a repair decision'
  when not provider and ((public.project_package_usage(w.id)->>'tokens')::bigint>=w.token_limit
   or (public.project_package_usage(w.id)->>'cost')::numeric>=w.ceiling_microusd) then 'the package usage limit is reached'
  when w.deadline<=now() then 'the package deadline has passed'
  when attempts>=attempt_limit then 'the package attempt limit is reached'
  when p.cycles>=p.max_cycles then 'the project repair cycle limit is reached'
  when not provider and exists(select 1 from public.benchmark_budget_calls call join public.benchmark_budget_accounts a on a.id=call.account_id
   join public.mission_assignments job on job.id=a.developer_task_id where job.mission_id=mid and call.state<>'settled') then 'package usage is not yet settled'
  when exists(select 1 from public.project_events e where e.project_id=p.id and e.event='retry' and e.data->'findings'=w.findings
   and e.data->>'scopeHash'=p.approved_hash
   and (e.data->>'milestoneIndex')::integer=least(p.milestone_index,jsonb_array_length(p.spec->'milestones')-1)) then 'the same acceptance failure remains after targeted repair'
  when manager.id is null or manager.deadline<=now() then 'the responsible manager''s deadline has passed'
 end;
 for c in select * from public.project_worker_contracts where package_id=w.id order by role,id loop
  select * into worker from public.project_organization_nodes where id=c.worker_id;
  admissions:=(select count(*) from public.project_worker_admissions where contract_id=c.id);
  admission_limit:=case when c.package_id=(select s.package_id from public.project_package_completion_receipts s where s.project_id=p.id)
   then public.project_org_package_completion_limit(p.id,'developmentAttempts',c.max_assignments) else c.max_assignments end;
  select coalesce(sum(tokens),0) into used from (
   select case when mc.status='completed' and mc.actual_tokens=0 then 0 else greatest(mc.reserved_tokens,coalesce(mc.actual_tokens,0)) end tokens
    from public.mission_calls mc join public.project_worker_admissions b on b.assignment_id=mc.job_id where b.contract_id=c.id
   union all select greatest(bc.reserved_tokens,coalesce(bc.actual_tokens,0)) from public.benchmark_budget_calls bc
    join public.benchmark_budget_accounts ba on ba.id=bc.account_id join public.project_worker_admissions b on b.assignment_id=ba.developer_task_id
    where b.contract_id=c.id and bc.legacy_mission_call_id is null) usage;
  latest:=least(w.deadline,worker.deadline,manager.deadline,p.deadline);
  remaining:=extract(epoch from least(c.deadline,worker.deadline,p.deadline,w.deadline)-now());
  roles:=roles||jsonb_build_array(jsonb_build_object('role',c.role,'contractId',c.id,
   'contractHash',encode(sha256(convert_to(public.project_canonical(c.contract),'UTF8')),'hex'),
   'admissions',admissions,'assignmentLimit',admission_limit,'packageAttemptLimit',attempt_limit,
   'estimateSeconds',(c.contract->'estimate'->>'seconds')::bigint,'remainingSeconds',floor(greatest(remaining,0)),
   'deadline',c.deadline,'latestDeadline',latest,
   'deadlineRequired',(c.contract->'estimate'->>'seconds')::bigint>remaining,
   'estimateTokens',(c.contract->'estimate'->>'tokens')::bigint,'usedTokens',used,'tokenLimit',c.token_limit));
  if stop is null then
   stop:=case
    when worker.deadline<=now() or (c.contract->'estimate'->>'seconds')::bigint>extract(epoch from least(latest,worker.deadline,p.deadline,w.deadline)-now())
     then 'the '||c.role||' contract window cannot hold one more assignment'
    when not provider and used+(c.contract->'estimate'->>'tokens')::bigint>c.token_limit
     then 'the '||c.role||' contract has no token authority for one more assignment'
    when admissions>=admission_limit and admissions+1>attempt_limit
     then 'the '||c.role||' contract reached the package attempt limit'
   end;
  end if;
 end loop;
 return jsonb_build_object('packageId',w.id,'managerId',w.manager_id,'available',stop is null,'limit',stop,
  'attempts',attempts,'attemptLimit',attempt_limit,'contracts',roles);
end $function$;

-- Lets the role contracts of a package admit the assignment of one bounded
-- repair, within what the package already authorises: one more assignment
-- within the package attempt limit, and a later deadline only when the
-- manager sends one within the package, worker, manager and project
-- deadlines. Tokens and cost are never raised. Called by repair_package with
-- the package locked.
create or replace function public.project_org_package_repair_capacity(p_package uuid,p_decision uuid,p_capacity jsonb default null)
 returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare w public.project_work_packages; p public.work_projects; c public.project_worker_contracts; worker public.project_organization_nodes;
 manager public.project_organization_nodes; request jsonb; next_deadline timestamptz; next_max integer; next_contract jsonb;
 admissions integer; admission_limit integer; attempt_limit integer; used bigint; latest timestamptz; amended jsonb:='[]'::jsonb;
begin
 select * into w from public.project_work_packages where id=p_package;
 select * into p from public.work_projects where id=w.project_id;
 if w.id is null or p.id is null then raise exception 'Package repair capacity requires an existing package'; end if;
 if p_capacity is not null and p_capacity<>'null'::jsonb and (jsonb_typeof(p_capacity) is distinct from 'object'
  or exists(select 1 from jsonb_each(p_capacity) r where jsonb_typeof(r.value) is distinct from 'object'
   or (select array_agg(k order by k) from jsonb_object_keys(r.value) k) is distinct from array['deadline','expectedContractHash']
   or coalesce(r.value->>'expectedContractHash','') !~ '^[a-f0-9]{64}$'
   or not exists(select 1 from public.project_worker_contracts x where x.package_id=w.id and x.role=r.key))) then
  raise exception 'Package repair capacity must name role contracts of the package, each with expectedContractHash and deadline';
 end if;
 select * into manager from public.project_organization_nodes where id=w.manager_id;
 attempt_limit:=public.project_org_package_completion_limit(p.id,'developmentAttempts',w.max_attempts);
 for c in select * from public.project_worker_contracts where package_id=w.id order by role,id for update loop
  select * into worker from public.project_organization_nodes where id=c.worker_id;
  admissions:=(select count(*) from public.project_worker_admissions where contract_id=c.id);
  admission_limit:=case when c.package_id=(select s.package_id from public.project_package_completion_receipts s where s.project_id=p.id)
   then public.project_org_package_completion_limit(p.id,'developmentAttempts',c.max_assignments) else c.max_assignments end;
  latest:=least(w.deadline,worker.deadline,manager.deadline,p.deadline);
  request:=case when p_capacity is null or p_capacity='null'::jsonb then null else p_capacity->c.role end;
  next_deadline:=c.deadline;
  if request is not null then
   begin next_deadline:=(request->>'deadline')::timestamptz; exception when others then next_deadline:=null; end;
   if request->>'expectedContractHash' is distinct from encode(sha256(convert_to(public.project_canonical(c.contract),'UTF8')),'hex')
    or next_deadline is null or next_deadline<c.deadline or next_deadline>latest or next_deadline<=now() then
    raise exception 'Bounded package repair unavailable: the % capacity deadline must match the current contract and lie between % and %',c.role,c.deadline,latest;
   end if;
  end if;
  if worker.deadline<=now() or next_deadline<=now()
   or (c.contract->'estimate'->>'seconds')::bigint>extract(epoch from least(next_deadline,worker.deadline,p.deadline,w.deadline)-now()) then
   raise exception 'Bounded package repair unavailable: the % contract window cannot hold one more assignment',c.role;
  end if;
  select coalesce(sum(tokens),0) into used from (
   select case when mc.status='completed' and mc.actual_tokens=0 then 0 else greatest(mc.reserved_tokens,coalesce(mc.actual_tokens,0)) end tokens
    from public.mission_calls mc join public.project_worker_admissions b on b.assignment_id=mc.job_id where b.contract_id=c.id
   union all select greatest(bc.reserved_tokens,coalesce(bc.actual_tokens,0)) from public.benchmark_budget_calls bc
    join public.benchmark_budget_accounts ba on ba.id=bc.account_id join public.project_worker_admissions b on b.assignment_id=ba.developer_task_id
    where b.contract_id=c.id and bc.legacy_mission_call_id is null) usage;
  if not public.project_provider_mode(p.id) and used+(c.contract->'estimate'->>'tokens')::bigint>c.token_limit then
   raise exception 'Bounded package repair unavailable: the % contract has no token authority for one more assignment',c.role;
  end if;
  next_max:=c.max_assignments;
  if admissions>=admission_limit then
   if admissions+1>attempt_limit then
    raise exception 'Bounded package repair unavailable: the % contract reached the package attempt limit',c.role;
   end if;
   next_max:=admissions+1;
  end if;
  if next_max is distinct from c.max_assignments or next_deadline is distinct from c.deadline then
   next_contract:=jsonb_set(c.contract,'{maxAssignments}',to_jsonb(next_max));
   if next_deadline is distinct from c.deadline then next_contract:=jsonb_set(next_contract,'{deadline}',to_jsonb(next_deadline)); end if;
   insert into public.project_events(project_id,event,data) values(p.id,'worker_resource_amended',jsonb_build_object(
    'kind','package-repair-capacity-v1','packageId',w.id,'contractId',c.id,'role',c.role,'decisionAssignmentId',p_decision,
    'priorContract',to_jsonb(c),'contract',next_contract,'maxAssignments',next_max,'deadline',next_deadline,
    'packageAttemptLimit',attempt_limit,'paidInference',0));
   update public.project_worker_contracts set contract=next_contract,max_assignments=next_max,deadline=next_deadline,decision_assignment=p_decision
    where id=c.id;
   amended:=amended||jsonb_build_array(jsonb_build_object('contractId',c.id,'role',c.role,'maxAssignments',next_max,'deadline',next_deadline));
  end if;
 end loop;
 return amended;
end $function$;

-- Reopens, for its manager, the accepted package that carries the verified
-- head after a failed final assessment or deployed browser check that the
-- database verifies against the stored review or deployed acceptance units,
-- with the findings it derives and bounds there, and reactivates the
-- manager's reporting line where a node of it was accepted. Spends no cycle,
-- attempt or usage. Called again for the same failure it returns the record.
-- When the failure cannot be verified, or no single accepted package carries
-- the head, nothing is reopened: the limit is recorded once and returned.
create or replace function public.project_org_reopen_verified_package(p_project uuid,p_lease uuid,p_source text)
 returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare p public.work_projects; w public.project_work_packages; f jsonb; stop text; line_nodes jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from public.work_projects where id=p_project and lease=p_lease and p_lease is not null and lease_until>now()
  and status='running' and deadline>now() for update;
 if p.id is null then raise exception 'Project lease required'; end if;
 if p.organization_version is distinct from 1 or public.project_provider_mode(p.id) then
  raise exception 'Final package repair belongs to organization projects';
 end if;
 if p_source is null or p_source not in ('assessment_review','deployed_browser') then raise exception 'Unknown independent failure source'; end if;
 select x.* into w from public.project_work_packages x where x.project_id=p.id and x.scope_hash=p.approved_hash
  and x.status in ('rejected','repair') and x.evidence->'independentFailure'->>'head'=p.verified_sha
  and x.evidence->'independentFailure'->>'source'=p_source
  and (x.evidence->'independentFailure'->>'missionId') is not distinct from p.active_mission_id::text
  order by x.created_at desc,x.id desc limit 1;
 if w.id is not null then return jsonb_build_object('reopened',true,'packageId',w.id,'managerId',w.manager_id,'recorded',true); end if;
 f:=public.project_org_independent_failure(p.id,p_source);
 stop:=case when f is null then 'the failure could not be verified against its stored result' else f->>'limit' end;
 if stop is null then
  select x.* into w from public.project_work_packages x where x.id=(f->>'packageId')::uuid and x.status='accepted'
   and x.evidence->>'head'=p.verified_sha for update;
  if w.id is null then stop:='no single accepted package carries the verified head'; end if;
 end if;
 if stop is not null then
  if not exists(select 1 from public.project_events e where e.project_id=p.id and e.event='package_repair_unavailable'
   and e.data->>'packageId' is null and e.data->>'limit'=stop and e.data->>'head'=p.verified_sha and e.data->>'source'=p_source
   and (e.data->>'missionId') is not distinct from p.active_mission_id::text) then
   insert into public.project_events(project_id,event,data) values(p.id,'package_repair_unavailable',jsonb_build_object(
    'packageId',null,'limit',stop,'head',p.verified_sha,'source',p_source,'missionId',p.active_mission_id,
    'findings',f->'findings','paidInference',0));
  end if;
  return jsonb_build_object('reopened',false,'limit',stop);
 end if;
 update public.project_work_packages set status='rejected',findings=f->'findings',
  evidence=coalesce(evidence,'{}'::jsonb)||jsonb_build_object('independentFailure',jsonb_build_object('source',p_source,'phase',p.phase,
   'missionId',p.active_mission_id,'head',p.verified_sha,'findings',f->'findings','priorStatus',w.status,'at',now()))
  where id=w.id;
 -- The manager decides the repair in its own session, whose calls the remaining authority of its whole
 -- reporting line bounds: each node of the line, the manager and every node above it, that is accepted,
 -- or active with acceptance evidence or a component submission, becomes active without them, as the
 -- release reactivates a line for a new contract.
 with recursive line(id) as (select w.manager_id
   union select x.parent_id from line l join public.project_organization_nodes x on x.id=l.id and x.project_id=p.id where x.parent_id is not null),
 reactivated as (update public.project_organization_nodes x set status='active',evidence=null,decision_needed=x.decision_needed or x.id=w.manager_id
   from public.project_organization_nodes was where was.id=x.id and x.project_id=p.id and x.id in (select l.id from line l)
    and (x.status='accepted' or x.status='active' and (x.evidence is not null or x.completion_submission is not null))
   returning x.id,x.kind,x.depth,was.status prior_status,was.completion_submission is not null submission_cleared)
 select coalesce(jsonb_agg(jsonb_build_object('nodeId',r.id,'kind',r.kind,'priorStatus',r.prior_status,'submissionCleared',r.submission_cleared)
   order by r.depth desc,r.id),'[]'::jsonb) into line_nodes from reactivated r;
 update public.project_organization_nodes set decision_needed=true where id=w.manager_id and not decision_needed;
 insert into public.project_events(project_id,event,data) values(p.id,'package_reopened_by_independent_failure',jsonb_build_object(
  'packageId',w.id,'managerId',w.manager_id,'phase',p.phase,'missionId',p.active_mission_id,'head',p.verified_sha,
  'findings',f->'findings','source',p_source,'reactivated',line_nodes,'paidInference',0));
 return jsonb_build_object('reopened',true,'packageId',w.id,'managerId',w.manager_id);
end $function$;

-- repair_package: the role contracts admit the repair's assignment within the
-- package's own authority. Identical findings after a targeted repair stay
-- with the existing stop of finish_work_project, before any coding job; a
-- reopened final package is stopped by name before its manager is asked.
do $patch$
declare body text:=pg_get_functiondef('public.project_package_command(uuid,uuid,jsonb)'::regprocedure);
begin
 if position('project_org_package_repair_capacity' in body)>0 then return; end if;
 body:=pg_temp.negative_outcome_replace(body,
$a$ update project_work_packages set status='repair' where id=w.id;$a$,
$r$ perform public.project_org_package_repair_capacity(w.id,p_job,c->'capacity');
 update project_work_packages set status='repair' where id=w.id;$r$,'project_package_command repair');
 execute body;
end $patch$;

-- The scheduler: a verified failed final assessment reopens its package here,
-- before any other decision; a reopened final package is found by its
-- verified head when no attempt row belongs to the active mission. When no
-- bounded repair remains, the project stops with a named block.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_schedule_before_director_recovery(uuid,uuid)'::regprocedure);
begin
 if position('independentFailure' in body)>0 then return; end if;
 body:=pg_temp.negative_outcome_replace(body,
$a$ select x.* into w from project_work_packages x join project_work_package_attempts a on a.package_id=x.id where a.mission_id=p.active_mission_id;$a$,
$r$ select x.* into w from project_work_packages x join project_work_package_attempts a on a.package_id=x.id where a.mission_id=p.active_mission_id;
 -- A failed final assessment, verified against its stored review, reopens the accepted package that carries the verified head.
 if w.id is null and p.organization_version=1 and p.phase='assessment'
  and public.project_org_independent_failure(p.id,'assessment_review') is not null then
  r:=public.project_org_reopen_verified_package(p.id,p_lease,'assessment_review');
  if r->>'reopened' is distinct from 'true' then
   return jsonb_build_object('blocked','Final package repair unavailable within its bounded authority: '||coalesce(r->>'limit','no bounded repair remains')
    ||'. Saved work, findings and usage records are retained.');
  end if;
 end if;
 -- A final package reopened by a verified independent failure is decided by its own manager.
 if w.id is null and p.organization_version=1 and p.phase in ('assessment','browser_check') and p.verified_sha is not null
  and not exists(select 1 from agent_missions am where am.id=p.active_mission_id and am.project_kind in ('management','organization_work')) then
  select x.* into w from project_work_packages x where x.project_id=p.id and x.scope_hash=p.approved_hash and x.status in ('rejected','repair')
   and x.evidence->'independentFailure'->>'head'=p.verified_sha order by x.created_at desc,x.id desc limit 1;
  if w.id is not null and w.status='rejected' then
   r:=public.project_org_package_repair_availability(w.id);
   if r->>'available' is distinct from 'true' then
    if not exists(select 1 from project_events e where e.project_id=p.id and e.event='package_repair_unavailable'
     and e.data->>'packageId'=w.id::text and (e.data->>'limit') is not distinct from r->>'limit'
     and e.created_at>=(w.evidence->'independentFailure'->>'at')::timestamptz) then
     insert into project_events(project_id,event,data) values(p.id,'package_repair_unavailable',jsonb_build_object(
      'packageId',w.id,'managerId',w.manager_id,'limit',r->>'limit','findings',w.findings,'availability',r,'paidInference',0));
    end if;
    return jsonb_build_object('blocked','Final package repair unavailable within its bounded authority: '||coalesce(r->>'limit','no bounded repair remains')
     ||'. Saved work, findings and usage records are retained.');
   end if;
   update project_organization_nodes set decision_needed=true where id=w.manager_id and not decision_needed;
  end if;
 end if;$r$,'project_org_schedule_before_director_recovery lookup');
 execute body;
end $patch$;

do $patch$
declare body text:=pg_get_functiondef('public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)'::regprocedure);
begin
 if position('independentFailure' in body)>0 then return; end if;
 body:=pg_temp.negative_outcome_replace(body,
$a$    if not found then raise exception 'Responsible director must authorize bounded repair';end if;$a$,
$r$    -- A final package reopened by a verified independent failure carries no attempt of the active mission.
    if not found and p.phase in ('assessment','browser_check') then
     update project_work_packages w set status='queued' where w.project_id=p.id and w.status='repair' and w.scope_hash=p.approved_hash
      and w.evidence->'independentFailure'->>'head'=p.verified_sha;
    end if;
    if not found then raise exception 'Responsible director must authorize bounded repair';end if;$r$,'finish_work_project_lifecycle retry');
 execute body;
end $patch$;

-- The direct two-worker shape yields to its manager while a decision about
-- returned, failed or expired work is open, and to the scheduler while a
-- verified failed final assessment or the named stop of a lifecycle mission is
-- due.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_schedule(uuid,uuid)'::regprocedure);
begin
 if position('project_org_manager_attention' in body)>0 then return; end if;
 body:=pg_temp.negative_outcome_replace(body,
$a$    AND project_smart_pending(active_mission_id)) THEN RETURN NULL; END IF;$a$,
$r$    AND (project_smart_pending(active_mission_id) OR public.project_org_manager_attention(active_mission_id)
     OR public.project_org_independent_failure(id,'assessment_review') IS NOT NULL
     OR public.project_org_lifecycle_stop(id,active_mission_id) IS NOT NULL)) THEN RETURN NULL; END IF;$r$,
  'project_org_schedule direct shape');
 execute body;
end $patch$;

-- The hierarchy: a lifecycle mission that no manager can decide stops by name
-- before any management session, a running one when its work yet to run has
-- no window; attention reaches the responsible manager in every lifecycle
-- phase, and reactivates, with a recorded event, the reporting line of the
-- work when a node of it was already accepted; a manager whose sessions failed
-- twice is not asked, so that the release's escalation to its parent is
-- served, also while the lifecycle mission runs; the Project Director is not
-- asked about an outcome decided elsewhere; a session records the state it
-- decided about; a manager whose last session changed nothing is skipped, its
-- flag kept, until a change.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure);
begin
 if position('project_org_management_braked' in body)>0 then return; end if;
 body:=pg_temp.negative_outcome_replace(body,
$a$ if not exists(select 1 from agent_missions where id=p.active_mission_id and status in ('completed','blocked')) and not project_smart_pending(p.active_mission_id) then return null;end if;$a$,
$r$ if not exists(select 1 from agent_missions where id=p.active_mission_id and status in ('completed','blocked')) and not project_smart_pending(p.active_mission_id) and not public.project_org_manager_attention(p.active_mission_id)
  -- A running mission is decided here too when its work yet to run on an accepted line stops by name, or waits for the parent the release escalated its manager to.
  and public.project_org_lifecycle_stop(p.id,p.active_mission_id) is null
  and not exists(select 1 from public.project_org_held_work(p.active_mission_id) h where h.window_limit is null and h.exhausted and h.escalated) then return null;end if;$r$,
  'project_org_schedule_hierarchy active mission');
 body:=pg_temp.negative_outcome_replace(body,
$a$ previous_mid:=p.active_mission_id;$a$,
$r$ previous_mid:=p.active_mission_id;
 -- A stopped lifecycle mission that no manager can decide is a named stop: no management session decides it.
 if public.project_org_lifecycle_stop(p.id,previous_mid) is not null then
  return jsonb_build_object('blocked',public.project_org_lifecycle_stop(p.id,previous_mid));
 end if;$r$,'project_org_schedule_hierarchy failed job');
 body:=pg_temp.negative_outcome_replace(body,
$a$ if p.phase='assessment' and previous_mid is not null and not exists(select 1 from project_organization_closures where project_id=p.id) then update project_organization_nodes set decision_needed=true where project_id=p.id and kind='project_director';end if;$a$,
$r$ if p.phase='assessment' and previous_mid is not null and not exists(select 1 from project_organization_closures where project_id=p.id)
  and not public.project_org_outcome_elsewhere(p.id,previous_mid) then update project_organization_nodes set decision_needed=true where project_id=p.id and kind='project_director';end if;
 -- The manager responsible for returned, failed or expired lifecycle work decides in every phase,
 -- unless its sessions failed twice: then the parent the release escalated to decides first; work
 -- its deadline cannot hold is offered to nobody. Its decision, and the work that decision admits,
 -- need the reporting line of the work active: the work's worker, its manager and every node above
 -- them, as the remaining authority of the line and the manager's context count them. A line with
 -- no accepted node is left as it is and its manager only flagged, so nothing its parent has yet to
 -- decide is cleared. A line with a node whose work was accepted is reactivated as the release
 -- reactivates a line for a new contract: each node of it that is accepted, or active with acceptance
 -- evidence or a component submission, becomes active without them, so each parent accepts its
 -- component again only after a new submission; the manager is flagged and the line recorded.
 if previous_mid is not null then
  with recursive a as (select d.manager_id,d.assignment_id,d.reason,coalesce(
    (select b.node_id from project_organization_assignments b join project_organization_nodes bound on bound.id=b.node_id
      and bound.kind='worker' and bound.project_id=p.id where b.assignment_id=d.assignment_id order by b.node_id limit 1),
    (select c.worker_id from project_worker_contracts c where c.target_assignment=d.assignment_id and c.project_id=p.id
      order by c.id limit 1)) worker_id
   from public.project_org_attention_detail(previous_mid) d where d.window_limit is null and not d.exhausted),
  line(manager_id,node_id) as (select a.manager_id,s.id from a cross join lateral (values(a.manager_id),(a.worker_id)) s(id) where s.id is not null
   union select l.manager_id,x.parent_id from line l join project_organization_nodes x on x.id=l.node_id and x.project_id=p.id
    where x.parent_id is not null),
  stale as (select distinct l.manager_id from line l join project_organization_nodes x on x.id=l.node_id where x.status='accepted'),
  reach as (select distinct l.node_id from line l join stale s on s.manager_id=l.manager_id join project_organization_nodes x on x.id=l.node_id
   where x.status='accepted' or x.status='active' and (x.evidence is not null or x.completion_submission is not null)),
  flagged as (update project_organization_nodes x set decision_needed=true where x.project_id=p.id and x.kind<>'worker'
   and x.status='active' and not x.decision_needed and x.id in (select a.manager_id from a) and x.id not in (select r.node_id from reach r)),
  reactivated as (update project_organization_nodes x set status='active',evidence=null,
    decision_needed=x.decision_needed or (x.kind<>'worker' and x.id in (select a.manager_id from a))
   from project_organization_nodes was where was.id=x.id and x.project_id=p.id and x.id in (select r.node_id from reach r)
   returning x.id,x.kind,x.depth,was.status prior_status,was.completion_submission is not null submission_cleared)
  insert into project_events(project_id,event,data) select p.id,'organization_reporting_line_reactivated',jsonb_build_object(
   'managerId',s.manager_id,'missionId',previous_mid,
   'work',(select jsonb_agg(jsonb_build_object('assignmentId',a.assignment_id,'reason',a.reason,'workerId',a.worker_id)
     order by a.reason,a.assignment_id) from a where a.manager_id=s.manager_id),
   'nodes',(select coalesce(jsonb_agg(jsonb_build_object('nodeId',r.id,'kind',r.kind,'priorStatus',r.prior_status,
     'submissionCleared',r.submission_cleared) order by r.depth desc,r.id),'[]'::jsonb)
    from reactivated r where r.id in (select l.node_id from line l where l.manager_id=s.manager_id)),'paidInference',0)
  from stale s;
 end if;$r$,'project_org_schedule_hierarchy attention');
 body:=pg_temp.negative_outcome_replace(body,
$a$ select * into n from project_organization_nodes where project_id=p.id and kind<>'worker' and status='active' and decision_needed and deadline>now() and project_org_dependencies_ready(id)$a$,
$r$ select * into n from project_organization_nodes where project_id=p.id and kind<>'worker' and status='active' and decision_needed and deadline>now() and project_org_dependencies_ready(id)
 and not public.project_org_management_braked(p.id,id,previous_mid)$r$,'project_org_schedule_hierarchy brake');
 body:=pg_temp.negative_outcome_replace(body,
$a$ if exists(select 1 from project_organization_nodes where project_id=p.id and kind<>'worker' and status='active' and decision_needed) or exists(select 1 from project_organization_work where project_id=p.id and status='queued') then return jsonb_build_object('waiting',true,'detail','Organizations are coordinating their accepted dependencies.');end if;$a$,
$r$ -- A manager whose last session about this work changed nothing keeps its decision flag and waits for a change.
 -- Queued organization work that can run was dispatched above, before this stop.
 if exists(select 1 from project_organization_nodes x where x.project_id=p.id and x.kind<>'worker' and x.status='active' and x.decision_needed
  and x.deadline>now() and project_org_dependencies_ready(x.id) and public.project_org_management_braked(p.id,x.id,previous_mid)) then
  return jsonb_build_object('blocked','Project management made no change to the '||coalesce(p.phase,'current')||' work; the next decision waits for a change or '
   ||case when public.project_standing_authorization(p.id) is not null then 'the recovery interval.' else 'your resume.' end);
 end if;
 if exists(select 1 from project_organization_nodes where project_id=p.id and kind<>'worker' and status='active' and decision_needed) or exists(select 1 from project_organization_work where project_id=p.id and status='queued') then return jsonb_build_object('waiting',true,'detail','Organizations are coordinating their accepted dependencies.');end if;$r$,
  'project_org_schedule_hierarchy braked stop');
 body:=pg_temp.negative_outcome_replace(body,
$a$project_kind='management',project_evidence=jsonb_build_object('organizationNodeId',n.id,'previousMissionId',previous_mid),team=$a$,
$r$project_kind='management',project_evidence=jsonb_build_object('organizationNodeId',n.id,'previousMissionId',previous_mid,'stateBefore',public.project_org_management_state(p.id,previous_mid)),team=$r$,
  'project_org_schedule_hierarchy session state');
 execute body;
end $patch$;

-- A completed session records the state after its decision and whether it
-- changed anything, from the batch exactly as it was committed.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_decide_before_director_recovery(uuid,uuid,jsonb)'::regprocedure);
begin
 if position('project_org_management_session_completed' in body)>0 then return; end if;
 body:=pg_temp.negative_outcome_replace(body,
$a$ update project_organization_decisions set decision=p_commands where assignment_id=p_job;$a$,
$r$ update project_organization_decisions set decision=p_commands where assignment_id=p_job;
 perform public.project_org_management_session_completed(p_job,p_commands);$r$,'project_org_decide_before_director_recovery completion');
 execute body;
end $patch$;

-- A session that changed nothing does not restart the failure bound.
do $patch$
declare body text:=pg_get_functiondef('public.project_management_failures_since(uuid,uuid)'::regprocedure);
begin
 if position('''unchanged''' in body)>0 then return; end if;
 body:=pg_temp.negative_outcome_replace(body,
$a$    and m.project_evidence->>'organizationNodeId'=p_node::text),'-infinity'::timestamptz),$a$,
$r$    and m.project_evidence->>'organizationNodeId'=p_node::text
    and coalesce(m.project_evidence->>'unchanged','false')<>'true'),'-infinity'::timestamptz),$r$,'project_management_failures_since');
 execute body;
end $patch$;

-- Governed commissioning: one bounded rerun of a failed lifecycle job, and a
-- mission stopped only by its own window is reopened by the manager's
-- contract or amendment, with the context ceiling of a running mission.
do $patch$
declare body text:=pg_get_functiondef('public.project_smart_contract(uuid,uuid,uuid,text,jsonb,uuid,uuid,uuid)'::regprocedure);
begin
 if position('project_org_mission_reopenable' in body)>0 then return; end if;
 body:=pg_temp.negative_outcome_replace(body,
$a$    and target.result->>'detail'=target.detail),false) then raise exception 'Resource amendment requires unchanged unexecuted assignment and exact prior contract';end if;$a$,
$r$    and target.result->>'detail'=target.detail),false)
    -- One bounded rerun of a failed lifecycle job whose calls are all settled.
    and not coalesce((existing.id is not null and not project_provider_mode(p.id)
     and p_package is null and p_work is null and p_target is not null and existing.target_assignment=p_target
     and target.status='failed' and target.lease is null and target.lease_until is null
     and public.project_org_lifecycle_rerun_eligible(target.id)
     and expected_hash=encode(sha256(convert_to(project_canonical(existing.contract),'UTF8')),'hex')
     and ((c-'tokens'-'deadline')#-'{estimate,tokens}')=((existing.contract-'tokens'-'deadline')#-'{estimate,tokens}')),false)
    then raise exception 'Resource amendment requires unchanged unexecuted assignment and exact prior contract';end if;$r$,
  'project_smart_contract rerun eligibility');
 body:=pg_temp.negative_outcome_replace(body,
$a$   or (exists(select 1 from mission_calls where job_id=target.id) and project_worker_request_correction(target.id) is null)$a$,
$r$   or (exists(select 1 from mission_calls where job_id=target.id) and project_worker_request_correction(target.id) is null
    and not public.project_org_lifecycle_rerun_eligible(target.id))$r$,'project_smart_contract settled calls');
 body:=pg_temp.negative_outcome_replace(body,
$a$    'priorAssignment',to_jsonb(target),'priorMission',to_jsonb(target_mission),'paidInference',0));$a$,
$r$    'priorAssignment',to_jsonb(target),'priorMission',to_jsonb(target_mission),'paidInference',0)
    ||case when target.status='failed' and public.project_org_lifecycle_rerun_eligible(target.id) then jsonb_build_object('kind','lifecycle-rerun-v1') else '{}'::jsonb end);$r$,
  'project_smart_contract amendment record');
 body:=pg_temp.negative_outcome_replace(body,
$a$   update agent_missions set status='running',deadline=greatest(deadline,(c->>'deadline')::timestamptz),updated_at=now()
    where id=target_mission.id;$a$,
$r$   if target_mission.status='blocked' and public.project_org_mission_reopenable(target_mission.id) then
    -- A mission stopped only by its own window is reopened by this governed amendment, within the project deadline.
    update agent_missions set status='running',detail=null,deadline=least(p.deadline,greatest(deadline,(c->>'deadline')::timestamptz)),updated_at=now()
     where id=target_mission.id;
    insert into project_events(project_id,event,data) values(p.id,'mission_window_reopened',jsonb_build_object('missionId',target_mission.id,
     'priorDeadline',target_mission.deadline,'deadline',least(p.deadline,greatest(target_mission.deadline,(c->>'deadline')::timestamptz)),
     'contractId',existing.id,'assignmentId',p_target,'decisionAssignmentId',p_job,'paidInference',0));
   else
   update agent_missions set status='running',deadline=greatest(deadline,(c->>'deadline')::timestamptz),updated_at=now()
    where id=target_mission.id;
   end if;$r$,'project_smart_contract amendment effect');
 body:=pg_temp.negative_outcome_replace(body,
$a$    and m.status='running' and m.deadline>now() and j.status in ('queued','awaiting_approval')$a$,
$r$    and (m.status='running' and m.deadline>now() or public.project_org_mission_reopenable(m.id)) and j.status in ('queued','awaiting_approval')$r$,
  'project_smart_contract read-only context');
 body:=pg_temp.negative_outcome_replace(body,
$a$returning id into v;$a$,
$r$returning id into v;
 if p_target is not null then
  select m.* into target_mission from mission_assignments j join agent_missions m on m.id=j.mission_id where j.id=p_target;
  -- A mission stopped only by its own window is reopened by this governed contract, within the project deadline.
  if target_mission.status='blocked' and public.project_org_mission_reopenable(target_mission.id)
   and exists(select 1 from agent_missions manager where manager.id=p.active_mission_id and manager.project_kind='management'
    and manager.project_evidence->>'previousMissionId'=target_mission.id::text) then
   update agent_missions set status='running',detail=null,deadline=least(p.deadline,greatest(deadline,(c->>'deadline')::timestamptz)),updated_at=now()
    where id=target_mission.id;
   insert into project_events(project_id,event,data) values(p.id,'mission_window_reopened',jsonb_build_object('missionId',target_mission.id,
    'priorDeadline',target_mission.deadline,'deadline',least(p.deadline,greatest(target_mission.deadline,(c->>'deadline')::timestamptz)),
    'contractId',v,'assignmentId',p_target,'decisionAssignmentId',p_job,'paidInference',0));
  end if;
 end if;$r$,'project_smart_contract new contract');
 execute body;
end $patch$;

-- An authority refusal of contracted work goes to the manager responsible for
-- it, once per assignment, reason and contract.
do $patch$
declare body text:=pg_get_functiondef('public.mission_claim_refused(uuid,text)'::regprocedure);
begin
 if position('project_org_return_assignment' in body)>0 then return; end if;
 body:=pg_temp.negative_outcome_replace(body,
$a$ raise warning 'Mission assignment % was not admitted and is offered again later: %',j.id,reason;$a$,
$r$ if m.project_id is not null and reason in ('SMART authority changed or expired','SMART assignment capacity exhausted',
  'SMART cumulative token authority exhausted','Immediate manager SMART admission required before worker execution') then
  begin
   perform public.project_org_return_assignment(j.id,reason);
  exception when others then
   raise warning 'Mission assignment % could not be returned to its manager: %',j.id,sqlerrm;
  end;
 end if;
 raise warning 'Mission assignment % was not admitted and is offered again later: %',j.id,reason;$r$,'mission_claim_refused');
 execute body;
end $patch$;

-- The admission of every claimed assignment: contracted lifecycle work yet to
-- run on a reporting line with an accepted node has that line reactivated
-- first, within the same claim, or is refused when no deadline can hold it or
-- when its manager's failed sessions wait for the parent's decision. Both
-- claim functions set an assignment running only through this trigger.
do $patch$
declare body text:=pg_get_functiondef('public.project_smart_assignment_guard()'::regprocedure);
begin
 if position('project_org_claim_line' in body)>0 then return; end if;
 body:=pg_temp.negative_outcome_replace(body,
$a$ then perform project_smart_admit(new.id);end if;$a$,
$r$ then perform public.project_org_claim_line(new.id);perform project_smart_admit(new.id);end if;$r$,
  'project_smart_assignment_guard claim');
 execute body;
end $patch$;

-- Identical findings after a targeted repair: a named block for a covered
-- organization project, a failure otherwise. A named block records the state
-- it stopped at, so that a change resumes it.
do $patch$
declare body text:=pg_get_functiondef('public.finish_work_project(uuid,uuid,text,jsonb)'::regprocedure);
begin
 if position('project_org_named_stop_kind' in body)>0 then return; end if;
 body:=pg_temp.negative_outcome_replace(body,
$a$   terminal_failure:=true;action:='block';payload:=payload||jsonb_build_object('detail','The same acceptance failure remains after targeted repair. Execution failed; no identical repair was started.');$a$,
$r$   if p.organization_version=1 and public.project_standing_authorization(p.id) is not null then
    action:='block';payload:=payload||jsonb_build_object('detail','The same acceptance failure remains after targeted repair. No identical repair was started; saved work, findings and usage records are retained.');
   else
   terminal_failure:=true;action:='block';payload:=payload||jsonb_build_object('detail','The same acceptance failure remains after targeted repair. Execution failed; no identical repair was started.');
   end if;$r$,'finish_work_project identical findings');
 body:=pg_temp.negative_outcome_replace(body,
$a$ ok:=finish_work_project_lifecycle(p_id,p_lease,action,payload);$a$,
$r$ if action='block' and not terminal_failure and p.organization_version=1 and public.project_org_named_stop_kind(payload->>'detail') is not null then
  payload:=payload||jsonb_build_object('namedStop',public.project_org_named_stop_kind(payload->>'detail'),
   'managementState',public.project_org_management_state(p.id,public.project_org_lifecycle_mission(p.id)));
 end if;
 ok:=finish_work_project_lifecycle(p_id,p_lease,action,payload);$r$,'finish_work_project named stop state');
 execute body;
end $patch$;

-- The way back from the named stops of this release: a session that changed
-- nothing resumes at once on a change and otherwise on the existing recovery
-- interval; the others resume when their recorded state changes.
do $patch$
declare body text:=pg_get_functiondef('public.project_standing_resume(uuid,jsonb)'::regprocedure);
begin
 if position('project_org_named_stop_kind' in body)>0 then return; end if;
 body:=pg_temp.negative_outcome_replace(body,
$a$ usage_at timestamptz; usage_before text; usage_detail text;$a$,
$r$ usage_at timestamptz; usage_before text; usage_detail text; named_state text; named_changed boolean:=false; named_record jsonb;$r$,'project_standing_resume declarations');
 body:=pg_temp.negative_outcome_replace(body,
$a$ elsif p.detail like 'No new completed artifact or external execution transition for %' then kind:='no_progress';$a$,
$r$ elsif p.detail like 'No new completed artifact or external execution transition for %' then kind:='no_progress';
 elsif public.project_org_named_stop_kind(p.detail) is not null then kind:=public.project_org_named_stop_kind(p.detail);$r$,
  'project_standing_resume kinds');
 body:=pg_temp.negative_outcome_replace(body,
$a$ due:=stopped+least(interval '1 hour',interval '5 minutes'*power(2,least(rounds,8))::integer);
 if clock_timestamp()<due then return jsonb_build_object('waiting',true,'kind',kind,'until',due,'round',rounds+1); end if;$a$,
$r$ if public.project_org_named_stop_kind(p.detail)=kind then
  -- The state the stop was recorded at. A stop recorded before this state was
  -- kept is decided once more under the current rules.
  select e.data->>'managementState' into named_state from public.project_events e where e.project_id=p.id and e.event='block'
   order by e.created_at desc,e.id desc limit 1;
  named_changed:=named_state is null
   or named_state is distinct from public.project_org_management_state(p.id,public.project_org_lifecycle_mission(p.id));
  if kind='repair_unavailable' and not named_changed then
   -- An unavailable bounded repair of a package also resumes when the limit that stopped it has changed.
   select e.data into named_record from public.project_events e where e.project_id=p.id and e.event='package_repair_unavailable'
    order by e.created_at desc,e.id desc limit 1;
   named_changed:=coalesce(named_record->>'packageId','') ~ uuid_text
    and (public.project_org_package_repair_availability((named_record->>'packageId')::uuid)->>'limit') is distinct from named_record->>'limit';
  end if;
  if kind<>'management_unchanged' and not named_changed then
   return jsonb_build_object('waiting',true,'kind',kind,'reason','This stop resumes when its recorded project state changes.');
  end if;
 end if;
 due:=stopped+least(interval '1 hour',interval '5 minutes'*power(2,least(rounds,8))::integer);
 if clock_timestamp()<due and not named_changed then return jsonb_build_object('waiting',true,'kind',kind,'until',due,'round',rounds+1); end if;$r$,
  'project_standing_resume timing');
 execute body;
end $patch$;

-- A completed mission whose window has passed does not make a stopped project
-- unresumable, and the owner's resume lifts a stop of management that changed
-- nothing whatever the lifecycle mission is.
do $patch$
declare body text:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
begin
 if position('status<>''completed'' and deadline<=now()' in body)>0 then return; end if;
 body:=pg_temp.negative_outcome_replace(body,
$a$exists(select 1 from agent_missions where id=p.active_mission_id and (status in ('blocked','stopped') or deadline<=now()))$a$,
$r$public.project_org_named_stop_kind(p.detail) is distinct from 'management_unchanged'
  and exists(select 1 from agent_missions where id=p.active_mission_id and (status in ('blocked','stopped') or status<>'completed' and deadline<=now()))$r$,
  'control_work_project resume');
 execute body;
end $patch$;

do $grants$
declare f text;
begin
 foreach f in array array[
  'public.project_org_named_stop_kind(text)','public.project_org_lifecycle_mission(uuid)',
  'public.project_org_management_state(uuid,uuid)','public.project_org_mission_reopenable(uuid)',
  'public.project_org_lifecycle_rerun_eligible(uuid)','public.project_org_resource_correction_eligible(uuid)',
  'public.project_org_work_window(uuid,uuid,uuid,uuid)','public.project_org_manager_exhausted(uuid,uuid,uuid)',
  'public.project_org_attention_detail(uuid)','public.project_org_line_hold(uuid)','public.project_org_held_work(uuid)',
  'public.project_org_claim_line(uuid)','public.project_org_attention(uuid)',
  'public.project_org_manager_attention(uuid)','public.project_org_lifecycle_job_stop(uuid,uuid)',
  'public.project_org_lifecycle_stop(uuid,uuid)',
  'public.project_org_independent_failure(uuid,text)','public.project_org_outcome_elsewhere(uuid,uuid)',
  'public.project_org_management_braked(uuid,uuid,uuid)','public.project_org_management_session_completed(uuid,jsonb)',
  'public.project_org_return_assignment(uuid,text)','public.project_org_package_repair_availability(uuid)',
  'public.project_org_package_repair_capacity(uuid,uuid,jsonb)','public.project_org_reopen_verified_package(uuid,uuid,text)'] loop
  execute format('revoke all on function %s from public, anon, authenticated',f);
  execute format('grant execute on function %s to service_role',f);
 end loop;
end $grants$;

commit;
