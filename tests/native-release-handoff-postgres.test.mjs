import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import pg from 'pg';

test('operator release continuity preserves immutable owner authority and the actual one-shot dispatch guard',{timeout:90000},async()=>{
 const bin=process.env.KATIE_TEST_PG_BIN||'/usr/lib/postgresql/16/bin';
 assert.ok(existsSync(join(bin,'initdb')),'Actual PostgreSQL required');
 const root=mkdtempSync(join(tmpdir(),'katie-native-release-handoff-')),data=join(root,'data'),log=join(root,'postgres.log');
 const port=await new Promise((resolve,reject)=>{const s=createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});
 const tcp=process.env.KATIE_TEST_PG_TCP==='1';
 const run=(name,args)=>{const r=spawnSync(join(bin,name),args,{encoding:'utf8',timeout:30000});assert.equal(r.status,0,[r.stderr,r.error?.message,existsSync(log)?readFileSync(log,'utf8'):''].filter(Boolean).join('\n'));};
 let db,started=false;
 try{
  run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','-E','UTF8']);
  run('pg_ctl',['-D',data,'-l',log,'-o',(tcp?"-h 127.0.0.1 -k ''":"-h '' -k "+root)+' -p '+port,'-w','start']);started=true;
  db=new pg.Client({host:tcp?'127.0.0.1':root,port,user:'postgres',database:'postgres',connectionTimeoutMillis:5000});await db.connect();
  // The exact original lower dispatch function is loaded below. Only unrelated
  // schema and the pre-existing authenticated task-binding boundary are fixtures.
  await db.query("create role anon nologin;create role authenticated nologin;create role service_role nologin;");
  await db.query([
   'create table work_projects(id uuid primary key,active_mission_id uuid,status text,phase text,deadline timestamptz,approved_hash text,approval_hash text,completion_contract jsonb)',
   'create table agent_missions(id uuid primary key,project_id uuid,status text)',
   'create table mission_assignments(id uuid primary key,mission_id uuid,status text,lease uuid,lease_until timestamptz,available_at timestamptz,updated_at timestamptz)',
   'create table agent_tasks(id uuid primary key,status text,external jsonb,updated_at timestamptz)',
   'create table benchmark_native_spending_approvals(id uuid primary key,task_id uuid,project_id uuid,account_id uuid,owner_id uuid,actor_id uuid,repository text,trial_id uuid,continuation_id uuid,previous_developer_approval_id uuid,developer_proposal_id text,developer_authority jsonb,deadline timestamptz,consumed_at timestamptz,revoked_at timestamptz)',
   'create table benchmark_lifecycle_proposals(id text primary key,owner_id uuid,task_id uuid,project_id uuid,snapshot_hash text,proposal jsonb,checkpoint jsonb)',
   'create table benchmark_lifecycle_decisions(proposal_id text primary key,owner_id uuid,decision text,developer_approval_id uuid)',
   'create table benchmark_budget_accounts(id uuid primary key,arm text,developer_project_id uuid,developer_task_id uuid,owner_actor_id uuid,frozen_at timestamptz,spent_tokens bigint)',
   'create table benchmark_budget_calls(id uuid primary key,account_id uuid,state text,actual_tokens bigint)',
   'create table benchmark_execution_grants(id uuid primary key,developer_approval_id uuid,account_id uuid,stopped_at timestamptz,revoked_at timestamptz)',
   'create table project_provider_requests(id uuid primary key,project_id uuid,resolved_at timestamptz)',
   'create table project_events(project_id uuid,event text,data jsonb)',
   'create table fixture_bindings(task_id uuid primary key,owner_id uuid,binding jsonb)',
   "create function project_org_change_immutable() returns trigger language plpgsql as $$begin raise exception 'Organizational authorization history is append-only';end$$",
   "create function developer_task_binding(p_owner uuid,p_task uuid) returns jsonb language sql as $$select jsonb_build_object('task',to_jsonb(t),'assignment',to_jsonb(j),'mission',to_jsonb(m),'project',to_jsonb(p),'binding',f.binding,'ownerId',f.owner_id) from agent_tasks t join mission_assignments j on j.id=t.id join agent_missions m on m.id=j.mission_id join work_projects p on p.id=m.project_id join fixture_bindings f on f.task_id=t.id where t.id=p_task and f.owner_id=p_owner$$"
  ].join(';\n')+';');
  const historical=readFileSync('supabase/migrations/20261101160000_ordinary_developer_authority.sql','utf8');
  const start=historical.indexOf('create function developer_claim_dispatch('),end=historical.indexOf('end $$;',start);
  assert.ok(start>=0&&end>start);
  await db.query(historical.slice(start,end+'end $$;'.length).replace('create function developer_claim_dispatch(','create function developer_claim_dispatch_without_task4a_guard('));
  await db.query("revoke all on function developer_claim_dispatch_without_task4a_guard(uuid,text) from public,anon,authenticated,service_role;create function developer_claim_dispatch(p_approval uuid,p_release text) returns boolean language sql security definer set search_path=public as $$select developer_claim_dispatch_without_task4a_guard(p_approval,p_release)$$;revoke all on function developer_claim_dispatch(uuid,text) from public,anon,authenticated;grant execute on function developer_claim_dispatch(uuid,text) to service_role;");
  const ids=Object.fromEntries(['project','mission','task','approval','previous','account','grant','owner','actor','call'].map(k=>[k,randomUUID()]));
  const source='a'.repeat(40),target='b'.repeat(40),scope='c'.repeat(64),checkpointSha='d'.repeat(40),offerId='e'.repeat(64),snapshotHash='f'.repeat(64);
  const binding={taskId:ids.task,projectId:ids.project,scopeHash:scope,baselineSha:'1'.repeat(40),contractHash:'2'.repeat(64),allowedPaths:['app/pilot/']};
  const limits={cumulativeTokens:265000,developmentTokens:205000,developmentCalls:16,completionTokens:60000,completionCalls:4,assessmentTokens:60000,assessmentCalls:4,ceilingMicrousd:'3710000'};
  const checkpoint={kind:'native-unverified-wip',verification:'unverified',authorityKind:'ordinary-developer',checkpointSha,scopeHash:scope,taskId:ids.task,projectId:ids.project,approvalId:ids.previous,runId:'47247852476'};
  const completion={kind:'original'};
  const authority={version:'ordinary-developer-v1',binding,limits,checkpoint,snapshotHash,releaseSha:source,completionContract:completion};
  const proposal={version:'lifecycle-owner-proposal-v1',kind:'proposal_not_authorization',binding:{taskId:ids.task,projectId:ids.project,scopeHash:scope,baselineSha:binding.baselineSha,contractHash:binding.contractHash},proposed:limits};
  await db.query("insert into work_projects values($1,$2,'running','development',now()+interval '2 hours',$3,$3,$4)",[ids.project,ids.mission,scope,completion]);
  await db.query("insert into agent_missions values($1,$2,'running')",[ids.mission,ids.project]);
  await db.query("insert into mission_assignments values($1,$2,'waiting_external',null,null,now(),now())",[ids.task,ids.mission]);
  await db.query("insert into agent_tasks values($1,'dispatching',$2,now())",[ids.task,{developerApprovalId:ids.approval,receipt:{outcome:'BLOCKED',run_id:47247852476}}]);
  await db.query("insert into fixture_bindings values($1,$2,$3)",[ids.task,ids.owner,binding]);
  await db.query("insert into benchmark_native_spending_approvals values($1,$2,$3,$4,$5,$6,'mfackrell/katie',null,null,$7,$8,$9,now()+interval '1 hour',null,null)",[ids.approval,ids.task,ids.project,ids.account,ids.owner,ids.actor,ids.previous,offerId,authority]);
  await db.query("insert into benchmark_lifecycle_proposals values($1,$2,$3,$4,$5,$6,$7)",[offerId,ids.owner,ids.task,ids.project,snapshotHash,proposal,checkpoint]);
  await db.query("insert into benchmark_lifecycle_decisions values($1,$2,'approved',$3)",[offerId,ids.owner,ids.approval]);
  await db.query("insert into benchmark_budget_accounts values($1,'developer',$2,$3,$4,null,52178)",[ids.account,ids.project,ids.task,ids.actor]);
  await db.query("insert into benchmark_budget_calls values($1,$2,'settled',52178)",[ids.call,ids.account]);
  await db.query("insert into benchmark_execution_grants values($1,$2,$3,now()-interval '1 minute',null)",[ids.grant,ids.previous,ids.account]);
  const one=async(sql,args=[])=>(await db.query(sql,args)).rows[0];
  const claim=async(release)=>{await db.query('set role service_role');try{return (await one('select developer_claim_dispatch($1,$2) ok',[ids.approval,release])).ok;}finally{await db.query('reset role');}};
  assert.equal(await claim(target),false,'Pre-correction release mismatch is denied');
  const tables=['work_projects','agent_missions','mission_assignments','agent_tasks','benchmark_native_spending_approvals','benchmark_lifecycle_proposals','benchmark_lifecycle_decisions','benchmark_budget_accounts','benchmark_budget_calls','benchmark_execution_grants','project_provider_requests','project_events'];
  const snapshot=async()=>Object.fromEntries(await Promise.all(tables.map(async table=>[table,(await db.query('select to_jsonb(t) value from '+table+' t order by to_jsonb(t)::text')).rows.map(r=>r.value)])));
  const before=await snapshot();
  await db.query(readFileSync('supabase/migrations/20261205134500_ordinary_native_release_handoff.sql','utf8'));
  assert.deepEqual(await snapshot(),before,'Installing release continuity cannot modify historical state');
  const args=[ids.approval,source,'dpl_Source123',target,'dpl_Target456',scope,checkpointSha];
  const handoff=async(a=args)=>(await one('select developer_record_native_release_handoff($1,$2,$3,$4,$5,$6,$7) receipt',a)).receipt;
  for(const role of ['anon','authenticated','service_role']){
   await db.query('set role '+role);try{
    await assert.rejects(handoff(),{code:'42501'});
    await assert.rejects(db.query('select * from developer_native_release_handoffs'),{code:'42501'});
    await assert.rejects(db.query('select developer_dispatch_release_matches($1,$2)',[ids.approval,target]),{code:'42501'});
   }finally{await db.query('reset role');}
  }
  for(const [index,value] of [[1,'9'.repeat(40)],[3,source],[5,'9'.repeat(64)],[6,'9'.repeat(40)]]){
   const wrong=[...args];wrong[index]=value;await assert.rejects(handoff(wrong),/Exact unused ordinary WIP authority/);
  }
  const negative=async(label,change)=>{await db.query('begin');try{await change();await assert.rejects(handoff(),/Exact unused ordinary WIP authority|Owner decision, pending execution, or retained accounting changed/,label);}finally{await db.query('rollback');}assert.deepEqual(await snapshot(),before,label);};
  await negative('expired approval',()=>db.query("update benchmark_native_spending_approvals set deadline=now()-interval '1 minute' where id=$1",[ids.approval]));
  await negative('consumed approval',()=>db.query("update benchmark_native_spending_approvals set consumed_at=now() where id=$1",[ids.approval]));
  await negative('rejected owner decision',()=>db.query("update benchmark_lifecycle_decisions set decision='rejected' where proposal_id=$1",[offerId]));
  await negative('changed budget',()=>db.query("update benchmark_native_spending_approvals set developer_authority=jsonb_set(developer_authority,'{limits,developmentCalls}','17') where id=$1",[ids.approval]));
  await negative('unsettled ledger',()=>db.query("update benchmark_budget_calls set state='reserved' where id=$1",[ids.call]));
  await negative('live prior grant',()=>db.query("update benchmark_execution_grants set stopped_at=null where id=$1",[ids.grant]));
  await negative('worker lease',()=>db.query("update mission_assignments set lease=$2,lease_until=now()+interval '1 minute' where id=$1",[ids.task,randomUUID()]));
  await negative('unresolved provider request',()=>db.query("insert into project_provider_requests values($1,$2,null)",[randomUUID(),ids.project]));
  await negative('already dispatched',()=>db.query("insert into project_events values($1,'developer_native_dispatch_claimed',$2)",[ids.project,{approvalId:ids.approval}]));
  assert.equal(await claim(target),false,'No implicit authorization before receipt');
  const receipt=await handoff();assert.equal(receipt.approvalId,ids.approval);assert.equal(receipt.targetRelease,target);assert.equal(receipt.additionalPaidCalls,0);assert.equal(receipt.additionalTokens,0);assert.equal(receipt.additionalSpending,0);assert.equal(receipt.dispatched,false);
  assert.deepEqual(await snapshot(),before,'Recording the exact release creates only the immutable receipt');
  await assert.rejects(handoff(),{code:'23505'});
  await assert.rejects(db.query('update developer_native_release_handoffs set target_release=$1',['9'.repeat(40)]),/append-only/);
  assert.equal(await claim(source),false,'Superseded release cannot claim after handoff');
  assert.equal(await claim('9'.repeat(40)),false,'Unrelated release cannot claim');
  assert.equal(await claim(target),true,'Existing guarded dispatch accepts exact operator-authenticated successor');
  assert.equal(await claim(target),false,'No duplicate dispatch');
  assert.equal((await one('select count(*)::int n from project_events')).n,1);
  assert.equal((await one("select data->>'releaseSha' release from project_events")).release,target);
  for(const table of ['benchmark_native_spending_approvals','benchmark_lifecycle_proposals','benchmark_lifecycle_decisions','benchmark_budget_accounts','benchmark_budget_calls','benchmark_execution_grants']){
   assert.deepEqual((await snapshot())[table],before[table],'Existing owner authority, spending and grants unchanged: '+table);
  }
  console.log('NATIVE_RELEASE_HANDOFF_PASS: actual lower dispatch guard, unchanged owner limits and checkpoint, authenticated operator only, one exact target, no duplicate or paid authority');
 }finally{
  await db?.end().catch(()=>{});if(started)run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);rmSync(root,{recursive:true,force:true});
 }
});
