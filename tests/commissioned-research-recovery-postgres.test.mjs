import test from 'node:test';
import {fork,spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import pg from 'pg';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
test('Paid research checkpoint recovers retained commissioning without resetting authority',{timeout:600000},async()=>{
 const port=Number(process.env.KATIE_TEST_PG_PORT||55509);
 const env={...process.env,KATIE_TEST_PG_PORT:String(port),KATIE_TEST_PG_TCP:'1',KATIE_TEST_SMART_IDEMPOTENCY:'1',TZ:'UTC',PGTZ:'UTC'};
 for(const flag of ['DIRECTOR_ONE_SHOT','ORG_AMENDMENTS','BLOCKED_OWNER_RECOVERY','UNCOMMISSIONED_SMART_CLAIM','COMPLETION_CONTROLS','AMENDMENT_SUCCESSOR','CAPACITY_RENEWAL','LIFECYCLE_AUTHORIZATION','ORDINARY_AUTHORITY','PROJECT_ORGANIZATION','MISSION79_RETRY','MISSION79_WATCHDOG','MISSION80_CONTINUATION','MISSION80_WATCHDOG','MISSION82_INDEPENDENT','ORIGINAL_BOUNDED_RECOVERY','CONTEXT_90_RETEST','FOLLOWUP_M95','CODING_CAPACITY','SINGLE_PACKAGE_CONTINUATION'])env['KATIE_TEST_'+flag]='1';
 delete env.NODE_TEST_CONTEXT;
 const child=fork('tests/blocked-owner-committed-concurrency.test.mjs',[],{execArgv:[],env,detached:true,stdio:['ignore','pipe','pipe','ipc']});
 let output='',ready=false,dataDir;const clients=[];
 child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);
 try{
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Fixture startup timed out: '+output.slice(-5000))),480000);
   child.once('exit',code=>{clearTimeout(timer);reject(Error('Fixture exited '+code+': '+output.slice(-8000)));});
   child.on('message',m=>{if(m?.kind==='smart-idempotency-ready'){clearTimeout(timer);ready=true;resolve();}});
  });
  for(let i=0;i<3;i++){const c=new pg.Client({host:'127.0.0.1',port,user:'postgres',database:'postgres'});await c.connect();clients.push(c);}
  const [db,rival,observer]=clients;dataDir=(await db.query('show data_directory')).rows[0].data_directory;
  await db.query(readFileSync('supabase/migrations/20261130140000_smart_contract_replay.sql','utf8'));
  await db.query(readFileSync('supabase/migrations/20261130160000_commissioned_research_checkpoint_recovery.sql','utf8'));
  const {assertCommissionedResearchRecovery}=await import('./helpers/assert-commissioned-research-recovery.mjs');
  await assertCommissionedResearchRecovery(db,rival,observer);
 }finally{
  if(!ready)console.error(output.slice(-12000));
  for(const c of clients){await c.query('rollback').catch(()=>{});await c.end().catch(()=>{});}
  if(ready&&child.connected)child.send({kind:'smart-idempotency-finished'});
  await Promise.race([new Promise(r=>child.once('exit',r)),sleep(1200)]);try{process.kill(-child.pid,'SIGTERM');}catch{}
  if(dataDir)spawnSync((process.env.KATIE_TEST_PG_BIN||'/usr/lib/postgresql/16/bin')+'/pg_ctl',['-D',dataDir,'-m','immediate','-w','stop'],{timeout:15000});
 }
});
