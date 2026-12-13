import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import pg from 'pg';

// This isolates the new failed-manager identity gate, not the canonical
// financial calculation (which is exercised by the native package suite).
// The actual migration is installed against the predecessor signatures.
test('retained WIP inspection is read-only, exact-source-bound and not a manager lease',{timeout:90000},async()=>{
 const bin=process.env.KATIE_TEST_PG_BIN||'/usr/lib/postgresql/16/bin';
 assert.ok(existsSync(join(bin,'initdb')),'Actual PostgreSQL binaries are required');
 const root=mkdtempSync(join(tmpdir(),'katie-retained-inspect-')),data=join(root,'data'),log=join(root,'postgres.log');
 const port=await new Promise((resolve,reject)=>{const s=createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});
 const tcp=process.env.KATIE_TEST_PG_TCP==='1';
 const run=(name,args)=>{const r=spawnSync(join(bin,name),args,{encoding:'utf8',timeout:30000});assert.equal(r.status,0,[r.stderr,r.error?.message,existsSync(log)?readFileSync(log,'utf8'):''].filter(Boolean).join('\n'));};
 let started=false,db;
 try{
  run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','-E','UTF8']);
  run('pg_ctl',['-D',data,'-l',log,'-o',tcp?`-h 127.0.0.1 -k '' -p ${port}`:`-h '' -k ${root} -p ${port}`,'-w','start']);started=true;
  db=new pg.Client({host:tcp?'127.0.0.1':root,port,user:'postgres',database:'postgres',connectionTimeoutMillis:5000});await db.connect();
  await db.query(`
  create role anon nologin;create role authenticated nologin;create role service_role nologin;
  create table work_projects(id uuid primary key,active_mission_id uuid,status text,phase text,deadline timestamptz,approved_hash text,approval_hash text,objective text,clarifications text,actor_id uuid,chat_id uuid);
  create table agent_missions(id uuid primary key,project_id uuid,project_kind text,status text,deadline timestamptz,project_evidence jsonb,calls int,routing_calls int,actual_tokens bigint,reserved_tokens bigint,detail text);
  create table mission_assignments(id uuid primary key,mission_id uuid,agent_id uuid,role text,job_key text,status text,attempts int,lease uuid,lease_until timestamptz,payload jsonb,result jsonb);
  create table project_organization_nodes(id uuid primary key,project_id uuid,agent_id uuid,kind text,status text,deadline timestamptz,acceptance jsonb);
  create table project_organization_assignments(assignment_id uuid,node_id uuid,contract_hash text);
  create table project_work_packages(id uuid primary key,project_id uuid,manager_id uuid,scope_hash text,status text,deadline timestamptz);
  create table project_work_package_attempts(package_id uuid,mission_id uuid);
  create table agent_tasks(id uuid primary key,status text,external jsonb);
  create table benchmark_native_spending_approvals(id uuid primary key,task_id uuid,project_id uuid,mission_assignment_id uuid,account_id uuid,owner_id uuid,actor_id uuid,chat_id uuid,developer_proposal_id text,trial_id uuid,previous_developer_approval_id uuid,revoked_at timestamptz,consumed_at timestamptz,deadline timestamptz,developer_authority jsonb);
  create table benchmark_budget_accounts(id uuid primary key,arm text,developer_task_id uuid,developer_project_id uuid,owner_actor_id uuid,frozen_at timestamptz);
  create table project_organization_authority(project_id uuid primary key,owner_id uuid,autonomous_execution boolean,objective_hash text);
  create table benchmark_lifecycle_proposals(id text primary key,task_id uuid,project_id uuid,owner_id uuid,proposal jsonb,checkpoint jsonb);
  create table benchmark_lifecycle_decisions(proposal_id text,developer_approval_id uuid,owner_id uuid,decision text);
  create table benchmark_execution_grants(id uuid primary key,developer_approval_id uuid,account_id uuid,revoked_at timestamptz);
  create table mission_calls(job_id uuid);
  create table project_organization_decisions(assignment_id uuid);
  create table project_worker_contracts(decision_assignment uuid);
  create table benchmark_budget_calls(account_id uuid,state text);
  create table project_runs(id uuid);
  create function standalone_authorize_scope(uuid,uuid,uuid) returns boolean language sql as $$select true$$;
  create function project_canonical(jsonb) returns text language sql as $$select $1::text$$;
  create function project_org_principal(uuid,uuid) returns project_organization_nodes language plpgsql as $$begin raise exception 'Live management lease required';end$$;
  create function project_org_package_native_capacity(p_job uuid,p_lease uuid,p_package uuid)
  returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
  DECLARE n project_organization_nodes; inspecting boolean:=false; source_job mission_assignments;
  BEGIN
 IF p_lease IS NULL THEN
   RETURN NULL;
 ELSE n:=project_org_principal(p_job,p_lease);END IF;
  RETURN (SELECT jsonb_build_object('taskId',a.task_id,'approvalId',a.id,'accountId',a.account_id,'packageId',p_package,'usage',jsonb_build_object('calls',8,'nativeTokens',94788))
    FROM benchmark_native_spending_approvals a WHERE a.consumed_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM benchmark_native_spending_approvals b WHERE b.previous_developer_approval_id=a.id));
  END $$;
  create function developer_task_binding(p_owner uuid,p_task uuid) returns jsonb language plpgsql security definer set search_path=public as $$
  declare t agent_tasks;j mission_assignments;m agent_missions;p work_projects;r project_runs;
  begin
 select * into t from agent_tasks where id=p_task;
   select * into j from mission_assignments where id=p_task;
   select * into m from agent_missions where id=j.mission_id;
   select * into p from work_projects where id=m.project_id;
   if p_owner is null or t.id is null
  or (p.active_mission_id is distinct from m.id AND NOT (
      false))
  or p.phase<>'development'
   then raise exception 'Ordinary binding denied';end if;
   return jsonb_build_object('mission',to_jsonb(m),'task',to_jsonb(t),
  'capacityManager',CASE WHEN p.active_mission_id<>m.id THEN
      NULL
   ELSE NULL END);
  end $$;
  create function developer_lifecycle_snapshot(p_task uuid) returns jsonb language plpgsql security definer set search_path=public as $$
  declare a benchmark_native_spending_approvals;s jsonb;
  begin
   select * into a from benchmark_native_spending_approvals where task_id=p_task and consumed_at is not null;
 s:=developer_task_binding(a.owner_id,p_task);
   return jsonb_build_object('approvalId',a.id,'accountId',a.account_id,'missionId',s#>>'{mission,id}',
    'position',jsonb_build_object('outstandingMicrousd','0','developmentConsumedCalls',8,'accountEncumberedTokens',94788),'snapshot',s);
  end $$;`);
  const one=async(sql,args=[])=>(await db.query(sql,args)).rows[0];
  const id=Object.fromEntries(['project','manager','managerJob','principal','agent','mission','task','package','owner','actor','chat','approval','prior','account','grant','sourceGrant'].map(k=>[k,randomUUID()]));
  const scope='a'.repeat(64),deadline=new Date(Date.now()+3600000),objective='Continue retained work',detail='NATIVE_PACKAGE_CLEAN_BASELINE_DENIED: WIP inventory contradicts clean baseline diagnostics';
  const checkpoint={kind:'native-unverified-wip',authorityKind:'ordinary-developer',verification:'unverified',taskId:id.task,projectId:id.project,scopeHash:scope,approvedScopeHash:scope,checkpointSha:'b'.repeat(40),runId:'101',grantId:id.sourceGrant,approvalId:id.prior};
  const receipt={outcome:'BLOCKED',run_id:102,checks:{build:'failure'},tested_head_sha:null,reviewed_head_sha:null};
  const authority={checkpoint,binding:{scopeHash:scope}};
  await db.query("insert into work_projects values($1,$2,'blocked','development',$3,$4,$4,$5,'',$6,$7)",[id.project,id.manager,deadline,scope,objective,id.actor,id.chat]);
  await db.query("insert into agent_missions values($1,$2,'management','blocked',$3,$4,0,0,0,0,$5),($6,$2,'development','blocked',$3,'{}',8,0,94788,94788,'Native capacity denied')",[id.manager,id.project,deadline,{previousMissionId:id.mission,organizationNodeId:id.principal},detail,id.mission]);
  await db.query("insert into mission_assignments values($1,$2,$3,'work','plan','failed',1,null,null,$4,$5),($6,$7,$3,'development','development','failed',1,null,null,'{}',$8)",[id.managerJob,id.manager,id.agent,{organizationNodeId:id.principal},{detail,diagnostic:{stage:'work',errorType:'Error',acceptedIssue:false}},id.task,id.mission,{external:{receipt}}]);
  await db.query("insert into project_organization_nodes values($1,$2,$3,'manager','active',$4,'{}')",[id.principal,id.project,id.agent,deadline]);
  await db.query("insert into project_organization_assignments values($1,$2,encode(sha256(convert_to('{}','UTF8')),'hex'))",[id.managerJob,id.principal]);
  await db.query("insert into project_work_packages values($1,$2,$3,$4,'review',$5)",[id.package,id.project,id.principal,scope,deadline]);
  await db.query('insert into project_work_package_attempts values($1,$2)',[id.package,id.mission]);
  await db.query("insert into agent_tasks values($1,'blocked',$2)",[id.task,{developerApprovalId:id.approval,receipt}]);
  await db.query("insert into benchmark_native_spending_approvals values($1,$2,$3,$2,$4,$5,$6,$7,'offer',null,$8,null,now()-interval '1 minute',$9,$10)",[id.approval,id.task,id.project,id.account,id.owner,id.actor,id.chat,id.prior,deadline,authority]);
  await db.query("insert into benchmark_budget_accounts values($1,'developer',$2,$3,$4,null)",[id.account,id.task,id.project,id.actor]);
  await db.query("insert into project_organization_authority values($1,$2,true,encode(sha256(convert_to($3,'UTF8')),'hex'))",[id.project,id.owner,objective]);
  await db.query("insert into benchmark_lifecycle_proposals values('offer',$1,$2,$3,$4,$5)",[id.task,id.project,id.owner,{version:'lifecycle-owner-proposal-v1',kind:'proposal_not_authorization',checkpointSha:checkpoint.checkpointSha},checkpoint]);
  await db.query("insert into benchmark_lifecycle_decisions values('offer',$1,$2,'approved')",[id.approval,id.owner]);
  await db.query('insert into benchmark_execution_grants values($1,$2,$3,null),($4,$5,$3,null)',[id.grant,id.approval,id.account,id.sourceGrant,id.prior]);
  await db.query("insert into benchmark_budget_calls values($1,'settled')",[id.account]);
  const beforeFunctions=(await db.query("select oid::regprocedure::text name,pg_get_functiondef(oid) body from pg_proc where oid in ('developer_task_binding(uuid,uuid)'::regprocedure,'developer_lifecycle_snapshot(uuid)'::regprocedure,'project_org_package_native_capacity(uuid,uuid,uuid)'::regprocedure) order by name")).rows;
  const tables=['work_projects','agent_missions','mission_assignments','project_organization_nodes','project_organization_assignments','project_work_packages','project_work_package_attempts','agent_tasks','benchmark_native_spending_approvals','benchmark_budget_accounts','project_organization_authority','benchmark_lifecycle_proposals','benchmark_lifecycle_decisions','benchmark_execution_grants','mission_calls','project_organization_decisions','project_worker_contracts','benchmark_budget_calls'];
  const snapshot=async()=>Object.fromEntries(await Promise.all(tables.map(async name=>[name,(await db.query('select to_jsonb(t) v from '+name+' t order by to_jsonb(t)::text')).rows])));
  const before=await snapshot();
  await db.query(readFileSync('supabase/migrations/20261207014500_retained_wip_capacity_inspection.sql','utf8'));
  assert.deepEqual(await snapshot(),before);
  assert.deepEqual((await db.query("select oid::regprocedure::text name,pg_get_functiondef(oid) body from pg_proc where oid in ('developer_task_binding(uuid,uuid)'::regprocedure,'developer_lifecycle_snapshot(uuid)'::regprocedure,'project_org_package_native_capacity(uuid,uuid,uuid)'::regprocedure) order by name")).rows,beforeFunctions);
  const inspect=async(args=[id.owner,id.task,id.managerJob,id.package])=>{await db.query('set role service_role');try{return (await one('select project_retained_wip_capacity_inspect($1,$2,$3,$4) r',args)).r;}finally{await db.query('reset role');}};
  const proof=await inspect();assert.equal(proof.source.sourceMissionId,id.mission);assert.equal(proof.source.missionId,id.manager);assert.equal(proof.source.approvalId,id.approval);assert.equal(proof.lifecycle.snapshot.capacityManager.assignmentId,id.managerJob);
  assert.deepEqual(await inspect(),proof);assert.deepEqual(await snapshot(),before);
  await assert.rejects(()=>db.query('select developer_task_binding($1,$2)',[id.owner,id.task]),/Ordinary binding denied/);
  assert.equal((await one('select project_org_package_native_capacity($1,null,$2) r',[id.managerJob,id.package])).r,null);
  for(let i=0;i<4;i++){const args=[id.owner,id.task,id.managerJob,id.package];args[i]=randomUUID();await assert.rejects(()=>inspect(args),/binding denied/);}
  const negative=async(sql,args)=>{await db.query('begin');try{await db.query(sql,args);await db.query('set local role service_role');await assert.rejects(()=>db.query('select project_retained_wip_capacity_inspect($1,$2,$3,$4)',[id.owner,id.task,id.managerJob,id.package]),/binding denied/);}finally{await db.query('rollback');}assert.deepEqual(await snapshot(),before);};
  await negative('insert into mission_calls values($1)',[id.managerJob]);
  await negative('insert into project_organization_decisions values($1)',[id.managerJob]);
  await negative('insert into project_worker_contracts values($1)',[id.managerJob]);
  await negative("update agent_missions set calls=1 where id=$1",[id.manager]);
  await negative("update agent_tasks set external=jsonb_set(external,'{receipt,run_id}','101') where id=$1",[id.task]);
  await negative("update benchmark_lifecycle_decisions set decision='rejected' where developer_approval_id=$1",[id.approval]);
  await negative("update benchmark_budget_calls set state='unresolved' where account_id=$1",[id.account]);
  await negative("insert into benchmark_native_spending_approvals(id,previous_developer_approval_id) values($1,$2)",[randomUUID(),id.approval]);
  for(const role of ['anon','authenticated']){await db.query('set role '+role);await assert.rejects(()=>db.query('select project_retained_wip_capacity_inspect($1,$2,$3,$4)',[id.owner,id.task,id.managerJob,id.package]),{code:'42501'});await db.query('reset role');}
  // A genuinely consumed successor may store the original WIP in an envelope.
  // Do not treat arbitrary nested JSON as an authenticated checkpoint.
  await db.query(readFileSync('supabase/migrations/20261208011500_retained_wip_nested_source.sql','utf8'));
  assert.deepEqual(await snapshot(),before);
  assert.deepEqual((await inspect()).source,proof.source);
  const strictReaders=async()=>(await db.query("select oid::regprocedure::text name,pg_get_functiondef(oid) body from pg_proc where oid in ('project_org_retained_wip_capacity_source(uuid,uuid)'::regprocedure,'project_org_retained_wip_capacity_position(uuid,uuid,uuid)'::regprocedure,'developer_retained_wip_binding(uuid,uuid,uuid,uuid)'::regprocedure,'developer_retained_wip_snapshot(uuid,uuid,uuid,uuid)'::regprocedure,'project_retained_wip_capacity_inspect(uuid,uuid,uuid,uuid)'::regprocedure) order by name")).rows;
  const strictBefore=await strictReaders();
  await db.query(readFileSync('supabase/migrations/20261208130000_retained_wip_rejected_inspection.sql','utf8'));
  assert.deepEqual(await strictReaders(),strictBefore);
  assert.deepEqual(await snapshot(),before);
  // Only the source readers may constrain planning. Preserve both SQL proofs,
  // privilege boundaries, locks and the caller's planner configuration.
  const sources=async()=> (await db.query(`
   select oid::regprocedure::text as signature,proowner,proacl,prosecdef,prosrc,proconfig
   from pg_proc where oid in ('public.project_org_retained_wip_capacity_source(uuid,uuid)'::regprocedure,
    'public.project_org_retained_wip_capacity_source(uuid,uuid,text)'::regprocedure)
   order by 1`)).rows;
  const priorSources=await sources(),priorProof=await inspect(),priorLimit=await one('show join_collapse_limit');
  assert.equal(priorSources.length,2);
  const bounded=readFileSync('supabase/migrations/20261213220436_retained_inspection_planning.sql','utf8');
  await db.query(bounded);
  await db.query(bounded);
  assert.deepEqual(await sources(),priorSources.map(row=>({...row,proconfig:[...row.proconfig,'join_collapse_limit=1']})));
  assert.deepEqual(await inspect(),priorProof);
  assert.deepEqual(await one('show join_collapse_limit'),priorLimit);
  assert.deepEqual(await snapshot(),before);
  const rejectedArgs=[id.owner,id.task,id.managerJob,id.package,'rejected-checkpoint-inspection'];
  const rejectedQuery='select project_retained_wip_capacity_inspect($1,$2,$3,$4,$5) r';
  await db.query('set role service_role');
  await assert.rejects(()=>db.query(rejectedQuery,rejectedArgs),/binding denied/);
  await db.query('reset role');
  const nestedSourceHash='9'.repeat(64);
  const nestedSourceOffer={kind:'authenticated-retained-wip-capacity',version:1,retainedWip:checkpoint,capacitySourceStateHash:nestedSourceHash};
  const nestedSourceAuthority={...authority,retainedCapacityEvidence:nestedSourceOffer,
   retainedCapacityAmendment:{version:'authenticated-retained-wip-capacity-v1',packageId:id.package,proposalId:'offer',capacitySourceStateHash:nestedSourceHash}};
  await db.query('begin');
  try{
   await db.query("update benchmark_lifecycle_proposals set checkpoint=$1 where id='offer'",[nestedSourceOffer]);
   await db.query('update benchmark_native_spending_approvals set developer_authority=$2 where id=$1',[id.approval,nestedSourceAuthority]);
   const nestedBefore=await snapshot();
   assert.deepEqual((await inspect()).source,proof.source);
   assert.deepEqual(await snapshot(),nestedBefore);
   const source=async()=>(await one('select project_org_retained_wip_capacity_source($1,$2) r',[id.managerJob,id.package])).r;
   for(const invalid of [
    {...nestedSourceOffer,version:2},
    {...nestedSourceOffer,retainedWip:{...checkpoint,grantId:randomUUID()}},
    {...nestedSourceOffer,capacitySourceStateHash:'0'.repeat(64)}
   ]){
    await db.query("update benchmark_lifecycle_proposals set checkpoint=$1 where id='offer'",[invalid]);
    assert.equal(await source(),null);
   }
   await db.query("update benchmark_lifecycle_proposals set checkpoint=$1 where id='offer'",[nestedSourceOffer]);
   for(const invalid of [
    {...nestedSourceAuthority,retainedCapacityAmendment:{...nestedSourceAuthority.retainedCapacityAmendment,packageId:randomUUID()}},
    {...nestedSourceAuthority,retainedCapacityAmendment:{...nestedSourceAuthority.retainedCapacityAmendment,proposalId:'stale-offer'}},
    {...nestedSourceAuthority,retainedCapacityEvidence:null}
   ]){
    await db.query('update benchmark_native_spending_approvals set developer_authority=$2 where id=$1',[id.approval,invalid]);
    assert.equal(await source(),null);
   }
   await db.query('update benchmark_native_spending_approvals set developer_authority=$2 where id=$1',[id.approval,nestedSourceAuthority]);
   assert.deepEqual(await source(),proof.source);
   // The new envelope handling must not silently reclassify a rejected WIP.
   await db.query('update agent_missions set detail=$2 where id=$1',[id.manager,'NATIVE_WIP_RECOVERY_DENIED: diagnostics do not identify unfinished same-task WIP']);
   assert.equal(await source(),null);
   const rejectedDetail='NATIVE_WIP_RECOVERY_DENIED: diagnostics do not identify unfinished same-task WIP';
   await db.query("update mission_assignments set result=jsonb_set(result,'{detail}',to_jsonb($2::text)) where id=$1",[id.managerJob,rejectedDetail]);
   const rejectedBefore=await snapshot();
   await db.query('set role service_role');
   const rejectedProof=(await one(rejectedQuery,rejectedArgs)).r;
   assert.deepEqual(rejectedProof.source,{...proof.source,inspectionKind:'rejected-checkpoint-inspection'});
   assert.equal(rejectedProof.lifecycle.approvalId,id.approval);
   assert.equal(rejectedProof.capacity.approvalId,id.approval);
   assert.deepEqual((await one(rejectedQuery,rejectedArgs)).r,rejectedProof);
   const denied=async(action,pattern)=>{await db.query('savepoint rejected_denial');try{await assert.rejects(action,pattern);}finally{await db.query('rollback to savepoint rejected_denial');await db.query('release savepoint rejected_denial');}};
   await denied(()=>db.query('select project_retained_wip_capacity_inspect($1,$2,$3,$4)',rejectedArgs.slice(0,4)),/binding denied/);
   await denied(()=>db.query(rejectedQuery,[...rejectedArgs.slice(0,4),'clean-capacity']),/binding denied/);
   await denied(()=>db.query(rejectedQuery,[randomUUID(),...rejectedArgs.slice(1)]),/binding denied/);
   await denied(()=>db.query('select project_org_retained_wip_capacity_source($1,$2,$3)',[id.managerJob,id.package,rejectedArgs[4]]),{code:'42501'});
   await db.query('reset role');
   await db.query('set role authenticated');
   await denied(()=>db.query(rejectedQuery,rejectedArgs),{code:'42501'});
   await db.query('reset role');
   assert.equal(await source(),null);
   assert.deepEqual(await snapshot(),rejectedBefore);
  }finally{await db.query('rollback');}
  assert.deepEqual(await snapshot(),before);
  // Independent SQL validation of the complete proposed resource position.
  // Deliberately no offer, decision, grant or dispatch is created in this test.
  await db.query(readFileSync('supabase/migrations/20261207032000_retained_wip_proposal_validation.sql','utf8'));
  const baseline='c'.repeat(40),release='d'.repeat(40),sourceHash='e'.repeat(64),packageHash='f'.repeat(64),contractHash='1'.repeat(64);
  const retained={...checkpoint,phase:'implementation',completedCheckpointSha:baseline};
  const latestReceipt={...receipt,run_id:102};
  const receiptHash=(await one("select encode(sha256(convert_to(project_canonical($1::jsonb),'UTF8')),'hex') hash",[latestReceipt])).hash;
  const failure={kind:'authenticated-clean-baseline',taskId:id.task,projectId:id.project,accountId:id.account,approvalId:id.approval,
   runId:'102',scopeHash:scope,baselineSha:baseline,releaseSha:release,sourceTreeSha:'3'.repeat(40),grantId:id.grant,
   receiptHash,accountingDigest:'4'.repeat(64),diagnosticsDigest:'5'.repeat(64),settledTokens:94788,
   admission:{code:'GATEWAY_ADMISSION_DENIED',runId:'102',jobId:103,requestHash:'6'.repeat(64),logDigest:'7'.repeat(64),
    reservationTokens:18885,inputTokens:15000,opaqueTokens:861,outputTokens:2000,protocolTokens:1024}};
  const dual={kind:'authenticated-retained-wip-capacity',version:1,retainedWip:retained,retainedDiagnosticsDigest:'8'.repeat(64),
   capacitySourceStateHash:sourceHash,latestFailure:failure};
  const binding={taskId:id.task,projectId:id.project,scopeHash:scope,baselineSha:baseline,contractHash};
  const position={cumulativeTokens:265000,developmentTokens:205000,developmentCalls:16,completionTokens:60000,completionCalls:4,
   assessmentTokens:60000,assessmentCalls:4,accountEncumberedTokens:94788,developmentConsumedCalls:8,committedMicrousd:'223274',
   outstandingMicrousd:'0',ceilingMicrousd:'3710000',expiresAt:Date.now()+1800000};
  const reserved=[21198,20000,18000,16000,15000,14000,13000,13865],actual=[16000,14000,13000,12000,11000,10000,9000,9788];
  const cap={packageId:id.package,taskId:id.task,approvalId:id.approval,accountId:id.account,failedRunId:'102',developmentContractHash:contractHash,
   packageContractHash:packageHash,scopeHash:scope,sourceStateHash:sourceHash,usage:{nativeTokens:94788,smartTokens:131063,calls:8},
   current:{developmentTokens:145000,packageTokens:205000,nativeCalls:12},limits:{developmentTokens:205000,completionTokens:60000},
   reserves:{completionTokens:60000,assessmentTokens:60000,completionCalls:4,assessmentCalls:4},
   bounds:{maxDevelopmentTokens:455902,maxPackageTokens:515902},pricing:{rateMicrousdPerToken:14,maxCeilingMicrousd:9000000,perCallMicrousd:1680000}};
  const lifecycle={authorityKind:'ordinary-developer',revoked:false,frozen:false,ownerId:id.owner,accountId:id.account,approvalId:id.approval,
   missionId:id.mission,binding,scope:{specification:'original'},acceptance:{original:true},snapshotHash:'9'.repeat(64),position,
   snapshot:{approval:{developer_authority:{checkpoint:retained}},task:{external:{receipt:latestReceipt,developerReleaseSha:release}},
    grants:[{id:id.grant,developer_approval_id:id.approval,account_id:id.account,mission_assignment_id:id.task,revoked_at:null}],
    calls:reserved.map((reserved_tokens,i)=>({id:String(i),reserved_tokens,actual_tokens:actual[i],state:'settled'}))}};
  const state={source:proof.source,capacity:cap,lifecycle};
  const resources={previousContractHash:contractHash,previousPackageHash:packageHash,developmentTokens:450000,developmentCalls:24,
   packageTokens:510000,reason:'Retain the exact attempt and all protected reserves.'};
  const plan={implementation:5,initialReview:3,repair:2,finalReview:3,flexibleCalls:3,maxReservation:21198,plannedCalls:13,
   plannedTokens:275574,availableCalls:16,availableTokens:318937,contingencyTokens:43363};
  const proposal={version:'lifecycle-owner-proposal-v1',kind:'proposal_not_authorization',guaranteedCompletion:false,binding,
   snapshotHash:lifecycle.snapshotHash,scope:lifecycle.scope,acceptance:lifecycle.acceptance,checkpointSha:retained.checkpointSha,
   currentPhase:'implementation',completed:[],remaining:['implementation','initial_review','repair','verification','final_review','do_completion','assessment','browser_delivery'],
   shortages:['nativeTokens','executionAuthority'],current:position,proposed:{cumulativeTokens:570000,developmentTokens:510000,developmentCalls:28,
    completionTokens:60000,completionCalls:4,assessmentTokens:60000,assessmentCalls:4,ceilingMicrousd:'7980000',expiresAt:position.expiresAt,
    windowStartsAt:'unchanged',durationSeconds:null},additions:{tokens:305000,developmentTokens:305000,nativeCalls:12,completionCalls:0,assessmentCalls:0,assessmentTokens:0},
   conservativeIncrementalMicrousd:'7756726',expiresAt:Date.now()+900000,
   evidence:[{source:'authenticated-retained-wip-capacity',sourceStateHash:sourceHash,packageId:id.package,checkpoint:dual,resources,plan,
    pricing:cap.pricing,protectedReserves:cap.reserves}]};
  const validate=async(values=[state,proposal,dual])=>(await one('select project_retained_wip_validate_proposal($1,$2,$3) r',values)).r;
  const validated=await validate();assert.equal(validated.ceilingMicrousd,7980000);assert.equal(validated.incrementalMicrousd,7756726);
  assert.deepEqual(validated.plan,plan);assert.deepEqual(validated.resources,resources);
  for(const mutate of [
   (s,p)=>p.proposed.developmentTokens++, (s,p)=>p.proposed.completionCalls--,
   (s,p)=>p.proposed.expiresAt++, (s,p)=>p.conservativeIncrementalMicrousd='1',
   (s,p)=>p.evidence[0].resources.packageTokens=515903,
   (s,p)=>p.evidence[0].plan.contingencyTokens++,
   (s,p)=>p.evidence[0].plan.finalReview=0,
   (s,p)=>p.evidence[0].resources.previousContractHash='0'.repeat(64),
   (s,p)=>p.evidence[0].checkpoint.latestFailure.receiptHash='0'.repeat(64),
   s=>s.capacity.bounds.maxDevelopmentTokens=449999,
   s=>s.lifecycle.snapshot.calls[0].state='reserved',
   s=>s.lifecycle.snapshot.calls[0].reserved_tokens=40000,
   s=>s.lifecycle.snapshot.calls[0].id=s.lifecycle.snapshot.calls[1].id,
   s=>s.lifecycle.snapshot.grants[0].revoked_at='2026-12-01',
   s=>s.lifecycle.snapshot.task.external.receipt.run_id=999,
   s=>s.lifecycle.snapshot.approval.developer_authority.checkpoint.checkpointSha='0'.repeat(40),
   s=>s.source.sourceMissionId=randomUUID(),
  ]){const values=JSON.parse(JSON.stringify([state,proposal,dual]));mutate(...values);
   await assert.rejects(()=>validate(values),/Retained proposal|remaining-stage plan|settled request inventory/);}
  for(const role of ['anon','authenticated','service_role']){await db.query('set role '+role);
   await assert.rejects(()=>validate(),{code:'42501'});await db.query('reset role');}
  assert.deepEqual(await snapshot(),before);
  // Exercise persistence separately from authority. The exact synthetic
  // snapshot above is passed only to the private helper by the test database
  // owner; production callers must pass the independently inspected state.
  await db.query(`
   alter table benchmark_lifecycle_proposals add column snapshot_hash text,add column fingerprint text,
    add column expires_at timestamptz,add column created_at timestamptz default now();
   create table project_events(project_id uuid,event text,data jsonb);
  `);
  await db.query(readFileSync('supabase/migrations/20261207051500_retained_wip_offer.sql','utf8'));
  const store=async(p=proposal,c=dual)=>(await one('select project_retained_wip_store_offer($1,$2,$3) r',[state,p,c])).r;
  const beforeOffer=await snapshot();
  const offered=await store();
  assert.equal(offered.owner_id,id.owner);assert.equal(offered.task_id,id.task);
  assert.equal(offered.project_id,id.project);assert.equal(offered.snapshot_hash,lifecycle.snapshotHash);
  assert.equal(offered.checkpoint.retainedWip.checkpointSha,retained.checkpointSha);
  assert.equal(offered.proposal.conservativeIncrementalMicrousd,'7756726');
  assert.match(offered.id,/^[a-f0-9]{64}$/);
  const afterOffer=await snapshot();
  for(const name of tables.filter(n=>n!=='benchmark_lifecycle_proposals'))assert.deepEqual(afterOffer[name],beforeOffer[name],name);
  assert.equal(afterOffer.benchmark_lifecycle_proposals.length,beforeOffer.benchmark_lifecycle_proposals.length+1);
  assert.equal((await one("select count(*)::int n from project_events where event='lifecycle_owner_approval_requested'")).n,1);
  assert.deepEqual(await store(),offered);
  assert.deepEqual(await store({...proposal,expiresAt:proposal.expiresAt-1000}),offered);
  const alternate=structuredClone(proposal);alternate.evidence[0].resources.reason='Another valid allocation rationale';
  await assert.rejects(()=>store(alternate),/existing undecided owner proposal/);
  await assert.rejects(()=>store({...proposal,id:'0'.repeat(64)}),/digest differs/);
  await assert.rejects(()=>store({...proposal,renewal:{}}),/must not add renewal/);
  for(const role of ['anon','authenticated','service_role']){
   await db.query('set role '+role);
   await assert.rejects(()=>store(),{code:'42501'});
   if(role!=='service_role')await assert.rejects(()=>db.query('select project_retained_wip_offer($1,$2,$3,$4,$5,$6)',[id.owner,id.task,id.managerJob,id.package,proposal,dual]),{code:'42501'});
   await db.query('reset role');
  }
  // An expired, previously rejected exact offer is not recreated.
  await db.query("insert into benchmark_lifecycle_decisions values($1,null,$2,'rejected')",[offered.id,id.owner]);
  await db.query("update benchmark_lifecycle_proposals set expires_at=now()-interval '1 second' where id=$1",[offered.id]);
  assert.equal((await store()).id,offered.id);
  assert.equal((await one("select count(*)::int n from project_events where event='lifecycle_owner_approval_requested'")).n,1);
  // Isolated transaction qualification, using the real SQL validation and
  // exact original attempt identities. The synthetic inspected position is
  // passed only by the test database owner to the private helper, never by
  // a service caller. This does not qualify the complete live route.
  await db.query(`
   alter table work_projects add column lease uuid,add column lease_until timestamptz,add column impediment text,
    add column detail text,add column updated_at timestamptz,add column token_allowance bigint default 1894000,
    add column max_missions int default 64,add column max_cycles int default 8;
   alter table project_work_packages add column contract jsonb,add column contract_hash text,add column token_limit bigint;
   alter table project_worker_contracts add column id uuid primary key,add column project_id uuid,add column package_id uuid,
    add column role text,add column contract jsonb,add column token_limit bigint;
   alter table mission_assignments add column available_at timestamptz,add column updated_at timestamptz;
   alter table agent_missions add column updated_at timestamptz;
   alter table agent_tasks add column updated_at timestamptz;
   alter table benchmark_native_spending_approvals alter column id set default gen_random_uuid(),
    add column repository text,add column model text,add column protocol_digest text,add column max_tokens bigint;
   alter table benchmark_execution_grants add column stopped_at timestamptz;
   create function developer_validate_limits(p_limits jsonb) returns boolean
 language plpgsql immutable set search_path=public as $limits$
 declare k text;
 begin
  if jsonb_typeof(p_limits) is distinct from 'object' then return false;end if;
  foreach k in array array['cumulativeTokens','developmentTokens','developmentCalls','completionTokens','completionCalls','assessmentTokens','assessmentCalls','durationSeconds'] loop
   if coalesce(p_limits->>k,'') !~ '^[0-9]{1,12}$' then return false;end if;
  end loop;
  foreach k in array array['perCallMicrousd','ceilingMicrousd'] loop
   if coalesce(p_limits->>k,'') !~ '^[0-9]{1,12}([.][0-9]{1,12})?$' then return false;end if;
  end loop;
 if (select count(*) from jsonb_object_keys(p_limits))<>10 then return false;end if;
 return (p_limits->>'cumulativeTokens')::bigint between 1 and 10000000
  and (p_limits->>'developmentTokens')::bigint between 1 and (p_limits->>'cumulativeTokens')::bigint
  and (p_limits->>'completionTokens')::bigint between 1 and (p_limits->>'developmentTokens')::bigint
  and (p_limits->>'assessmentTokens')::bigint between 1 and (p_limits->>'cumulativeTokens')::bigint
  and (p_limits->>'completionTokens')::bigint+(p_limits->>'assessmentTokens')::bigint<=(p_limits->>'cumulativeTokens')::bigint
  and (p_limits->>'developmentCalls')::bigint between 1 and 10000
  and (p_limits->>'completionCalls')::bigint between 1 and (p_limits->>'developmentCalls')::bigint
  and (p_limits->>'assessmentCalls')::bigint between 1 and 10000
  and (p_limits->>'perCallMicrousd')::numeric>0
  and (p_limits->>'ceilingMicrousd')::numeric>=(p_limits->>'perCallMicrousd')::numeric
  and (p_limits->>'durationSeconds')::bigint between 60 and 31536000;
 end $limits$;
  `);
  const priorContract={tokens:145000,instruction:'Preserved original worker instruction'};
  const priorPackage={tokens:205000,instruction:'Preserved original package instruction'};
  const hash=async v=>(await one("select encode(sha256(convert_to(project_canonical($1::jsonb),'UTF8')),'hex') h",[v])).h;
  const realContractHash=await hash(priorContract),realPackageHash=await hash(priorPackage);
  const contractId=randomUUID(),priorManagerDecision=randomUUID();
  await db.query("insert into project_worker_contracts values($1,$2,$3,$4,'development',$5,145000)",
   [priorManagerDecision,contractId,id.project,id.package,priorContract]);
  await db.query("update project_work_packages set contract=$2,contract_hash=$3,token_limit=205000 where id=$1",
   [id.package,priorPackage,realPackageHash]);
  const oldLimits={cumulativeTokens:265000,developmentTokens:205000,developmentCalls:16,completionTokens:60000,completionCalls:4,
   assessmentTokens:60000,assessmentCalls:4,perCallMicrousd:1680000,ceilingMicrousd:3710000,durationSeconds:86400};
  await db.query("update benchmark_native_spending_approvals set developer_authority=$2,repository='mfackrell/katie',model='gpt-5.3-codex',protocol_digest=$3,max_tokens=265000 where id=$1",
   [id.approval,{...authority,checkpoint:retained,limits:oldLimits},'a'.repeat(64)]);
  await db.query("update benchmark_lifecycle_proposals set checkpoint=$1 where id='offer'",[retained]);
  const decisionState=structuredClone(state),decisionProposal=structuredClone(proposal);
  decisionState.capacity.developmentContractHash=realContractHash;decisionState.capacity.packageContractHash=realPackageHash;
  decisionProposal.evidence[0].resources.previousContractHash=realContractHash;
  decisionProposal.evidence[0].resources.previousPackageHash=realPackageHash;
  const decisionOffer=(await one('select project_retained_wip_store_offer($1,$2,$3) r',[decisionState,decisionProposal,dual])).r;
  await db.query(readFileSync('supabase/migrations/20261207070000_retained_wip_owner_decision.sql','utf8'));
  const decide=async({owner=id.owner,task=id.task,choice='approved',qualified=release,evidence=dual,current=decisionState}={})=>
   (await one('select project_retained_wip_commit_decision($1,o,$2,$3,$4,$5,$6) r from benchmark_lifecycle_proposals o where o.id=$7',
     [current,owner,task,choice,qualified,evidence,decisionOffer.id])).r;
  const beforeDecision=await snapshot();
  for(const args of [{owner:randomUUID()},{task:randomUUID()},{choice:'invented'},{qualified:null},
   {evidence:{...dual,retainedDiagnosticsDigest:'0'.repeat(64)}},
   {current:{...decisionState,capacity:{...decisionState.capacity,bounds:{maxDevelopmentTokens:449999,maxPackageTokens:515902}}}}]){
   await assert.rejects(()=>decide(args),/Exact undecided|Fresh authenticated|Retained proposal/);
   assert.deepEqual(await snapshot(),beforeDecision);
  }
  for(const role of ['anon','authenticated','service_role']){
   await db.query('set role '+role);
   await assert.rejects(()=>decide(),{code:'42501'});
   if(role!=='service_role')await assert.rejects(()=>db.query('select project_retained_wip_decide($1,$2,$3,$4,$5,$6,$7,$8)',
    [id.owner,id.task,id.managerJob,id.package,decisionOffer.id,'approved',release,dual]),{code:'42501'});
   await db.query('reset role');
  }
  // Rejection is a decision only; verify that it cannot restore the pointer
  // or increase limits, then roll back the synthetic rejection.
  await db.query('begin');
  try{
   assert.equal((await decide({choice:'rejected'})).state,'rejected');
   const rejected=await snapshot();
   for(const name of tables.filter(n=>n!=='benchmark_lifecycle_decisions'))assert.deepEqual(rejected[name],beforeDecision[name],name);
  }finally{await db.query('rollback');}
  assert.deepEqual(await snapshot(),beforeDecision);
  // The expired execution window must be renewed in the exact same owner
  // resource decision, without changing the parent limits or attempt history.
  // Roll back this scenario before the existing unchanged-window test.
  await db.query('begin');
  try{
   await db.query(`
    alter table project_worker_contracts add column deadline timestamptz;
    alter table project_organization_nodes add column tools jsonb default '[]',add column completion_submission jsonb;
    alter table project_organization_authority add column created_at timestamptz,add column ceiling_microusd bigint,add column per_call_microusd bigint;
    alter table project_events add column id uuid default gen_random_uuid(),add column created_at timestamptz default now();
    alter table project_organization_decisions add column id uuid,add column project_id uuid;
    alter table work_projects add column progress_since timestamptz;
    create table project_execution_windows(id uuid primary key,project_id uuid,owner_id uuid,release_sha text,decision_id uuid,prior_cutoff timestamptz,cutoff timestamptz,prior_release_sha text,authorized_at timestamptz);
    create table project_organization_contract_changes(project_id uuid,node_id uuid,window_id uuid,prior_deadline timestamptz,deadline timestamptz,prior_tools jsonb,tools jsonb,prior_submission jsonb,transaction_id bigint);
   `);
   const expired=new Date(Date.now()-1000),priorCutoff=new Date(expired.getTime()-86400000),stamp=new Date(Date.now()-86401000),windowDecision=randomUUID();
   for(const table of ['work_projects','agent_missions','project_organization_nodes','project_work_packages','project_worker_contracts','benchmark_native_spending_approvals'])await db.query('update '+table+' set deadline=$1',[expired]);
   await db.query("update project_worker_contracts set contract=contract||'{\"estimate\":{\"seconds\":21600}}'::jsonb where id=$1",[contractId]);
   for(const [role,seconds] of [['compose',3600],['review',5400]])await db.query("insert into project_worker_contracts(decision_assignment,id,project_id,package_id,role,contract,token_limit,deadline) values($1,$2,$3,$4,$5,$6,20000,$7)",[priorManagerDecision,randomUUID(),id.project,id.package,role,{tokens:20000,estimate:{seconds}},expired]);
   await db.query("insert into project_organization_decisions(assignment_id,id,project_id) values($1,$2,$3)",[priorManagerDecision,windowDecision,id.project]);
   await db.query("insert into project_execution_windows values($1,$2,$3,$4,$5,$6,$7,$4,$8)",[id.approval,id.project,id.owner,release,windowDecision,priorCutoff,expired,stamp]);
   const financial={owner:id.owner,objectiveHash:(await one('select objective_hash from project_organization_authority')).objective_hash,ceilingMicrousd:300000000,perCallMicrousd:50000000,autonomousExecution:true,terms:{deadline:expired.toISOString(),limits:{modelTokens:1894000,codingJobs:8,missions:64}}};
   await db.query("update project_organization_authority set created_at=$1,ceiling_microusd=300000000,per_call_microusd=50000000",[stamp]);
   await db.query("insert into project_events(project_id,event,created_at,data) values($1,'organization_financial_authority',$2,$3)",[id.project,stamp,financial]);
   const renewedState=structuredClone(decisionState),renewedProposal=structuredClone(decisionProposal);
   const wp=(await one('select project_retained_wip_window_proof($1) proof',[renewedState.source])).proof;
   assert.equal(wp.minimumSeconds,30600);assert.equal(wp.priorCutoffMs,expired.getTime());
   renewedState.capacity.window=wp;renewedState.lifecycle.position.expiresAt=expired.getTime();
   renewedState.capacity.developmentContractHash=await hash((await one('select contract from project_worker_contracts where id=$1',[contractId])).contract);
   renewedProposal.current=structuredClone(renewedState.lifecycle.position);
   renewedProposal.evidence[0].resources.previousContractHash=renewedState.capacity.developmentContractHash;
   renewedProposal.evidence[0].window=wp;renewedProposal.shortages.push('time');
   Object.assign(renewedProposal.proposed,{windowStartsAt:'authenticated_commit',expiresAt:null,durationSeconds:86400});
   renewedProposal.expiresAt=Date.now()+900000;
   await db.query("update benchmark_lifecycle_proposals set expires_at=now()-interval '1 second' where id=$1",[decisionOffer.id]);
   await db.query('savepoint before_clean_renewal');
   const renewedOffer=(await one('select project_retained_wip_store_offer($1,$2,$3) r',[renewedState,renewedProposal,dual])).r;
   const wrong=structuredClone(renewedProposal);wrong.proposed.durationSeconds=172800;
   await db.query('savepoint wrong_window');
   await assert.rejects(()=>db.query('select project_retained_wip_validate_proposal($1,$2,$3)',[renewedState,wrong,dual]),/existing window/);
   await db.query('rollback to savepoint wrong_window');
   const renewed=(await one("select project_retained_wip_commit_decision($1,o,$2,$3,'approved',$4,$5) r from benchmark_lifecycle_proposals o where o.id=$6",[renewedState,id.owner,id.task,release,dual,renewedOffer.id])).r;
   const newWindow=await one('select * from project_execution_windows where id=$1',[renewed.approvalId]);
   assert.equal(newWindow.cutoff.getTime()-newWindow.authorized_at.getTime(),86400000);
   assert.equal(newWindow.prior_cutoff.getTime(),expired.getTime());
   assert.equal((await one('select deadline from work_projects where id=$1',[id.project])).deadline.getTime(),newWindow.cutoff.getTime());
   assert.equal((await one('select deadline from agent_missions where id=$1',[id.manager])).deadline.getTime(),expired.getTime());
   assert.equal((await one('select count(*)::int n from project_work_package_attempts')).n,1);
   assert.equal((await one('select token_allowance from work_projects where id=$1',[id.project])).token_allowance,'1894000');
   assert.equal((await one('select count(*)::int n from project_execution_windows')).n,2);
   await db.query('rollback to savepoint before_clean_renewal');
   // Exact rejected-successor transaction, using actual predecessor guards.
   // The disposable fixture supplies the authenticated GitHub/ledger evidence;
   // the real SQL owner decision must atomically restore the original mission,
   // expand only the displayed token limits and retain every original row.
   const workerId=randomUUID();
   await db.query(`
    alter table project_organization_nodes add column parent_id uuid,add column token_limit bigint,
     add column scope_paths jsonb,add column objective text,add column area text,add column management_contract jsonb,add column depth int;
    alter table project_organization_nodes alter column tools drop default;
    alter table project_organization_nodes alter column tools type text[] using ARRAY[]::text[];
    alter table project_organization_contract_changes alter column prior_tools type text[] using ARRAY[]::text[],
     alter column tools type text[] using ARRAY[]::text[],add column decision_id uuid;
    alter table project_organization_decisions add column node_id uuid,add column decision jsonb,add column created_at timestamptz default now();
    create table project_organization_exceptions(id uuid primary key,project_id uuid,origin_id uuid,owner_id uuid,
     reason text,detail text,status text,resolution text,created_at timestamptz);
    alter table project_work_packages add column worker_id uuid;
    alter table project_worker_contracts add column worker_id uuid;
    alter table mission_calls add column id uuid,add column lease uuid;
    create table project_hierarchy_recovery_receipts(authorization_id uuid,project_id uuid,cutoff timestamptz,
     transaction_id bigint,owner_id uuid,release_sha text,decision_id uuid,prior_cutoff timestamptz);
   `);
   await db.query("update project_organization_nodes set kind='project_director',token_limit=1894000 where id=$1",[id.principal]);
   await db.query("insert into project_organization_nodes(id,project_id,agent_id,kind,status,deadline,acceptance,parent_id,token_limit,tools) values($1,$2,$3,'worker','active',$4,'{}',$5,665720,ARRAY[]::text[])",[workerId,id.project,randomUUID(),expired,id.principal]);
   await db.query("update project_work_packages set worker_id=$1,token_limit=510000,contract=jsonb_set(contract,'{tokens}','510000') where id=$2",[workerId,id.package]);
   await db.query("update project_worker_contracts set worker_id=$1,token_limit=450000,contract=jsonb_set(contract,'{tokens}','450000') where id=$2",[workerId,contractId]);
   const newPackageHash=await hash((await one('select contract from project_work_packages where id=$1',[id.package])).contract);
   await db.query("update project_work_packages set contract_hash=$1 where id=$2",[newPackageHash,id.package]);
   const newContractHash=await hash((await one('select contract from project_worker_contracts where id=$1',[contractId])).contract);
   const priorLimits={...oldLimits,cumulativeTokens:570000,developmentTokens:510000,developmentCalls:28,ceilingMicrousd:7980000};
   const originalWip={...retained,approvedScope:{allowedPaths:['app/approved/page.tsx']}};
   await db.query("update benchmark_native_spending_approvals set max_tokens=570000,developer_authority=$1 where id=$2",[{...authority,checkpoint:originalWip,limits:priorLimits},id.approval]);
   const guardSource="CREATE OR REPLACE FUNCTION public.project_org_change_allowed(p_node uuid, p_project uuid, p_parent uuid, p_old_deadline timestamp with time zone, p_deadline timestamp with time zone, p_old_tools text[], p_tools text[])\n RETURNS boolean\n LANGUAGE sql\n STABLE SECURITY DEFINER\n SET search_path TO 'public', 'pg_temp'\nAS $function$\n select exists(\n  select 1 from project_organization_contract_changes c\n  left join project_execution_windows w on w.id=c.window_id and w.project_id=c.project_id\n  left join project_organization_decisions d on d.id=c.decision_id and d.project_id=c.project_id and d.node_id=p_parent\n  left join project_hierarchy_recovery_receipts r on r.authorization_id=c.window_id and r.project_id=c.project_id\n  where c.node_id=p_node and c.project_id=p_project and c.transaction_id=txid_current()\n    and c.prior_deadline=p_old_deadline and c.deadline=p_deadline\n    and c.prior_tools=p_old_tools and c.tools=p_tools\n    and (\n      (w.id is not null and w.cutoff=p_deadline and w.prior_cutoff=p_old_deadline and p_tools=p_old_tools)\n      or (w.id is not null and r.authorization_id=w.id and r.cutoff=p_deadline\n          and r.transaction_id=txid_current() and r.owner_id=w.owner_id and r.release_sha=w.release_sha\n          and r.decision_id=w.decision_id and r.prior_cutoff=w.prior_cutoff\n          and p_tools=p_old_tools)\n      or d.id is not null\n    )\n );\n$function$\n;\nCREATE OR REPLACE FUNCTION public.project_org_identity_guard()\n RETURNS trigger\n LANGUAGE plpgsql\n SET search_path TO 'public'\nAS $function$\nbegin\n if tg_op='DELETE' or (new.project_id,new.kind,new.scope_paths,new.objective,new.acceptance,new.area,new.management_contract)\n is distinct from (old.project_id,old.kind,old.scope_paths,old.objective,old.acceptance,old.area,old.management_contract)\n then raise exception 'Organizational identity and delegated authority are immutable'; end if;\n if (new.parent_id,new.agent_id,new.depth) is distinct from (old.parent_id,old.agent_id,old.depth) and current_user in ('service_role','anon','authenticated') then raise exception 'Reporting and leadership changes require a management decision';end if;\n if new.parent_id is distinct from old.parent_id and (not exists(select 1 from project_organization_nodes where id=new.parent_id and project_id=new.project_id and kind<>'worker') or exists(with recursive chain(id,parent_id) as(select id,parent_id from project_organization_nodes where id=new.parent_id union all select x.id,x.parent_id from project_organization_nodes x join chain c on x.id=c.parent_id) select 1 from chain where id=new.id)) then raise exception 'Circular or invalid reporting relationship';end if;\n if (new.deadline,new.tools) is distinct from (old.deadline,old.tools)\n and not project_org_change_allowed(old.id,old.project_id,old.parent_id,old.deadline,new.deadline,old.tools,new.tools)\n then raise exception 'Delegation amendment requires exact authenticated authorization';end if;\n if new.token_limit is distinct from old.token_limit and not (current_user not in ('service_role','anon','authenticated') and exists(select 1 from project_events e where e.project_id=old.project_id and e.event='research_resource_authorization' and e.data->>'transactionId'=txid_current()::text and exists(select 1 from jsonb_array_elements(e.data->'nodeChanges') x where x->'prior'=to_jsonb(old) and x->'next'=to_jsonb(new)))) and (current_user in ('service_role','anon','authenticated') or not exists(\n  select 1 from public.project_events e join public.project_organization_decisions d on d.id::text=e.data->>'decisionId'\n   and d.project_id=e.project_id and d.node_id=old.parent_id\n  where e.project_id=old.project_id and e.event='worker_allocation_rebalanced'\n   and e.data->>'nodeId'=old.id::text and e.data->>'parentId'=old.parent_id::text\n   and e.data->>'transactionId'=txid_current()::text\n   and e.data->'priorGrant'=to_jsonb(old) and e.data->'grant'=to_jsonb(new)\n   and e.data->>'assignmentId'=d.assignment_id::text))\n then raise exception 'Token allocation amendment requires its exact authenticated immutable receipt';end if;\n return new;\nend $function$\n";
   await db.query(guardSource);
   await db.query("create trigger fixture_org_identity before update or delete on project_organization_nodes for each row execute function project_org_identity_guard()");
   await db.query(readFileSync('supabase/migrations/20261208143000_retained_owner_reentry.sql','utf8').replace(/^BEGIN;\s*/,'').replace(/COMMIT;\s*$/,''));
   await db.query('savepoint unauthorized_node');
   await assert.rejects(()=>db.query("update project_organization_nodes set token_limit=token_limit+1 where id=$1",[workerId]),/Token allocation amendment/);
   await db.query('rollback to savepoint unauthorized_node');
   // Historical facts imported only in the isolated test database. The
   // actual existing owner transaction must bind the exact completed
   // escalation, preserve its row, and return it OPEN, never resolved.
   const escalationMission=randomUUID(),escalationJob=randomUUID(),escalationId=randomUUID(),exceptionId=randomUUID();
   const historicalAt=new Date(expired.getTime()-120000);
   await db.query("insert into agent_missions(id,project_id,project_kind,status,deadline,project_evidence,calls,routing_calls,actual_tokens,reserved_tokens) values($1,$2,'management','completed',$3,'{}',0,0,0,0)",[escalationMission,id.project,expired]);
   await db.query("insert into mission_assignments(id,mission_id,agent_id,role,job_key,status,attempts) values($1,$2,$3,'work','plan','completed',1)",[escalationJob,escalationMission,id.agent]);
   await db.query("insert into project_organization_exceptions values($1,$2,$3,$3,'resources','Historical exhausted worker allocation','owner_required',null,$4)",[exceptionId,id.project,id.principal,historicalAt]);
   await db.query("insert into project_organization_decisions(assignment_id,id,project_id,node_id,decision,created_at) values($1,$2,$3,$4,$5,$6)",[escalationJob,escalationId,id.project,id.principal,JSON.stringify([{action:'escalate',exceptionId}]),new Date(historicalAt.getTime()+1000)]);
   const handoff=(await one('select project_retained_wip_owner_exception_handoff($1,$2) v',[id.project,id.principal])).v;
   assert.equal(handoff.length,1);
   assert.equal(handoff[0].exception.id,exceptionId);assert.equal(handoff[0].escalation.decisionId,escalationId);
   assert.equal(handoff[0].exception.status,'owner_required');
   for(const role of ['anon','authenticated','service_role']){
    await db.query('savepoint private_exception_handoff');await db.query('set local role '+role);
    await assert.rejects(db.query('select project_retained_wip_owner_exception_handoff($1,$2)',[id.project,id.principal]),{code:'42501'});
    await db.query('rollback to savepoint private_exception_handoff');
   }
   await db.query('savepoint unrelated_escalation');
   await db.query("update project_organization_exceptions set reason='security' where id=$1",[exceptionId]);
   await assert.rejects(db.query('select project_retained_wip_owner_exception_handoff($1,$2)',[id.project,id.principal]),/separate exact authority/);
   await db.query('rollback to savepoint unrelated_escalation');
   const rejectedState=structuredClone(renewedState);
   rejectedState.source.inspectionKind='rejected-checkpoint-inspection';
   const priorPlan=structuredClone(plan);
   Object.assign(rejectedState.capacity,{current:{developmentTokens:450000,packageTokens:510000,nativeCalls:24},
    usage:{nativeTokens:140238,smartTokens:193274,calls:12,packageTokens:193274},
    remaining:{projectTokens:382628,parentTokens:422849,workerTokens:337059},commitments:{otherWorkerUnspentTokens:52333},
    rejectedReentry:{priorPlan,projectTokens:1894000,rootId:id.principal,rootTokens:1894000,workerId,workerTokens:665720,otherWorkerContractTokens:187720,otherChildTokens:0,otherPackageTokens:0,ownerExceptionHandoff:handoff},
    developmentContractHash:newContractHash,packageContractHash:newPackageHash});
   rejectedState.lifecycle.snapshot.approval.developer_authority.checkpoint=originalWip;
   Object.assign(rejectedState.lifecycle.position,{cumulativeTokens:570000,developmentTokens:510000,developmentCalls:28,developmentConsumedCalls:12,accountEncumberedTokens:140238,committedMicrousd:'348371',ceilingMicrousd:'7980000'});
   const latestReserved=[14740,15340,14858,17273],latestActual=[11000,11200,11500,11750],requests=[];
   for(let k=0;k<4;k++){
    const callId=randomUUID(),missionCallId=randomUUID();
    rejectedState.lifecycle.snapshot.calls.push({id:callId,legacy_mission_call_id:missionCallId,reserved_tokens:latestReserved[k],actual_tokens:latestActual[k],state:'settled'});
    await db.query('insert into mission_calls(job_id,id,lease) values($1,$2,$3)',[id.task,missionCallId,id.grant]);
    requests.push({callId,requestHash:String(k+1).repeat(64),reservationTokens:latestReserved[k],actualTokens:latestActual[k],inputTokens:latestReserved[k]-5120,opaqueTokens:0,outputTokens:4096,protocolTokens:1024});
   }
   const rejectedFailure={...failure,kind:'authenticated-rejected-checkpoint',version:1,settledTokens:140238,
    diagnostic:{kind:'rejected-retained-checkpoint-diagnostic',runId:failure.runId,releaseSha:release,baselineSha:baseline,retainedCheckpointSha:originalWip.checkpointSha,artifactSha256:'a'.repeat(64),diagnosticsDigest:'b'.repeat(64),unauthorized:[{status:' M',path:'app/approved/legacy.ts'}]},
    history:{code:'NATIVE_WIP_CHECKPOINT_DENIED',runId:failure.runId,jobId:103,logDigest:'c'.repeat(64),maxObservedReservation:17273,requests},
    settledCallIds:requests.map(r=>r.callId).sort()};
   delete rejectedFailure.admission;
   const rejectedDual={...dual,retainedWip:originalWip,latestFailure:rejectedFailure,lineage:{kind:'consumed-retained-owner-lineage',approvalId:id.approval,retainedCheckpointSha:originalWip.checkpointSha,lineageDigest:'d'.repeat(64)}};
   const nextWindow=(await one('select project_retained_wip_window_proof($1) proof',[rejectedState.source])).proof;
   rejectedState.capacity.window=nextWindow;
   const rejectedProposal=structuredClone(renewedProposal);
   rejectedProposal.current=structuredClone(rejectedState.lifecycle.position);
   Object.assign(rejectedProposal.proposed,{cumulativeTokens:632211,developmentTokens:572211,developmentCalls:32,ceilingMicrousd:'8850954'});
   Object.assign(rejectedProposal.additions,{tokens:62211,developmentTokens:62211,nativeCalls:4});
   rejectedProposal.conservativeIncrementalMicrousd='8502583';rejectedProposal.expiresAt=Date.now()+900000;
   const ev=rejectedProposal.evidence[0];
   Object.assign(ev,{checkpoint:rejectedDual,plan:priorPlan,window:nextWindow,currentDelegated:rejectedState.capacity.current,ownerExceptionHandoff:handoff,
    parentAmendment:{projectTokens:{current:1894000,proposed:1950309},root:{id:id.principal,current:1894000,proposed:1950309},worker:{id:workerId,current:665720,proposed:759931}}});
   Object.assign(ev.resources,{previousContractHash:newContractHash,previousPackageHash:newPackageHash,developmentTokens:512211,packageTokens:572211,developmentCalls:28});
   const deniedProposal=structuredClone(rejectedProposal);deniedProposal.evidence[0].parentAmendment.projectTokens.proposed++;
   await db.query('savepoint rejected_parent');
   await assert.rejects(()=>db.query('select project_retained_wip_validate_proposal($1,$2,$3)',[rejectedState,deniedProposal,rejectedDual]),/minimum parent adjustment/);
   await db.query('rollback to savepoint rejected_parent');
   const noAssessmentDelegation=structuredClone(rejectedProposal);noAssessmentDelegation.evidence[0].parentAmendment.worker.proposed=699931;
   await db.query('savepoint rejected_assessment_delegation');
   await assert.rejects(()=>db.query('select project_retained_wip_validate_proposal($1,$2,$3)',[rejectedState,noAssessmentDelegation,rejectedDual]),/minimum parent adjustment/);
   await db.query('rollback to savepoint rejected_assessment_delegation');
   const omittedHandoff=structuredClone(rejectedProposal);delete omittedHandoff.evidence[0].ownerExceptionHandoff;
   await db.query('savepoint omitted_handoff');
   await assert.rejects(db.query('select project_retained_wip_validate_proposal($1,$2,$3)',[rejectedState,omittedHandoff,rejectedDual]),/minimum parent adjustment/);
   await db.query('rollback to savepoint omitted_handoff');
   const beforeRejectedOffer=await snapshot();
   const reentryOffer=(await one('select project_retained_wip_store_offer($1,$2,$3) r',[rejectedState,rejectedProposal,rejectedDual])).r;
   const afterRejectedOffer=await snapshot();
   for(const name of tables.filter(n=>n!=='benchmark_lifecycle_proposals'))assert.deepEqual(afterRejectedOffer[name],beforeRejectedOffer[name],name);
   const decideReentry=choice=>one('select project_retained_wip_commit_decision($1,o,$2,$3,$4,$5,$6) r from benchmark_lifecycle_proposals o where o.id=$7',[rejectedState,id.owner,id.task,choice,release,rejectedDual,reentryOffer.id]).then(x=>x.r);
   const exceptionBefore=(await one('select to_jsonb(e) v from project_organization_exceptions e where id=$1',[exceptionId])).v;
   assert.deepEqual(exceptionBefore,handoff[0].exception);
   await db.query('savepoint rejected_handoff');
   assert.equal((await decideReentry('rejected')).state,'rejected');
   assert.deepEqual((await one('select to_jsonb(e) v from project_organization_exceptions e where id=$1',[exceptionId])).v,exceptionBefore);
   await db.query('rollback to savepoint rejected_handoff');
   await db.query('savepoint stale_handoff');
   await db.query("update project_organization_exceptions set detail=detail||' changed' where id=$1",[exceptionId]);
   await assert.rejects(decideReentry('approved'),/Historical owner escalation changed/);
   await db.query('rollback to savepoint stale_handoff');
   const reentry=await decideReentry('approved');
   assert.deepEqual((await one('select to_jsonb(e) v from project_organization_exceptions e where id=$1',[exceptionId])).v,{...exceptionBefore,status:'open'});
   const immutableHandoff=(await one("select data->'ownerExceptionHandoff' v from project_events where project_id=$1 and event='worker_resource_amended' and data->>'approvalId'=$2",[id.project,reentry.approvalId])).v;
   assert.deepEqual(immutableHandoff,handoff,'The original escalation and owner_required row remain in the existing immutable amendment receipt');
   assert.equal(reentry.state,'approved');
   assert.equal((await one('select token_allowance from work_projects where id=$1',[id.project])).token_allowance,'1950309');
   assert.equal((await one('select token_limit from project_organization_nodes where id=$1',[workerId])).token_limit,'759931');
   assert.equal((await one('select token_limit from project_organization_nodes where id=$1',[id.principal])).token_limit,'1950309');
   assert.equal((await one('select active_mission_id from work_projects where id=$1',[id.project])).active_mission_id,id.mission);
   assert.equal((await one('select count(*)::int n from project_work_package_attempts')).n,1);
   assert.equal((await one('select count(*)::int n from benchmark_execution_grants')).n,beforeRejectedOffer.benchmark_execution_grants.length);
   assert.equal((await one('select consumed_at from benchmark_native_spending_approvals where id=$1',[reentry.approvalId])).consumed_at,null);
   const afterRejectedDecision=await snapshot();
   for(const name of ['project_work_package_attempts','mission_calls','benchmark_budget_calls','benchmark_budget_accounts','project_organization_decisions'])
    assert.deepEqual(afterRejectedDecision[name],beforeRejectedOffer[name],name);
   console.log('REJECTED_RETAINED_OWNER_TRANSACTION_PASS: original task, authentic decision, exact resource and time changes, real immutable node guards, no grant or charge.');

  }finally{await db.query('rollback');}
  assert.deepEqual(await snapshot(),beforeDecision);
  const committed=await decide();
  assert.equal(committed.state,'approved');assert.notEqual(committed.approvalId,id.approval);
  const afterDecision=await snapshot();
  const row=(snap,name,uuid)=>snap[name].find(x=>x.v.id===uuid).v;
  const originalProject=row(beforeDecision,'work_projects',id.project),restoredProject=row(afterDecision,'work_projects',id.project);
  assert.equal(restoredProject.active_mission_id,id.mission);assert.equal(restoredProject.status,'running');
  for(const k of ['token_allowance','deadline','max_missions','max_cycles','approved_hash','approval_hash','objective','actor_id','chat_id'])
   assert.deepEqual(restoredProject[k],originalProject[k],k);
  assert.deepEqual(row(afterDecision,'agent_missions',id.manager),row(beforeDecision,'agent_missions',id.manager));
  assert.deepEqual(row(afterDecision,'mission_assignments',id.managerJob),row(beforeDecision,'mission_assignments',id.managerJob));
  assert.deepEqual(row(afterDecision,'benchmark_native_spending_approvals',id.approval),row(beforeDecision,'benchmark_native_spending_approvals',id.approval));
  const successor=row(afterDecision,'benchmark_native_spending_approvals',committed.approvalId);
  assert.equal(successor.previous_developer_approval_id,id.approval);assert.equal(successor.account_id,id.account);
  assert.equal(successor.task_id,id.task);assert.equal(successor.deadline,row(beforeDecision,'benchmark_native_spending_approvals',id.approval).deadline);
  assert.equal(successor.consumed_at,null);assert.deepEqual(successor.developer_authority.checkpoint,retained);
  assert.deepEqual(successor.developer_authority.retainedCapacityEvidence,dual);
  assert.equal(successor.developer_authority.limits.developmentTokens,510000);
  assert.equal(successor.developer_authority.limits.perCallMicrousd,1680000);
  assert.equal(successor.developer_authority.limits.durationSeconds,86400);
  assert.equal(row(afterDecision,'project_worker_contracts',contractId).token_limit,450000);
  assert.equal(row(afterDecision,'project_worker_contracts',contractId).decision_assignment,priorManagerDecision);
  assert.equal(row(afterDecision,'project_work_packages',id.package).token_limit,510000);
  assert.equal(row(afterDecision,'agent_tasks',id.task).status,'dispatching');
  assert.deepEqual(row(afterDecision,'agent_tasks',id.task).external.receipt,receipt);
  for(const name of ['project_work_package_attempts','project_organization_decisions','mission_calls','benchmark_budget_calls','benchmark_budget_accounts','project_organization_authority','project_organization_nodes'])
   assert.deepEqual(afterDecision[name],beforeDecision[name],name);
  assert.equal(afterDecision.benchmark_execution_grants.length,beforeDecision.benchmark_execution_grants.length);
  assert.equal(afterDecision.benchmark_native_spending_approvals.length,beforeDecision.benchmark_native_spending_approvals.length+1);
  await db.query('set role service_role');
  try{
   const replay=(await one('select project_retained_wip_decide($1,$2,$3,$4,$5,$6,$7,$8) r',
    [id.owner,id.task,id.managerJob,id.package,decisionOffer.id,'approved',release,dual])).r;
   assert.equal(replay.approvalId,committed.approvalId);
   await assert.rejects(()=>db.query('select project_retained_wip_decide($1,$2,$3,$4,$5,$6,$7,$8)',
    [id.owner,id.task,id.managerJob,id.package,decisionOffer.id,'rejected',null,null]),/already committed/);
  }finally{await db.query('reset role');}
  assert.deepEqual(await snapshot(),afterDecision);
  console.log('RETAINED_WIP_INSPECTION_PASS: exact read-only source and prior decisions, no lease, no paid inference, unchanged canonical bindings, wrong identities, new calls, decisions, contracts, outstanding reservations and replays denied');
 }finally{await db?.end().catch(()=>{});if(started)run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);rmSync(root,{recursive:true,force:true});}
});
