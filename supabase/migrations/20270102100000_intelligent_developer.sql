-- Intelligent Developer (ID): one autonomous software engineer, separate from the Developer
-- Orchestrator and from Independent Time. These are its operating records: assignments, the
-- conversation with the owner, memory, machines, the model call ledger, production verification
-- and connections. Nothing here reads, references or changes a record of another system, and
-- nothing here decides how a project is developed. Every table is reachable only through the
-- functions below, which only the server may call.
begin;

-- ---------------------------------------------------------------------------
-- Records
-- ---------------------------------------------------------------------------

create table public.intelligent_developer_settings (
  only_row boolean primary key default true check (only_row),
  model text not null default 'claude-opus-5-6' check (model in ('claude-opus-5-6', 'gpt-6.3-astra')),
  effort text not null default 'medium' check (effort in ('low', 'medium', 'high', 'xhigh', 'max')),
  project_limit_usd numeric(12,2) not null default 5 check (project_limit_usd between 1 and 1000),
  paused boolean not null default false,
  ticked_at timestamptz not null default '-infinity',
  connections_at timestamptz not null default '-infinity',
  updated_at timestamptz not null default now()
);
insert into public.intelligent_developer_settings default values;

-- The status says who is expected to act, never which development step comes next.
create table public.intelligent_developer_projects (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  title text not null check (char_length(title) between 1 and 200),
  status text not null default 'working' check (status in ('working', 'waiting', 'verifying', 'completed', 'stopped')),
  status_at timestamptz not null default now(),
  waiting_for text check (waiting_for in ('answer', 'limit', 'fault')),
  model text not null,
  effort text not null,
  limit_usd numeric(12,2) not null check (limit_usd > 0),
  spent_usd numeric(14,6) not null default 0 check (spent_usd >= 0),
  held_usd numeric(14,6) not null default 0 check (held_usd >= 0),
  machine_usd numeric(14,6) not null default 0 check (machine_usd >= 0),
  machine_seconds numeric(14,1) not null default 0 check (machine_seconds >= 0),
  calls bigint not null default 0,
  input_tokens bigint not null default 0,
  output_tokens bigint not null default 0,
  cache_read_tokens bigint not null default 0,
  cache_write_tokens bigint not null default 0,
  is_test boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz,
  check ((status = 'waiting') = (waiting_for is not null)),
  check ((status in ('completed', 'stopped')) = (finished_at is not null))
);
create index intelligent_developer_projects_recent on public.intelligent_developer_projects (created_at desc);

-- The owner's assignment exactly as written. Never changed, never removed.
create table public.intelligent_developer_requirements (
  project_id uuid primary key references public.intelligent_developer_projects (id),
  body text not null check (char_length(body) between 1 and 200000),
  sha256 text not null,
  created_at timestamptz not null default now(),
  check (sha256 = encode(sha256(convert_to(body, 'UTF8')), 'hex'))
);

create table public.intelligent_developer_messages (
  id bigint generated always as identity primary key,
  project_id uuid not null references public.intelligent_developer_projects (id),
  author text not null check (author in ('owner', 'developer', 'verifier', 'system')),
  kind text not null check (kind in ('assignment', 'message', 'progress', 'blocker', 'delivery', 'verification', 'completion', 'notice')),
  body text not null check (char_length(body) between 1 and 200000),
  detail jsonb not null default '{}'::jsonb,
  for_developer boolean not null default false,
  delivered_at timestamptz,
  created_at timestamptz not null default now()
);
create index intelligent_developer_messages_thread on public.intelligent_developer_messages (project_id, id);
create index intelligent_developer_messages_inbox on public.intelligent_developer_messages (project_id, id)
  where for_developer and delivered_at is null;

-- One isolated machine per role: the developer's own, and a separate one for the verifier.
create table public.intelligent_developer_machines (
  project_id uuid not null references public.intelligent_developer_projects (id),
  role text not null check (role in ('developer', 'verifier')),
  name text not null unique,
  state text not null default 'off' check (state in ('off', 'on')),
  access_sha256 text unique check (access_sha256 ~ '^[0-9a-f]{64}$'),
  session_id text,
  conversation_id text,
  started_at timestamptz,
  heartbeat_at timestamptz,
  expires_at timestamptz,
  resting boolean not null default false,
  starts integer not null default 0,
  start_after timestamptz not null default now(),
  lease_until timestamptz,
  last_error text,
  primary key (project_id, role)
);

-- Every model call of the developer, of each agent it commissions and of the verifier.
create table public.intelligent_developer_model_calls (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.intelligent_developer_projects (id),
  role text not null check (role in ('developer', 'verifier')),
  agent text check (char_length(agent) <= 200),
  model text not null,
  state text not null default 'held' check (state in ('held', 'settled', 'assumed')),
  held_usd numeric(14,6) not null check (held_usd >= 0),
  cost_usd numeric(14,6) check (cost_usd >= 0),
  input_tokens bigint,
  output_tokens bigint,
  cache_read_tokens bigint,
  cache_write_tokens bigint,
  http_status integer,
  generation_id text,
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  check ((state = 'held') = (settled_at is null))
);
create index intelligent_developer_model_calls_project on public.intelligent_developer_model_calls (project_id, created_at desc);
create index intelligent_developer_model_calls_open on public.intelligent_developer_model_calls (created_at) where state = 'held';

create table public.intelligent_developer_activity (
  id bigint generated always as identity primary key,
  project_id uuid not null references public.intelligent_developer_projects (id),
  role text not null check (role in ('developer', 'verifier')),
  kind text not null check (char_length(kind) between 1 and 40),
  summary text not null check (char_length(summary) between 1 and 600),
  created_at timestamptz not null default now()
);
create index intelligent_developer_activity_project on public.intelligent_developer_activity (project_id, id desc);

-- What ID wants to keep: notes of one project, and lessons shared with its later projects.
create table public.intelligent_developer_memory (
  id bigint generated always as identity primary key,
  project_id uuid not null references public.intelligent_developer_projects (id),
  shared boolean not null default false,
  name text not null check (name ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
  body text not null check (char_length(body) between 1 and 12000),
  updated_at timestamptz not null default now()
);
create unique index intelligent_developer_memory_project on public.intelligent_developer_memory (project_id, name) where not shared;
create unique index intelligent_developer_memory_shared on public.intelligent_developer_memory (name) where shared;

create table public.intelligent_developer_verifications (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.intelligent_developer_projects (id),
  attempt integer not null check (attempt > 0),
  requirements_sha256 text not null,
  delivery jsonb not null,
  outcome text not null default 'pending' check (outcome in ('pending', 'passed', 'failed', 'cancelled')),
  summary text,
  checks jsonb,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (project_id, attempt),
  check ((outcome = 'pending') = (finished_at is null))
);
create unique index intelligent_developer_verifications_pending on public.intelligent_developer_verifications (project_id) where outcome = 'pending';

-- ID's own credentials. The secret itself stays in the encrypted vault.
create table public.intelligent_developer_connections (
  service text primary key check (service ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  secret_id uuid not null,
  host text check (host ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'),
  header text check (header ~ '^[A-Za-z0-9-]{1,60}$'),
  prefix text check (prefix ~ '^[A-Za-z0-9-]{0,20}$'),
  updated_at timestamptz not null default now(),
  check ((service in ('github', 'vercel', 'supabase')) = (host is null))
);

-- ---------------------------------------------------------------------------
-- What can never change
-- ---------------------------------------------------------------------------

create function public.intelligent_developer_refuse_change() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'This Intelligent Developer record is permanent' using errcode = '42501';
end $$;
create trigger intelligent_developer_requirements_permanent before update or delete on public.intelligent_developer_requirements
  for each row execute function public.intelligent_developer_refuse_change();
create trigger intelligent_developer_requirements_kept before truncate on public.intelligent_developer_requirements
  for each statement execute function public.intelligent_developer_refuse_change();
create trigger intelligent_developer_messages_kept before delete on public.intelligent_developer_messages
  for each row execute function public.intelligent_developer_refuse_change();
create trigger intelligent_developer_projects_kept before delete on public.intelligent_developer_projects
  for each row execute function public.intelligent_developer_refuse_change();

create function public.intelligent_developer_guard_message() returns trigger
language plpgsql set search_path = '' as $$
begin
  if row(new.project_id, new.author, new.kind, new.body, new.detail, new.for_developer, new.created_at)
     is distinct from row(old.project_id, old.author, old.kind, old.body, old.detail, old.for_developer, old.created_at)
     or old.delivered_at is not null then
    raise exception 'This Intelligent Developer record is permanent' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger intelligent_developer_messages_permanent before update on public.intelligent_developer_messages
  for each row execute function public.intelligent_developer_guard_message();

-- A project keeps its model, ends once, and completes only after a passed production verification.
create function public.intelligent_developer_guard_project() returns trigger
language plpgsql set search_path = '' as $$
begin
  if row(new.id, new.request_id, new.model, new.effort, new.is_test, new.created_at)
     is distinct from row(old.id, old.request_id, old.model, old.effort, old.is_test, old.created_at) then
    raise exception 'The identity and the model of a project are fixed' using errcode = '42501';
  end if;
  if old.status in ('completed', 'stopped')
     and row(new.status, new.waiting_for, new.finished_at, new.title, new.limit_usd)
     is distinct from row(old.status, old.waiting_for, old.finished_at, old.title, old.limit_usd) then
    raise exception 'The project has ended' using errcode = '55000';
  end if;
  if new.status is distinct from old.status then
    new.status_at := now();
    if new.status = 'completed' and (old.status <> 'verifying' or not exists (
      select 1 from public.intelligent_developer_verifications v
      join public.intelligent_developer_requirements r on r.project_id = v.project_id and r.sha256 = v.requirements_sha256
      where v.project_id = new.id and v.outcome = 'passed')) then
      raise exception 'Only a passed production verification completes a project' using errcode = '55000';
    end if;
  end if;
  return new;
end $$;
create trigger intelligent_developer_projects_guard before update on public.intelligent_developer_projects
  for each row execute function public.intelligent_developer_guard_project();

-- ---------------------------------------------------------------------------
-- Internal helpers (granted to nobody)
-- ---------------------------------------------------------------------------

create function public.intelligent_developer_say(p_project uuid, p_author text, p_kind text, p_body text,
  p_detail jsonb default '{}'::jsonb, p_for_developer boolean default false) returns bigint
language plpgsql security definer set search_path = '' as $$
declare v_id bigint;
begin
  insert into public.intelligent_developer_messages (project_id, author, kind, body, detail, for_developer)
  values (p_project, p_author, p_kind, p_body, coalesce(p_detail, '{}'::jsonb), p_for_developer) returning id into v_id;
  update public.intelligent_developer_projects set updated_at = now() where id = p_project;
  return v_id;
end $$;

-- The open project behind a machine's access, locked for the rest of the transaction.
create function public.intelligent_developer_caller(p_access text, p_role text)
returns public.intelligent_developer_projects
language plpgsql security definer set search_path = '' as $$
declare v_project uuid; p public.intelligent_developer_projects;
begin
  select m.project_id into v_project from public.intelligent_developer_machines m
  where m.access_sha256 = p_access and m.role = p_role;
  if v_project is null then raise exception 'This access has ended' using errcode = '28000'; end if;
  select * into p from public.intelligent_developer_projects where id = v_project for update;
  if p.status in ('completed', 'stopped') then raise exception 'This access has ended' using errcode = '28000'; end if;
  return p;
end $$;

create function public.intelligent_developer_wanted(p_status text, p_role text) returns boolean
language sql stable set search_path = '' as $$
  select not s.paused and ((p_role = 'developer' and p_status = 'working') or (p_role = 'verifier' and p_status = 'verifying'))
  from public.intelligent_developer_settings s
$$;

-- ID stops and says why. Only a reply of the owner lets it go on.
create function public.intelligent_developer_wait(p_project uuid, p_for text, p_author text, p_kind text, p_body text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.intelligent_developer_verifications set outcome = 'cancelled', finished_at = now(), summary = 'The project stopped to wait for the owner.'
  where project_id = p_project and outcome = 'pending';
  update public.intelligent_developer_projects set status = 'waiting', waiting_for = p_for where id = p_project;
  perform public.intelligent_developer_say(p_project, p_author, p_kind, p_body, jsonb_build_object('waiting_for', p_for));
end $$;

create function public.intelligent_developer_usage(p public.intelligent_developer_projects) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'spent_usd', round(p.spent_usd, 4), 'held_usd', round(p.held_usd, 4), 'limit_usd', p.limit_usd,
    'remaining_usd', greatest(0, round(p.limit_usd - p.spent_usd - p.held_usd, 4)),
    'model_calls', p.calls, 'input_tokens', p.input_tokens, 'output_tokens', p.output_tokens,
    'cache_read_tokens', p.cache_read_tokens, 'cache_write_tokens', p.cache_write_tokens,
    'machine_usd', round(p.machine_usd, 4), 'machine_hours', round(p.machine_seconds / 3600, 2),
    'commissioned_agents', (select count(distinct c.agent) from public.intelligent_developer_model_calls c
      where c.project_id = p.id and c.role = 'developer' and c.agent is not null))
$$;

-- ---------------------------------------------------------------------------
-- The owner, through Katie
-- ---------------------------------------------------------------------------

create function public.intelligent_developer_assign(p_request uuid, p_assignment text, p_title text default null, p_test boolean default false) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_title text; s public.intelligent_developer_settings;
begin
  if p_request is null or char_length(btrim(coalesce(p_assignment, ''), E' \t\r\n')) < 10 or char_length(p_assignment) > 200000 then
    raise exception 'Describe the project in at least a sentence' using errcode = '22023';
  end if;
  select id into v_id from public.intelligent_developer_projects where request_id = p_request;
  if v_id is not null then return v_id; end if;
  v_title := btrim(regexp_replace(coalesce(nullif(btrim(p_title), ''), btrim(p_assignment, E' \t\r\n')), '\s+', ' ', 'g'));
  if char_length(v_title) > 90 then v_title := btrim(left(v_title, 89)) || '…'; end if;
  select * into s from public.intelligent_developer_settings;
  insert into public.intelligent_developer_projects (request_id, title, model, effort, limit_usd, is_test)
  values (p_request, v_title, s.model, s.effort, s.project_limit_usd, coalesce(p_test, false)) returning id into v_id;
  insert into public.intelligent_developer_requirements (project_id, body, sha256)
  values (v_id, p_assignment, encode(sha256(convert_to(p_assignment, 'UTF8')), 'hex'));
  insert into public.intelligent_developer_machines (project_id, role, name)
  values (v_id, 'developer', 'id-' || left(replace(v_id::text, '-', ''), 16));
  perform public.intelligent_developer_say(v_id, 'owner', 'assignment', p_assignment);
  return v_id;
end $$;

-- The new total the owner names, as in "raise the spending limit to $20". What ID builds can have limits of its own, so the
-- message must say exactly this; only the reply to a stop at the limit may be any words with one amount.
create function public.intelligent_developer_amount(p_body text, p_asked boolean) returns numeric
language plpgsql immutable set search_path = '' as $$
declare
  v_text text := btrim(regexp_replace(regexp_replace(coalesce(p_body, ''), '\s+', ' ', 'g'), '([0-9]),([0-9]{3})', '\1\2', 'g'));
  c_amount constant text := '(?:\$ ?([0-9]{1,7}(?:\.[0-9]{1,2})?)|([0-9]{1,7}(?:\.[0-9]{1,2})?) ?(?:dollars|usd|\$))(?![0-9]|\.[0-9])';
  v_named text[]; v_only text; v_count integer;
begin
  v_named := regexp_match(v_text, '^(?:(?:please|ok|okay|yes)[,.!]? )*(?:raise|increase|set|change|lower|reduce|extend) (?:(?:the|this|my|its) )?(?:project(?:[''’]s)? )?(?:spending (?:limit|ceiling|cap|budget)|project budget)'
    || '(?: (?:of|for) (?:this|the|my) project)?(?: from \$ ?[0-9.]+)? to ' || c_amount || '(?: (?:in total|total|now|please|for (?:this|the|my) project))*[.! ]*$', 'i');
  if v_named is null and p_asked then
    select count(*), max(coalesce(x.found[1], x.found[2])) into v_count, v_only from regexp_matches(v_text, c_amount, 'gi') x (found);
    return case when v_count = 1 then v_only::numeric end;
  end if;
  return coalesce(v_named[1], v_named[2])::numeric;
end $$;

create function public.intelligent_developer_dollars(p_amount numeric) returns text
language sql immutable set search_path = '' as $$ select '$' || to_char(p_amount, 'FM999990.00') $$;

create function public.intelligent_developer_owner_message(p_project uuid, p_body text) returns text
language plpgsql security definer set search_path = '' as $$
declare p public.intelligent_developer_projects; v_limit numeric;
begin
  if char_length(btrim(coalesce(p_body, ''), E' \t\r\n')) < 1 or char_length(p_body) > 100000 then
    raise exception 'Write a message first' using errcode = '22023';
  end if;
  select * into p from public.intelligent_developer_projects where id = p_project for update;
  if not found then raise exception 'Project not found' using errcode = 'P0002'; end if;
  if p.status in ('completed', 'stopped') then raise exception 'The project has ended' using errcode = '55000'; end if;
  -- Only the owner's own words with an amount change the limit of a project.
  v_limit := public.intelligent_developer_amount(p_body, p.waiting_for is not distinct from 'limit');
  if v_limit is not null and v_limit not between 1 and 1000 then raise exception 'The spending limit of a project is an amount from $1 to $1,000' using errcode = '22023'; end if;
  perform public.intelligent_developer_say(p.id, 'owner', 'message', p_body, '{}'::jsonb, true);
  if v_limit is not null then update public.intelligent_developer_projects set limit_usd = v_limit where id = p.id; end if;
  if p.waiting_for = 'limit' and coalesce(v_limit, 0) <= p.spent_usd then
    perform public.intelligent_developer_say(p.id, 'system', 'notice', 'This project still waits for a new spending limit. It has used ' || public.intelligent_developer_dollars(p.spent_usd)
      || '. Reply "raise the spending limit to $..." with a new total above that.');
  elsif p.status = 'waiting' then
    update public.intelligent_developer_projects set status = 'working', waiting_for = null where id = p.id;
    update public.intelligent_developer_machines set starts = 0, start_after = now() where project_id = p.id;
  elsif p.status = 'verifying' then
    update public.intelligent_developer_verifications set outcome = 'cancelled', finished_at = now(), summary = 'The owner wrote during the verification.'
    where project_id = p.id and outcome = 'pending';
    update public.intelligent_developer_projects set status = 'working' where id = p.id;
    perform public.intelligent_developer_say(p.id, 'system', 'notice',
      'The production verification was cancelled because the owner wrote. Take the message into account, then request completion again.', '{}'::jsonb, true);
  end if;
  return (select status from public.intelligent_developer_projects where id = p.id);
end $$;

create function public.intelligent_developer_stop(p_project uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.intelligent_developer_projects;
begin
  select * into p from public.intelligent_developer_projects where id = p_project for update;
  if not found then raise exception 'Project not found' using errcode = 'P0002'; end if;
  if p.status in ('completed', 'stopped') then return; end if;
  update public.intelligent_developer_verifications set outcome = 'cancelled', finished_at = now(), summary = 'The owner stopped the project.'
  where project_id = p.id and outcome = 'pending';
  update public.intelligent_developer_projects set status = 'stopped', waiting_for = null, finished_at = now() where id = p.id;
  update public.intelligent_developer_machines set access_sha256 = null where project_id = p.id;
  perform public.intelligent_developer_say(p.id, 'system', 'notice', 'The owner stopped this project.');
end $$;

create function public.intelligent_developer_configure(p_model text default null, p_effort text default null,
  p_project_limit_usd numeric default null, p_paused boolean default null) returns void
language sql security definer set search_path = '' as $$
  update public.intelligent_developer_settings set model = coalesce(p_model, model), effort = coalesce(p_effort, effort),
    project_limit_usd = coalesce(p_project_limit_usd, project_limit_usd), paused = coalesce(p_paused, paused), updated_at = now()
  where only_row
$$;

create function public.intelligent_developer_connect(p_service text, p_secret text, p_host text default null,
  p_header text default null, p_prefix text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v_secret uuid; v_name text := 'intelligent_developer:' || p_service;
begin
  if char_length(btrim(coalesce(p_secret, ''))) not between 8 and 8000 or p_secret ~ '[\r\n]' then
    raise exception 'The credential is empty or not valid' using errcode = '22023';
  end if;
  select secret_id into v_secret from public.intelligent_developer_connections where service = p_service for update;
  if v_secret is null then
    v_secret := vault.create_secret(btrim(p_secret), v_name, 'Intelligent Developer connection');
  else
    perform vault.update_secret(v_secret, btrim(p_secret));
  end if;
  insert into public.intelligent_developer_connections (service, secret_id, host, header, prefix)
  values (p_service, v_secret, lower(nullif(btrim(p_host), '')),
    case when nullif(btrim(p_host), '') is null then null else coalesce(nullif(btrim(p_header), ''), 'Authorization') end,
    case when nullif(btrim(p_host), '') is null then null else coalesce(btrim(p_prefix), 'Bearer') end)
  on conflict (service) do update set host = excluded.host, header = excluded.header, prefix = excluded.prefix, updated_at = now();
  update public.intelligent_developer_settings set connections_at = now() where only_row;
end $$;

create function public.intelligent_developer_disconnect(p_service text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_secret uuid;
begin
  delete from public.intelligent_developer_connections where service = p_service returning secret_id into v_secret;
  if v_secret is null then return; end if;
  delete from vault.secrets where id = v_secret;
  update public.intelligent_developer_settings set connections_at = now() where only_row;
end $$;

create function public.intelligent_developer_overview() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'settings', (select jsonb_build_object('model', s.model, 'effort', s.effort, 'paused', s.paused, 'project_limit_usd', s.project_limit_usd,
      'alive', s.ticked_at > now() - interval '5 minutes') from public.intelligent_developer_settings s),
    'connections', coalesce((select jsonb_agg(jsonb_build_object('service', c.service, 'host', c.host, 'updated_at', c.updated_at) order by c.service)
      from public.intelligent_developer_connections c), '[]'::jsonb),
    'projects', coalesce((select jsonb_agg(x.item) from (
      select jsonb_build_object('id', p.id, 'title', p.title, 'status', p.status, 'waiting_for', p.waiting_for, 'is_test', p.is_test,
        'model', p.model, 'created_at', p.created_at, 'updated_at', p.updated_at, 'finished_at', p.finished_at,
        'latest', (select jsonb_build_object('author', m.author, 'kind', m.kind, 'body', left(m.body, 280), 'created_at', m.created_at)
          from public.intelligent_developer_messages m where m.project_id = p.id order by m.id desc limit 1)) as item
      from public.intelligent_developer_projects p
      order by (p.status = 'waiting') desc, (p.status in ('completed', 'stopped')), p.updated_at desc limit 100) x), '[]'::jsonb))
$$;

create function public.intelligent_developer_detail(p_project uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'project', jsonb_build_object('id', p.id, 'title', p.title, 'status', p.status, 'waiting_for', p.waiting_for, 'is_test', p.is_test,
      'model', p.model, 'effort', p.effort, 'created_at', p.created_at, 'updated_at', p.updated_at, 'finished_at', p.finished_at),
    'requirements', (select jsonb_build_object('body', r.body, 'sha256', r.sha256, 'created_at', r.created_at)
      from public.intelligent_developer_requirements r where r.project_id = p.id),
    'messages', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'author', m.author, 'kind', m.kind, 'body', m.body, 'detail', m.detail,
        'seen', m.delivered_at is not null, 'created_at', m.created_at) order by m.id)
      from (select * from public.intelligent_developer_messages where project_id = p.id order by id desc limit 300) m), '[]'::jsonb),
    'activity', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'role', a.role, 'kind', a.kind, 'summary', a.summary, 'created_at', a.created_at) order by a.id desc)
      from (select * from public.intelligent_developer_activity where project_id = p.id order by id desc limit 60) a), '[]'::jsonb),
    'machines', coalesce((select jsonb_agg(jsonb_build_object('role', m.role, 'state', m.state, 'heartbeat_at', m.heartbeat_at, 'last_error', m.last_error))
      from public.intelligent_developer_machines m where m.project_id = p.id), '[]'::jsonb),
    'verifications', coalesce((select jsonb_agg(jsonb_build_object('attempt', v.attempt, 'outcome', v.outcome, 'summary', v.summary, 'checks', v.checks,
        'created_at', v.created_at, 'finished_at', v.finished_at) order by v.attempt desc)
      from public.intelligent_developer_verifications v where v.project_id = p.id), '[]'::jsonb),
    'usage', public.intelligent_developer_usage(p))
  from public.intelligent_developer_projects p where p.id = p_project
$$;

-- ---------------------------------------------------------------------------
-- ID's own runtime: keeping the machines that should run running, and no others
-- ---------------------------------------------------------------------------

-- Called once a minute by anyone: at most one caller per 20 seconds gets true.
-- A call whose result never arrived is charged in full, so the ledger can only overstate.
create function public.intelligent_developer_tick() returns boolean
language plpgsql security definer set search_path = '' as $$
declare c record;
begin
  update public.intelligent_developer_settings set ticked_at = now() where only_row and ticked_at < now() - interval '20 seconds';
  if not found then return false; end if;
  for c in select id, held_usd from public.intelligent_developer_model_calls where state = 'held' and created_at < now() - interval '20 minutes'
    order by created_at limit 200
  loop
    perform public.intelligent_developer_settle(c.id, c.held_usd, '{}'::jsonb, null, null, true);
  end loop;
  delete from public.intelligent_developer_activity where created_at < now() - interval '60 days';
  return true;
end $$;

create function public.intelligent_developer_claim_machine() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare k record; m public.intelligent_developer_machines; p public.intelligent_developer_projects; s public.intelligent_developer_settings; v_wanted boolean; v_action text;
begin
  for k in
    select x.project_id, x.role from public.intelligent_developer_machines x join public.intelligent_developer_projects y on y.id = x.project_id
    where coalesce(x.lease_until, '-infinity'::timestamptz) < now() and (x.state = 'on' or y.status in ('working', 'verifying')
      or (y.status in ('completed', 'stopped') and x.session_id is not null))
    order by x.heartbeat_at nulls first
  loop
    -- Everywhere the project row is locked before its machines, so that no two calls wait for each other.
    select * into p from public.intelligent_developer_projects where id = k.project_id for update;
    select * into m from public.intelligent_developer_machines where project_id = k.project_id and role = k.role;
    continue when coalesce(m.lease_until, '-infinity'::timestamptz) >= now();
    v_wanted := public.intelligent_developer_wanted(p.status, m.role);
    select * into s from public.intelligent_developer_settings;
    v_action := case
      when v_wanted and m.state = 'off' and m.start_after <= now() then 'start'
      when v_wanted and m.state = 'on' and m.heartbeat_at < now() - interval '4 minutes' then 'restart'
      -- A machine lives for a day at most, and it gets a changed connection only when it starts.
      when v_wanted and m.state = 'on' and (m.started_at < now() - interval '22 hours' or m.started_at < s.connections_at) then 'renew'
      when v_wanted and m.state = 'on' and m.expires_at < now() + interval '40 minutes' then 'extend'
      -- An ended project stops at once, and a machine that was resting is cleared too. Otherwise ID may finish its sentence first.
      when p.status in ('completed', 'stopped') and (m.state = 'on' or m.session_id is not null) then 'stop'
      when not v_wanted and m.state = 'on' and (m.resting
        or greatest(p.status_at, s.updated_at) < now() - interval '3 minutes' or m.heartbeat_at < now() - interval '2 minutes') then 'stop'
    end;
    continue when v_action is null;
    if v_action in ('start', 'restart') then
      if m.starts >= 5 then
        -- A machine that never gets going is reported once instead of being started for ever.
        perform public.intelligent_developer_wait(p.id, 'fault', 'system', 'notice',
          'ID paused this project because its machine stopped responding several times in a row. Its work so far is saved. Reply to let it try again.');
        continue;
      end if;
      update public.intelligent_developer_machines set starts = starts + 1 where project_id = m.project_id and role = m.role;
    end if;
    update public.intelligent_developer_machines set lease_until = now() + interval '5 minutes' where project_id = m.project_id and role = m.role;
    return jsonb_build_object('project', p.id, 'role', m.role, 'action', v_action, 'name', m.name, 'session', m.session_id, 'started_at', m.started_at,
      'ended', p.status in ('completed', 'stopped'), 'is_test', p.is_test);
  end loop;
  return null;
end $$;

-- The secrets a machine's firewall adds to its requests: only while the caller holds the machine's lease.
create function public.intelligent_developer_credentials(p_project uuid, p_role text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.intelligent_developer_machines m join public.intelligent_developer_projects p on p.id = m.project_id
    where m.project_id = p_project and m.role = p_role and m.lease_until > now() and public.intelligent_developer_wanted(p.status, m.role)) then
    raise exception 'No machine of this project is being started' using errcode = '55000';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('service', c.service, 'host', c.host, 'header', c.header, 'prefix', c.prefix, 'secret', d.decrypted_secret))
    from public.intelligent_developer_connections c join vault.decrypted_secrets d on d.id = c.secret_id), '[]'::jsonb);
end $$;

create function public.intelligent_developer_machine_result(p_project uuid, p_role text, p_state text, p_access text default null,
  p_session text default null, p_expires timestamptz default null, p_error text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v_status text;
begin
  if p_state not in ('started', 'extended', 'stopped', 'failed') then raise exception 'Unknown machine state' using errcode = '22023'; end if;
  select status into v_status from public.intelligent_developer_projects where id = p_project for update;
  update public.intelligent_developer_machines m set
    lease_until = null,
    state = case p_state when 'started' then 'on' when 'stopped' then 'off' when 'failed' then 'off' else m.state end,
    access_sha256 = case p_state when 'started' then p_access when 'extended' then m.access_sha256 end,
    session_id = case when p_state = 'stopped' and v_status in ('completed', 'stopped') then null else coalesce(p_session, m.session_id) end,
    started_at = case when p_state = 'started' then now() else m.started_at end,
    heartbeat_at = case when p_state = 'started' then now() else m.heartbeat_at end,
    expires_at = coalesce(p_expires, m.expires_at),
    resting = case when p_state = 'extended' then m.resting else false end,
    start_after = case when p_state = 'failed' then now() + least(interval '15 minutes', interval '20 seconds' * power(2, greatest(m.starts, 1))) else m.start_after end,
    last_error = case when p_state = 'failed' then left(p_error, 2000) when p_state = 'started' then null else m.last_error end
  where m.project_id = p_project and m.role = p_role;
end $$;

-- ---------------------------------------------------------------------------
-- A running machine: what it is for, its heartbeat and its inbox
-- ---------------------------------------------------------------------------

create function public.intelligent_developer_brief(p_access text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare m public.intelligent_developer_machines; p public.intelligent_developer_projects;
begin
  select * into m from public.intelligent_developer_machines where access_sha256 = p_access;
  if not found then raise exception 'This access has ended' using errcode = '28000'; end if;
  p := public.intelligent_developer_caller(p_access, m.role);
  return jsonb_build_object('role', m.role, 'project', p.id, 'title', p.title, 'model', p.model, 'effort', p.effort, 'is_test', p.is_test,
    'conversation', m.conversation_id, 'limit_usd', p.limit_usd, 'used_usd', round(p.spent_usd, 2),
    'assignment', (select r.body from public.intelligent_developer_requirements r where r.project_id = p.id),
    -- The verifier sees what the owner asked for and answered, never the developer's own account of its progress.
    'history', coalesce((select jsonb_agg(jsonb_build_object('id', h.id, 'author', h.author, 'kind', h.kind, 'body', h.body, 'created_at', h.created_at) order by h.id)
      from (select * from public.intelligent_developer_messages x where x.project_id = p.id and x.kind <> 'assignment'
        and case when m.role = 'developer' then not (x.for_developer and x.delivered_at is null) else x.author = 'owner' or x.kind = 'blocker' end
        order by x.id desc limit 100) h), '[]'::jsonb),
    'memory', case when m.role = 'developer' then coalesce((select jsonb_agg(jsonb_build_object('name', k.name, 'shared', k.shared, 'body', k.body) order by k.shared, k.updated_at desc)
      from public.intelligent_developer_memory k where k.shared or k.project_id = p.id), '[]'::jsonb) end,
    'delivery', case when m.role = 'verifier' then (select v.delivery from public.intelligent_developer_verifications v where v.project_id = p.id and v.outcome = 'pending') end,
    'connections', coalesce((select jsonb_agg(jsonb_build_object('service', c.service, 'host', c.host) order by c.service) from public.intelligent_developer_connections c), '[]'::jsonb));
end $$;

create function public.intelligent_developer_sync(p_access text, p_ack bigint default 0, p_conversation text default null, p_activity jsonb default '[]'::jsonb,
  p_resting boolean default false, p_seconds numeric default 0, p_machine_usd numeric default 0) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare m public.intelligent_developer_machines; p public.intelligent_developer_projects; v_usd numeric; v_seconds numeric;
begin
  select * into m from public.intelligent_developer_machines where access_sha256 = p_access;
  if not found then return jsonb_build_object('run', false, 'ended', true, 'messages', '[]'::jsonb); end if;
  select * into p from public.intelligent_developer_projects where id = m.project_id for update;
  update public.intelligent_developer_machines set heartbeat_at = now(), resting = coalesce(p_resting, false),
    conversation_id = coalesce(nullif(p_conversation, ''), conversation_id),
    starts = case when started_at < now() - interval '10 minutes' then 0 else starts end
  where project_id = m.project_id and role = m.role;
  if jsonb_typeof(p_activity) = 'array' and jsonb_array_length(p_activity) > 0 then
    insert into public.intelligent_developer_activity (project_id, role, kind, summary)
    select m.project_id, m.role, left(coalesce(nullif(a.value ->> 'kind', ''), 'note'), 40), left(a.value ->> 'summary', 600)
    from jsonb_array_elements(p_activity) with ordinality a (value, n) where coalesce(a.value ->> 'summary', '') <> '' and a.n <= 100 order by a.n;
  end if;
  v_usd := least(greatest(coalesce(p_machine_usd, 0), 0), 5); v_seconds := least(greatest(coalesce(p_seconds, 0), 0), 86400);
  if v_usd > 0 or v_seconds > 0 then
    update public.intelligent_developer_projects set machine_usd = machine_usd + v_usd, machine_seconds = machine_seconds + v_seconds, spent_usd = spent_usd + v_usd
    where id = p.id;
  end if;
  if m.role = 'developer' and coalesce(p_ack, 0) > 0 then
    update public.intelligent_developer_messages set delivered_at = now()
    where project_id = p.id and for_developer and delivered_at is null and id <= p_ack;
  end if;
  return jsonb_build_object('run', public.intelligent_developer_wanted(p.status, m.role), 'ended', p.status in ('completed', 'stopped'), 'status', p.status,
    'messages', case when m.role = 'developer' then coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'author', x.author, 'kind', x.kind, 'body', x.body) order by x.id)
      from public.intelligent_developer_messages x where x.project_id = p.id and x.for_developer and x.delivered_at is null and x.id > coalesce(p_ack, 0)), '[]'::jsonb)
      else '[]'::jsonb end);
end $$;

-- ---------------------------------------------------------------------------
-- Spending: every call is paid for in advance at its worst case, then settled
-- ---------------------------------------------------------------------------

create function public.intelligent_developer_reserve(p_access text, p_hold_usd jsonb, p_agent text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare m public.intelligent_developer_machines; p public.intelligent_developer_projects; v_call uuid; v_hold numeric;
begin
  select * into m from public.intelligent_developer_machines where access_sha256 = p_access;
  if not found then return jsonb_build_object('allowed', false, 'reason', 'ended'); end if;
  select * into p from public.intelligent_developer_projects where id = m.project_id for update;
  -- After ID has asked, delivered or been paused it may still finish its sentence, nothing more.
  if p.status in ('completed', 'stopped') or (not public.intelligent_developer_wanted(p.status, m.role)
    and (select greatest(p.status_at, s.updated_at) from public.intelligent_developer_settings s) < now() - interval '3 minutes') then
    return jsonb_build_object('allowed', false, 'reason', 'ended');
  end if;
  v_hold := (p_hold_usd ->> p.model)::numeric;
  if v_hold is null or v_hold <= 0 then raise exception 'A call needs a reservation' using errcode = '22023'; end if;
  if p.spent_usd + v_hold > p.limit_usd then
    if p.status in ('working', 'verifying') then
      perform public.intelligent_developer_wait(p.id, 'limit', 'system', 'notice',
        'This project reached its spending limit and paused. It has used ' || public.intelligent_developer_dollars(p.spent_usd) || ' of ' || public.intelligent_developer_dollars(p.limit_usd)
        || ', and its next step could pass the limit. Everything it has done is saved. To let it continue, reply "raise the spending limit to $..." with the new total for this project.');
    end if;
    return jsonb_build_object('allowed', false, 'reason', 'limit');
  end if;
  if p.spent_usd + p.held_usd + v_hold > p.limit_usd then return jsonb_build_object('allowed', false, 'reason', 'busy'); end if;
  insert into public.intelligent_developer_model_calls (project_id, role, agent, model, held_usd)
  values (p.id, m.role, left(nullif(p_agent, ''), 200), p.model, v_hold) returning id into v_call;
  update public.intelligent_developer_projects set held_usd = held_usd + v_hold, calls = calls + 1 where id = p.id;
  return jsonb_build_object('allowed', true, 'call', v_call, 'model', p.model, 'effort', p.effort);
end $$;

create function public.intelligent_developer_settle(p_call uuid, p_cost_usd numeric, p_usage jsonb default '{}'::jsonb,
  p_generation text default null, p_http_status integer default null, p_assumed boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.intelligent_developer_model_calls; v_project uuid; v_cost numeric := greatest(coalesce(p_cost_usd, 0), 0);
begin
  -- The project row first, as in reserve, so that two calls never wait for each other.
  select project_id into v_project from public.intelligent_developer_model_calls where id = p_call;
  if v_project is null then return; end if;
  perform 1 from public.intelligent_developer_projects where id = v_project for update;
  update public.intelligent_developer_model_calls set state = case when p_assumed then 'assumed' else 'settled' end, settled_at = now(), cost_usd = v_cost,
    input_tokens = (p_usage ->> 'input_tokens')::bigint, output_tokens = (p_usage ->> 'output_tokens')::bigint,
    cache_read_tokens = (p_usage ->> 'cache_read_tokens')::bigint, cache_write_tokens = (p_usage ->> 'cache_write_tokens')::bigint,
    generation_id = left(p_generation, 200), http_status = p_http_status
  where id = p_call and state = 'held' returning * into c;
  if not found then return; end if;
  update public.intelligent_developer_projects set held_usd = greatest(0, held_usd - c.held_usd), spent_usd = spent_usd + v_cost,
    input_tokens = input_tokens + coalesce(c.input_tokens, 0), output_tokens = output_tokens + coalesce(c.output_tokens, 0),
    cache_read_tokens = cache_read_tokens + coalesce(c.cache_read_tokens, 0), cache_write_tokens = cache_write_tokens + coalesce(c.cache_write_tokens, 0)
  where id = c.project_id;
end $$;

-- ---------------------------------------------------------------------------
-- ID's own tools
-- ---------------------------------------------------------------------------

create function public.intelligent_developer_report(p_access text, p_body text, p_title text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.intelligent_developer_projects := public.intelligent_developer_caller(p_access, 'developer');
begin
  if nullif(btrim(p_title), '') is not null then
    update public.intelligent_developer_projects set title = left(btrim(regexp_replace(p_title, '\s+', ' ', 'g')), 90) where id = p.id;
  end if;
  perform public.intelligent_developer_say(p.id, 'developer', 'progress', left(p_body, 20000));
end $$;

create function public.intelligent_developer_ask(p_access text, p_body text) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.intelligent_developer_projects := public.intelligent_developer_caller(p_access, 'developer');
begin
  if p.status <> 'working' then raise exception 'The project is not being worked on' using errcode = '55000'; end if;
  perform public.intelligent_developer_wait(p.id, 'answer', 'developer', 'blocker', left(p_body, 20000));
end $$;

-- The machine's own protection against a run that goes nowhere.
create function public.intelligent_developer_halt(p_access text, p_body text) returns void
language plpgsql security definer set search_path = '' as $$
declare m public.intelligent_developer_machines; p public.intelligent_developer_projects;
begin
  select * into m from public.intelligent_developer_machines where access_sha256 = p_access;
  if not found then raise exception 'This access has ended' using errcode = '28000'; end if;
  p := public.intelligent_developer_caller(p_access, m.role);
  if p.status in ('working', 'verifying') then
    perform public.intelligent_developer_wait(p.id, 'fault', 'system', 'notice', left(p_body, 4000));
  end if;
end $$;

create function public.intelligent_developer_resources(p_access text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare m public.intelligent_developer_machines; p public.intelligent_developer_projects;
begin
  select * into m from public.intelligent_developer_machines where access_sha256 = p_access;
  if not found then raise exception 'This access has ended' using errcode = '28000'; end if;
  p := public.intelligent_developer_caller(p_access, m.role);
  return public.intelligent_developer_usage(p) || jsonb_build_object('model', p.model, 'effort', p.effort, 'started_at', p.created_at,
    'last_hour_usd', (select coalesce(round(sum(c.cost_usd), 4), 0) from public.intelligent_developer_model_calls c where c.project_id = p.id and c.created_at > now() - interval '1 hour'),
    'machine_started_at', m.started_at);
end $$;

create function public.intelligent_developer_remember(p_access text, p_name text, p_body text, p_shared boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.intelligent_developer_projects := public.intelligent_developer_caller(p_access, 'developer');
begin
  if (select count(*) from public.intelligent_developer_memory k where (p_shared and k.shared) or (not p_shared and not k.shared and k.project_id = p.id)) >= 100
     and not exists (select 1 from public.intelligent_developer_memory k where k.name = p_name and ((p_shared and k.shared) or (not p_shared and not k.shared and k.project_id = p.id))) then
    raise exception 'The memory is full: update or forget a note first' using errcode = '54000';
  end if;
  if p_shared then
    insert into public.intelligent_developer_memory (project_id, shared, name, body) values (p.id, true, p_name, p_body)
    on conflict (name) where shared do update set body = excluded.body, project_id = excluded.project_id, updated_at = now();
  else
    insert into public.intelligent_developer_memory (project_id, shared, name, body) values (p.id, false, p_name, p_body)
    on conflict (project_id, name) where not shared do update set body = excluded.body, updated_at = now();
  end if;
end $$;

create function public.intelligent_developer_recall(p_access text, p_query text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare p public.intelligent_developer_projects := public.intelligent_developer_caller(p_access, 'developer');
begin
  return coalesce((select jsonb_agg(jsonb_build_object('name', k.name, 'shared', k.shared, 'body', k.body, 'updated_at', k.updated_at) order by k.shared, k.name)
    from public.intelligent_developer_memory k where (k.shared or k.project_id = p.id)
      and (nullif(btrim(p_query), '') is null or strpos(lower(k.name || ' ' || k.body), lower(btrim(p_query))) > 0)), '[]'::jsonb);
end $$;

create function public.intelligent_developer_forget(p_access text, p_name text, p_shared boolean default false) returns boolean
language plpgsql security definer set search_path = '' as $$
declare p public.intelligent_developer_projects := public.intelligent_developer_caller(p_access, 'developer');
begin
  delete from public.intelligent_developer_memory k where k.name = p_name and ((p_shared and k.shared) or (not p_shared and not k.shared and k.project_id = p.id));
  return found;
end $$;

-- ID believes it is done. From here an independent verifier decides, on a machine of its own.
create function public.intelligent_developer_request_completion(p_access text, p_report text, p_delivery jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare p public.intelligent_developer_projects := public.intelligent_developer_caller(p_access, 'developer'); v_attempt integer;
begin
  if p.status <> 'working' then raise exception 'The project is not being worked on' using errcode = '55000'; end if;
  if exists (select 1 from public.intelligent_developer_messages where project_id = p.id and for_developer and delivered_at is null) then
    raise exception 'A message arrived that you may not have read yet. Take it into account, then call this again' using errcode = '55000';
  end if;
  select coalesce(max(attempt), 0) + 1 into v_attempt from public.intelligent_developer_verifications where project_id = p.id;
  insert into public.intelligent_developer_verifications (project_id, attempt, requirements_sha256, delivery)
  select p.id, v_attempt, r.sha256, coalesce(p_delivery, '{}'::jsonb) || jsonb_build_object('report', left(p_report, 20000))
  from public.intelligent_developer_requirements r where r.project_id = p.id;
  insert into public.intelligent_developer_machines (project_id, role, name)
  values (p.id, 'verifier', 'id-' || left(replace(p.id::text, '-', ''), 16) || '-verifier')
  on conflict (project_id, role) do update set state = 'off', access_sha256 = null, session_id = null, conversation_id = null,
    started_at = null, heartbeat_at = null, expires_at = null, resting = false, starts = 0, start_after = now(), lease_until = null, last_error = null;
  update public.intelligent_developer_projects set status = 'verifying' where id = p.id;
  perform public.intelligent_developer_say(p.id, 'developer', 'delivery', left(p_report, 20000), jsonb_build_object('attempt', v_attempt) || coalesce(p_delivery, '{}'::jsonb));
  return v_attempt;
end $$;

-- The independent verdict. It passes only when every single check passed, and ends the project then and there.
create function public.intelligent_developer_submit_verdict(p_access text, p_passed boolean, p_summary text, p_checks jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare p public.intelligent_developer_projects := public.intelligent_developer_caller(p_access, 'verifier');
  v public.intelligent_developer_verifications; v_total integer; v_passed integer; v_findings text; v_report text;
begin
  select * into v from public.intelligent_developer_verifications where project_id = p.id and outcome = 'pending' for update;
  if not found or p.status <> 'verifying' then raise exception 'No verification is open' using errcode = '55000'; end if;
  if p_passed is null or jsonb_typeof(p_checks) is distinct from 'array' or jsonb_array_length(p_checks) < 1 then
    raise exception 'A verdict needs the result of every requirement' using errcode = '22023';
  end if;
  select count(*), count(*) filter (where c.value -> 'passed' = 'true'::jsonb and nullif(btrim(c.value ->> 'requirement'), '') is not null and nullif(btrim(c.value ->> 'evidence'), '') is not null),
    string_agg('- ' || coalesce(c.value ->> 'requirement', 'Unnamed requirement') || ': ' || coalesce(nullif(btrim(c.value ->> 'evidence'), ''), 'no evidence given'), E'\n' order by c.n)
      filter (where c.value -> 'passed' is distinct from 'true'::jsonb)
  into v_total, v_passed, v_findings from jsonb_array_elements(p_checks) with ordinality c (value, n);
  if p_passed and v_passed <> v_total then raise exception 'A pass needs evidence that every requirement passed' using errcode = '22023'; end if;
  if not p_passed and v_findings is null then raise exception 'A failure needs at least one requirement that failed' using errcode = '22023'; end if;
  update public.intelligent_developer_verifications set outcome = case when p_passed then 'passed' else 'failed' end, summary = left(p_summary, 20000), checks = p_checks, finished_at = now()
  where id = v.id;
  if p_passed then
    update public.intelligent_developer_projects set status = 'completed', finished_at = now() where id = p.id;
    update public.intelligent_developer_machines set access_sha256 = null where project_id = p.id;
    v_report := coalesce(nullif(v.delivery ->> 'report', ''), 'The project is complete.');
    perform public.intelligent_developer_say(p.id, 'developer', 'completion', v_report,
      jsonb_build_object('attempt', v.attempt, 'verifier', left(p_summary, 20000), 'checks', p_checks, 'urls', coalesce(v.delivery -> 'urls', '[]'::jsonb)));
    return 'completed';
  end if;
  update public.intelligent_developer_projects set status = 'working' where id = p.id;
  update public.intelligent_developer_machines set starts = 0, start_after = now() where project_id = p.id and role = 'developer';
  perform public.intelligent_developer_say(p.id, 'verifier', 'verification', 'The independent production verification did not pass.' || E'\n\n' || left(p_summary, 20000) || E'\n\nNot satisfied:\n' || left(v_findings, 60000),
    jsonb_build_object('attempt', v.attempt, 'checks', p_checks), true);
  if (select count(*) from public.intelligent_developer_verifications x where x.project_id = p.id and x.outcome = 'failed'
      and x.created_at > coalesce((select max(y.created_at) from public.intelligent_developer_messages y where y.project_id = p.id and y.author = 'owner' and y.kind = 'message'), '-infinity'::timestamptz)) >= 3 then
    perform public.intelligent_developer_wait(p.id, 'fault', 'system', 'notice',
      'The production verification did not pass three times in a row, so ID paused instead of going round in circles. The findings are above. Reply to let it continue, with any direction you want to give.');
    return 'waiting';
  end if;
  return 'working';
end $$;

-- ---------------------------------------------------------------------------
-- Access: the server calls the functions, and nobody reaches the tables
-- ---------------------------------------------------------------------------

do $$
declare t text; f record;
begin
  foreach t in array array['settings', 'projects', 'requirements', 'messages', 'machines', 'model_calls', 'activity', 'memory', 'verifications', 'connections'] loop
    execute format('alter table public.%I enable row level security', 'intelligent_developer_' || t);
    execute format('revoke all on table public.%I from public, anon, authenticated, service_role', 'intelligent_developer_' || t);
  end loop;
  for f in select p.oid::regprocedure as signature, p.proname from pg_catalog.pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname like 'intelligent\_developer\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f.signature);
    if f.proname not in ('intelligent_developer_refuse_change', 'intelligent_developer_guard_message', 'intelligent_developer_guard_project',
      'intelligent_developer_say', 'intelligent_developer_caller', 'intelligent_developer_wanted', 'intelligent_developer_wait', 'intelligent_developer_usage') then
      execute format('grant execute on function %s to service_role', f.signature);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
commit;
