-- A coding run that dies, or ends without a usable record, always continues.
--
-- Three facts are enough, and the database holds each of them:
--  1. Which workflow run received an execution grant. The trusted host names its run when it takes the grant, in the
--     same transaction (developer_issue_run_grant, developer_granted_runs).
--  2. What that run left. The service reads GitHub after the run is over and records it once
--     (developer_checkpoint_evidence): the diagnostics with or without a checkpoint, or why there are none.
--  3. Where that run started. Its own approval holds the checkpoint it was decided from.
-- A granted run whose recorded evidence names no checkpoint is a run without a record (developer_run_without_record).
-- Nobody declares it; it follows from facts 1 and 2. The position of the task is then the checkpoint that run started
-- from, and nothing else. A run that left a record and a run nothing is recorded about yet keep every rule they had.
--
-- The first-run baseline is attested again while no granted run of the task left a record. The proof of Release 12
-- stays complete: every grant, every call and every used approval of the task must belong to such a run.
--
-- A model call of such a run that was never answered is settled by the rule of 20261222085000, at the full reservation
-- it holds. Without that rule the open call would stop the task for ever, so this file requires it.
--
-- A run that completed its native work and was stopped by a later step of its workflow left a record like any other.
-- In a covered project a failed look at a coding run that was accepted is no failed attempt of the assignment that waits
-- for it, and neither is a look that could not be saved because the project stood still. A look that comes late never
-- reopens a stopped task there. Every other project keeps its earlier rules.
-- The time after which the manager decides about a stopped task counts from its latest dispatch.
-- Two workflow runs can belong to one dispatch. The grant decides whose result counts, and a dispatch that is recorded as
-- over receives none.
--
-- This migration changes no data. Every function keeps its signature and its rights. It can be applied again.
begin;

do $require$
begin
 if to_regprocedure('public.project_call_abandoned(uuid)') is null then
  raise exception 'The settlement of abandoned calls must be installed before this file'; end if;
end $require$;

-- The workflow run that received an execution grant. One grant has one run and one run has one grant. The row is
-- written with the grant and is never changed.
create table if not exists public.developer_granted_runs(
 approval_id uuid primary key references public.benchmark_native_spending_approvals(id),
 grant_id uuid not null unique references public.benchmark_execution_grants(id),
 task_id uuid not null references public.agent_tasks(id),
 run_id text not null check (run_id ~ '^[1-9][0-9]{0,18}$'),
 run_attempt integer not null check (run_attempt between 1 and 100000),
 created_at timestamptz not null default clock_timestamp(),
 unique (run_id,run_attempt)
);
create index if not exists developer_granted_runs_task on public.developer_granted_runs(task_id,created_at);
alter table public.developer_granted_runs enable row level security;
revoke all on table public.developer_granted_runs from public,anon,authenticated,service_role;

create or replace function public.developer_granted_runs_immutable()
 returns trigger language plpgsql set search_path to 'public','pg_temp' as $function$
begin raise exception 'The run of an execution grant is never changed';end $function$;
revoke all on function public.developer_granted_runs_immutable() from public,anon,authenticated;
drop trigger if exists developer_granted_runs_immutable on public.developer_granted_runs;
create trigger developer_granted_runs_immutable before update or delete on public.developer_granted_runs
 for each row execute function public.developer_granted_runs_immutable();
drop trigger if exists developer_granted_runs_no_truncate on public.developer_granted_runs;
create trigger developer_granted_runs_no_truncate before truncate on public.developer_granted_runs
 for each statement execute function public.developer_granted_runs_immutable();

-- Issues the execution grant of an approval exactly as developer_issue_execution_grant does and records the workflow
-- run that received it. Both happen or neither does. A dispatch that is recorded as over receives no grant any more.
create or replace function public.developer_issue_run_grant(p_approval uuid,p_task uuid,p_digest text,p_release text,p_run text,p_attempt integer)
 returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare issued jsonb;
begin
 if coalesce(p_run,'')!~'^[1-9][0-9]{0,18}$' or p_attempt is null or p_attempt not between 1 and 100000 then
  raise exception 'The workflow run that takes the grant must be named'; end if;
 issued:=public.developer_issue_execution_grant(p_approval,p_task,p_digest,p_release);
 insert into developer_granted_runs(approval_id,grant_id,task_id,run_id,run_attempt)
  values(p_approval,(issued->>'grantId')::uuid,p_task,p_run,p_attempt);
 if exists(select 1 from agent_tasks t where t.id=p_task and t.external#>>'{dispatchStop,approvalId}'=p_approval::text) then
  raise exception 'The dispatch of this approval is recorded as over'; end if;
 return issued;
end $function$;
revoke all on function public.developer_issue_run_grant(uuid,uuid,text,text,text,integer) from public,anon,authenticated;
grant execute on function public.developer_issue_run_grant(uuid,uuid,text,text,text,integer) to service_role;

-- The workflow run of this approval when it was granted and is recorded to have left no record; otherwise null. The
-- service records evidence only for a completed run. It stores the diagnostics it could authenticate, with the
-- checkpoint they name, or it notes once, an hour after the end of the run, that they can never be authenticated. A
-- note is final: the service never looks at that run again, so every note counts, whatever its reason. GitHub drops
-- expired artifacts from its listing, so a late listing cannot tell an expired artifact from one that never existed.
-- A run that is started again by hand counts from the attempt that was granted: an earlier attempt says nothing about it,
-- and a later one without a grant of its own does no work.
create or replace function public.developer_run_without_record(p_approval uuid)
 returns text language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select r.run_id from developer_granted_runs r
  join developer_checkpoint_evidence e on e.task_id=r.task_id and e.run_id=r.run_id and e.run_attempt>=r.run_attempt
 where r.approval_id=p_approval group by r.run_id having bool_and(e.checkpoint_sha is null);
$function$;
revoke all on function public.developer_run_without_record(uuid) from public,anon,authenticated;
grant execute on function public.developer_run_without_record(uuid) to service_role;

-- Whether a coding task of a covered project holds no saved work and awaits none: no run of it was ever granted, or every
-- granted one is a run without a record. Another attempt of its package would start from the same commit. For every other
-- project the answer is no, and what was decided about its packages stands as before.
create or replace function public.developer_task_without_record(p_task uuid)
 returns boolean language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id
   where j.id=p_task and public.project_usage_metered(m.project_id))
  and not exists(select 1 from benchmark_execution_grants g where g.mission_assignment_id=p_task
   and public.developer_run_without_record(g.developer_approval_id) is null);
$function$;
revoke all on function public.developer_task_without_record(uuid) from public,anon,authenticated;
grant execute on function public.developer_task_without_record(uuid) to service_role;

-- What the service and the trusted host read about the granted runs of a task: the latest granted run of its approval
-- chain with the checkpoint it started from and whether its evidence is recorded yet, and every run without a record.
-- Null for a task without Developer authority.
create or replace function public.developer_run_position(p_task uuid)
 returns jsonb language plpgsql stable security definer set search_path to 'public','pg_temp' as $function$
declare leaf uuid; latest jsonb; gone jsonb;
begin
 select x.id into leaf from benchmark_native_spending_approvals x where x.task_id=p_task and x.developer_authority is not null
  and not exists(select 1 from benchmark_native_spending_approvals c where c.previous_developer_approval_id=x.id);
 if leaf is null then return null; end if;
 with recursive chain(id,parent,depth) as (
  select a.id,a.previous_developer_approval_id,0 from benchmark_native_spending_approvals a where a.id=leaf
  union all select a.id,a.previous_developer_approval_id,c.depth+1 from chain c
   join benchmark_native_spending_approvals a on a.id=c.parent where c.depth<256)
 select jsonb_build_object('approvalId',c.id,'grantId',g.id,'runId',r.run_id,'runAttempt',r.run_attempt,
   'recorded',exists(select 1 from developer_checkpoint_evidence e where e.task_id=r.task_id and e.run_id=r.run_id and e.run_attempt>=r.run_attempt),
   'withoutRecord',public.developer_run_without_record(c.id) is not null,'startCheckpoint',a.developer_authority->'checkpoint')
  into latest from chain c join benchmark_native_spending_approvals a on a.id=c.id
   join benchmark_execution_grants g on g.developer_approval_id=c.id
   left join developer_granted_runs r on r.grant_id=g.id order by c.depth limit 1;
 select coalesce(jsonb_agg(jsonb_build_object('approvalId',r.approval_id,'runId',r.run_id,'runAttempt',r.run_attempt)
   order by r.created_at desc,r.approval_id),'[]'::jsonb)
  into gone from developer_granted_runs r where r.task_id=p_task and public.developer_run_without_record(r.approval_id) is not null;
 return jsonb_build_object('latest',latest,'withoutRecord',gone);
end $function$;
revoke all on function public.developer_run_position(uuid) from public,anon,authenticated;
grant execute on function public.developer_run_position(uuid) to service_role;

-- Exactly one occurrence of the anchor is replaced, or the migration fails and changes nothing.
create or replace function pg_temp.run_record_replace(body text, anchor text, replacement text, what text) returns text language plpgsql as $replace$
begin
 if (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 then raise exception 'Unexpected predecessor of %', what; end if;
 return replace(body,anchor,replacement);
end $replace$;

do $patch$
declare body text:=pg_get_functiondef('public.developer_first_run_baseline(uuid)'::regprocedure);
begin
 if position('run-without-record' in body)>0 then return; end if;
 body:=pg_temp.run_record_replace(body,
$old$ -- Every later approval of the task was decided or continued from exactly this baseline, was never used and is
 -- not revoked.
 if exists(select 1 from benchmark_native_spending_approvals x where x.task_id=p_task and x.id<>root.id
   and (x.trial_id is not null or x.developer_authority is null or x.consumed_at is not null or x.revoked_at is not null
    or x.developer_authority->'checkpoint' is distinct from cp)) then return null; end if;
 -- Work only happens under an execution grant: nothing of the task was ever granted, reserved or called.
 if exists(select 1 from benchmark_execution_grants g where g.mission_assignment_id=p_task or g.account_id=root.account_id
    or g.developer_approval_id in (select x.id from benchmark_native_spending_approvals x where x.task_id=p_task))
  or exists(select 1 from benchmark_budget_calls c where c.account_id=root.account_id)
  or exists(select 1 from mission_calls c where c.job_id=p_task)
 then return null; end if;$old$,
$new$ -- Every later approval of the task was decided or continued from exactly this baseline and is not revoked. One that
 -- was used belongs to a run without a record (run-without-record: developer_run_without_record).
 if exists(select 1 from benchmark_native_spending_approvals x where x.task_id=p_task and x.id<>root.id
   and (x.trial_id is not null or x.developer_authority is null or x.revoked_at is not null
    or (x.consumed_at is not null and public.developer_run_without_record(x.id) is null)
    or x.developer_authority->'checkpoint' is distinct from cp)) then return null; end if;
 -- Work only happens under an execution grant. Every grant of the task went to a run without a record, and every
 -- reservation and every call of the task was made under one of these grants: no usable work of the task exists.
 if exists(select 1 from benchmark_execution_grants g where (g.mission_assignment_id=p_task or g.account_id=root.account_id
     or g.developer_approval_id in (select x.id from benchmark_native_spending_approvals x where x.task_id=p_task))
    and not exists(select 1 from benchmark_native_spending_approvals x where x.id=g.developer_approval_id and x.task_id=p_task
     and public.developer_run_without_record(x.id) is not null))
  or exists(select 1 from benchmark_budget_calls c where c.account_id=root.account_id
    and not exists(select 1 from mission_calls m where m.id=c.legacy_mission_call_id and m.job_id=p_task))
  or exists(select 1 from mission_calls c where c.job_id=p_task
    and not exists(select 1 from benchmark_execution_grants g where g.id=c.lease and g.mission_assignment_id=p_task))
 then return null; end if;$new$,'developer_first_run_baseline');
 body:=pg_temp.run_record_replace(body,
$old$  and (t.external->'prUrl' is null or t.external->'prUrl'='null'::jsonb)
  and (t.external->'prNumber' is null or t.external->'prNumber'='null'::jsonb)
$old$,
$new$  -- A draft that a run without a record opened is only a leftover: the next run replaces it.
  and ((t.external->'prUrl' is null or t.external->'prUrl'='null'::jsonb) and (t.external->'prNumber' is null or t.external->'prNumber'='null'::jsonb)
   or exists(select 1 from developer_granted_runs r where r.task_id=p_task and public.developer_run_without_record(r.approval_id) is not null))
$new$,'developer_first_run_baseline');
 body:=pg_temp.run_record_replace(body,
$old$ -- Attempted, never granted. An approval from this baseline$old$,
$new$ -- Attempted, and never granted to a run that left a record. An approval from this baseline$new$,'developer_first_run_baseline');
 body:=pg_temp.run_record_replace(body,
$old$and that claim leads to work only through an execution grant, which is excluded above.$old$,
$new$and that claim leads to work only through an execution grant, which is settled above.$new$,'developer_first_run_baseline');
 execute body;
end $patch$;

do $patch$
declare body text:=pg_get_functiondef('public.developer_delivery_position_refusal(jsonb,jsonb)'::regprocedure);
begin
 if position('run-without-record' in body)>0 then return; end if;
 body:=pg_temp.run_record_replace(body,
$old$ if task#>>'{external,receipt,outcome}' is distinct from 'BLOCKED'
  or task#>>'{external,receipt,run_id}' is distinct from cp->>'runId' then return 'receipt_mismatch'; end if;$old$,
$new$ if task#>>'{external,receipt,outcome}' is distinct from 'BLOCKED' then return 'receipt_mismatch'; end if;$new$,
  'developer_delivery_position_refusal');
 body:=pg_temp.run_record_replace(body,
$old$ if ran is null or ran::text is distinct from cp->>'approvalId'
  or (cp ? 'grantId' and not exists(select 1 from benchmark_execution_grants g where g.developer_approval_id=ran and g.id::text=cp->>'grantId'))
 then return 'checkpoint_not_latest_run'; end if;$old$,
$new$ -- run-without-record: when that run left no usable record, the position is exactly the checkpoint it started from,
 -- as its own approval holds it, and the receipt names that run. Otherwise the checkpoint is the record of that run.
 if public.developer_run_without_record(ran) is not null then
  if task#>>'{external,receipt,run_id}' is distinct from public.developer_run_without_record(ran) then return 'receipt_mismatch'; end if;
  if cp is distinct from (select x.developer_authority->'checkpoint' from benchmark_native_spending_approvals x where x.id=ran)
  then return 'checkpoint_not_latest_run'; end if;
 else
  if task#>>'{external,receipt,run_id}' is distinct from cp->>'runId' then return 'receipt_mismatch'; end if;
  if ran is null or ran::text is distinct from cp->>'approvalId'
   or (cp ? 'grantId' and not exists(select 1 from benchmark_execution_grants g where g.developer_approval_id=ran and g.id::text=cp->>'grantId'))
  then return 'checkpoint_not_latest_run'; end if;
 end if;$new$,'developer_delivery_position_refusal');
 execute body;
end $patch$;

do $patch$
declare body text:=pg_get_functiondef('public.developer_delivery_continuation_plan(uuid,text,jsonb)'::regprocedure);
begin
 if position('run-without-record' in body)>0 then return; end if;
 body:=pg_temp.run_record_replace(body,
$old$ -- A chain without a granted run continues only from the database's own first-run baseline: nothing was granted
 -- or consumed, the checkpoint is exactly the one its decision holds, and either only the qualified release
 -- changed or a claimed dispatch never received a grant.$old$,
$new$ -- A chain in which no granted run left a record continues only from the database's own first-run baseline
 -- (run-without-record): the checkpoint is exactly the one its decision holds, the baseline is attested now, and the
 -- receipt of a run that was granted names that run.$new$,'developer_delivery_continuation_plan');
 body:=pg_temp.run_record_replace(body,
$old$  if coalesce(why,'') not in ('release_changed','lost_dispatch') or ran is not null or a.consumed_at is not null
   or p_checkpoint is distinct from a.developer_authority->'checkpoint'
   or p_checkpoint is distinct from public.developer_first_run_baseline(p_task) then$old$,
$new$  if p_checkpoint is distinct from a.developer_authority->'checkpoint'
   or p_checkpoint is distinct from public.developer_first_run_baseline(p_task)
   or (a.consumed_at is not null and receipt->>'run_id' is distinct from public.developer_run_without_record(a.id)) then$new$,
  'developer_delivery_continuation_plan');
 body:=pg_temp.run_record_replace(body,
$old$ -- The authenticated checkpoint must come from the latest granted run.$old$,
$new$ -- The authenticated checkpoint must come from the latest granted run. When that run left no usable record, it is
 -- exactly the checkpoint that run started from.$new$,'developer_delivery_continuation_plan');
 body:=pg_temp.run_record_replace(body,
$old$   or p_checkpoint->>'approvalId' is distinct from ran::text
   or (p_checkpoint ? 'grantId' and not exists(select 1 from benchmark_execution_grants x where x.developer_approval_id=ran and x.id::text=p_checkpoint->>'grantId'))
   or (a.consumed_at is not null and receipt->>'run_id' is distinct from p_checkpoint->>'runId')) then$old$,
$new$   or case when public.developer_run_without_record(ran) is not null then
     p_checkpoint is distinct from (select x.developer_authority->'checkpoint' from benchmark_native_spending_approvals x where x.id=ran)
     or (a.consumed_at is not null and receipt->>'run_id' is distinct from public.developer_run_without_record(ran))
    else p_checkpoint->>'approvalId' is distinct from ran::text
     or (p_checkpoint ? 'grantId' and not exists(select 1 from benchmark_execution_grants x where x.developer_approval_id=ran and x.id::text=p_checkpoint->>'grantId'))
     or (a.consumed_at is not null and receipt->>'run_id' is distinct from p_checkpoint->>'runId') end) then$new$,
  'developer_delivery_continuation_plan');
 execute body;
end $patch$;

-- The stored copy of the diagnostics may say that the run completed its native work. The receipt of the task is BLOCKED
-- then, because a later step of the workflow failed, and the checkpoint those diagnostics name is the finished candidate.
-- A length limit of the host can cut a character of a text in half. Such a text could not be stored, and what its run
-- left would never be recorded. The stored text still keeps every escape untouched.
do $patch$
declare body text:=pg_get_functiondef('public.developer_checkpoint_evidence_store(uuid,text,integer,text,text,text,text,text,text,jsonb,text)'::regprocedure);
begin
 if position('run-without-record' in body)>0 then return; end if;
 body:=pg_temp.run_record_replace(body,
$old$  -- replacement character; an escaped backslash before it is left alone.
  begin parsed:=regexp_replace(p_content,'(?<!\\)((?:\\\\)*)\\u0000','\1\\ufffd','g')::json;$old$,
$new$  -- replacement character; an escaped backslash before it is left alone. So is each half of a surrogate pair.
  begin parsed:=regexp_replace(p_content,'(?<!\\)((?:\\\\)*)\\u(?:0000|[dD][89a-fA-F][0-9a-fA-F]{2})','\1\\ufffd','g')::json;$new$,
  'developer_checkpoint_evidence_store');
 body:=pg_temp.run_record_replace(body,
$old$  if json_typeof(parsed) is distinct from 'object' or parsed->>'taskId' is distinct from p_task::text
   or parsed->>'runId' is distinct from p_run or json_typeof(parsed->'completed') is distinct from 'boolean'
   or (parsed->>'completed')::boolean
$old$,
$new$  -- run-without-record: whether the native work was completed is stated by the content and decided by its reader.
  if json_typeof(parsed) is distinct from 'object' or parsed->>'taskId' is distinct from p_task::text
   or parsed->>'runId' is distinct from p_run or json_typeof(parsed->'completed') is distinct from 'boolean'
$new$,'developer_checkpoint_evidence_store');
 execute body;
end $patch$;

-- A run that was started again is asked for once more: what an earlier attempt of it left is no record of the attempt that
-- received the grant.
do $patch$
declare body text:=pg_get_functiondef('public.developer_checkpoint_evidence_pending(integer)'::regprocedure);
begin
 if position('developer_granted_runs' in body)>0 then return; end if;
 execute pg_temp.run_record_replace(body,
$old$    where e.task_id=t.id and e.run_id=t.external->'receipt'->>'run_id')$old$,
$new$    where e.task_id=t.id and e.run_id=t.external->'receipt'->>'run_id'
     and e.run_attempt>=coalesce((select max(r.run_attempt) from developer_granted_runs r where r.task_id=e.task_id and r.run_id=e.run_id),1))$new$,
  'developer_checkpoint_evidence_pending');
end $patch$;

-- A worker that died while it only looked at an accepted coding run did not fail the assignment: the run goes on by
-- itself, and its result must still be read. A worker whose project was stopped in the meantime did not fail it either:
-- while the project stands still nothing it did can be saved, so its lease runs out. In both cases the assignment of a
-- covered project waits again and no attempt is counted.
do $patch$
declare claim text; body text;
begin
 foreach claim in array array['public.claim_mission_work_release(text)','public.claim_mission_work_release_epoch(text,bigint,text)'] loop
  body:=pg_get_functiondef(claim::regprocedure);
  if position('accepted-run' in body)>0 then continue; end if;
  execute pg_temp.run_record_replace(body,
$old$ update mission_assignments j0 set status=case when attempts<2 and$old$,
$new$ -- accepted-run: in a covered project, an assignment whose coding run was accepted waits for that run again. So does an
 -- assignment with a coding task whose project stands still while its mission runs on.
 update mission_assignments j0 set status=case when j0.role='development' and exists(select 1 from agent_tasks accepted
   join agent_missions held on held.id=j0.mission_id join work_projects still on still.id=held.project_id
   where accepted.id=j0.id and accepted.kind='development' and public.project_usage_metered(still.id)
    and (accepted.status='submitted' or held.status='running' and still.status<>'running')) then 'waiting_external'
  when attempts<2 and$new$,claim);
 end loop;
end $patch$;

-- The upkeep records a stop of the coding task while a mission worker may still hold what it read before. The late save
-- of that worker would take the recorded stop back. The same holds the other way round: the first of two runs of one
-- dispatch ended without a grant, and the second one received it before the end of the dispatch was saved. In a covered
-- project neither save changes anything now, and the worker goes on with the task as it is.
do $patch$
declare body text:=pg_get_functiondef('public.save_project_development_dispatch(uuid,uuid,text,text,jsonb)'::regprocedure);
begin
 if position('stopped-task' in body)>0 then return; end if;
 execute pg_temp.run_record_replace(body,
$old$ UPDATE agent_tasks SET status=p_status,details=p_detail,external=p_external,updated_at=now() WHERE id=t.id RETURNING * INTO t;$old$,
$new$ -- stopped-task: in a covered project, a save that says the task still waits never reopens a task that stopped or finished
 -- since it was read, and a dispatch that has received its grant is never recorded as over.
 IF public.project_usage_metered(p.id) AND ((p_status IN ('dispatching','submitted') AND t.status IN ('blocked','ready'))
  OR (p_external#>>'{dispatchStop,approvalId}' IS DISTINCT FROM t.external#>>'{dispatchStop,approvalId}'
   AND EXISTS(SELECT 1 FROM benchmark_execution_grants g WHERE g.developer_approval_id::text=p_external#>>'{dispatchStop,approvalId}')))
 THEN RETURN to_jsonb(t); END IF;
 UPDATE agent_tasks SET status=p_status,details=p_detail,external=p_external,updated_at=now() WHERE id=t.id RETURNING * INTO t;$new$,
  'save_project_development_dispatch');
end $patch$;

-- What the upkeep recorded before the newest approval was dispatched is over: that dispatch was the step it was about.
-- The time after which the manager decides counts from there, and so does the hand-over itself.
-- A manager can only order another attempt. While the task holds no saved work, that attempt starts from the same commit
-- and gets the same answer, so nothing is handed over at once: the upkeep tries again, and the time after which the
-- manager decides goes for every cause.
do $patch$
declare body text:=pg_get_functiondef('public.project_delivery_step_owed(uuid)'::regprocedure);
begin
 if position('developer_native_dispatch_claimed' in body)>0 then return; end if;
 body:=pg_temp.run_record_replace(body,
$old$   select a.owner_id,a.created_at,a.revoked_at from benchmark_native_spending_approvals a$old$,
$new$   select a.owner_id,a.revoked_at,greatest(a.created_at,(select max(e.created_at) from project_events e
     where e.project_id=p.id and e.event='developer_native_dispatch_claimed' and e.data->>'approvalId'=a.id::text)) created_at
    from benchmark_native_spending_approvals a$new$,
  'project_delivery_step_owed');
 execute pg_temp.run_record_replace(body,
$old$   and noted.hand_over is distinct from 'true'::jsonb$old$,
$new$   and (noted.hand_over is distinct from 'true'::jsonb or public.developer_task_without_record(t.id))$new$,
  'project_delivery_step_owed');
end $patch$;

-- The manager of a covered project may have sent back an attempt that holds no saved work: its plan could not be made for
-- a long time. Nothing of that attempt was judged, because nothing of it exists. As long as no later attempt exists, a plan that can be made
-- now goes on with it, exactly as with an attempt that still waits for its decision. Otherwise the project would stand
-- still for good once its attempts are used up, although nothing hinders its work any more.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_revive_reviewed_package(uuid)'::regprocedure);
begin
 if position('developer_task_without_record' in body)>0 then return; end if;
 execute pg_temp.run_record_replace(body,
$old$ where t.mission_id=p_mission and w.id=t.package_id and w.status='review'$old$,
$new$ where t.mission_id=p_mission and w.id=t.package_id
  -- Sent back without any saved work, it goes on like one that waits for its decision.
  and (w.status='review' or (w.status='rejected' and (select bool_and(public.developer_task_without_record(j.id))
   from mission_assignments j where j.mission_id=p_mission and j.role='development')))$new$,
  'project_org_revive_reviewed_package');
end $patch$;
do $patch$
declare body text:=pg_get_functiondef('public.developer_delivery_state(uuid)'::regprocedure);
begin
 if position('developer_task_without_record' in body)>0 then return; end if;
 execute pg_temp.run_record_replace(body,
$old$   'package',case when w.id is null then null else jsonb_build_object('id',w.id,'status',w.status,$old$,
$new$   -- A package that was sent back without any saved work can be planned like one that waits for its decision.
   'package',case when w.id is null then null else jsonb_build_object('id',w.id,'status',
     case when w.status='rejected' and public.developer_task_without_record(p_task) then 'review' else w.status end,$new$,
  'developer_delivery_state');
end $patch$;

revoke all on function public.developer_first_run_baseline(uuid) from public,anon,authenticated;
revoke all on function public.developer_delivery_position_refusal(jsonb,jsonb) from public,anon,authenticated;
revoke all on function public.developer_delivery_continuation_plan(uuid,text,jsonb) from public,anon,authenticated;
revoke all on function public.developer_checkpoint_evidence_store(uuid,text,integer,text,text,text,text,text,text,jsonb,text) from public,anon,authenticated;
revoke all on function public.developer_checkpoint_evidence_pending(integer) from public,anon,authenticated;
revoke all on function public.claim_mission_work_release(text) from public,anon,authenticated;
revoke all on function public.claim_mission_work_release_epoch(text,bigint,text) from public,anon,authenticated;
revoke all on function public.save_project_development_dispatch(uuid,uuid,text,text,jsonb) from public,anon,authenticated;
revoke all on function public.project_delivery_step_owed(uuid) from public,anon,authenticated;
revoke all on function public.project_org_revive_reviewed_package(uuid) from public,anon,authenticated;
revoke all on function public.developer_delivery_state(uuid) from public,anon,authenticated;

-- The API layer reads the new functions.
notify pgrst, 'reload schema';

commit;
