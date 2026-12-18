// Shared PostgreSQL fixture for the controller hygiene regression tests
// (exception supersession, owner wait and stall clock, management decision gate).
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,existsSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import pg from 'pg';

export const migrations={
 supersession:'20261218050000_exception_supersession.sql',
 stallClock:'20261218050100_owner_wait_stall_clock.sql',
 decisionGate:'20261218050200_management_decision_gate.sql',
};

// One private cluster per test file; every connection is closed by stop().
export async function startCluster(prefix){
 const versions=existsSync('/usr/lib/postgresql')?readdirSync('/usr/lib/postgresql').sort((a,b)=>Number(b)-Number(a)):[];
 const bin=process.env.KATIE_TEST_PG_BIN||versions.map(v=>join('/usr/lib/postgresql',v,'bin')).find(p=>existsSync(join(p,'initdb')));
 assert.ok(bin&&existsSync(join(bin,'initdb')),'Native PostgreSQL is required');
 const root=mkdtempSync(join(tmpdir(),prefix)),data=join(root,'data'),log=join(root,'postgres.log');
 const run=(name,args)=>{const r=spawnSync(join(bin,name),args,{encoding:'utf8',timeout:60000});assert.equal(r.status,0,[r.stderr,r.error?.message,existsSync(log)?readFileSync(log,'utf8'):''].filter(Boolean).join('\n'));};
 const tcp=process.env.KATIE_TEST_PG_TCP==='1',clients=[];let started=false,port;
 const stop=async()=>{
  await Promise.all(clients.map(c=>c.end().catch(()=>{})));
  if(started)spawnSync(join(bin,'pg_ctl'),['-D',data,'-m','immediate','-w','stop'],{timeout:15000});
  rmSync(root,{recursive:true,force:true});
 };
 try{
  run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','-E','UTF8']);
  port=await new Promise((resolve,reject)=>{const s=createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});
  run('pg_ctl',['-D',data,'-l',log,'-o',tcp?`-h 127.0.0.1 -k '' -p ${port}`:`-h '' -k ${root} -p ${port}`,'-w','start']);started=true;
 }catch(error){await stop();throw error;}
 const connect=async(database='postgres')=>{
  const c=new pg.Client({host:tcp?'127.0.0.1':root,port,user:'postgres',database,connectionTimeoutMillis:5000});
  await c.connect();clients.push(c);return c;
 };
 return {connect,stop};
}

// Tables, stand-in collaborators and the function bodies the migrations patch,
// with the access the real functions carry.
export async function installFixture(db){
 await db.query(readFileSync('tests/fixtures/controller-hygiene-schema.sql','utf8'));
 await db.query(readFileSync('tests/fixtures/controller-hygiene-predecessor.sql','utf8'));
 await db.query(`create trigger project_org_outcome after update of status on mission_assignments
   for each row execute function project_org_worker_outcome();
  revoke all on all functions in schema public from public,anon,authenticated,service_role;
  grant execute on function project_org_schedule(uuid,uuid),claim_work_project(),finish_work_project(uuid,uuid,text,jsonb) to service_role;`);
}

export const applyMigration=(db,name)=>db.query(readFileSync('supabase/migrations/'+name,'utf8'));
export const one=async(db,sql,args=[])=>(await db.query(sql,args)).rows[0];
export const scalar=async(db,sql,args=[])=>Object.values(await one(db,sql,args))[0];
export const id=()=>randomUUID();
export const hex=(character,length)=>character.repeat(length);

// What must survive a text patch of a function: owner rights, configuration and access.
export const functionAccess=(db,signature)=>one(db,
 'select prosecdef,provolatile,proconfig,proacl::text acl from pg_proc where oid=$1::regprocedure',[signature]);

// Every function and trigger of the schema with its text and access: what must
// be identical after a migration is applied a second time.
export const installedCode=async db=>({
 functions:(await db.query(`select p.oid::regprocedure::text signature,pg_get_functiondef(p.oid) definition,p.proacl::text acl
   from pg_proc p where p.pronamespace='public'::regnamespace and p.prokind='f' order by 1`)).rows,
 triggers:(await db.query(`select t.tgrelid::regclass::text relation,pg_get_triggerdef(t.oid) definition
   from pg_trigger t where not t.tgisinternal order by 1,2`)).rows,
});

// Calls a statement as one of the API roles and always returns to the fixture owner.
export async function asRole(db,role,work){
 await db.query('set role '+role);
 try{return await work();}finally{await db.query('reset role');}
}

// A running, approved development project with a Project Director and one worker.
export async function seedProject(db,options={}){
 const ids={project:id(),director:id(),worker:id(),actor:id(),chat:id(),owner:id()};
 const scope=options.scope??hex('a',64);
 await db.query(`insert into work_projects(id,actor_id,chat_id,status,phase,organization_version,approved_hash,approval_hash,objective)
  values($1,$2,$3,$4,$5,1,$6,$7,'Deliver the approved application.')`,
  [ids.project,ids.actor,ids.chat,options.status??'running',options.phase??'development',
   options.approved===false?null:scope,options.approved===false?null:(options.approvalHash??scope)]);
 if(options.authority!==false)await db.query('insert into project_organization_authority(project_id,owner_id,objective_hash) values($1,$2,$3)',[ids.project,ids.owner,hex('b',64)]);
 await db.query("insert into project_organization_nodes(id,project_id,parent_id,kind,depth,created_at) values($1,$2,null,'project_director',0,now()-interval '30 days')",[ids.director,ids.project]);
 await db.query("insert into project_organization_nodes(id,project_id,parent_id,kind,depth,created_at) values($1,$2,$3,'worker',1,now()-interval '30 days')",[ids.worker,ids.project,ids.director]);
 return {...ids,scope};
}

export async function addNode(db,project,parent,kind='worker'){
 const node=id();
 await db.query("insert into project_organization_nodes(id,project_id,parent_id,kind,depth,created_at) values($1,$2,$3,$4,1,now()-interval '30 days')",[node,project,parent,kind]);
 return node;
}

// The project's native development mission: one external task bound to the
// worker node. Statuses default to a run that stopped BLOCKED.
export async function seedNativeMission(db,p,options={}){
 const ids={mission:id(),task:id(),account:id(),approval:id(),grant:id()};
 const age=options.ageSeconds??7200;
 await db.query(`insert into agent_missions(id,project_id,status,project_kind,created_at,updated_at)
  values($1,$2,$3,'development',now()-make_interval(secs=>$4),now()-make_interval(secs=>$5))`,
  [ids.mission,p.project,options.missionStatus??'blocked',age,options.missionChangedSeconds??age/2]);
 await db.query(`insert into mission_assignments(id,mission_id,role,job_key,status,attempts,detail,created_at,updated_at)
  values($1,$2,'development','implement',$3,1,'Independent tests blocked completion.',now()-make_interval(secs=>$4),now()-make_interval(secs=>$5))`,
  [ids.task,ids.mission,options.assignmentStatus??'failed',age,age/2]);
 await db.query("insert into agent_tasks(id,kind,status,external,created_at) values($1,'development',$2,$3,now()-make_interval(secs=>$4))",
  [ids.task,options.taskStatus??'blocked',{developerApprovalId:ids.approval,...(options.receipt===null?{}:{receipt:options.receipt??{outcome:'BLOCKED',run_id:'4100200300'}})},age]);
 await db.query('insert into project_organization_assignments(assignment_id,node_id,created_at) values($1,$2,now()-make_interval(secs=>$3))',[ids.task,p.worker,age]);
 await db.query("insert into benchmark_budget_accounts(id,arm,developer_project_id,developer_task_id,owner_actor_id) values($1,'developer',$2,$3,$4)",[ids.account,p.project,ids.task,p.actor]);
 // The window of the approval that paid for the stopped run has already ended
 // unless a test says otherwise: an owner proposal must outlive it.
 await db.query(`insert into benchmark_native_spending_approvals(id,task_id,project_id,account_id,owner_id,actor_id,chat_id,mission_assignment_id,consumed_at,deadline,developer_authority,created_at)
  values($1,$2,$3,$4,$5,$6,$7,$2,now()-make_interval(secs=>$8),now()+make_interval(secs=>$9),$10,now()-make_interval(secs=>$8))`,
  [ids.approval,ids.task,p.project,ids.account,p.owner,p.actor,p.chat,age,options.approvalWindowSeconds??-600,{binding:{scopeHash:p.scope},limits:{}}]);
 await db.query('insert into benchmark_execution_grants(id,developer_approval_id,account_id,mission_assignment_id,deadline) values($1,$2,$3,$4,now()+make_interval(secs=>$5))',
  [ids.grant,ids.approval,ids.account,ids.task,options.approvalWindowSeconds??-600]);
 await db.query('update work_projects set active_mission_id=$2 where id=$1',[p.project,ids.mission]);
 return ids;
}

// A saved lifecycle proposal for the native task. Times are seconds relative to now.
export async function offerProposal(db,p,task,options={}){
 const proposal=options.id??(randomUUID()+randomUUID()).replaceAll('-','');
 await db.query(`insert into benchmark_lifecycle_proposals(id,owner_id,task_id,project_id,created_at,expires_at)
  values($1,$2,$3,$4,now()-make_interval(secs=>$5),now()+make_interval(secs=>$6))`,
  [proposal,options.owner??p.owner,task,p.project,options.createdSecondsAgo??60,options.expiresInSeconds??259200]);
 return proposal;
}

export const decideProposal=(db,p,proposal,decision='approved',secondsAgo=0,owner=p.owner)=>db.query(
 'insert into benchmark_lifecycle_decisions(proposal_id,owner_id,decision,created_at) values($1,$2,$3,now()-make_interval(secs=>$4))',[proposal,owner,decision,secondsAgo]);

export async function lease(db,project){
 const value=id();
 await db.query("update work_projects set lease=$2,lease_until=now()+interval '2 minutes' where id=$1",[project,value]);
 return value;
}
