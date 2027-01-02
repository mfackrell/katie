// A private PostgreSQL with nothing but Intelligent Developer's own migration, called exactly
// as its runtime calls it: one function at a time, as the server role.
import {readFileSync,readdirSync} from 'node:fs';
import {startCluster} from './controller-hygiene-postgres.mjs';

export const migrationFile=readdirSync('supabase/migrations').find(name=>name.endsWith('_intelligent_developer.sql'));

// What the hosted database already has: the API roles and the encrypted vault.
const host=`
 create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;
 alter default privileges in schema public grant all on tables to anon,authenticated,service_role;
 alter default privileges in schema public grant all on functions to anon,authenticated,service_role;
 create schema vault;
 create table vault.secrets(id uuid primary key default gen_random_uuid(),name text unique,description text not null default '',secret text not null);
 create view vault.decrypted_secrets as select id,name,description,secret as decrypted_secret from vault.secrets;
 create function vault.create_secret(new_secret text,new_name text default null,new_description text default '',new_key_id uuid default null) returns uuid
 language sql security definer as 'insert into vault.secrets(name,description,secret) values(new_name,new_description,new_secret) returning id';
 create function vault.update_secret(secret_id uuid,new_secret text default null,new_name text default null,new_description text default null,new_key_id uuid default null) returns void
 language sql security definer as 'update vault.secrets s set secret=coalesce(new_secret,s.secret) where s.id=secret_id';
`;

export async function startRecords(prefix='intelligent-developer-'){
 const cluster=await startCluster(prefix),db=await cluster.connect(),api=await cluster.connect();
 await db.query(host);
 await db.query(readFileSync('supabase/migrations/'+migrationFile,'utf8'));
 await api.query('set role service_role');
 const call=(connection,name,args)=>{
  const keys=Object.keys(args).filter(key=>args[key]!==undefined);
  const values=keys.map(key=>args[key]!==null&&typeof args[key]==='object'?JSON.stringify(args[key]):args[key]);
  return connection.query(`select public.intelligent_developer_${name}(${keys.map((key,i)=>`p_${key} => $${i+1}`).join(',')}) as result`,values).then(r=>r.rows[0].result);
 };
 // One connection is one queue, as one request is: concurrency is tested with connections of its own.
 const rpc=(name,args={})=>call(api,name,args);
 return {db,rpc,call,connect:async()=>{const c=await cluster.connect();await c.query('set role service_role');return c;},
  one:async(sql,args=[])=>(await db.query(sql,args)).rows[0],
  // Time passes: everything this project did moves into the past.
  age:async(project,interval)=>{
   await db.query(`update public.intelligent_developer_machines set started_at=started_at-$2::interval,heartbeat_at=heartbeat_at-$2::interval,
     expires_at=expires_at-$2::interval,start_after=start_after-$2::interval,lease_until=lease_until-$2::interval where project_id=$1`,[project,interval]);
   await db.query('alter table public.intelligent_developer_projects disable trigger user');
   await db.query('update public.intelligent_developer_projects set status_at=status_at-$2::interval where id=$1',[project,interval]);
   await db.query('alter table public.intelligent_developer_projects enable trigger user');
   await db.query(`update public.intelligent_developer_settings set ticked_at=ticked_at-$1::interval,updated_at=updated_at-$1::interval,connections_at=connections_at-$1::interval`,[interval]);
  },
  stop:cluster.stop};
}
