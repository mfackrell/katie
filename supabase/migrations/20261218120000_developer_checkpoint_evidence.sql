begin;

-- Durable checkpoint evidence.
--
-- A blocked native development run proves its unfinished work with the
-- diagnostics its trusted host uploaded as a workflow artifact. Artifacts
-- expire. The service therefore keeps the exact authenticated diagnostics
-- text here, so that a later owner decision, a continuation or a recovery
-- never depends on how long the artifact is retained.
--
-- Nothing in this table grants authority. Rows are written only by the
-- service after it authenticated the workflow run and downloaded the artifact
-- itself, and every reader validates a stored copy exactly like a freshly
-- downloaded artifact (run identity, attempt, release, digest and the record
-- validations). Rows are append-only.
create table if not exists public.developer_checkpoint_evidence(
 id uuid primary key default gen_random_uuid(),
 task_id uuid not null references public.agent_tasks(id),
 run_id text not null check (run_id ~ '^[1-9][0-9]{0,18}$'),
 run_attempt integer not null check (run_attempt between 1 and 100000),
 -- stored: the diagnostics text is held in content.
 -- unavailable: the completed run can never provide authenticated
 -- diagnostics (for example the artifact expired before it was stored);
 -- recorded once so that upkeep does not ask again every minute.
 status text not null check (status in ('stored','unavailable')),
 release_sha text not null check (release_sha ~ '^[a-f0-9]{40}$'),
 checkpoint_sha text check (checkpoint_sha ~ '^[a-f0-9]{40}$'),
 digest text check (digest ~ '^[a-f0-9]{64}$'),
 content text check (octet_length(content) between 2 and 8388608),
 source text not null check (source ~ '^[a-z][a-z0-9-]{0,63}$'),
 artifact jsonb check (artifact is null or jsonb_typeof(artifact)='object'),
 reason text check (reason ~ '^[a-z][a-z0-9_]{0,63}$'),
 created_at timestamptz not null default clock_timestamp(),
 check ((status='stored' and digest is not null and content is not null and reason is null)
  or (status='unavailable' and digest is null and content is null and checkpoint_sha is null and reason is not null))
);
-- One stored copy and at most one unavailability note per run attempt. A note
-- never prevents storing the real evidence later.
create unique index if not exists developer_checkpoint_evidence_stored
 on public.developer_checkpoint_evidence(task_id,run_id,run_attempt) where status='stored';
create unique index if not exists developer_checkpoint_evidence_unavailable
 on public.developer_checkpoint_evidence(task_id,run_id,run_attempt) where status='unavailable';
create index if not exists developer_checkpoint_evidence_task_run
 on public.developer_checkpoint_evidence(task_id,run_id);

alter table public.developer_checkpoint_evidence enable row level security;
revoke all on table public.developer_checkpoint_evidence from public,anon,authenticated,service_role;

create or replace function public.developer_checkpoint_evidence_immutable()
 returns trigger language plpgsql set search_path to 'public','pg_temp' as $function$
begin raise exception 'Checkpoint evidence is append-only';end $function$;
drop trigger if exists developer_checkpoint_evidence_immutable on public.developer_checkpoint_evidence;
create trigger developer_checkpoint_evidence_immutable before update or delete on public.developer_checkpoint_evidence
 for each row execute function public.developer_checkpoint_evidence_immutable();
drop trigger if exists developer_checkpoint_evidence_no_truncate on public.developer_checkpoint_evidence;
create trigger developer_checkpoint_evidence_no_truncate before truncate on public.developer_checkpoint_evidence
 for each statement execute function public.developer_checkpoint_evidence_immutable();

-- Stores the diagnostics of the run that the task's own blocked receipt names.
-- Idempotent: storing the same bytes again reports the existing row; different
-- bytes for the same run attempt are refused. The digest must be the SHA-256 of
-- the UTF-8 content, and the content must identify this task, this run and an
-- unfinished execution.
create or replace function public.developer_checkpoint_evidence_store(
 p_task uuid,p_run text,p_attempt integer,p_status text,p_release text,p_checkpoint text,
 p_digest text,p_content text,p_source text,p_artifact jsonb,p_reason text)
 returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare t agent_tasks;existing developer_checkpoint_evidence;parsed json;created uuid;
begin
 if p_task is null or p_run is null or p_run !~ '^[1-9][0-9]{0,18}$' or p_attempt is null or p_attempt not between 1 and 100000
  or p_release is null or p_release !~ '^[a-f0-9]{40}$' or p_source is null or p_source !~ '^[a-z][a-z0-9-]{0,63}$'
  or p_status is null or p_status not in ('stored','unavailable')
  or (p_checkpoint is not null and p_checkpoint !~ '^[a-f0-9]{40}$')
  or (p_artifact is not null and (jsonb_typeof(p_artifact)<>'object' or pg_column_size(p_artifact)>2048))
  then raise exception 'CHECKPOINT_EVIDENCE_INVALID: identity';end if;
 select * into t from agent_tasks where id=p_task;
 if t.id is null or t.kind<>'development' or t.external->'receipt'->>'outcome' is distinct from 'BLOCKED'
  or t.external->'receipt'->>'run_id' is distinct from p_run
  then raise exception 'CHECKPOINT_EVIDENCE_INVALID: receipt';end if;
 perform pg_advisory_xact_lock(hashtextextended('katie.checkpoint.evidence:'||p_task::text||':'||p_run,0));
 if p_status='stored' then
  if p_content is null or octet_length(p_content) not between 2 and 8388608 or p_digest is null or p_digest !~ '^[a-f0-9]{64}$'
   or p_reason is not null then raise exception 'CHECKPOINT_EVIDENCE_INVALID: content';end if;
  if encode(sha256(convert_to(p_content,'UTF8')),'hex')<>p_digest then raise exception 'CHECKPOINT_EVIDENCE_DIGEST_MISMATCH';end if;
  -- The stored text keeps its escapes untouched. Only for reading the identity
  -- fields, an escaped NUL (which PostgreSQL cannot decode) is replaced by the
  -- replacement character; an escaped backslash before it is left alone.
  begin parsed:=regexp_replace(p_content,'(?<!\\)((?:\\\\)*)\\u0000','\1\\ufffd','g')::json;
  exception when others then raise exception 'CHECKPOINT_EVIDENCE_INVALID: json';end;
  if json_typeof(parsed) is distinct from 'object' or parsed->>'taskId' is distinct from p_task::text
   or parsed->>'runId' is distinct from p_run or json_typeof(parsed->'completed') is distinct from 'boolean'
   or (parsed->>'completed')::boolean
   or parsed#>>'{wipCheckpoint,checkpointSha}' is distinct from p_checkpoint
   then raise exception 'CHECKPOINT_EVIDENCE_INVALID: diagnostics identity';end if;
  select * into existing from developer_checkpoint_evidence e
   where e.task_id=p_task and e.run_id=p_run and e.run_attempt=p_attempt and e.status='stored';
  if existing.id is not null then
   if existing.digest<>p_digest or existing.release_sha<>p_release then raise exception 'CHECKPOINT_EVIDENCE_CONFLICT';end if;
   return jsonb_build_object('stored',false,'existing',true,'status','stored','digest',existing.digest,'id',existing.id);
  end if;
  insert into developer_checkpoint_evidence(task_id,run_id,run_attempt,status,release_sha,checkpoint_sha,digest,content,source,artifact)
   values(p_task,p_run,p_attempt,'stored',p_release,p_checkpoint,p_digest,p_content,p_source,p_artifact) returning id into created;
  return jsonb_build_object('stored',true,'existing',false,'status','stored','digest',p_digest,'id',created);
 end if;
 if p_content is not null or p_digest is not null or p_checkpoint is not null or p_reason is null
  or p_reason !~ '^[a-z][a-z0-9_]{0,63}$' then raise exception 'CHECKPOINT_EVIDENCE_INVALID: unavailable';end if;
 select * into existing from developer_checkpoint_evidence e
  where e.task_id=p_task and e.run_id=p_run and e.run_attempt=p_attempt
  order by (e.status='stored') desc limit 1;
 -- Real evidence is never replaced by a note, and a note is recorded once.
 if existing.id is not null then
  return jsonb_build_object('stored',false,'existing',true,'status',existing.status,'digest',existing.digest,'id',existing.id);
 end if;
 insert into developer_checkpoint_evidence(task_id,run_id,run_attempt,status,release_sha,source,artifact,reason)
  values(p_task,p_run,p_attempt,'unavailable',p_release,p_source,p_artifact,p_reason) returning id into created;
 return jsonb_build_object('stored',true,'existing',false,'status','unavailable','digest',null,'id',created);
end $function$;

-- Reads the evidence of one run (optionally one attempt). A stored copy is
-- preferred over an unavailability note. The caller must verify the digest and
-- repeat every record validation before it trusts the content.
create or replace function public.developer_checkpoint_evidence_read(p_task uuid,p_run text,p_attempt integer default null)
 returns jsonb language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select jsonb_build_object('id',e.id,'taskId',e.task_id,'runId',e.run_id,'runAttempt',e.run_attempt,'status',e.status,
  'releaseSha',e.release_sha,'checkpointSha',e.checkpoint_sha,'digest',e.digest,'content',e.content,'source',e.source,
  'artifact',e.artifact,'reason',e.reason,'createdAt',floor(extract(epoch from e.created_at)*1000)::bigint)
 from developer_checkpoint_evidence e
 where e.task_id=p_task and e.run_id=p_run and (p_attempt is null or e.run_attempt=p_attempt)
 order by (e.status='stored') desc,e.run_attempt desc,e.created_at desc,e.id limit 1;
$function$;

-- Native development tasks whose blocked receipt names a run without any
-- evidence row yet. Periodic upkeep stores those while the artifact exists.
create or replace function public.developer_checkpoint_evidence_pending(p_limit integer default 20)
 returns jsonb language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select coalesce(jsonb_agg(jsonb_build_object('taskId',x.id,'runId',x.run_id) order by x.updated_at desc,x.id),'[]'::jsonb)
 from (
  select t.id,t.updated_at,t.external->'receipt'->>'run_id' as run_id
  from agent_tasks t
  where t.kind='development' and t.status in ('blocked','dispatching','submitted')
   and t.external->'receipt'->>'outcome'='BLOCKED'
   and coalesce(t.external->'receipt'->>'run_id','') ~ '^[1-9][0-9]{0,18}$'
   and exists(select 1 from benchmark_native_spending_approvals a where a.task_id=t.id)
   and not exists(select 1 from developer_checkpoint_evidence e
    where e.task_id=t.id and e.run_id=t.external->'receipt'->>'run_id')
  order by t.updated_at desc,t.id
  limit least(greatest(coalesce(p_limit,20),1),200)) x;
$function$;

revoke all on function public.developer_checkpoint_evidence_immutable() from public,anon,authenticated;
revoke all on function public.developer_checkpoint_evidence_store(uuid,text,integer,text,text,text,text,text,text,jsonb,text) from public,anon,authenticated;
revoke all on function public.developer_checkpoint_evidence_read(uuid,text,integer) from public,anon,authenticated;
revoke all on function public.developer_checkpoint_evidence_pending(integer) from public,anon,authenticated;
grant execute on function public.developer_checkpoint_evidence_store(uuid,text,integer,text,text,text,text,text,text,jsonb,text) to service_role;
grant execute on function public.developer_checkpoint_evidence_read(uuid,text,integer) to service_role;
grant execute on function public.developer_checkpoint_evidence_pending(integer) to service_role;

commit;
