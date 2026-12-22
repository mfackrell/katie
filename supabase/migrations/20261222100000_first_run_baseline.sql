-- A development task for which nothing was ever granted has no checkpoint of its own: it is still at the commit its
-- first run starts from, the baseSha of the binding its first approval was issued for. The database attests that
-- baseline while no execution grant, no budget call and no model call of the task exists and every approval of the
-- task is unused, unrevoked and was decided or continued from this same baseline. A task that was never attempted
-- carries no attempt or run marker and no claimed dispatch. A task whose first-run plan was claimed, but whose
-- dispatch never received a grant, is attested as well: it records no pull request and no run that finished its
-- work. A task with any granted run keeps its existing checkpoint rules. Nothing is granted, extended or decided
-- here.
--
-- An organization task is prepared once from its delegated first approval. It stays prepared while the newest
-- approval of that approval's chain is live and no approval of the chain was revoked: a delivery plan decided from
-- the first approval (by the owner, or under the owner's standing authorization, which the decision cites) keeps it
-- prepared after the first approval's own window ends. A chain whose newest approval lapsed, or any of whose
-- approvals was revoked, is not prepared.
--
-- The organization's conditions for native work of a task are readable without changing anything
-- (project_org_native_ready; project_org_native_condition reads them with or without the two deadlines a delivery
-- decision moves). An approval decided from the first-run baseline is claimed only while the database still attests
-- that baseline and the organization is ready; every other claim is unchanged.
--
-- A task of an organization project whose first authority could not be prepared yet waits at its own worker, which
-- prepares it again at every poll and hands it to its manager after a bounded time. The recovery of parked dispatches
-- leaves such a waiting task alone: counted as a failed dispatch, two waits would block the whole project.
begin;

create or replace function public.developer_first_run_baseline(p_task uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare t agent_tasks; j mission_assignments; root benchmark_native_spending_approvals; roots integer; cp jsonb;
begin
 select * into t from agent_tasks where id=p_task;
 select * into j from mission_assignments where id=p_task;
 if t.id is null or j.id is null or t.kind is distinct from 'development' or j.role is distinct from 'development'
  or t.status is null or jsonb_typeof(t.external) is distinct from 'object'
 then return null; end if;
 select count(*) into roots from benchmark_native_spending_approvals x where x.task_id=p_task and x.previous_developer_approval_id is null;
 if roots<>1 then return null; end if;
 select * into root from benchmark_native_spending_approvals x where x.task_id=p_task and x.previous_developer_approval_id is null;
 if root.trial_id is not null or root.account_id is null or root.consumed_at is not null or root.revoked_at is not null
  or root.developer_authority is null
  or root.developer_authority->>'version' is distinct from 'ordinary-developer-v1'
  or root.developer_authority ?| array['checkpoint','delivery','deliveryAuthorization']
  or coalesce(root.developer_authority->>'scopeHash','')!~'^[a-f0-9]{64}$'
  or coalesce(root.developer_authority#>>'{binding,baseSha}','')!~'^[a-f0-9]{40}$'
  or root.developer_authority#>>'{binding,projectId}' is distinct from root.project_id::text
 then return null; end if;
 cp:=jsonb_build_object('kind','first-run-baseline','version',1,'taskId',p_task::text,'projectId',root.project_id::text,
  'scopeHash',root.developer_authority->>'scopeHash','checkpointSha',root.developer_authority#>>'{binding,baseSha}','runId','');
 -- Every later approval of the task was decided or continued from exactly this baseline, was never used and is
 -- not revoked.
 if exists(select 1 from benchmark_native_spending_approvals x where x.task_id=p_task and x.id<>root.id
   and (x.trial_id is not null or x.developer_authority is null or x.consumed_at is not null or x.revoked_at is not null
    or x.developer_authority->'checkpoint' is distinct from cp)) then return null; end if;
 -- Work only happens under an execution grant: nothing of the task was ever granted, reserved or called.
 if exists(select 1 from benchmark_execution_grants g where g.mission_assignment_id=p_task or g.account_id=root.account_id
    or g.developer_approval_id in (select x.id from benchmark_native_spending_approvals x where x.task_id=p_task))
  or exists(select 1 from benchmark_budget_calls c where c.account_id=root.account_id)
  or exists(select 1 from mission_calls c where c.job_id=p_task)
 then return null; end if;
 -- A task the project dispatcher admitted runs outside a developer grant. That event cannot be changed or deleted,
 -- and it is read by the task alone.
 if exists(select 1 from project_events e where e.event='dispatch_admitted' and e.data->>'task'=p_task::text) then return null; end if;
 -- Never attempted: no attempt marker, no run marker and no claimed dispatch.
 if t.status in ('dispatching','blocked')
  and not (t.external ? 'attempted' and t.external->'attempted' is distinct from 'false'::jsonb)
  and not t.external ?| array['receipt','runId','runUrl','issueNumber','issueUrl','prNumber','prUrl','dispatchStartedAt',
    'developerDispatchSince','developerReleaseSha','developerDispatchRunPending','ungrantedStop','dispatchFailure']
  and not exists(select 1 from project_events e where e.project_id=root.project_id and e.event='developer_native_dispatch_claimed'
    and (e.data->>'taskId'=p_task::text
     or e.data->>'approvalId' in (select x.id::text from benchmark_native_spending_approvals x where x.task_id=p_task)))
 then return cp; end if;
 -- Attempted, never granted. An approval from this baseline is created only by the delivery position and
 -- continuation rules, which compare its checkpoint with this function, so the first one was created while the
 -- task was never attempted. From then on the task holds native developer authority: the dispatch recovery of
 -- ordinary project work leaves such a task alone, the dispatch claim of an ordinary task refuses a task of a
 -- project run, and an admission by the project dispatcher is excluded above. Only the native dispatch claim
 -- attempted the task, and that claim leads to work only through an execution grant, which is excluded above.
 if t.status in ('dispatching','blocked','submitted')
  and exists(select 1 from benchmark_native_spending_approvals x where x.task_id=p_task and x.id<>root.id
    and x.developer_authority->'checkpoint'=cp)
  and (t.external->'prUrl' is null or t.external->'prUrl'='null'::jsonb)
  and (t.external->'prNumber' is null or t.external->'prNumber'='null'::jsonb)
  and (not t.external ? 'receipt'
   or (jsonb_typeof(t.external->'receipt')='object' and t.external#>>'{receipt,outcome}' is not distinct from 'BLOCKED'))
  and (not t.external ? 'developerApprovalId' or exists(select 1 from benchmark_native_spending_approvals x
    where x.task_id=p_task and x.id::text=t.external->>'developerApprovalId'))
 then return cp; end if;
 return null;
end $function$;
revoke all on function public.developer_first_run_baseline(uuid) from public,anon,authenticated;
grant execute on function public.developer_first_run_baseline(uuid) to service_role;

-- The organization's own conditions for native work of a task, read without changing anything: null when they
-- hold, or when the task's project is not an organization project; otherwise the condition that fails. An
-- assignment lease and a running assignment, mission or project are not among them: a decision revives a task
-- that stopped. The deadlines of the project and of the worker node are among them, and the decision of a delivery
-- plan moves both to its own cutoff: p_deadlines false leaves these two comparisons out, for a rule that is asked
-- before that decision. Every other condition is one a delivery decision cannot restore. Admission of each call
-- stays with the guards on the call tables.
create or replace function public.project_org_native_condition(p_task uuid, p_deadlines boolean)
returns text
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare j mission_assignments; p work_projects; a project_organization_authority; n project_organization_nodes;
 w project_work_packages; r project_runs;
begin
 select * into j from mission_assignments where id=p_task;
 select x.* into p from work_projects x join agent_missions m on m.project_id=x.id where m.id=j.mission_id;
 if j.id is null or p.id is null then return 'task_unbound'; end if;
 if p.organization_version is distinct from 1 then return null; end if;
 if p.deadline is null or (p_deadlines is not false and p.deadline<=now()) then return 'project_deadline'; end if;
 if p.status is null or p.status not in ('running','blocked') then return 'project_status'; end if;
 if p.approved_hash is null or p.approval_hash is distinct from p.approved_hash then return 'project_scope'; end if;
 select * into a from project_organization_authority where project_id=p.id and autonomous_execution
  and objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex');
 if a.project_id is null then return 'organization_authority'; end if;
 select x.* into n from project_organization_assignments b join project_organization_nodes x on x.id=b.node_id
  where b.assignment_id=j.id and x.agent_id=j.agent_id and x.kind='worker' and x.status='active'
   and 'development'=any(x.tools) and (p_deadlines is false or x.deadline>now());
 if n.id is null then return 'worker_node'; end if;
 if public.project_org_dependencies_ready(n.id) is not true then return 'dependencies'; end if;
 if not exists(select 1 from project_organization_scope_grants g where g.node_id=n.id and g.scope_hash=p.approved_hash)
 then return 'scope_grant'; end if;
 select x.* into w from project_work_packages x join project_work_package_attempts t on t.package_id=x.id
  where t.mission_id=j.mission_id;
 select * into r from project_runs where mission_id=j.mission_id;
 if w.id is null then return 'package'; end if;
 if w.worker_id is distinct from n.id or n.parent_id is distinct from w.manager_id then return 'package_worker'; end if;
 if r.binding->'allowedPaths' is distinct from
   (select c.contract->'paths' from project_worker_contracts c where c.package_id=w.id and c.role='development')
 then return 'package_paths'; end if;
 if r.binding->>'scopeHash' is distinct from w.scope_hash then return 'package_scope'; end if;
 return null;
end $function$;
revoke all on function public.project_org_native_condition(uuid,boolean) from public,anon,authenticated;
grant execute on function public.project_org_native_condition(uuid,boolean) to service_role;

-- Every condition, both deadlines included: what the dispatcher asks before a claim and what the claim itself tests.
create or replace function public.project_org_native_ready(p_task uuid)
returns text
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
 return public.project_org_native_condition(p_task,true);
end $function$;
revoke all on function public.project_org_native_ready(uuid) from public,anon,authenticated;
grant execute on function public.project_org_native_ready(uuid) to service_role;

-- Exactly one occurrence of the anchor is replaced, or the migration fails and changes nothing.
create or replace function pg_temp.first_run_replace(body text, anchor text, replacement text, what text) returns text language plpgsql as $replace$
begin
 if (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 then raise exception 'Unexpected predecessor of %', what; end if;
 return replace(body,anchor,replacement);
end $replace$;

do $patch$
declare body text:=pg_get_functiondef('public.project_org_prepare_native_hierarchy(uuid,uuid)'::regprocedure);
begin
 if position('first-run-delivery-chain-leaf' in body)>0 then return; end if;
 execute pg_temp.first_run_replace(body,
$old$ if exists(select 1 from project_organization_native_delegations d join benchmark_native_spending_approvals approval on approval.id=d.approval_id where d.task_id=p_task and d.node_id=n.id and d.scope_hash=p.approved_hash and approval.deadline>now() and approval.revoked_at is null) then return true;end if;$old$,
$new$ -- first-run-delivery-chain-leaf: prepared while the newest approval of the delegated approval's chain is live
 -- and no approval of that chain was revoked.
 if exists(with recursive chain(id,depth) as (
    select d.approval_id,0 from project_organization_native_delegations d
     where d.task_id=p_task and d.node_id=n.id and d.scope_hash=p.approved_hash and d.approval_id is not null
    union all select x.id,c.depth+1 from chain c join benchmark_native_spending_approvals x
     on x.previous_developer_approval_id=c.id and x.task_id=p_task where c.depth<256)
   select 1 from chain c join benchmark_native_spending_approvals leaf on leaf.id=c.id
    where leaf.task_id=p_task and leaf.deadline>now() and leaf.revoked_at is null
     and not exists(select 1 from benchmark_native_spending_approvals x where x.previous_developer_approval_id=leaf.id)
     and not exists(select 1 from chain member join benchmark_native_spending_approvals y on y.id=member.id
      where y.revoked_at is not null))
 then return true;end if;$new$,
  'project_org_prepare_native_hierarchy');
end $patch$;

-- A coding task of an organization project that waits for its first authority is prepared again by its own worker.
-- The recovery of parked dispatches counted that wait as a recovery and ended the project at the second one.
do $patch$
declare body text:=pg_get_functiondef('public.recover_project_development_dispatch(uuid)'::regprocedure);
begin
 if position('first-run-preparation-wait' in body)>0 then return; end if;
 execute pg_temp.first_run_replace(body,
$old$(t.id IS NULL OR t.status IN ('draft','submitted') OR (t.status='dispatching' AND t.external ? 'attempted')) THEN RETURN false; END IF;$old$,
$new$(t.id IS NULL OR t.status IN ('draft','submitted') OR (t.status='dispatching' AND t.external ? 'attempted')
   -- first-run-preparation-wait: the task's worker prepares it again.
   OR (t.status='dispatching' AND p.organization_version=1)) THEN RETURN false; END IF;$new$,
  'recover_project_development_dispatch');
end $patch$;

do $patch$
declare body text:=pg_get_functiondef('public.developer_claim_dispatch_without_task4a_guard(uuid,text)'::regprocedure);
begin
 if position('first-run-claim-attested' in body)>0 then return; end if;
 execute pg_temp.first_run_replace(body,
$old$ capacity:=public.developer_delivery_capacity(a.task_id);$old$,
$new$ -- first-run-claim-attested: an approval decided from the first-run baseline is claimed only while the database
 -- still attests that baseline and the organization is ready for native work of the task.
 if a.developer_authority#>>'{checkpoint,kind}'='first-run-baseline'
  and (a.developer_authority->'checkpoint' is distinct from public.developer_first_run_baseline(a.task_id)
   or public.project_org_native_ready(a.task_id) is not null) then return false;end if;
 capacity:=public.developer_delivery_capacity(a.task_id);$new$,
  'developer_claim_dispatch_without_task4a_guard');
end $patch$;

commit;
