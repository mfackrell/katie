import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import pg from 'pg';

test('delegated review uses settled peaks across linked limits and rejects stale or unfunded proposals',{timeout:90000},async()=>{
 const bin=process.env.KATIE_TEST_PG_BIN||'/usr/lib/postgresql/16/bin';
 assert.ok(existsSync(join(bin,'initdb')),'Actual PostgreSQL required');
 const root=mkdtempSync(join(tmpdir(),'katie-review-capacity-')),data=join(root,'data'),log=join(root,'postgres.log');
 const port=await new Promise((resolve,reject)=>{const s=createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});
 const tcp=process.env.KATIE_TEST_PG_TCP==='1';
 const run=(name,args)=>{const r=spawnSync(join(bin,name),args,{encoding:'utf8',timeout:30000});assert.equal(r.status,0,[r.stderr,r.error?.message,existsSync(log)?readFileSync(log,'utf8'):''].filter(Boolean).join('\n'));};
 let db,started=false;
 try{
  run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','-E','UTF8']);
  run('pg_ctl',['-D',data,'-l',log,'-o',(tcp?"-h 127.0.0.1 -k ''":"-h '' -k "+root)+' -p '+port,'-w','start']);started=true;
  db=new pg.Client({host:tcp?'127.0.0.1':root,port,user:'postgres',database:'postgres',connectionTimeoutMillis:5000});await db.connect();
  const migration=readFileSync('supabase/migrations/20261216140000_delegated_review_capacity.sql','utf8');
  // Single-use cluster. The fixture owns no production identities, credentials or grants.
  // Exercise the two private calculations with the actual merged admission rules.
  await db.query(`
   create role anon;create role authenticated;create role service_role;
   create table work_projects(id uuid,organization_version integer,token_allowance bigint,deadline timestamptz,progress_since timestamptz);
   create table project_organization_nodes(id uuid,project_id uuid,parent_id uuid,kind text,token_limit bigint);
   create table project_worker_contracts(id uuid,package_id uuid,worker_id uuid,role text,token_limit bigint,contract jsonb);
   create table project_work_packages(id uuid,project_id uuid,worker_id uuid,manager_id uuid,token_limit bigint,contract jsonb,contract_hash text);
   create table project_worker_admissions(assignment_id uuid,contract_id uuid);
   create table agent_tasks(id uuid,status text,external jsonb);
   create table benchmark_execution_grants(id uuid,mission_assignment_id uuid,developer_approval_id uuid,revoked_at timestamptz);
   create table benchmark_native_spending_approvals(id uuid,project_id uuid,owner_id uuid,task_id uuid,developer_proposal_id text,previous_developer_approval_id uuid,deadline timestamptz);
   create table project_events(id uuid default gen_random_uuid(),project_id uuid,event text,created_at timestamptz default now(),data jsonb);
   create table project_organization_authority(project_id uuid,owner_id uuid,created_at timestamptz);
   create table ledger(s jsonb);
   create function developer_package_forecast_snapshot(uuid) returns jsonb language sql as 'select s from ledger';
   create function project_canonical(jsonb) returns text language sql as 'select $1::text';
  `);
  await db.query(migration.slice(0,migration.indexOf('DO $migration$'))+'COMMIT;');
  const [task,project,approval,owner,grant,root,worker,pkg,contract]=Array.from({length:9},()=>randomUUID());
  const expiresAt=Date.now()+3600000,release='a'.repeat(40),head='b'.repeat(40);
  const row=async(sql,...args)=>(await db.query(sql,args)).rows[0];
  await row('insert into work_projects values($1,1,2115558,$2,null)',project,new Date(expiresAt));
  await row("insert into project_organization_nodes values($1,$2,null,'project_director',2115558),($3,$2,$1,'worker',759931)",root,project,worker);
  await row("insert into project_worker_contracts values($1,$2,$3,'development',512211,$4)",contract,pkg,worker,{tokens:512211,scope:'original'});
  await row('insert into project_work_packages values($1,$2,$3,$4,572211,$5,null)',pkg,project,worker,root,{tokens:572211,scope:'original'});
  await row('insert into project_worker_admissions values($1,$2)',task,contract);
  await row("insert into agent_tasks values($1,'blocked',$2)",task,{receipt:{outcome:'BLOCKED',run_id:99},developerReleaseSha:release});
  await row('insert into benchmark_execution_grants values($1,$2,$3,null)',grant,task,approval);
  await row('insert into project_organization_authority values($1,$2,now())',project,owner);
  await row("insert into project_events(project_id,event,data,created_at) select project_id,'organization_financial_authority',$1,created_at from project_organization_authority",{terms:{limits:{modelTokens:2115558}}});
  const p={expiresAt,cumulativeTokens:632211,developmentTokens:572211,accountEncumberedTokens:285073,
   developmentEncumberedTokens:285073,developmentCalls:32,developmentConsumedCalls:23,completionTokens:60000,assessmentTokens:60000,
   completionCalls:4,assessmentCalls:4,ceilingMicrousd:'8850954',outstandingMicrousd:'0'};
  const s={authorityKind:'ordinary-developer',approvalId:approval,ownerId:owner,snapshotHash:'locked',position:p,
   binding:{taskId:task,projectId:project,scopeHash:'scope',contractHash:'contract'},exposureMicrousd:'658701',
   snapshot:{calls:Array.from({length:23},(_,i)=>({state:'settled',reserved_tokens:i===22?23079:16300}))},
   pricing:{status:'verified',serviceTier:'default',verifiedAt:Date.now(),inputUsdPerMillion:'1.75',outputUsdPerMillion:'14'},
   delegatedForecast:{version:'ordinary-delegated-forecast-v1',nativeRemaining:122424,packageMoneyRemainingMicrousd:'3542982',
    projectLimit:2115558,smartLimit:512211,packageLimit:572211,packageId:pkg}};
  const cp={taskId:task,projectId:project,scopeHash:'scope',kind:'native-unverified-wip',phase:'review',grantId:grant,approvalId:approval,
   runId:'99',releaseSha:release,approvedScope:{contractHash:'contract'},completedCheckpointSha:head,
   lastCompleted:{adaptiveRepair:{nextAction:'review',candidateHead:head},verification:{passed:false,head}}};
  const offer={currentPhase:'initial_review',completed:['implementation'],evidence:[{stage:'implementation'}]};
  await row('insert into ledger values($1)',s);
  const terms=async(check=cp,input=offer)=>(await row('select developer_review_terms($1,$2,$3) result',s,check,input)).result;
  const t=await terms();
  assert.deepEqual(await terms(cp,t),t);
  assert.equal(t.proposed.developmentCalls,39);assert.equal(t.additions.tokens,108366);
  assert.equal(t.evidence[0].restoredNativeRemaining,230790);
  for(const key of ['completionCalls','completionTokens','assessmentTokens','assessmentCalls','ceilingMicrousd','expiresAt'])assert.equal(t.proposed[key],p[key]);
  await assert.rejects(terms({...cp,completedCheckpointSha:release}),/authenticated/);
  await row("update ledger set s=jsonb_set(s,'{snapshot,calls,1,state}',to_jsonb('unresolved'::text))");
  await assert.rejects(terms(),/monetary limits/);
  await row("update ledger set s=jsonb_set($1,'{delegatedForecast,packageMoneyRemainingMicrousd}','100')",s);
  await assert.rejects(terms(),/monetary limits/);
  assert.equal((await row('select count(*) n from benchmark_native_spending_approvals')).n,'0');
  assert.equal((await row('select count(*) n from benchmark_execution_grants')).n,'1');
  // Model the already applied account delta and require exact reconciliation.
  await row("insert into benchmark_native_spending_approvals values(gen_random_uuid(),$1,$2,$3,'synthetic',$4,$5)",project,owner,task,approval,new Date(expiresAt));
  await row('update work_projects set token_allowance=token_allowance+$1',t.additions.tokens);
  const apply=()=>row('select developer_apply_review_terms(a,$1) from benchmark_native_spending_approvals a',t.evidence[0]);
  await assert.rejects(apply(),/did not reconcile/);
  assert.equal((await row('select token_limit from project_worker_contracts')).token_limit,'512211');
  await row('update ledger set s=$1',{...s,delegatedForecast:{...s.delegatedForecast,nativeRemaining:230790,smartLimit:620577,packageLimit:680577,projectLimit:2223924}});
  await apply();
  assert.deepEqual((await row('select contract from project_worker_contracts')).contract,{tokens:620577,scope:'original'});
  assert.deepEqual((await row('select contract from project_work_packages')).contract,{tokens:680577,scope:'original'});
  assert.equal((await row('select token_allowance from work_projects')).token_allowance,'2223924');
  assert.equal((await row('select count(*) n from benchmark_execution_grants')).n,'1');
 }finally{
  await db?.end().catch(()=>{});if(started)run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);rmSync(root,{recursive:true,force:true});
 }
});
