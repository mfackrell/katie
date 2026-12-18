import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,existsSync,appendFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import pg from 'pg';
import {checkpointEvidenceStore,checkpointEvidenceDigest} from '../scripts/benchmark/native-checkpoint-evidence.mjs';

// Runs the real migration in an isolated local PostgreSQL cluster (private Unix
// socket, no TCP listener). No provider, GitHub or production access.
const migration=readFileSync(new URL('../supabase/migrations/20261218120000_developer_checkpoint_evidence.sql',import.meta.url),'utf8');
const sha=character=>character.repeat(40);

test('checkpoint evidence is stored once, digest-bound, readable by the service only and append-only',{timeout:150000},async()=>{
 const bin=process.env.KATIE_TEST_PG_BIN||['/usr/lib/postgresql/16/bin','/usr/lib/postgresql/17/bin','/tmp/katie-pg-bin'].find(path=>existsSync(join(path,'initdb')));
 assert.ok(bin,'isolated native PostgreSQL is required (KATIE_TEST_PG_BIN)');
 const dir=mkdtempSync(join(tmpdir(),'checkpoint-evidence-pg-')),data=join(dir,'data'),port=54000+Math.floor(Math.random()*900);
 const run=(name,args)=>{
  const result=spawnSync(join(bin,name),args,{encoding:'utf8',timeout:60000});
  assert.equal(result.status,0,(result.stderr||result.error?.message||'')+(existsSync(join(dir,'log'))?readFileSync(join(dir,'log'),'utf8'):''));
 };
 const clients=[];let started=false;
 const connect=async role=>{
  const client=new pg.Client({host:dir,port,user:'postgres',database:'postgres',connectionTimeoutMillis:10000});
  await client.connect();clients.push(client);
  if(role)await client.query('set role '+role);
  return client;
 };
 // The same call shape the server and host use: rpc(name,args) -> {data,error}.
 const rpcClient=client=>({rpc:async(name,args)=>{
  const keys=Object.keys(args);
  const values=Object.values(args).map(value=>value&&typeof value==='object'?JSON.stringify(value):value);
  try{return {data:(await client.query('select public.'+name+'('+keys.map((key,index)=>key+' => $'+(index+1)).join(',')+') as value',values)).rows[0].value,error:null};}
  catch(error){return {data:null,error:{message:error.message}};}
 }});
 try{
  run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','-E','UTF8']);
  appendFileSync(join(data,'postgresql.conf'),"\nlisten_addresses = ''\nport = "+port+"\nunix_socket_directories = '"+dir.replaceAll("'","''")+"'\n");
  run('pg_ctl',['-D',data,'-l',join(dir,'log'),'-w','start']);started=true;
  const admin=await connect();
  await admin.query(`create role anon nologin;create role authenticated nologin;create role service_role nologin;
   create table public.agent_tasks(id uuid primary key,kind text not null,status text not null,external jsonb not null default '{}'::jsonb,updated_at timestamptz not null default now());
   create table public.benchmark_native_spending_approvals(id uuid primary key default gen_random_uuid(),task_id uuid);`);
  await admin.query(migration);
  // Applying it again changes nothing and fails nothing.
  await admin.query(migration);
  const service=await connect('service_role'),anonymous=await connect('anon'),user=await connect('authenticated');
  const store=checkpointEvidenceStore(rpcClient(service),{write:true}),readOnly=checkpointEvidenceStore(rpcClient(service));
  assert.equal(readOnly.store,undefined);assert.equal(readOnly.pending,undefined);

  const task=randomUUID(),other=randomUUID(),general=randomUUID(),unapproved=randomUUID();
  const receipt=runId=>JSON.stringify({receipt:{outcome:'BLOCKED',run_id:runId,repository:'example/repository',issue_number:7}});
  await admin.query("insert into agent_tasks(id,kind,status,external,updated_at) values($1,'development','blocked',$2,now()-interval '2 minutes')",[task,receipt(9001)]);
  await admin.query("insert into agent_tasks(id,kind,status,external,updated_at) values($1,'development','dispatching',$2,now()-interval '1 minute')",[other,receipt(9002)]);
  await admin.query("insert into agent_tasks(id,kind,status,external) values($1,'general','blocked',$2)",[general,receipt(9003)]);
  await admin.query("insert into agent_tasks(id,kind,status,external) values($1,'development','blocked',$2)",[unapproved,receipt(9004)]);
  for(const id of [task,other,general])await admin.query('insert into benchmark_native_spending_approvals(task_id) values($1)',[id]);

  // Pending: native development tasks with a blocked receipt and no evidence row, newest first.
  assert.deepEqual(await store.pending(10),[{taskId:other,runId:'9002'},{taskId:task,runId:'9001'}]);
  assert.deepEqual(await store.pending(1),[{taskId:other,runId:'9002'}]);

  const checkpoint=sha('c'),release=sha('a');
  // Escaped control characters and non-ASCII text must survive byte for byte.
  const content=JSON.stringify({taskId:task,runId:'9001',completed:false,wipCheckpoint:{checkpointSha:checkpoint,runId:'9001'},note:'caf\u00e9 \u0000 \u2713'});
  const digest=checkpointEvidenceDigest(content);
  assert.equal(digest,createHash('sha256').update(content,'utf8').digest('hex'));
  const evidence={taskId:task,runId:'9001',runAttempt:1,status:'stored',releaseSha:release,checkpointSha:checkpoint,digest,content,source:'workflow-artifact',artifact:{id:77,sha256:'b'.repeat(64),bytes:1234}};

  // The digest must be the SHA-256 of the content; the content must identify this unfinished run.
  await assert.rejects(store.store({...evidence,digest:'0'.repeat(64)}),/CHECKPOINT_EVIDENCE_DIGEST_MISMATCH/);
  const altered=content.replace('caf','CAF');
  await assert.rejects(store.store({...evidence,content:altered}),/CHECKPOINT_EVIDENCE_DIGEST_MISMATCH/);
  const reject=async(change,pattern)=>{
   const changed=typeof change==='function'?change():{...evidence,...change};
   await assert.rejects(store.store(changed),pattern);
  };
  const rebuilt=value=>{const text=JSON.stringify(value);return {...evidence,content:text,digest:checkpointEvidenceDigest(text)};};
  await reject(()=>rebuilt({taskId:other,runId:'9001',completed:false,wipCheckpoint:{checkpointSha:checkpoint}}),/CHECKPOINT_EVIDENCE_INVALID: diagnostics identity/);
  await reject(()=>rebuilt({taskId:task,runId:'9009',completed:false,wipCheckpoint:{checkpointSha:checkpoint}}),/CHECKPOINT_EVIDENCE_INVALID: diagnostics identity/);
  await reject(()=>rebuilt({taskId:task,runId:'9001',completed:true,wipCheckpoint:{checkpointSha:checkpoint}}),/CHECKPOINT_EVIDENCE_INVALID: diagnostics identity/);
  await reject(()=>rebuilt({taskId:task,runId:'9001',wipCheckpoint:{checkpointSha:checkpoint}}),/CHECKPOINT_EVIDENCE_INVALID: diagnostics identity/);
  await reject(()=>rebuilt({taskId:task,runId:'9001',completed:false,wipCheckpoint:{checkpointSha:sha('d')}}),/CHECKPOINT_EVIDENCE_INVALID: diagnostics identity/);
  await reject(()=>({...evidence,content:'not json',digest:checkpointEvidenceDigest('not json')}),/CHECKPOINT_EVIDENCE_INVALID: json/);
  await reject({runId:'9002'},/CHECKPOINT_EVIDENCE_INVALID: receipt/);
  await reject({taskId:randomUUID()},/CHECKPOINT_EVIDENCE_INVALID: receipt/);
  await reject({taskId:general,runId:'9003'},/CHECKPOINT_EVIDENCE_INVALID: receipt/);
  await reject({releaseSha:'main'},/CHECKPOINT_EVIDENCE_INVALID: identity/);
  await reject({runAttempt:0},/CHECKPOINT_EVIDENCE_INVALID: identity/);
  await reject({source:'Bad Source'},/CHECKPOINT_EVIDENCE_INVALID: identity/);
  await reject({reason:'artifact_expired'},/CHECKPOINT_EVIDENCE_INVALID: content/);
  assert.equal((await admin.query('select count(*)::int as rows from developer_checkpoint_evidence')).rows[0].rows,0,'a refused store writes nothing');
  assert.equal(await store.read({taskId:task,runId:'9001'}),null);

  // A run that cannot provide diagnostics is noted once; the note never blocks the real evidence.
  const note={taskId:task,runId:'9001',runAttempt:1,status:'unavailable',releaseSha:release,source:'workflow-artifact',reason:'artifact_expired'};
  await assert.rejects(store.store({...note,reason:null}),/CHECKPOINT_EVIDENCE_INVALID: unavailable/);
  await assert.rejects(store.store({...note,content,digest}),/CHECKPOINT_EVIDENCE_INVALID: unavailable/);
  const noted=await store.store(note);
  assert.deepEqual({stored:noted.stored,existing:noted.existing,status:noted.status},{stored:true,existing:false,status:'unavailable'});
  assert.deepEqual((({stored,existing,status})=>({stored,existing,status}))(await store.store(note)),{stored:false,existing:true,status:'unavailable'});
  const unavailable=await store.read({taskId:task,runId:'9001'});
  assert.deepEqual({status:unavailable.status,reason:unavailable.reason,content:unavailable.content,digest:unavailable.digest},{status:'unavailable',reason:'artifact_expired',content:null,digest:null});
  assert.deepEqual(await store.pending(10),[{taskId:other,runId:'9002'}],'a noted run is no longer pending');

  const first=await store.store(evidence);
  assert.deepEqual({stored:first.stored,existing:first.existing,status:first.status,digest:first.digest},{stored:true,existing:false,status:'stored',digest});
  // Idempotent for the same bytes; different bytes for the same attempt are refused.
  const again=await store.store(evidence);
  assert.deepEqual({stored:again.stored,existing:again.existing,id:again.id},{stored:false,existing:true,id:first.id});
  const different=rebuilt({taskId:task,runId:'9001',completed:false,wipCheckpoint:{checkpointSha:checkpoint},changed:true});
  await assert.rejects(store.store(different),/CHECKPOINT_EVIDENCE_CONFLICT/);
  await assert.rejects(store.store({...evidence,releaseSha:sha('e')}),/CHECKPOINT_EVIDENCE_CONFLICT/);
  // A later note never replaces stored evidence.
  assert.deepEqual((({stored,existing,status})=>({stored,existing,status}))(await store.store({...note,runAttempt:1})),{stored:false,existing:true,status:'stored'});

  // Stored evidence is preferred over the note and returned byte for byte.
  const row=await store.read({taskId:task,runId:'9001'});
  assert.equal(row.status,'stored');assert.equal(row.content,content);assert.equal(row.digest,digest);
  assert.deepEqual({taskId:row.taskId,runId:row.runId,runAttempt:row.runAttempt,releaseSha:row.releaseSha,checkpointSha:row.checkpointSha,source:row.source,artifact:row.artifact,reason:row.reason},
   {taskId:task,runId:'9001',runAttempt:1,releaseSha:release,checkpointSha:checkpoint,source:'workflow-artifact',artifact:{id:77,sha256:'b'.repeat(64),bytes:1234},reason:null});
  assert.equal(checkpointEvidenceDigest(row.content),row.digest);
  assert.equal((await readOnly.read({taskId:task,runId:'9001',runAttempt:1})).digest,digest);
  assert.equal(await readOnly.read({taskId:task,runId:'9001',runAttempt:2}),null);
  assert.equal(await readOnly.read({taskId:other,runId:'9001'}),null);

  // A clean first-run stop has no checkpoint; its diagnostics are evidence too.
  const clean=JSON.stringify({taskId:other,runId:'9002',completed:false,phases:[],snapshots:[{label:'final',head:sha('f'),status:[]}]});
  const cleanStored=await store.store({taskId:other,runId:'9002',runAttempt:2,status:'stored',releaseSha:release,checkpointSha:null,digest:checkpointEvidenceDigest(clean),content:clean,source:'workflow-artifact',artifact:null});
  assert.equal(cleanStored.stored,true);
  assert.equal((await store.read({taskId:other,runId:'9002'})).checkpointSha,null);
  assert.deepEqual(await store.pending(10),[]);

  // Append-only, even for the database owner.
  await assert.rejects(admin.query("update developer_checkpoint_evidence set source='changed'"),/append-only/);
  await assert.rejects(admin.query('delete from developer_checkpoint_evidence'),/append-only/);
  await assert.rejects(admin.query('truncate developer_checkpoint_evidence'),/append-only/);
  assert.equal((await admin.query('select count(*)::int as rows from developer_checkpoint_evidence')).rows[0].rows,3);

  // Only the service role may call the functions; no role reads the table directly.
  for(const client of [anonymous,user]){
   await assert.rejects(client.query('select public.developer_checkpoint_evidence_read($1,$2)',[task,'9001']),/permission denied/);
   await assert.rejects(client.query('select public.developer_checkpoint_evidence_pending(5)'),/permission denied/);
   await assert.rejects(client.query('select * from public.developer_checkpoint_evidence'),/permission denied/);
  }
  await assert.rejects(service.query('select * from public.developer_checkpoint_evidence'),/permission denied/);
  await assert.rejects(service.query("insert into public.developer_checkpoint_evidence(task_id,run_id,run_attempt,status,release_sha,source,reason) values($1,'1',1,'unavailable',$2,'x','y')",[task,release]),/permission denied/);
  assert.equal((await admin.query("select relrowsecurity from pg_class where oid='public.developer_checkpoint_evidence'::regclass")).rows[0].relrowsecurity,true);
 }finally{
  await Promise.allSettled(clients.map(client=>client.end()));
  if(started||existsSync(join(data,'postmaster.pid')))spawnSync(join(bin,'pg_ctl'),['-D',data,'-m','immediate','-w','stop'],{encoding:'utf8',timeout:30000});
  rmSync(dir,{recursive:true,force:true});
 }
});
