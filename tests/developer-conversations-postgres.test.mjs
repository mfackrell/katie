import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, readdirSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import pg from 'pg';

// The purpose of a conversation decides whether software projects may start in it. This suite runs the migration as
// written, against the deployed definition of the ordinary creation. Synthetic identifiers and texts only.
const dirUrl = new URL('../supabase/migrations/', import.meta.url);
const files = readdirSync(dirUrl).filter(file => file.endsWith('.sql')).sort();
const read = file => readFileSync(new URL(file, dirUrl), 'utf8');
const sql = read(files.find(file => file.endsWith('_developer_conversations.sql')));
const creationFile = files.filter(file => /create or replace function public\.standalone_create_conversation\(/i.test(read(file))).at(-1);
const text = read(creationFile), from = text.search(/create or replace function public\.standalone_create_conversation\(/i);
const creation = text.slice(from, text.indexOf('$function$;', from) + '$function$;'.length);
const uuid = n => '60000000-0000-4000-8000-' + String(n).padStart(12, '0');
const owner = uuid(1), stranger = uuid(2), actor = uuid(3);

test('only a conversation opened for it is one of the Developer Orchestrator, and it can never be turned into one', {timeout: 120000}, async () => {
  const bin = process.env.KATIE_TEST_PG_BIN || ['/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/17/bin', '/tmp/katie-pg-bin'].find(p => existsSync(join(p, 'initdb')));
  assert.ok(bin, 'isolated native PostgreSQL is required (KATIE_TEST_PG_BIN)');
  const dir = mkdtempSync(join(tmpdir(), 'developer-conversations-pg-')), data = join(dir, 'data'), port = 55643;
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
    const value = async (statement, values = []) => Object.values((await client.query(statement, values)).rows[0] ?? {})[0];
    const purpose = chat => value('select purpose from chats where id=$1', [chat]);
    await client.query(`
      create role anon; create role authenticated; create role service_role;
      create schema auth; create table auth.users(id uuid primary key, is_anonymous boolean not null default false);
      create table actors(id uuid primary key, actor_kind text);
      create table managed_agents(actor_id uuid);
      create table chats(id uuid primary key, actor_id uuid not null, title text, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
      create table messages(id uuid primary key default gen_random_uuid(), chat_id uuid not null, created_at timestamptz not null);
      create table work_projects(id uuid primary key default gen_random_uuid(), chat_id uuid not null, created_at timestamptz not null);
      create table self_tool_owner_grants(owner_id uuid, actor_id uuid, chat_id uuid);
      create table standalone_owner_conversation_authority(owner_id uuid, revoked_at timestamptz);
      create table standalone_guest_workspaces(actor_id uuid);
      create table standalone_owner_bindings(owner_id uuid, actor_id uuid, chat_id uuid);
      create table short_term_memory(actor_id uuid, chat_id uuid, content jsonb, unique(actor_id, chat_id));
      create table intermediate_memory(actor_id uuid, chat_id uuid, content jsonb, unique(actor_id, chat_id));
      create function standalone_verify_scope(o uuid, a uuid, c uuid) returns boolean language sql as 'select exists(select 1 from standalone_owner_bindings where owner_id=o and actor_id=a and chat_id=c)';
      create function standalone_bind_scope(o uuid, a uuid, c uuid) returns boolean language sql as 'insert into standalone_owner_bindings values(o,a,c) returning true';
      insert into auth.users(id) values('${owner}'); insert into standalone_owner_conversation_authority(owner_id) values('${owner}');
      insert into actors values('${actor}','standard');`);
    await client.query(creation);
    // A conversation opened for a project, an ordinary one that got a project late, and one without a project.
    const [opened, late, plain] = [uuid(11), uuid(12), uuid(13)];
    for (const [chat, before] of [[opened, 4], [late, 5], [plain, 9]]) {
      await client.query('insert into chats(id,actor_id,title,updated_at) values($1,$2,$3,$4)', [chat, actor, 'Existing', '2026-12-01T00:00:00Z']);
      for (let i = 0; i < before; i++) await client.query('insert into messages(chat_id,created_at) values($1,$2)', [chat, '2026-12-01T00:00:0' + i + 'Z']);
      if (chat !== plain) for (const day of ['02', '05']) await client.query('insert into work_projects(chat_id,created_at) values($1,$2)', [chat, `2026-12-${day}T00:00:00Z`]);
      // Later messages say nothing about what the conversation was opened for.
      await client.query("insert into messages(chat_id,created_at) select $1, timestamptz '2026-12-03' + n * interval '1 minute' from generate_series(1,30) n", [chat]);
    }
    await client.query(sql); await client.query(sql);
    assert.deepEqual([await purpose(opened), await purpose(late), await purpose(plain)], ['developer', 'conversation', 'conversation']);
    assert.equal(await value("select count(*)::int from chats where updated_at<>'2026-12-01T00:00:00Z'"), 0, 'no conversation moves in the list');

    const developer = 'select standalone_create_developer_conversation($1,$2,$3,$4)', ordinary = 'select standalone_create_conversation($1,$2,$3,$4)';
    const created = await value(developer, [owner, actor, uuid(21), ' Stock page ']);
    assert.deepEqual([created.purpose, created.title, created.actor_id], ['developer', 'Stock page', actor]);
    assert.equal((await value(developer, [owner, actor, uuid(21), 'Stock page'])).purpose, 'developer', 'a repeated request returns the same conversation');
    assert.equal(await value('select count(*)::int from standalone_owner_bindings where chat_id=$1', [uuid(21)]), 1);
    await value(ordinary, [owner, actor, uuid(22), 'Chat']);
    assert.equal(await purpose(uuid(22)), 'conversation');
    await client.query('insert into messages(chat_id,created_at) values($1,now())', [uuid(22)]);
    await assert.rejects(value(developer, [owner, actor, uuid(22), 'Chat']), /STANDALONE_CONVERSATION_IN_USE/);
    assert.equal(await purpose(uuid(22)), 'conversation', 'a conversation with messages keeps its purpose');
    await assert.rejects(value(developer, [stranger, actor, uuid(23), 'Not mine']), /STANDALONE_ACTOR_ACCESS_DENIED/);
    assert.equal(await value('select count(*)::int from chats where id=$1', [uuid(23)]), 0);
    await assert.rejects(client.query("update chats set purpose='other' where id=$1", [uuid(22)]), /chats_purpose_check/);
    for (const role of ['anon', 'authenticated']) assert.equal(await value("select has_function_privilege($1,'standalone_create_developer_conversation(uuid,uuid,uuid,text)','execute')", [role]), false);
    assert.equal(await value("select has_function_privilege('service_role','standalone_create_developer_conversation(uuid,uuid,uuid,text)','execute')"), true);
  } finally {
    await client?.end().catch(() => {});
    if (started) spawnSync(join(bin, 'pg_ctl'), ['-D', data, '-m', 'immediate', '-w', 'stop'], {timeout: 30000});
    rmSync(dir, {recursive: true, force: true});
  }
});
