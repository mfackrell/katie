// The database as production has it: every migration of the repository, in order and exactly as written, on what the
// platform brings. Tests that use it see the functions that really run, not a captured earlier release.
import {readFileSync, readdirSync} from 'node:fs';
import {startCluster} from './controller-hygiene-postgres.mjs';

export async function startWholeSchema() {
  const cluster = await startCluster('whole-schema-');
  try {
    const admin = await cluster.connect();
    for (const statement of ['create role anon nologin', 'create role authenticated nologin', 'create role service_role nologin bypassrls', 'create role supabase_admin',
      'create role authenticator', 'create database whole template template0', 'alter database whole set search_path=public,extensions']) await admin.query(statement);
    const db = await cluster.connect('whole');
    await db.query(readFileSync('tests/fixtures/whole-schema-base.sql', 'utf8'));
    for (const name of readdirSync('supabase/migrations').filter(n => n.endsWith('.sql')).sort()) {
      try { await db.query(readFileSync('supabase/migrations/' + name, 'utf8')); } catch (error) { throw Error(name + ': ' + error.message); }
    }
    await db.query(readFileSync('tests/fixtures/negative-outcomes-scenarios.sql', 'utf8'));
    await db.end();
    let copies = 0;
    const fresh = async () => { const name = 'whole_' + (++copies); await admin.query(`create database ${name} template whole`);
      await admin.query(`alter database ${name} set search_path=public,extensions`); return cluster.connect(name); };
    return {fresh, connect: cluster.connect, stop: cluster.stop};
  } catch (error) { await cluster.stop(); throw error; }
}
