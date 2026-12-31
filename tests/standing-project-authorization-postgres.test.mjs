import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync, readFileSync, readdirSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import pg from 'pg';

// A new Developer Orchestrator project waited for its owner three times: its terms were the column defaults, the
// scheduler waited for the organization's financial authority, and the scope proposal waited for approval. A
// changed objective waited for ever. This suite runs the migration that has the owner's standing authorization make
// those decisions, exactly as written, in an isolated PostgreSQL holding the objects it touches. The functions it
// changes in place are miniatures carrying, verbatim, the statements it changes; project_org_authorize is the
// deployed definition. Synthetic owners, projects and repositories; no real identifiers.
const migrationDir = new URL('../supabase/migrations/', import.meta.url);
const files = readdirSync(migrationDir).filter(file => file.endsWith('.sql')).sort();
const read = file => readFileSync(new URL(file, migrationDir), 'utf8');
const migrationName = files.filter(file => read(file).includes('create or replace function public.developer_standing_project_terms(')).at(-1);
const sql = migrationName ? read(migrationName) : '';
// The deployed coverage and platform functions, from the migrations that define them last.
const extract = signature => {
  const file = files.filter(name => read(name).includes(signature)).at(-1), text = read(file), start = text.indexOf(signature);
  return text.slice(start, text.indexOf('$function$;', start) + '$function$;'.length);
};
const PLATFORM = 'create or replace function public.developer_delivery_platform()';
const STANDING = 'create or replace function public.developer_standing_authorization(p_owner uuid,p_project uuid)';
const COVERAGE = 'create or replace function public.project_standing_authorization(p_project uuid)';

const DETAIL = 'Researching the requested outcome. No coding or production changes authorized yet.';
const INSERT = " insert into work_projects(id,request_id,actor_id,chat_id,objective,repository_id,team,detail) values(p_id,p_request,p_actor,p_chat,p_objective,p_repository,ids,'" + DETAIL + "') returning * into p;";
const CREATED = " insert into project_events(project_id,event,data) values(p.id,'created',jsonb_build_object('objective',p.objective,'repository',p.repository_id));";
const COMMENT = ' -- Planning uses the existing project authorization, never an implicit new allowance.';
const WAIT_DETAIL = 'Project financial authority is required before management inference';
const WAIT = " if not project_provider_mode(p.id) and not exists(select 1 from project_organization_authority where project_id=p.id and objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')) then return jsonb_build_object('waiting',true,'detail','" + WAIT_DETAIL + "');end if;";
const PUBLISH = "if p.status='awaiting_approval' and p.spec is not null then perform project_publish(p.id,project_scope_proposal(p.id));elsif p_action<>'wait' or p.status<>'running' then perform project_publish(p.id,coalesce(p.result,p.detail,p.status));end if;";
const CHANGE = 'Your requested change is saved with the original project context. New scope and budget approval are required; previous approvals have not been reused.';
const COVERED_CHANGE = 'Your requested change is saved with the original project context. Your standing authorization covers its approvals; previous approvals have not been reused.';
const FOLLOWUP = " update work_projects set detail='" + CHANGE + "' where id=p.id returning * into p;";
const APPROVED = 'Approved scoped project. Successive isolated draft increments and preview verification are authorized; production merge is not.';
// The progress texts a project context and a clarification (amend) store and publish, and the statements of
// control_work_project that write them, verbatim from the deployed definition.
const CONTEXT = 'Reviewed research retained. Replanning the specification using supplied context; explicit scope approval remains required.';
const COVERED_CONTEXT = 'Reviewed research retained. Replanning the specification using supplied context; the revised scope is decided under your standing authorization.';
const AMEND = 'Your project clarification is saved. I will revise research/specification and request a new scope approval; prior work and charges are preserved.';
const COVERED_AMEND = 'Your project clarification is saved. I will revise research/specification and decide the revised scope under your standing authorization; prior work and charges are preserved.';
const PAUSED = ' The project remains paused until you explicitly resume it.';
const CONTEXT_UPDATE = String.raw`  update work_projects set clarifications=clarifications||E'\\nVERIFIED CONTEXT: '||p_text,
    spec=null,approval_hash=null,approved_hash=null,phase='specification',status='running',
    active_mission_id=null,lease=null,lease_until=null,
    detail='${CONTEXT}',
    updated_at=now() where id=p.id;`;
const AMEND_UPDATE = String.raw`  update work_projects set clarifications=clarifications||E'\nUSER AMENDMENT: '||p_text,approved_hash=null,approval_hash=null,spec=null,phase='research',status=case when p.status='paused' then 'paused' else 'running' end,active_mission_id=null,lease=null,lease_until=null,milestone_index=0,detail='${AMEND}'||case when p.status='paused' then '${PAUSED}' else '' end,updated_at=now() where id=p.id;`;
// A covered project's text, under the coverage the standing decisions require (standingDecidesProject).
const worded = (covered, ordinary) => "detail=case when p.organization_version=1 and not public.project_provider_mode(p.id) and public.project_standing_authorization(p.id) is not null then '"
  + covered + "' else '" + ordinary + "' end";
const CAP = 999999999999, MAX_TOKENS = 2000000000, YEAR = 31536000;
const PATCHED = ['create_work_project(uuid,text,uuid,uuid,text,uuid)', 'project_org_authorize(uuid,uuid,text,numeric,numeric,boolean,jsonb)',
  'project_org_schedule_hierarchy(uuid,uuid)', 'finish_work_project_lifecycle(uuid,uuid,text,jsonb)', 'create_project_followup(uuid,uuid,text,uuid,uuid,text)',
  'control_work_project(uuid,uuid,uuid,text,text,text,uuid)'];
const CREATED_FUNCTIONS = ['developer_standing_project_terms(uuid,uuid,timestamptz)', 'project_org_reauthorize_objective(uuid,uuid,text,text,jsonb)',
  'developer_standing_authorize_project(uuid)', 'developer_standing_approve_scope(uuid)'];

const owner = '50000000-0000-4000-8000-000000000001', other = '50000000-0000-4000-8000-000000000002', outside = '50000000-0000-4000-8000-000000000003';
let sequence = 100;
const id = () => '50000000-0000-4000-8000-' + String(++sequence).padStart(12, '0');
const digest = p => createHash('sha256').update(p.objective + p.clarifications).digest('hex');

test('the migration makes the standing decisions through the ordinary functions and grants nothing else', () => {
  assert.ok(migrationName, 'the standing project authorization migration exists');
  assert.match(sql, /^begin;/m); assert.match(sql, /^commit;\s*$/m);
  for (const anchor of [INSERT, CREATED, COMMENT]) assert.ok(sql.includes(anchor), 'the migration changes the deployed statement: ' + anchor.slice(0, 60));
  assert.ok(sql.includes("anchor text:='or p_ceiling>1000000000'"), 'the literal ceiling bound is replaced at its exact clause');
  assert.ok(sql.includes(PUBLISH.slice(0, PUBLISH.indexOf('elsif')).replaceAll("'", "''")), 'the scope proposal is changed at its exact statement');
  assert.ok(sql.includes(FOLLOWUP), 'the change proposal detail is changed at its exact statement');
  for (const [statement, ordinary, covered] of [[CONTEXT_UPDATE, CONTEXT, COVERED_CONTEXT], [AMEND_UPDATE, AMEND, COVERED_AMEND]]) {
    assert.ok(statement.includes("detail='" + ordinary + "'"), 'the deployed statement writes the ordinary text');
    assert.ok(sql.includes("anchor:=$a$detail='" + ordinary + "'$a$;"), 'a progress text is changed at its exact assignment: ' + ordinary.slice(0, 50));
    assert.ok(sql.includes('body:=replace(body,anchor,$r$' + worded(covered, ordinary) + '$r$);'), 'a covered project only words it differently: ' + covered.slice(0, 50));
    assert.doesNotMatch(covered, /approv/i, 'a covered progress text announces no approval');
  }
  assert.equal(sql.split('raise exception').length - 1, 9 + 4, 'a function without exactly its statement is left unchanged and the migration stops');
  const grants = [...sql.matchAll(/^\s*grant\s+([^;]+);/gim)].map(match => match[1].replace(/\s+/g, ' ').trim());
  assert.deepEqual(grants.sort(), ['execute on function public.developer_standing_project_terms(uuid,uuid,timestamptz) to service_role',
    'execute on function public.project_org_reauthorize_objective(uuid,uuid,text,text,jsonb) to service_role']);
  for (const fn of CREATED_FUNCTIONS) assert.ok(sql.includes('revoke all on function public.' + fn + ' from public,anon,authenticated,service_role;'), fn);
  const writes = [...new Set([...sql.matchAll(/^\s*(insert into|update|delete from)\s+([a-z_.]+)/gim)].map(match => match[1].toLowerCase() + ' ' + match[2]))];
  assert.deepEqual(writes.sort(), ['insert into project_events', 'insert into public.project_events', 'insert into work_projects',
    'update public.project_organization_authority']);
  assert.ok(sql.includes("$r$ update work_projects set detail=case when public.project_standing_authorization(p.id) is null then '" + CHANGE + "' else '" + COVERED_CHANGE + "' end where id=p.id returning * into p;$r$"),
    'a change proposal only words its detail differently');
  assert.deepEqual(sql.match(/update public\.project_organization_authority set[^;]+;/g),
    ['update public.project_organization_authority set objective_hash=p_objective_hash,created_at=stamp where project_id=p.id;'],
    'an authority is only bound again to a changed objective: its owner, ceilings and autonomy are never written');
  assert.doesNotMatch(sql, /developer_standing_authorizations\s*(\(|set)|delete from|truncate|benchmark_[a-z_]+\s+set|mission_calls|agent_missions\s+set/i,
    'no standing authorization, ledger row or mission is created or changed by the migration itself');
  assert.match(sql, /public\.project_org_authorize\(principal,p\.id,objective_digest,cap,cap,true,displayed\)/, 'the first authority is the owner decision function');
  assert.match(sql, /public\.control_work_project\(p\.id,p\.actor_id,p\.chat_id,'approve','',p\.approval_hash\)/, 'the scope approval is the owner decision function');
});

test('a covered project starts at the platform terms, is authorized before the scheduler would wait and approved before its proposal is published; any other project waits as before', {timeout: 180000}, async () => {
  const bin = process.env.KATIE_TEST_PG_BIN || ['/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/17/bin', '/tmp/katie-pg-bin'].find(p => existsSync(join(p, 'initdb')));
  assert.ok(bin, 'isolated native PostgreSQL is required (KATIE_TEST_PG_BIN)');
  const dir = mkdtempSync(join(tmpdir(), 'standing-project-pg-')), data = join(dir, 'data'), port = 55597;
  const run = (name, args) => {
    const result = spawnSync(join(bin, name), args, {encoding: 'utf8', timeout: 30000});
    assert.equal(result.status, 0, (result.stderr || result.error?.message || '') + (existsSync(join(dir, 'log')) ? readFileSync(join(dir, 'log'), 'utf8') : ''));
  };
  let started = false, client = null;
  try {
    run('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8']);
    run('pg_ctl', ['-D', data, '-l', join(dir, 'log'), '-o', "-h 127.0.0.1 -k '' -p " + port, '-w', 'start']); started = true;
    client = new pg.Client({host: '127.0.0.1', port, user: 'postgres', database: 'postgres'});
    await client.connect();
    const rows = async (text, values = []) => (await client.query(text, values)).rows;
    const one = async (text, values = []) => (await rows(text, values))[0];
    const value = async (text, values = []) => Object.values(await one(text, values))[0];
    // As the application calls them: as service_role, in a transaction of their own.
    const service = async (text, values = []) => {
      await client.query('begin');
      try { await client.query('set local role service_role'); const result = await value(text, values); await client.query('commit'); return result; }
      catch (error) { await client.query('rollback'); throw error; }
    };
    await client.query(`
      create role anon; create role authenticated; create role service_role;
      create table actors(id uuid primary key, actor_kind text);
      create table managed_agents(id uuid primary key default gen_random_uuid(), actor_id uuid not null);
      create table standalone_owner_bindings(owner_id uuid not null, actor_id uuid not null, chat_id uuid not null unique, created_at timestamptz not null default now(), revoked_at timestamptz);
      create table work_projects(id uuid primary key, request_id text unique, actor_id uuid not null, chat_id uuid not null, objective text not null,
        clarifications text not null default '', repository_id uuid, repository_full_name text, team uuid[] not null default '{}', profile text not null default 'software',
        status text not null default 'running', phase text not null default 'research', detail text, result text,
        token_allowance integer not null default 600000, budget_authorization_source text not null default 'legacy_default',
        deadline timestamptz not null default (now()+'72:00:00'::interval), max_missions integer not null default 64, max_cycles integer not null default 8,
        organization_version integer not null default 1, spec jsonb, approval_hash text, approved_hash text, baseline_sha text, milestone_index integer not null default 0,
        active_mission_id uuid, lease uuid, lease_until timestamptz, failures integer not null default 0,
        created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
        constraint work_projects_authorization_source_valid check (budget_authorization_source = any (array['legacy_default','user_approved','policy'])),
        constraint work_projects_max_cycles_check check (max_cycles >= 1 and max_cycles <= 8),
        constraint work_projects_token_allowance_check check (token_allowance >= 60000 and token_allowance <= 2000000000 and (token_allowance <= 600000 or budget_authorization_source = 'user_approved')));
      -- seq orders the events of one transaction, which share created_at.
      create table project_events(id uuid primary key default gen_random_uuid(), seq bigserial, project_id uuid not null references work_projects(id), event text not null, data jsonb not null, created_at timestamptz not null default now());
      create table project_organization_authority(project_id uuid primary key references work_projects(id), owner_id uuid not null, objective_hash text not null,
        ceiling_microusd numeric not null check (ceiling_microusd > 0), per_call_microusd numeric not null, autonomous_execution boolean not null default false,
        created_at timestamptz not null default now(), check (per_call_microusd > 0 and per_call_microusd <= ceiling_microusd));
      create table project_provider_execution(project_id uuid primary key);
      create table developer_standing_authorizations(id uuid primary key default gen_random_uuid(), owner_id uuid not null, project_id uuid,
        directive text not null, source text not null, granted_at timestamptz not null default clock_timestamp(), revoked_at timestamptz);
      create unique index developer_standing_authorizations_one_active on developer_standing_authorizations(owner_id, coalesce(project_id,'00000000-0000-0000-0000-000000000000'::uuid)) where revoked_at is null;
      create table published(seq bigserial, project_id uuid, text text);
      create table scope_grants(project_id uuid, approved_hash text);
      create table management_missions(project_id uuid, created_at timestamptz not null default now());
      grant select, insert, update on work_projects, project_events to service_role;
      grant usage on sequence project_events_seq_seq to service_role;
      grant select on developer_standing_authorizations to service_role;
      create function public.project_publish(p_id uuid,p_text text) returns void language sql security definer set search_path to 'public' as $$ insert into published(project_id,text) values(p_id,p_text) $$;
      create function public.project_scope_proposal(p_id uuid) returns text language sql stable security definer set search_path to 'public' as $$ select 'APPROVAL '||approval_hash from work_projects where id=p_id $$;
      create function public.project_provider_mode(p_project uuid) returns boolean language sql stable security definer set search_path to 'public' as
       $$ select exists(select 1 from project_provider_execution where project_id=p_project) $$;
      -- The deployed binding check, without the conversation table: an unrevoked binding of a standard actor that is no managed agent.
      create function public.standalone_verify_scope(p_owner uuid,p_actor uuid,p_chat uuid) returns boolean language sql stable security definer set search_path to 'public','pg_temp' as
       $$ select exists(select 1 from standalone_owner_bindings b join actors a on a.id=b.actor_id
        where b.owner_id=p_owner and b.actor_id=p_actor and b.chat_id=p_chat and b.revoked_at is null
        and coalesce(a.actor_kind,'standard')='standard' and not exists(select 1 from managed_agents m where m.actor_id=a.id)) $$;
      create function public.resume_initial_financial_approval_wait(p_id uuid) returns boolean language sql as $$ select false $$;
      create function public.project_initial_financial_wait(p work_projects) returns boolean language sql stable as $$ select false $$;
      ${extract(PLATFORM)}
      ${extract(STANDING)}
      ${extract(COVERAGE)}
      -- The scope grant of an approved project (project_org_scope_approved) in miniature.
      create function public.project_org_scope_approved() returns trigger language plpgsql as $function$ begin
       if new.approved_hash is not null and new.approved_hash is distinct from old.approved_hash then insert into scope_grants values(new.id,new.approved_hash);end if;return new;end $function$;
      create trigger project_org_scope after update of approved_hash on work_projects for each row execute function public.project_org_scope_approved();
      -- Every project is created here. The deployed function also checks the conversation and saves the project agents.
      create function public.create_work_project(p_id uuid, p_request text, p_actor uuid, p_chat uuid, p_objective text, p_repository uuid default null::uuid)
       returns jsonb language plpgsql set search_path to 'public' as $function$ declare p work_projects;ids uuid[]:='{}';aid uuid;begin
       perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
       select * into p from work_projects where id=p_id or request_id=p_request;
       if found then if p.id<>p_id or p.actor_id<>p_actor or p.chat_id<>p_chat or p.objective<>p_objective or p.repository_id is distinct from p_repository then raise exception 'Project request identity conflict';end if;return to_jsonb(p);end if;
      ${INSERT}
      ${CREATED}
       return to_jsonb(p);
      end $function$;
      grant execute on function public.create_work_project(uuid,text,uuid,uuid,text,uuid) to service_role;
      -- The scheduler, in miniature around its financial wait, which is verbatim.
      create function public.project_org_schedule_hierarchy(p_project uuid,p_lease uuid) returns jsonb language plpgsql security definer set search_path to 'public' as $function$
      declare p work_projects;begin
       select * into p from work_projects where id=p_project and status='running' and deadline>now();
       if p.id is null then raise exception 'Project lease required';end if;
      ${COMMENT}
      ${WAIT}
       insert into management_missions(project_id) values(p.id);
       return jsonb_build_object('scheduled',true);
      end $function$;
      -- A project context, a clarification and the approval of an exact saved scope, with the statements of
      -- control_work_project the migration changes or calls verbatim; its other actions are not needed here.
      create function public.control_work_project(p_id uuid, p_actor uuid, p_chat uuid, p_action text, p_text text default ''::text, p_hash text default null::text, p_repository uuid default null::uuid)
       returns jsonb language plpgsql set search_path to 'public' as $function$ declare p work_projects;begin
       perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));select * into strict p from work_projects where id=p_id and actor_id=p_actor and chat_id=p_chat for update;
       if p_action='context' and p.approved_hash is null and p.phase in ('specification','approval')
          and p.status in ('running','awaiting_input','awaiting_approval') then
      ${CONTEXT_UPDATE}
        insert into project_events(project_id,event,data) values(p.id,'context',jsonb_build_object('text',p_text,'preserved_phase','research'));
        select * into strict p from work_projects where id=p.id;
        perform project_publish(p.id,p.detail);
        return to_jsonb(p);
       end if;
       if p_action='amend' and p.status not in ('completed','stopped') then
      ${AMEND_UPDATE}
       elsif p_action='approve' and p.status='awaiting_approval' and p_hash=p.approval_hash and p.repository_id is not null and p.baseline_sha~'^[a-f0-9]{40}$' and p.deadline>now() then
        update work_projects set approved_hash=approval_hash,status='running',phase='development',milestone_index=0,active_mission_id=null,detail='${APPROVED}',updated_at=now() where id=p.id;
       else raise exception 'Project action is unavailable or approval is stale';end if;
       insert into project_events(project_id,event,data) values(p.id,p_action,jsonb_build_object('text',p_text,'approval_hash',p_hash,'previous_status',p.status));
       select * into strict p from work_projects where id=p.id;perform project_publish(p.id,coalesce(p.detail,p.status));return to_jsonb(p);
      end $function$;
      -- The end of a lifecycle step: a saved specification awaits approval, with the publication verbatim.
      create function public.finish_work_project_lifecycle(p_id uuid,p_lease uuid,p_action text,p_data jsonb) returns boolean language plpgsql set search_path to 'public' as $function$
      declare p work_projects;begin
       select * into strict p from work_projects where id=p_id for update;
       if p_action='spec' then update work_projects set spec=p_data->'spec',approval_hash=p_data->>'approvalHash',status='awaiting_approval',phase='approval',detail='Scope ready.' where id=p.id;end if;
       insert into project_events(project_id,event,data) values(p.id,p_action,p_data);
       update work_projects set lease=null,lease_until=null,failures=case when p_action='error' then failures else 0 end,updated_at=now() where id=p.id;
       select * into strict p from work_projects where id=p.id;
       ${PUBLISH}
       return true;
      end $function$;
      -- A change proposal: a new project with the original context, verbatim where the migration changes it.
      create function public.create_project_followup(p_source uuid, p_id uuid, p_request text, p_actor uuid, p_chat uuid, p_text text) returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $function$
      declare s work_projects;p work_projects;
      begin
       perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
       select * into s from work_projects where id=p_source and actor_id=p_actor and chat_id=p_chat for update;
       if not found or s.status not in ('completed','stopped','failed') then raise exception 'A terminal project or drained blocked final-stage source in this conversation is required';end if;
       perform create_work_project(p_id,p_request,p_actor,p_chat,'ORIGINAL USER OUTCOME:'||s.objective||' REQUESTED CHANGE:'||p_text,s.repository_id);
       select * into strict p from work_projects where id=p_id;
       if p.organization_version<>1 or p.spec is not null or p.approved_hash is not null or p.approval_hash is not null
        or exists(select 1 from project_organization_authority where project_id=p.id)
       then raise exception 'Project change must start with fresh approval and financial authority';end if;
       insert into project_events(project_id,event,data) values(p.id,'project_change_requested',jsonb_build_object('sourceProjectId',s.id,'requestedChange',p_text,'scopeApprovalInherited',false,'financialAuthorityInherited',false));
      ${FOLLOWUP}
       return to_jsonb(p);
      end $function$;
      -- The deployed owner decision of the organization's financial authority.
      create function public.project_org_authorize(p_owner uuid, p_project uuid, p_objective_hash text, p_ceiling numeric, p_per_call numeric, p_autonomous boolean, p_terms jsonb)
       returns boolean language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
      declare p work_projects;begin
       perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
       select * into p from work_projects where id=p_project and organization_version=1
        and status not in ('completed','stopped','failed') and deadline>now() for update;
       if p.id is null or not standalone_verify_scope(p_owner,p.actor_id,p.chat_id)
       or p_objective_hash is distinct from encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
       or p_ceiling is null or p_per_call is null or p_ceiling<=0 or p_per_call<=0 or p_per_call>p_ceiling or p_ceiling>1000000000
       then raise exception 'Exact owner-approved objective and financial ceiling required';end if;
       if project_provider_mode(p.id) then raise exception 'Trial uses provider account controls';end if;
       if p_terms is distinct from jsonb_build_object(
         'objective',p.objective,'clarifications',p.clarifications,
         'repositoryId',p.repository_id,'repository',p.repository_full_name,
         'deadline',p_terms->>'deadline','limits',jsonb_build_object(
           'codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance))
        or (p_terms->>'deadline')::timestamptz is distinct from p.deadline
       then raise exception 'Displayed project terms changed; refresh and approve the current terms';end if;
       if exists(select 1 from project_organization_authority where project_id=p.id) then
        if not exists(select 1 from project_organization_authority where project_id=p.id and owner_id=p_owner
          and objective_hash=p_objective_hash and ceiling_microusd=p_ceiling and per_call_microusd=p_per_call
          and autonomous_execution=p_autonomous) then raise exception 'Existing authority cannot be silently amended';end if;
        perform public.resume_initial_financial_approval_wait(p.id);
        return true;
       end if;
       insert into project_organization_authority values(p.id,p_owner,p_objective_hash,p_ceiling,p_per_call,p_autonomous,now());
       insert into project_events(project_id,event,data) values(p.id,'organization_financial_authority',jsonb_build_object(
        'owner',p_owner,'objectiveHash',p_objective_hash,'ceilingMicrousd',p_ceiling,
        'perCallMicrousd',p_per_call,'autonomousExecution',p_autonomous,'terms',p_terms));
       if p.status='running' and p.detail='Project financial authority is required before management inference'
        and public.project_initial_financial_wait(p) then
        update public.work_projects set progress_signature=null,progress_since=null where id=p.id;
       end if;
       perform public.resume_initial_financial_approval_wait(p.id);
       return true;
      end $function$;
      revoke all on function public.project_org_authorize(uuid,uuid,text,numeric,numeric,boolean,jsonb) from public,anon,authenticated,service_role;
      grant execute on function public.project_org_authorize(uuid,uuid,text,numeric,numeric,boolean,jsonb) to service_role;
    `);
    // ---- people and conversations -----------------------------------------------------------------------------
    const person = async (ownerId, options = {}) => {
      const actor = id(), chat = id();
      await client.query('insert into actors values($1,$2)', [actor, options.kind ?? 'standard']);
      if (options.managed) await client.query('insert into managed_agents(actor_id) values($1)', [actor]);
      if (ownerId) await client.query('insert into standalone_owner_bindings(owner_id,actor_id,chat_id,revoked_at) values($1,$2,$3,$4)', [ownerId, actor, chat, options.revoked ? new Date() : null]);
      return {actor, chat};
    };
    const me = await person(owner), guest = await person(null), managed = await person(owner, {managed: true}), unbound = await person(owner, {revoked: true});
    const plain = await person(other), third = await person(outside);
    const fingerprint = () => rows(`select p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' f, md5(pg_get_functiondef(p.oid)) md5, coalesce(array_to_string(p.proacl,','),'') acl
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' order by 1`);
    const create = (who, options = {}) => {
      const p = options.id ?? id();
      return service('select public.create_work_project($1,$2,$3,$4,$5,$6) r', [p, options.request ?? 'request-' + p, who.actor, who.chat, options.objective ?? 'Build a saved checklist ' + p + '.', options.repository ?? null]);
    };
    // Timestamps are compared in microseconds, as the database keeps them; a Date keeps milliseconds.
    const micros = "(extract(epoch from created_at)*1000000)::bigint::text us";
    const project = p => one("select *,to_jsonb(deadline)#>>'{}' deadline_text from work_projects where id=$1", [p]);
    const events = (p, event) => rows('select data,created_at,' + micros + ' from project_events where project_id=$1 and event=$2 order by seq', [p, event]);
    const names = async p => (await rows('select event from project_events where project_id=$1 order by seq', [p])).map(row => row.event);
    const authority = p => one('select owner_id,objective_hash,ceiling_microusd::text ceiling,per_call_microusd::text per_call,autonomous_execution,created_at,' + micros + ' from project_organization_authority where project_id=$1', [p]);
    const schedule = p => value('select public.project_org_schedule_hierarchy($1,$2) r', [p, id()]);
    const terms = p => ({objective: p.objective, clarifications: p.clarifications, repositoryId: p.repository_id, repository: p.repository_full_name,
      deadline: p.deadline_text, limits: {codingJobs: p.max_cycles, missions: p.max_missions, modelTokens: p.token_allowance}});
    const grant = ownerId => value("insert into developer_standing_authorizations(owner_id,directive,source) values($1,'Approve Developer Orchestrator work on my behalf.','owner directive') returning id", [ownerId]);
    const revoke = row => client.query('update developer_standing_authorizations set revoked_at=clock_timestamp() where id=$1', [row]);

    // A guest project and a scheduler poll before the migration, to compare with the same after it.
    const before = await create(guest);
    assert.deepEqual(await schedule(before.id), {waiting: true, detail: WAIT_DETAIL});
    const ownerFirst = await create(plain);
    const original = await fingerprint();
    const definition = fn => value('select pg_get_functiondef($1::regprocedure)', ['public.' + fn]);
    const deployedControl = await definition(PATCHED[5]);

    await client.query(sql);
    const applied = await fingerprint();
    const changed = applied.filter(row => !original.some(prior => prior.f === row.f && prior.md5 === row.md5 && prior.acl === row.acl)).map(row => row.f).sort();
    assert.deepEqual(changed, [...PATCHED, ...CREATED_FUNCTIONS].map(f => f.replace(/\(.*/, '')).sort().map(name => applied.find(row => row.f.startsWith(name + '(')).f),
      'exactly the six patched functions and the four new ones differ');
    await client.query(sql);
    assert.deepEqual(await fingerprint(), applied, 'applying the migration again changes no definition or privilege');
    assert.ok((await definition(PATCHED[2])).includes(COMMENT + '\n') && (await definition(PATCHED[2])).includes(WAIT), 'the financial wait itself is unchanged');
    assert.equal((await definition(PATCHED[5])).replace(worded(COVERED_CONTEXT, CONTEXT), "detail='" + CONTEXT + "'").replace(worded(COVERED_AMEND, AMEND), "detail='" + AMEND + "'"),
      deployedControl, 'control_work_project changes only in the wording of the two progress texts');
    assert.ok((await definition(PATCHED[0])).includes(INSERT), 'an uncovered project is inserted by the same statement');
    assert.ok((await definition(PATCHED[1])).includes("or p_ceiling>coalesce((public.developer_delivery_platform()->>'organizationCeilingCapMicrousd')::numeric,0)"));
    for (const [role, fn, allowed] of [['service_role', CREATED_FUNCTIONS[0], true], ['service_role', CREATED_FUNCTIONS[1], true], ['service_role', CREATED_FUNCTIONS[2], false],
      ['service_role', CREATED_FUNCTIONS[3], false], ...['anon', 'authenticated'].flatMap(r => CREATED_FUNCTIONS.map(fn => [r, fn, false]))])
      assert.equal(await value('select has_function_privilege($1,$2,$3)', [role, 'public.' + fn, 'execute']), allowed, role + ' ' + fn);

    // ---- 1. the first terms ---------------------------------------------------------------------------------
    const early = await create(me);                                       // before the owner's standing authorization
    const row = await grant(owner);
    const covered = await create(me);
    assert.deepEqual([covered.token_allowance, covered.budget_authorization_source, covered.detail], [MAX_TOKENS, 'user_approved', DETAIL]);
    const coveredRow = await project(covered.id);
    assert.equal(coveredRow.deadline.getTime() - coveredRow.created_at.getTime(), YEAR * 1000, 'the platform maximum duration from creation');
    const [applied1] = await events(covered.id, 'project_standing_terms_applied');
    assert.deepEqual({...applied1.data, deadline: Date.parse(applied1.data.deadline)}, {standingAuthorizationId: row, ownerId: owner, decision: 'initial_project_terms',
      basis: 'developer_delivery_platform', tokenAllowance: MAX_TOKENS, budgetAuthorizationSource: 'user_approved', deadline: coveredRow.deadline.getTime(), maxMissions: 64, codingJobs: 8});
    assert.deepEqual(await names(covered.id), ['created', 'project_standing_terms_applied']);
    assert.equal(await value('select public.project_standing_authorization($1)', [covered.id]), row);
    const defaults = async (p, label) => {
      const saved = await project(p.id);
      assert.deepEqual([saved.token_allowance, saved.budget_authorization_source, saved.deadline.getTime() - saved.created_at.getTime(), saved.detail],
        [600000, 'legacy_default', 72 * 3600 * 1000, DETAIL], label + ' keeps the column defaults');
      assert.deepEqual(await names(p.id), ['created'], label + ' records no standing decision');
    };
    await defaults(early, 'a project created before the standing authorization');
    assert.equal(await value('select public.project_standing_authorization($1)', [early.id]), null);
    for (const [who, label] of [[guest, 'a guest'], [managed, 'a managed agent'], [unbound, 'a revoked binding'], [plain, 'an owner without one'], [third, 'another owner']])
      await defaults(await create(who), label);
    const guestAfter = await project((await create(guest)).id), guestBefore = await project(before.id);
    assert.deepEqual(['token_allowance', 'budget_authorization_source', 'max_missions', 'max_cycles', 'detail', 'status', 'phase'].map(k => guestAfter[k]),
      ['token_allowance', 'budget_authorization_source', 'max_missions', 'max_cycles', 'detail', 'status', 'phase'].map(k => guestBefore[k]), 'a guest project is created as before');
    const replay = await create(me, {id: covered.id, request: 'request-' + covered.id, objective: covered.objective});
    assert.equal(replay.id, covered.id); assert.equal((await events(covered.id, 'project_standing_terms_applied')).length, 1, 'a replay returns the saved project and records nothing');

    // ---- 2. the organization's financial authority ----------------------------------------------------------
    const firstPoll = await schedule(covered.id);
    assert.deepEqual(firstPoll, {scheduled: true}, 'a covered project does not wait');
    const given = await authority(covered.id);
    assert.deepEqual([given.owner_id, given.objective_hash, given.ceiling, given.per_call, given.autonomous_execution], [owner, digest(covered), String(CAP), String(CAP), true]);
    const [receipt] = await events(covered.id, 'organization_financial_authority');
    assert.equal(receipt.us, given.us, 'the receipt is the authority event its consumers match');
    assert.deepEqual(receipt.data, {owner, objectiveHash: digest(covered), ceilingMicrousd: CAP, perCallMicrousd: CAP, autonomousExecution: true,
      terms: {...terms(coveredRow), deadline: receipt.data.terms.deadline}});
    assert.equal(Date.parse(receipt.data.terms.deadline), coveredRow.deadline.getTime());
    const [standingGiven] = await events(covered.id, 'organization_standing_authorization_applied');
    assert.deepEqual({...standingGiven.data, deadline: Date.parse(standingGiven.data.deadline)}, {standingAuthorizationId: row, ownerId: owner, decision: 'organization_financial_authority',
      objectiveHash: digest(covered), ceilingMicrousd: CAP, perCallMicrousd: CAP, autonomousExecution: true, basis: 'developer_delivery_platform.organizationCeilingCapMicrousd',
      limits: {codingJobs: 8, missions: 64, modelTokens: MAX_TOKENS}, deadline: coveredRow.deadline.getTime()});
    assert.deepEqual(await schedule(covered.id), {scheduled: true});
    assert.deepEqual(await names(covered.id), ['created', 'project_standing_terms_applied', 'organization_financial_authority', 'organization_standing_authorization_applied'],
      'a later poll decides nothing again');
    for (const [p, label] of [[early, 'created before the authorization'], [await create(guest), 'a guest'], [await create(managed), 'a managed agent'], [await create(unbound), 'an unbound conversation']]) {
      assert.deepEqual(await schedule(p.id), {waiting: true, detail: WAIT_DETAIL}, label + ' waits for the owner as before');
      assert.equal(await authority(p.id), undefined, label);
      assert.equal((await events(p.id, 'organization_standing_authorization_applied')).length, 0, label);
    }
    // The owner's own decision stands: the standing authorization neither replaces nor repeats it.
    const decided = await create(me), decidedRow = await project(decided.id);
    assert.equal(await service('select public.project_org_authorize($1,$2,$3,$4,$5,true,$6)', [owner, decided.id, digest(decidedRow), 300000000, 50000000, terms(decidedRow)]), true);
    assert.deepEqual(await schedule(decided.id), {scheduled: true});
    assert.deepEqual([(await authority(decided.id)).ceiling, (await authority(decided.id)).per_call], ['300000000', '50000000']);
    assert.equal((await events(decided.id, 'organization_standing_authorization_applied')).length, 0);
    // A provider trial keeps its own controls.
    const trial = await create(me); await client.query('insert into project_provider_execution values($1)', [trial.id]);
    assert.deepEqual(await schedule(trial.id), {scheduled: true}); assert.equal(await authority(trial.id), undefined);
    assert.equal(await value('select public.developer_standing_authorize_project($1)', [trial.id]), null);
    // Another owner's authority is never replaced by the standing authorization.
    const foreign = await create(me), foreignRow = await project(foreign.id);
    await client.query("insert into project_organization_authority values($1,$2,'stale',1000,1000,true,now())", [foreign.id, other]);
    assert.equal(await value('select public.developer_standing_authorize_project($1)', [foreign.id]), null);
    assert.deepEqual(await schedule(foreign.id), {waiting: true, detail: WAIT_DETAIL});
    assert.equal((await authority(foreign.id)).objective_hash, 'stale'); assert.notEqual(digest(foreignRow), 'stale');

    // ---- 3. a changed objective ------------------------------------------------------------------------------
    await client.query("update work_projects set clarifications=clarifications||E'\\nUSER AMENDMENT: Keep the existing navigation.' where id=$1", [covered.id]);
    const amended = await project(covered.id);
    assert.deepEqual(await schedule(covered.id), {scheduled: true}, 'a clarification does not strand a covered project');
    const rebound = await authority(covered.id);
    assert.deepEqual([rebound.owner_id, rebound.objective_hash, rebound.ceiling, rebound.per_call, rebound.autonomous_execution], [owner, digest(amended), String(CAP), String(CAP), true]);
    assert.ok(BigInt(rebound.us) > BigInt(given.us), 'the authority is stamped again with its new binding');
    const [, second] = await events(covered.id, 'organization_financial_authority');
    assert.equal(second.us, rebound.us);
    assert.deepEqual(second.data, {owner, objectiveHash: digest(amended), ceilingMicrousd: CAP, perCallMicrousd: CAP, autonomousExecution: true,
      terms: {...terms(amended), deadline: second.data.terms.deadline}});
    assert.deepEqual((await events(covered.id, 'organization_objective_reauthorized')).map(e => e.data),
      [{ownerId: owner, priorObjectiveHash: digest(covered), objectiveHash: digest(amended), ceilingMicrousd: CAP, perCallMicrousd: CAP}]);
    const [, standingRebound] = await events(covered.id, 'organization_standing_authorization_applied');
    assert.deepEqual([standingRebound.data.decision, standingRebound.data.basis, standingRebound.data.ceilingMicrousd],
      ['organization_objective_reauthorization', 'existing ceilings unchanged', CAP]);
    assert.equal((await events(covered.id, 'organization_financial_authority')).length, 2, 'the earlier receipt stays in the history');

    // The owner's own project outside the standing authorization: the owner binds the same authority again.
    const own = await create(plain), ownRow = await project(own.id);
    assert.equal(await service('select public.project_org_authorize($1,$2,$3,$4,$5,true,$6)', [other, own.id, digest(ownRow), 300000000, 50000000, terms(ownRow)]), true);
    await client.query("update work_projects set clarifications=clarifications||E'\\nUSER CLARIFICATION: Two columns.' where id=$1", [own.id]);
    const ownAmended = await project(own.id);
    assert.deepEqual(await schedule(own.id), {waiting: true, detail: WAIT_DETAIL}, 'an uncovered changed objective waits for its owner');
    await assert.rejects(service('select public.project_org_authorize($1,$2,$3,$4,$5,true,$6)', [other, own.id, digest(ownAmended), 300000000, 50000000, terms(ownAmended)]),
      /Existing authority cannot be silently amended/, 'the first authorization still never amends an authority');
    const reauthorize = (p, ownerId, prior, hash, shown) => service('select public.project_org_reauthorize_objective($1,$2,$3,$4,$5)', [ownerId, p, prior, hash, shown]);
    for (const [args, message] of [
      [[own.id, outside, digest(ownRow), digest(ownAmended), terms(ownAmended)], /Exact owner-approved objective required/],
      [[own.id, other, digest(ownRow), digest(ownRow), terms(ownAmended)], /Exact owner-approved objective required/],
      [[own.id, other, digest(ownRow), digest(ownAmended), {...terms(ownAmended), limits: {...terms(ownAmended).limits, modelTokens: 600001}}], /Displayed project terms changed/],
      [[own.id, other, digest(ownRow), digest(ownAmended), {...terms(ownAmended), deadline: '2099-01-01T00:00:00Z'}], /Displayed project terms changed/],
      [[own.id, other, 'f'.repeat(64), digest(ownAmended), terms(ownAmended)], /Only a stale objective binding of the same owner/],
      [[own.id, other, null, digest(ownAmended), terms(ownAmended)], /Only a stale objective binding of the same owner/],
      [[ownerFirst.id, other, digest(await project(ownerFirst.id)), digest(await project(ownerFirst.id)), terms(await project(ownerFirst.id))], /Only a stale objective binding of the same owner/],
    ]) await assert.rejects(reauthorize(...args), message, JSON.stringify(args.slice(1, 4)));
    assert.equal((await authority(own.id)).objective_hash, digest(ownRow), 'a refusal changes nothing');
    assert.equal(await reauthorize(own.id, other, digest(ownRow), digest(ownAmended), terms(ownAmended)), true);
    const ownRebound = await authority(own.id);
    assert.deepEqual([ownRebound.owner_id, ownRebound.objective_hash, ownRebound.ceiling, ownRebound.per_call], [other, digest(ownAmended), '300000000', '50000000'], 'the owner’s ceilings are kept');
    const count = async p => value('select count(*)::int from project_events where project_id=$1', [p]);
    const settled = await count(own.id);
    assert.equal(await reauthorize(own.id, other, digest(ownRow), digest(ownAmended), terms(ownAmended)), true, 'a replay of the same confirmation succeeds');
    assert.equal(await count(own.id), settled, 'and records nothing');
    await assert.rejects(reauthorize(own.id, other, digest(ownAmended), digest(ownAmended), terms(ownAmended)), /Only a stale objective binding/, 'a current binding is not re-bound');
    assert.deepEqual(await schedule(own.id), {scheduled: true});
    assert.equal((await events(own.id, 'organization_standing_authorization_applied')).length, 0);
    await client.query("insert into project_provider_execution values($1)", [ownerFirst.id]);
    await assert.rejects(reauthorize(ownerFirst.id, other, 'f'.repeat(64), digest(await project(ownerFirst.id)), terms(await project(ownerFirst.id))), /Trial uses provider account controls/);
    await client.query("update work_projects set status='completed' where id=$1", [ownerFirst.id]);
    await assert.rejects(reauthorize(ownerFirst.id, other, 'f'.repeat(64), digest(await project(ownerFirst.id)), terms(await project(ownerFirst.id))), /Exact owner-approved objective required/);

    // ---- 4. the scope approval -------------------------------------------------------------------------------
    const repository = id(), baseline = 'b'.repeat(40);
    const scoped = async (who, options = {}) => {
      const p = await create(who, {repository: 'repository' in options ? options.repository : repository});
      await client.query('update work_projects set baseline_sha=$2,repository_full_name=$3,phase=$4 where id=$1', [p.id, 'baseline' in options ? options.baseline : baseline, 'owner/checklist', 'specification']);
      return p;
    };
    const specify = (p, hash) => value("select public.finish_work_project_lifecycle($1,$2,'spec',$3) r", [p.id, id(), {spec: {name: 'Checklist', requirements: ['Items persist.']}, approvalHash: hash}]);
    const proposals = async p => (await rows('select text from published where project_id=$1 order by seq', [p.id])).map(r => r.text);
    const approvedProject = await scoped(me), hash = 'c'.repeat(64);
    assert.equal(await specify(approvedProject, hash), true);
    const afterApproval = await project(approvedProject.id);
    assert.deepEqual([afterApproval.status, afterApproval.phase, afterApproval.approved_hash, afterApproval.detail], ['running', 'development', hash, APPROVED]);
    assert.deepEqual(await proposals(approvedProject), [APPROVED], 'no approval proposal is published; the approval is reported');
    assert.equal(await value('select count(*)::int from scope_grants where project_id=$1 and approved_hash=$2', [approvedProject.id, hash]), 1);
    assert.deepEqual(await names(approvedProject.id), ['created', 'project_standing_terms_applied', 'spec', 'organization_financial_authority',
      'organization_standing_authorization_applied', 'approve', 'scope_standing_authorization_applied'], 'the financial authority is current before the scope is approved');
    const [approval] = await events(approvedProject.id, 'approve'), scopeGiven = await authority(approvedProject.id);
    assert.ok(BigInt(approval.us) >= BigInt(scopeGiven.us), 'the approval follows the authority it is given under');
    assert.deepEqual(approval.data, {text: '', approval_hash: hash, previous_status: 'awaiting_approval'});
    const [scopeApplied] = await events(approvedProject.id, 'scope_standing_authorization_applied');
    assert.deepEqual({...scopeApplied.data, deadline: Date.parse(scopeApplied.data.deadline)}, {standingAuthorizationId: row, ownerId: owner, decision: 'scope_approval',
      approvalHash: hash, approvedHash: hash, repositoryId: repository, baselineSha: baseline, limits: {codingJobs: 8, missions: 64, modelTokens: MAX_TOKENS}, deadline: afterApproval.deadline.getTime()});
    // An answer that names the repository changes the objective and saves the scope in one step: the authority is bound again first.
    const answered = await scoped(me);
    assert.deepEqual(await schedule(answered.id), {scheduled: true});
    const answeredGiven = await authority(answered.id);
    await client.query("update work_projects set clarifications=clarifications||E'\\nUSER CLARIFICATION: owner/checklist' where id=$1", [answered.id]);
    assert.equal(await specify(answered, 'd'.repeat(64)), true);
    const answeredRow = await project(answered.id), answeredRebound = await authority(answered.id);
    assert.deepEqual([answeredRow.status, answeredRow.approved_hash, answeredRebound.objective_hash], ['running', 'd'.repeat(64), digest(answeredRow)]);
    assert.ok(BigInt(answeredRebound.us) > BigInt(answeredGiven.us));
    const [answerApproval] = await events(answered.id, 'approve');
    assert.ok(BigInt(answerApproval.us) >= BigInt(answeredRebound.us), 'the approval follows the re-bound authority');
    const [, answerReceipt] = await events(answered.id, 'organization_financial_authority');
    assert.equal(answerReceipt.us, answeredRebound.us);
    assert.equal(answerReceipt.data.terms.clarifications, answeredRow.clarifications);
    assert.deepEqual(await proposals(answered), [APPROVED]);
    // Every other scope waits for the owner's approval, as before.
    const waiting = async (p, label) => {
      const h = 'e'.repeat(63) + String(sequence % 10);
      assert.equal(await specify(p, h), true);
      const saved = await project(p.id);
      assert.deepEqual([saved.status, saved.approved_hash], ['awaiting_approval', null], label + ' awaits the owner');
      assert.deepEqual(await proposals(p), ['APPROVAL ' + h], label + ' publishes the proposal');
      assert.equal((await events(p.id, 'scope_standing_authorization_applied')).length, 0, label);
      return saved;
    };
    await waiting(await scoped(guest), 'a guest scope');
    await waiting(await scoped(managed), 'a managed agent scope');
    await waiting(await scoped(me, {repository: null}), 'a scope without a repository');
    await waiting(await scoped(me, {baseline: null}), 'a scope without an exact baseline');
    const trialScope = await scoped(me); await client.query('insert into project_provider_execution values($1)', [trialScope.id]);
    await waiting(trialScope, 'a provider trial scope');
    const legacy = await scoped(me); await client.query('update work_projects set organization_version=0 where id=$1', [legacy.id]);
    await waiting(legacy, 'a project outside the organization');
    assert.equal(await authority(trialScope.id), undefined); assert.equal(await authority(legacy.id), undefined);

    // ---- 5. the platform organization cap --------------------------------------------------------------------
    const capped = async ceiling => {
      const p = await create(plain), saved = await project(p.id);
      return service('select public.project_org_authorize($1,$2,$3,$4,$5,true,$6)', [other, p.id, digest(saved), ceiling, 1, terms(saved)]);
    };
    assert.equal(await capped(5000000000), true, 'an owner ceiling above the earlier literal bound is accepted');
    assert.equal(await capped(CAP), true, 'up to the platform cap');
    await assert.rejects(capped(CAP + 1), /Exact owner-approved objective and financial ceiling required/, 'and not above it');

    // ---- 6. a change proposal ----------------------------------------------------------------------------------
    const change = async (who, label, expected, standing) => {
      const source = await create(who); await client.query("update work_projects set status='completed' where id=$1", [source.id]);
      const next = await value('select public.create_project_followup($1,$2,$3,$4,$5,$6) r', [source.id, id(), 'change-' + source.id, who.actor, who.chat, 'Add a move timer.']);
      assert.equal(next.detail, expected, label);
      assert.equal(next.token_allowance, standing ? MAX_TOKENS : 600000, label);
      assert.equal(await authority(next.id), undefined, label + ': no authority is inherited');
    };
    await change(me, 'a covered change proposal', COVERED_CHANGE, true);
    await change(guest, 'a guest change proposal', CHANGE, false);

    // ---- 7. a clarification and a project context ------------------------------------------------------------
    // The progress text each stores is the one it publishes; a covered project's announces no scope approval.
    const control = (p, who, action, text) => service('select public.control_work_project($1,$2,$3,$4,$5) r', [p.id, who.actor, who.chat, action, text]);
    const lastPublished = async p => (await rows('select text from published where project_id=$1 order by seq desc limit 1', [p.id]))[0]?.text;
    const progress = async (p, who, action, expected, label) => {
      const saved = await control(p, who, action, action === 'context' ? 'The checklist keeps its existing navigation.' : 'Please add a due date to each item.');
      assert.equal(saved.detail, expected, label + ' stores its progress text');
      assert.equal((await project(p.id)).detail, expected, label);
      assert.equal(await lastPublished(p), expected, label + ' publishes the text it stores');
      return saved;
    };
    const prepared = async (who, options = {}) => {
      const p = await create(who);
      if (options.trial) await client.query('insert into project_provider_execution values($1)', [p.id]);
      if (options.legacy) await client.query('update work_projects set organization_version=0 where id=$1', [p.id]);
      if (options.paused) await client.query("update work_projects set status='paused' where id=$1", [p.id]);
      if (options.context) await client.query("update work_projects set phase='specification' where id=$1", [p.id]);
      return p;
    };
    assert.equal((await progress(await prepared(me), me, 'amend', COVERED_AMEND, 'a covered clarification')).phase, 'research');
    assert.equal((await progress(await prepared(me, {paused: true}), me, 'amend', COVERED_AMEND + PAUSED, 'a covered clarification while paused')).status, 'paused');
    assert.equal((await progress(await prepared(me, {context: true}), me, 'context', COVERED_CONTEXT, 'a covered project context')).phase, 'specification');
    for (const [who, options, label] of [[guest, {}, 'a guest'], [managed, {}, 'a managed agent'], [plain, {}, 'an owner without one'],
      [me, {trial: true}, 'a provider trial'], [me, {legacy: true}, 'a project outside the organization']]) {
      await progress(await prepared(who, options), who, 'amend', AMEND, label + ': a clarification');
      await progress(await prepared(who, {...options, paused: true}), who, 'amend', AMEND + PAUSED, label + ': a clarification while paused');
      await progress(await prepared(who, {...options, context: true}), who, 'context', CONTEXT, label + ': a project context');
    }

    // ---- 7b. a conversation bound to the owner only after its project was created --------------------------------
    const lateSql = read(files.filter(file => read(file).includes('function public.developer_standing_apply_project_terms(')).at(-1));
    const newcomer = async () => { const who = await person(null); return {who, p: await create(who), bind: () => client.query('insert into standalone_owner_bindings(owner_id,actor_id,chat_id) values($1,$2,$3)', [owner, who.actor, who.chat])}; };
    const [stuck, unboundLate, future] = [await newcomer(), await newcomer(), await newcomer()];
    await stuck.bind();
    await schedule(stuck.p.id);
    assert.equal((await project(stuck.p.id)).token_allowance, 600000, 'the defect: authorized and covered, but at the column defaults');
    const settledTerms = await newcomer();
    await client.query("update work_projects set token_allowance=500000,budget_authorization_source='user_approved' where id=$1", [settledTerms.p.id]);
    await settledTerms.bind();
    await client.query(lateSql);
    await client.query(lateSql);
    const receives = async (p, label) => {
      const now = await project(p.id), [applied, ...more] = await events(p.id, 'project_standing_terms_applied');
      assert.equal(more.length, 0, label + ': once');
      assert.equal(now.token_allowance, MAX_TOKENS, label); assert.equal(now.budget_authorization_source, 'user_approved', label);
      assert.equal(now.deadline - now.created_at, YEAR * 1000, label);
      assert.deepEqual([applied.data.decision, applied.data.prior.tokenAllowance], ['initial_project_terms', 600000], label);
      const held = await authority(p.id), financial = (await events(p.id, 'organization_financial_authority')).at(-1);
      assert.equal(financial.us, held.us, label + ': the record is the one of the current authority');
      assert.deepEqual([held.owner_id, held.ceiling, held.objective_hash], [owner, String(CAP), digest(now)], label);
      assert.deepEqual(financial.data.terms.limits, terms(now).limits, label);
      assert.equal(Date.parse(financial.data.terms.deadline), now.deadline.getTime(), label);
    };
    await receives(stuck.p, 'a covered project under way');
    await defaults(unboundLate.p, 'an uncovered project');
    assert.equal((await project(settledTerms.p.id)).token_allowance, 500000, 'terms that were decided stay');
    await future.bind();
    assert.deepEqual(await schedule(future.p.id), {scheduled: true});
    await receives(future.p, 'a project bound before its financial authority');
    assert.equal((await events(future.p.id, 'organization_financial_authority')).length, 1);
    await assert.rejects(service('select public.developer_standing_apply_project_terms($1)', [future.p.id]), /permission denied/);

    // ---- 8. a revoked standing authorization -----------------------------------------------------------------
    const later = await scoped(me), laterAmend = await prepared(me), laterContext = await prepared(me, {context: true});
    await revoke(row);
    await progress(laterAmend, me, 'amend', AMEND, 'a clarification after the revocation');
    await progress(laterContext, me, 'context', CONTEXT, 'a project context after the revocation');
    assert.equal(await value('select public.project_standing_authorization($1)', [later.id]), null);
    assert.equal((await project(later.id)).token_allowance, MAX_TOKENS, 'a decision once made is kept');
    assert.deepEqual(await schedule(later.id), {waiting: true, detail: WAIT_DETAIL}, 'a revocation stops the decisions still to come');
    await waiting(later, 'a scope after the revocation');
    await defaults(await create(me), 'a project after the revocation');
    const renewed = await grant(owner);
    assert.equal(await value('select public.project_standing_authorization($1)', [later.id]), null, 'a new authorization covers only the projects created after it');
    const fresh = await create(me);
    assert.equal(fresh.token_allowance, MAX_TOKENS);
    assert.equal((await events(fresh.id, 'project_standing_terms_applied'))[0].data.standingAuthorizationId, renewed);
  } finally {
    if (client) await client.end().catch(() => {});
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
    rmSync(dir, {recursive: true, force: true});
  }
});
