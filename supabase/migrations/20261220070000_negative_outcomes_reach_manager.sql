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
-- * A failed final assessment or deployed check, verified here against the
--   stored review or deployed acceptance result, reopens the accepted package
--   that carries the verified head. Its manager decides one bounded repair
--   with the existing repair_package. The reopen spends no cycle, attempt or
--   usage. When no bounded repair remains the project stops with a named
--   block that resumes when the recorded state changes.
-- * repair_package admits the next assignment of the package's role contracts
--   within what the package already authorises: at most one more assignment,
--   within the package attempt limit; a deadline only later and never beyond
--   the package, worker, manager or project deadline; tokens never raised.
-- * A failed lifecycle job whose calls are all settled has one bounded rerun
--   decision, through the existing governed resource amendment.
-- * A lifecycle mission stopped only by its own window is reopened by the
--   manager's governed commissioning, within the project, manager and worker
--   deadlines, with the read-only context ceiling of a running mission.
-- * A contracted job refused for SMART authority reasons flags its manager
--   once per assignment, reason and contract.
-- * A management session that changed nothing is not repeated for the same
--   state: the project stops with a named block that resumes at once on a
--   change and otherwise on the existing recovery interval.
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
  when p_detail like 'Project management made no change to the % work; the next decision waits for a change or the recovery interval.' then 'management_unchanged'
  when p_detail like 'Final package repair unavailable within its bounded authority: %' then 'repair_unavailable'
  when p_detail like 'The same acceptance failure remains after targeted repair. No identical repair was started;%' then 'repair_identical_findings'
  when p_detail like 'The % worker failed before its result could be verified: %' then 'lifecycle_job_failed'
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
-- position and the project's own bounds, the given lifecycle mission with its
-- jobs and the settlement of their calls, packages, contracts, open
-- exceptions, organization, work, scope grants and closures. Decision flags,
-- leases, status and management sessions themselves are left out.
create or replace function public.project_org_management_state(p_project uuid,p_mission uuid)
 returns text language plpgsql stable security definer set search_path to 'public','pg_temp' as $function$
declare p public.work_projects; m public.agent_missions;
begin
 select * into p from public.work_projects where id=p_project;
 if p.id is null then return null; end if;
 select * into m from public.agent_missions where id=p_mission and project_id=p.id;
 return md5(jsonb_build_object(
  'phase',p.phase,'milestone',p.milestone_index,'head',p.verified_sha,'scope',p.approved_hash,'cycles',p.cycles,
  'preview',p.preview->>'headSha',
  'bounds',jsonb_build_array(p.deadline,p.max_cycles,p.max_missions,p.token_allowance),
  'mission',case when m.id is null then null else jsonb_build_array(m.id,m.status,m.deadline,m.detail) end,
  'jobs',(select coalesce(jsonb_agg(jsonb_build_array(j.id,j.status,j.attempts,md5(coalesce(j.result::text,''))) order by j.id),'[]'::jsonb)
   from public.mission_assignments j where j.mission_id=m.id),
  'calls',(select jsonb_build_array(count(*) filter (where mc.status<>'completed' or mc.actual_tokens is null),count(*))
   from public.mission_calls mc join public.mission_assignments j on j.id=mc.job_id where j.mission_id=m.id),
  'settlement',(select count(*) from public.benchmark_budget_calls bc join public.benchmark_budget_accounts ba on ba.id=bc.account_id
   join public.mission_assignments j on j.id=ba.developer_task_id where j.mission_id=m.id and bc.state<>'settled'),
  'packages',(select coalesce(jsonb_agg(jsonb_build_array(w.id,w.status,w.findings,
    (select count(*) from public.project_work_package_attempts a where a.package_id=w.id),
    w.deadline,w.max_attempts,w.token_limit,w.ceiling_microusd) order by w.id),'[]'::jsonb)
   from public.project_work_packages w where w.project_id=p.id),
  'contracts',(select coalesce(jsonb_agg(jsonb_build_array(c.id,c.max_assignments,c.token_limit,c.deadline,md5(c.contract::text),
    (select count(*) from public.project_worker_admissions b where b.contract_id=c.id)) order by c.id),'[]'::jsonb)
   from public.project_worker_contracts c where c.project_id=p.id),
  'exceptions',(select coalesce(jsonb_agg(jsonb_build_array(e.id,e.owner_id) order by e.id),'[]'::jsonb)
   from public.project_organization_exceptions e where e.project_id=p.id and e.status='open'),
  'nodes',(select coalesce(jsonb_agg(jsonb_build_array(x.id,x.status,x.tools,x.deadline,x.token_limit) order by x.id),'[]'::jsonb)
   from public.project_organization_nodes x where x.project_id=p.id),
  'work',(select coalesce(jsonb_agg(jsonb_build_array(o.id,o.status) order by o.id),'[]'::jsonb)
   from public.project_organization_work o where o.project_id=p.id),
  'grants',(select coalesce(jsonb_agg(jsonb_build_array(g.node_id,g.scope_hash,g.paths) order by g.node_id,g.scope_hash),'[]'::jsonb)
   from public.project_organization_scope_grants g join public.project_organization_nodes x on x.id=g.node_id where x.project_id=p.id),
  'closures',(select count(*) from public.project_organization_closures c where c.project_id=p.id)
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

-- Work of one lifecycle mission that waits for its manager's decision, and
-- that manager: a refused contracted assignment until the manager's next
-- session, a failed job with its one rerun available, and unexecuted work of
-- a mission stopped only by its own window.
create or replace function public.project_org_attention(p_mission uuid)
 returns table(manager_id uuid,assignment_id uuid,reason text)
 language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select r.manager_id,r.assignment_id,'returned_assignment'::text from (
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
 union
 select c.manager_id,j.id,'lifecycle_rerun' from public.mission_assignments j
  join public.project_worker_contracts c on c.target_assignment=j.id
  where j.mission_id=p_mission and j.status='failed' and public.project_org_lifecycle_rerun_eligible(j.id)
 union
 select coalesce(c.manager_id,w.parent_id),j.id,'expired_window' from public.mission_assignments j
  left join public.project_worker_contracts c on c.target_assignment=j.id
  left join public.project_organization_assignments b on b.assignment_id=j.id
  left join public.project_organization_nodes w on w.id=b.node_id and w.kind='worker'
  where j.mission_id=p_mission and j.status in ('queued','awaiting_approval') and j.lease is null
   and coalesce(c.manager_id,w.parent_id) is not null and public.project_org_mission_reopenable(p_mission)
$function$;

create or replace function public.project_org_manager_attention(p_mission uuid)
 returns boolean language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select p_mission is not null and exists(select 1 from public.project_org_attention(p_mission))
$function$;

-- Whether the latest session of a manager about this lifecycle mission
-- changed nothing and nothing has changed since, so that another session
-- would decide about the same state again. The recovery interval of the
-- named stop allows one more session.
create or replace function public.project_org_management_braked(p_project uuid,p_node uuid,p_previous uuid)
 returns boolean language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select coalesce((select s.status='completed' and s.project_evidence->>'unchanged'='true'
   and (s.project_evidence->>'previousMissionId') is not distinct from p_previous::text
   and s.project_evidence->>'stateAfter'=public.project_org_management_state(p_project,p_previous)
   and not exists(select 1 from public.project_events e where e.project_id=p_project and e.event='standing_project_retry'
    and e.data->>'kind'='management_unchanged' and e.created_at>(s.project_evidence->>'completedAt')::timestamptz)
  from public.agent_missions s where s.project_id=p_project and s.project_kind='management'
   and s.project_evidence->>'organizationNodeId'=p_node::text
  order by s.created_at desc,s.id desc limit 1),false)
$function$;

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

-- A failed final assessment or deployed browser check, verified here against
-- the stored review or deployed acceptance result, reopens the accepted
-- package that carries the verified head for its manager. Spends no cycle,
-- attempt or usage. Called again for the same failure it returns the record.
create or replace function public.project_org_reopen_verified_package(p_project uuid,p_lease uuid,p_findings jsonb,p_source text)
 returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare p public.work_projects; w public.project_work_packages; m public.agent_missions; review public.mission_assignments;
 expected jsonb; failed text[]; matches integer;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from public.work_projects where id=p_project and lease=p_lease and p_lease is not null and lease_until>now()
  and status='running' and deadline>now() for update;
 if p.id is null then raise exception 'Project lease required'; end if;
 if p.organization_version is distinct from 1 or public.project_provider_mode(p.id) then
  raise exception 'Final package repair belongs to organization projects';
 end if;
 if p.approved_hash is null or p.approved_hash is distinct from p.approval_hash or coalesce(p.verified_sha,'') !~ '^[a-f0-9]{40}$' then
  raise exception 'Final package repair requires the approved scope and its verified head';
 end if;
 if jsonb_typeof(p_findings) is distinct from 'array' or jsonb_array_length(p_findings) not between 1 and 50
  or exists(select 1 from jsonb_array_elements(p_findings) f where jsonb_typeof(f) is distinct from 'string' or length(f#>>'{}') not between 1 and 8000) then
  raise exception 'Final package repair requires one to fifty recorded findings of at most 8000 characters each';
 end if;
 if p_source is null or p_source not in ('assessment_review','deployed_browser') then raise exception 'Unknown independent failure source'; end if;
 select x.* into w from public.project_work_packages x where x.project_id=p.id and x.scope_hash=p.approved_hash
  and x.status in ('rejected','repair') and x.evidence->'independentFailure'->>'head'=p.verified_sha
  and x.evidence->'independentFailure'->>'source'=p_source and x.evidence->'independentFailure'->'findings'=p_findings
  and (x.evidence->'independentFailure'->>'missionId') is not distinct from p.active_mission_id::text
  order by x.created_at desc,x.id desc limit 1;
 if w.id is not null then return jsonb_build_object('reopened',true,'packageId',w.id,'managerId',w.manager_id,'recorded',true); end if;
 select count(*) into matches from public.project_work_packages x where x.project_id=p.id and x.scope_hash=p.approved_hash
  and x.status='accepted' and x.evidence->>'head'=p.verified_sha;
 if matches<>1 then raise exception 'Final package repair unavailable: no single accepted package carries the verified head'; end if;
 select x.* into w from public.project_work_packages x where x.project_id=p.id and x.scope_hash=p.approved_hash
  and x.status='accepted' and x.evidence->>'head'=p.verified_sha for update;
 if p_source='assessment_review' then
  select * into m from public.agent_missions where id=p.active_mission_id and project_id=p.id;
  if p.phase is distinct from 'assessment' or m.id is null or m.project_kind is distinct from 'assessment' or m.status is distinct from 'blocked'
   or p.preview->'browserAcceptance'->>'passed' is distinct from 'true' or p.preview->>'headSha' is distinct from p.verified_sha then
   raise exception 'A failed final assessment requires the blocked assessment of the verified head';
  end if;
  select * into review from public.mission_assignments where mission_id=m.id and role='review' and status='completed'
   order by created_at desc,id desc limit 1;
  if review.id is null or review.result->>'verdict' is distinct from 'changes_requested' or jsonb_typeof(review.result->'checks') is distinct from 'array' then
   raise exception 'A failed final assessment requires its completed independent review with changes requested';
  end if;
  -- The failed checks exactly as the assessment reports them: 'id: evidence'.
  select coalesce(jsonb_agg(to_jsonb(
    case when not (x.ck ? 'id') then 'undefined' when jsonb_typeof(x.ck->'id')='null' then 'null' else x.ck->>'id' end
    ||': '||case when jsonb_typeof(x.ck->'evidence') is null or jsonb_typeof(x.ck->'evidence')='null' then 'Failed acceptance check' else x.ck->>'evidence' end)
   order by x.i),'[]'::jsonb) into expected
   from jsonb_array_elements(review.result->'checks') with ordinality x(ck,i)
   where jsonb_typeof(x.ck)='object' and x.ck->'passed'='false'::jsonb;
  if expected is distinct from p_findings then raise exception 'Findings must be the failed checks of the recorded independent review'; end if;
 else
  if p.phase is distinct from 'browser_check' or p.active_mission_id is not null or p.preview->>'headSha' is distinct from p.verified_sha
   or coalesce(p.preview->>'deploymentId','') !~ '^[0-9]{1,18}$' or coalesce(p.preview->>'statusId','') !~ '^[0-9]{1,18}$'
   or jsonb_typeof(p.spec->'finalContract'->'scenarios') is distinct from 'array' then
   raise exception 'A failed deployed check requires the deployed candidate of the verified head';
  end if;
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
   raise exception 'A failed deployed check requires its complete stored deployed acceptance';
  end if;
  select coalesce(array_agg(s.v->>'name' order by s.i),'{}'::text[]) into failed
   from jsonb_array_elements(p.spec->'finalContract'->'scenarios') with ordinality s(v,i)
   where exists(select 1 from public.deployed_acceptance_units u where u.project_id=p.id and u.purpose='browser_check'
    and u.unit ~ ('^scenario-matrix:[^:]+:'||(s.i-1)::text||'$')
    and (u.result->'check'->>'name' is distinct from s.v->>'name' or u.result->'check'->'passed' is distinct from 'true'::jsonb))
    -- A failed rendered visual capture is reported on the first scenario's check.
    or s.i=1 and exists(select 1 from public.deployed_acceptance_units u where u.project_id=p.id and u.purpose='browser_check'
     and u.unit ~ '^visual:[^:]+$' and u.status='complete' and u.head_sha=p.verified_sha
     and u.deployment_id=(p.preview->>'deploymentId')::bigint and u.status_id=(p.preview->>'statusId')::bigint
     and u.result->'passed'='false'::jsonb);
  -- Each finding names a different approved scenario whose stored result failed.
  if jsonb_array_length(p_findings)>cardinality(failed)
   or (select count(distinct f) from jsonb_array_elements_text(p_findings) f)<>jsonb_array_length(p_findings)
   or exists(select 1 from jsonb_array_elements_text(p_findings) f where not exists(select 1 from unnest(failed) n where starts_with(f,n||': '))) then
   raise exception 'Findings must be the failed checks of the stored deployed acceptance';
  end if;
 end if;
 update public.project_work_packages set status='rejected',findings=p_findings,
  evidence=coalesce(evidence,'{}'::jsonb)||jsonb_build_object('independentFailure',jsonb_build_object('source',p_source,'phase',p.phase,
   'missionId',p.active_mission_id,'head',p.verified_sha,'findings',p_findings,'priorStatus',w.status,'at',now()))
  where id=w.id;
 update public.project_organization_nodes set decision_needed=true,status='active' where id=w.manager_id;
 insert into public.project_events(project_id,event,data) values(p.id,'package_reopened_by_independent_failure',jsonb_build_object(
  'packageId',w.id,'managerId',w.manager_id,'phase',p.phase,'missionId',p.active_mission_id,'head',p.verified_sha,
  'findings',p_findings,'source',p_source,'paidInference',0));
 return jsonb_build_object('reopened',true,'packageId',w.id,'managerId',w.manager_id);
end $function$;

-- repair_package: identical findings after a targeted repair are refused
-- before the repair is set, and the role contracts admit the repair's
-- assignment within the package's own authority.
do $patch$
declare body text:=pg_get_functiondef('public.project_package_command(uuid,uuid,jsonb)'::regprocedure);
begin
 if position('project_org_package_repair_capacity' in body)>0 then return; end if;
 body:=pg_temp.negative_outcome_replace(body,
$a$ update project_work_packages set status='repair' where id=w.id;$a$,
$r$ -- An unchanged failed repair is not permission for another repair of the same scope and milestone.
 if exists(select 1 from project_events e where e.project_id=p.id and e.event='retry' and e.data->'findings'=w.findings
  and e.data->>'scopeHash'=p.approved_hash
  and (e.data->>'milestoneIndex')::integer=least(p.milestone_index,jsonb_array_length(p.spec->'milestones')-1))
 then raise exception 'Bounded package repair unavailable: the same acceptance failure remains after targeted repair';end if;
 perform public.project_org_package_repair_capacity(w.id,p_job,c->'capacity');
 update project_work_packages set status='repair' where id=w.id;$r$,'project_package_command repair');
 execute body;
end $patch$;

-- The scheduler: a reopened final package is found by its verified head when
-- no attempt row belongs to the active mission. When no bounded repair
-- remains, the project stops with a named block.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_schedule_before_director_recovery(uuid,uuid)'::regprocedure);
begin
 if position('independentFailure' in body)>0 then return; end if;
 body:=pg_temp.negative_outcome_replace(body,
$a$ select x.* into w from project_work_packages x join project_work_package_attempts a on a.package_id=x.id where a.mission_id=p.active_mission_id;$a$,
$r$ select x.* into w from project_work_packages x join project_work_package_attempts a on a.package_id=x.id where a.mission_id=p.active_mission_id;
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
-- returned, failed or expired work is open.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_schedule(uuid,uuid)'::regprocedure);
begin
 if position('project_org_manager_attention' in body)>0 then return; end if;
 body:=pg_temp.negative_outcome_replace(body,
$a$    AND project_smart_pending(active_mission_id)) THEN RETURN NULL; END IF;$a$,
$r$    AND (project_smart_pending(active_mission_id) OR public.project_org_manager_attention(active_mission_id))) THEN RETURN NULL; END IF;$r$,
  'project_org_schedule direct shape');
 execute body;
end $patch$;

-- The hierarchy: attention reaches the responsible manager in every lifecycle
-- phase; a session records the state it decided about; a manager whose last
-- session changed nothing is not asked again about the same state.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure);
begin
 if position('project_org_management_braked' in body)>0 then return; end if;
 body:=pg_temp.negative_outcome_replace(body,
$a$ if not exists(select 1 from agent_missions where id=p.active_mission_id and status in ('completed','blocked')) and not project_smart_pending(p.active_mission_id) then return null;end if;$a$,
$r$ if not exists(select 1 from agent_missions where id=p.active_mission_id and status in ('completed','blocked')) and not project_smart_pending(p.active_mission_id) and not public.project_org_manager_attention(p.active_mission_id) then return null;end if;$r$,
  'project_org_schedule_hierarchy active mission');
 body:=pg_temp.negative_outcome_replace(body,
$a$ if p.phase='assessment' and previous_mid is not null and not exists(select 1 from project_organization_closures where project_id=p.id) then update project_organization_nodes set decision_needed=true where project_id=p.id and kind='project_director';end if;$a$,
$a$ if p.phase='assessment' and previous_mid is not null and not exists(select 1 from project_organization_closures where project_id=p.id) then update project_organization_nodes set decision_needed=true where project_id=p.id and kind='project_director';end if;
 -- The manager responsible for returned, failed or expired lifecycle work decides in every phase.
 if previous_mid is not null then
  update project_organization_nodes x set decision_needed=true where x.project_id=p.id and x.kind<>'worker' and not x.decision_needed
   and x.id in (select a.manager_id from public.project_org_attention(previous_mid) a);
 end if;$a$,'project_org_schedule_hierarchy attention');
 body:=pg_temp.negative_outcome_replace(body,
$a$ select * into n from project_organization_nodes where id=w.node_id;
 end if;$a$,
$r$ select * into n from project_organization_nodes where id=w.node_id;
 end if;
 -- A manager whose last session about this work changed nothing is not asked again about the same state.
 if n.kind<>'worker' and public.project_org_management_braked(p.id,n.id,previous_mid) then
  if exists(select 1 from project_organization_nodes x where x.project_id=p.id and x.id<>n.id and x.kind<>'worker' and x.status='active'
   and x.decision_needed and x.deadline>now() and project_org_dependencies_ready(x.id)
   and not public.project_org_management_braked(p.id,x.id,previous_mid)) then
   update project_organization_nodes set decision_needed=false where id=n.id;
   return jsonb_build_object('waiting',true,'detail','A manager whose last decision changed nothing waits for a change; another manager decides first.');
  end if;
  return jsonb_build_object('blocked','Project management made no change to the '||coalesce(p.phase,'current')||' work; the next decision waits for a change or the recovery interval.');
 end if;$r$,'project_org_schedule_hierarchy brake');
 body:=pg_temp.negative_outcome_replace(body,
$a$project_kind='management',project_evidence=jsonb_build_object('organizationNodeId',n.id,'previousMissionId',previous_mid),team=$a$,
$r$project_kind='management',project_evidence=jsonb_build_object('organizationNodeId',n.id,'previousMissionId',previous_mid,'stateBefore',public.project_org_management_state(p.id,previous_mid)),team=$r$,
  'project_org_schedule_hierarchy session state');
 execute body;
end $patch$;

-- A completed session records the state after its decision and whether it
-- changed anything.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_decide_hierarchy(uuid,uuid,jsonb)'::regprocedure);
begin
 if position('management_session_completed' in body)>0 then return; end if;
 body:=pg_temp.negative_outcome_replace(body,
$a$ update agent_missions set status='completed',result='Management decisions committed' where id=mid;$a$,
$r$ update agent_missions set status='completed',result='Management decisions committed',
  project_evidence=coalesce(project_evidence,'{}'::jsonb)||(select jsonb_build_object('stateAfter',s.state,
   'unchanged',coalesce(agent_missions.project_evidence->>'stateBefore'=s.state,false),'completedAt',clock_timestamp())
   from (select public.project_org_management_state(p.id,case when coalesce(agent_missions.project_evidence->>'previousMissionId','')
    ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (agent_missions.project_evidence->>'previousMissionId')::uuid end) state) s)
  where id=mid;
 insert into project_events(project_id,event,data) select p.id,'management_session_completed',jsonb_build_object('missionId',x.id,
  'managerId',n.id,'assignmentId',p_job,'previousMissionId',x.project_evidence->'previousMissionId','unchanged',x.project_evidence->'unchanged',
  'stateAfter',x.project_evidence->'stateAfter') from agent_missions x where x.id=mid;$r$,'project_org_decide_hierarchy completion');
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
   -- An unavailable bounded repair resumes when what stopped it has changed.
   select e.data into named_record from public.project_events e where e.project_id=p.id and e.event='package_repair_unavailable'
    order by e.created_at desc,e.id desc limit 1;
   named_changed:=named_record is null
    or (named_record->>'packageId') !~ uuid_text
    or (public.project_org_package_repair_availability((named_record->>'packageId')::uuid)->>'limit') is distinct from named_record->>'limit';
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
-- unresumable.
do $patch$
declare body text:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
begin
 if position('status<>''completed'' and deadline<=now()' in body)>0 then return; end if;
 body:=pg_temp.negative_outcome_replace(body,
$a$exists(select 1 from agent_missions where id=p.active_mission_id and (status in ('blocked','stopped') or deadline<=now()))$a$,
$r$exists(select 1 from agent_missions where id=p.active_mission_id and (status in ('blocked','stopped') or status<>'completed' and deadline<=now()))$r$,
  'control_work_project resume');
 execute body;
end $patch$;

do $grants$
declare f text;
begin
 foreach f in array array[
  'public.project_org_named_stop_kind(text)','public.project_org_lifecycle_mission(uuid)',
  'public.project_org_management_state(uuid,uuid)','public.project_org_mission_reopenable(uuid)',
  'public.project_org_lifecycle_rerun_eligible(uuid)','public.project_org_attention(uuid)',
  'public.project_org_manager_attention(uuid)','public.project_org_management_braked(uuid,uuid,uuid)',
  'public.project_org_return_assignment(uuid,text)','public.project_org_package_repair_availability(uuid)',
  'public.project_org_package_repair_capacity(uuid,uuid,jsonb)','public.project_org_reopen_verified_package(uuid,uuid,jsonb,text)'] loop
  execute format('revoke all on function %s from public, anon, authenticated',f);
  execute format('grant execute on function %s to service_role',f);
 end loop;
end $grants$;

commit;
