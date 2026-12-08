import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import pg from 'pg';

const bin=process.env.KATIE_TEST_PG_BIN||['/usr/lib/postgresql/16/bin','/usr/lib/postgresql/17/bin','/tmp/katie-pg-bin'].find(path=>existsSync(join(path,'initdb')));
test('controlled evaluation reader is bounded, scoped, source-filtered and service-role-only',
  {skip:bin?false:'Native PostgreSQL unavailable locally; hosted CI installs it',timeout:90000},async()=>{
  const root=mkdtempSync(join(tmpdir(),'katie-model-evaluation-pg-')),data=join(root,'data'),port=55733,connections=[];let started=false;
  const command=(name,args)=>{const result=spawnSync(join(bin,name),args,{encoding:'utf8',timeout:30000});assert.equal(result.status,0,result.stderr||result.error?.message);};
  const connect=async role=>{const client=new pg.Client({host:root,port,user:'postgres',database:'postgres'});await client.connect();connections.push(client);if(role)await client.query(`set role ${role}`);return client;};
  try{
    command('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','-E','UTF8']);
    command('pg_ctl',['-D',data,'-l',join(root,'log'),'-o',`-h '' -k ${root} -p ${port}`,'-w','start']);started=true;
    const admin=await connect();
    await admin.query(readFileSync(new URL('./sql/standalone-accounting-schema.sql',import.meta.url),'utf8'));
    for(const migration of ['20261028193000_standalone_provider_attempt_ledger.sql','20261029153000_standalone_deleted_scope_history.sql',
      '20261029170000_standalone_pricing_and_enrollment.sql','20261029190000_standalone_actor_authority.sql',
      '20261204163000_capability_evaluation_evidence.sql'])await admin.query(readFileSync(new URL('../supabase/migrations/'+migration,import.meta.url),'utf8'));
    const service=await connect('service_role'),anon=await connect('anon'),authenticated=await connect('authenticated');
    const owner=randomUUID(),actor=randomUUID(),chat=randomUUID(),foreignOwner=randomUUID(),foreignActor=randomUUID(),foreignChat=randomUUID(),source=randomUUID();
    for(const [o,a,c] of [[owner,actor,chat],[foreignOwner,foreignActor,foreignChat]]){
      await admin.query("insert into actors values($1,'synthetic evaluation actor','standard')",[a]);
      await admin.query("insert into chats(id,actor_id,title) values($1,$2,'evaluation fixture')",[c,a]);
      await service.query('select standalone_bind_scope($1,$2,$3)',[o,a,c]);
    }
    const seed=async(o,a,c,request,sourceId,age,status='completed')=>admin.query(
      "insert into standalone_workflows(owner_id,actor_id,chat_id,request_id,request_hash,request_body,status,checkpoints,updated_at) values($1,$2,$3,$4,repeat('a',64),'{}',$5,jsonb_build_object('capability-evaluation-assessment:v1',jsonb_build_object('sourceRequestId',$6::text,'assessmentSha256',repeat('b',64))),now()-$7*interval '1 day')",
      [o,a,c,request,status,sourceId,age]);
    const historical=randomUUID();await seed(owner,actor,chat,historical,source,29);
    for(let n=0;n<20;n++)await seed(owner,actor,chat,randomUUID(),randomUUID(),n/100);
    await seed(owner,actor,chat,randomUUID(),source,31);await seed(owner,actor,chat,randomUUID(),source,0,'failed');
    await seed(foreignOwner,foreignActor,foreignChat,randomUUID(),source,0);
    const read=async(client,o=owner,a=actor,s=null)=>(await client.query('select standalone_capability_evaluation_records($1,$2,$3) value',[o,a,s])).rows[0].value;
    const latest=await read(service);assert.equal(latest.length,16);assert.ok(latest.every(row=>row.owner_id===owner&&row.actor_id===actor&&row.chat_id===chat));
    const filtered=await read(service,owner,actor,source);assert.equal(filtered.length,1);assert.equal(filtered[0].request_id,historical,'source filter finds a valid assessment outside the newest general page');
    assert.deepEqual(await read(service,owner,foreignActor),[]);assert.deepEqual(await read(service,foreignOwner,actor),[]);assert.deepEqual(await read(service,owner,actor,randomUUID()),[]);
    for(const caller of [anon,authenticated])await assert.rejects(read(caller),/permission denied/);
    await assert.rejects(service.query('select * from standalone_workflows'),/permission denied/);
    const privileges=(await admin.query("select has_function_privilege('anon','public.standalone_capability_evaluation_records(uuid,uuid,uuid)','execute') anon,has_function_privilege('authenticated','public.standalone_capability_evaluation_records(uuid,uuid,uuid)','execute') authenticated,has_function_privilege('service_role','public.standalone_capability_evaluation_records(uuid,uuid,uuid)','execute') service")).rows[0];
    assert.deepEqual(privileges,{anon:false,authenticated:false,service:true});
    await admin.query("update actors set actor_kind='managed' where id=$1",[actor]);assert.deepEqual(await read(service),[],'revoked standalone actor scope yields no assessment');
  }finally{
    await Promise.all(connections.map(client=>client.end().catch(()=>{})));
    if(started)command('pg_ctl',['-D',data,'-m','immediate','-w','stop']);rmSync(root,{recursive:true,force:true});
  }
});
