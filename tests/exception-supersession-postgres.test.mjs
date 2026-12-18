import test from 'node:test';
import assert from 'node:assert/strict';
import {startCluster,installFixture,applyMigration,migrations,one,scalar,id,hex,functionAccess,installedCode,asRole,seedProject,addNode,lease}
 from './helpers/controller-hygiene-postgres.mjs';

// Organization exceptions that later events have already answered are closed
// deterministically, each closure citing the evidence row; a row without later
// evidence, and every dependency, security and objective row, stays open.
test('superseded organization exceptions close with cited evidence; current blockers and protected reasons stay open',{timeout:170000},async()=>{
 const cluster=await startCluster('katie-exception-supersession-');
 try{
  const db=await cluster.connect();
  await installFixture(db);
  const warnings=[];db.on('notice',notice=>{if(notice.severity==='WARNING')warnings.push(notice.message);});
  const minutes=n=>n*60;
  const exception=async(p,origin,reason,detail,minutesAgo,options={})=>{
   const e=options.id??id();
   await db.query(`insert into project_organization_exceptions(id,project_id,origin_id,owner_id,reason,detail,status,created_at)
    values($1,$2,$3,$4,$5,$6,$7,now()-make_interval(secs=>$8))`,
    [e,p.project,origin,options.owner??p.director,reason,detail,options.status??'open',minutes(minutesAgo)]);
   return e;
  };
  const mission=async(p,status='running')=>{
   const m=id();await db.query("insert into agent_missions(id,project_id,status,project_kind,created_at) values($1,$2,$3,'development',now()-interval '3 hours')",[m,p.project,status]);return m;
  };
  // An assignment of the node inside a mission of the project.
  const assignment=async(p,m,node,options={})=>{
   const j=id();
   await db.query(`insert into mission_assignments(id,mission_id,role,status,attempts,result,detail,created_at,updated_at,heartbeat_at)
    values($1,$2,$3,$4,$5,$6,$7,now()-make_interval(secs=>$8),now()-make_interval(secs=>$9),
     case when $10::double precision is null then null else now()-make_interval(secs=>$10) end)`,
    [j,m,options.role??'work',options.status??'completed',options.attempts??1,
     options.result===undefined?{output:'Completed work.'}:options.result,options.detail??null,
     minutes(options.createdMinutesAgo??90),minutes(options.updatedMinutesAgo??20),
     options.heartbeatMinutesAgo==null?null:minutes(options.heartbeatMinutesAgo)]);
   await db.query("insert into project_organization_assignments(assignment_id,node_id,created_at) values($1,$2,now()-interval '90 minutes')",[j,node]);
   if(options.task)await db.query("insert into agent_tasks(id,status,external) values($1,'blocked','{}')",[j]);
   return j;
  };
  const approval=async(p,task)=>{
   const a=id();
   await db.query("insert into benchmark_native_spending_approvals(id,task_id,project_id,owner_id,deadline,developer_authority,created_at) values($1,$2,$3,$4,now()+interval '1 day','{}',now()-interval '100 minutes')",[a,task,p.project,p.owner]);
   return a;
  };
  const event=async(p,name,data,minutesAgo)=>scalar(db,
   'insert into project_events(project_id,event,data,created_at) values($1,$2,$3,now()-make_interval(secs=>$4)) returning id',[p.project,name,data,minutes(minutesAgo)]);
  const proposal=async(p,owner=p.owner)=>{
   const offered=(id()+id()).replaceAll('-','');
   await db.query("insert into benchmark_lifecycle_proposals(id,owner_id,task_id,project_id,created_at,expires_at) values($1,$2,$3,$4,now()-interval '2 hours',now()+interval '3 days')",[offered,owner,id(),p.project]);
   return offered;
  };
  const decide=(offered,owner,decision,minutesAgo)=>db.query(
   'insert into benchmark_lifecycle_decisions(proposal_id,owner_id,decision,created_at) values($1,$2,$3,now()-make_interval(secs=>$4))',[offered,owner,decision,minutes(minutesAgo)]);
  const row=async e=>one(db,'select status,resolution from project_organization_exceptions where id=$1',[e]);
  const supersede=project=>asRole(db,'service_role',()=>scalar(db,'select project_org_supersede_exceptions($1)',[project]));
  const supersededEvents=async project=>(await db.query("select data from project_events where project_id=$1 and event='exceptions_superseded' order by created_at,id",[project])).rows.map(r=>r.data);
  const unresolved=project=>scalar(db,"select count(*)::int from project_organization_exceptions where project_id=$1 and status<>'resolved'",[project]);
  const stamp=value=>new Date(value).toISOString().replace('Z','');
  const failAssignment=(j,detail)=>db.query("update mission_assignments set status='failed',detail=$2,updated_at=now() where id=$1",[j,detail]);

  // Before the correction every repeated failure of the same worker adds one more identical open row.
  const repeated=await seedProject(db),repeatedMission=await mission(repeated,'blocked');
  const repeatedJob=await assignment(repeated,repeatedMission,repeated.worker,{status:'running',result:null});
  await failAssignment(repeatedJob,'Independent workflow tests blocked completion.');
  await db.query("update mission_assignments set status='running' where id=$1",[repeatedJob]);
  await failAssignment(repeatedJob,'Independent workflow tests blocked completion.');
  assert.equal(await unresolved(repeated.project),2,'Before the correction identical failure rows accumulate');
  const [firstRepeated,secondRepeated]=(await db.query('select id from project_organization_exceptions where project_id=$1 order by created_at,id',[repeated.project])).rows.map(r=>r.id);

  const outcomeAccess=await functionAccess(db,'project_org_worker_outcome()'),scheduleAccess=await functionAccess(db,'project_org_schedule(uuid,uuid)');
  await applyMigration(db,migrations.supersession);
  assert.deepEqual(await functionAccess(db,'project_org_worker_outcome()'),outcomeAccess,'The patched outcome trigger keeps its rights, configuration and access');
  assert.deepEqual(await functionAccess(db,'project_org_schedule(uuid,uuid)'),scheduleAccess,'The patched scheduler keeps its rights, configuration and access');
  // The migration runner may apply a file twice: the second application must succeed and change nothing.
  const installed=await installedCode(db);
  await applyMigration(db,migrations.supersession);
  assert.deepEqual(await installedCode(db),installed,'Applying the migration again changes nothing');
  assert.equal(await unresolved(repeated.project),2,'Installing the function closes nothing by itself');

  // One project that holds every rule and its negatives. Times are minutes before now.
  const p=await seedProject(db),m=await mission(p,'blocked');
  const manager=await addNode(db,p.project,p.director,'manager'),below=await addNode(db,p.project,manager,'worker');
  const w=[];for(let i=0;i<12;i++)w.push(await addNode(db,p.project,p.director,'worker'));
  const otherHash=hex('c',64),open={},closed={};
  await db.query('begin');
  // Arrange the history without firing the outcome or claim triggers.
  await db.query('set local session_replication_role=replica');

  // R1: only the newest of an identical group can stay open, whatever the reason.
  closed.r1a=await exception(p,w[1],'routine','Build failed twice.',60);
  closed.r1b=await exception(p,w[1],'routine','Build failed twice.',50);
  open.r1newest=await exception(p,w[1],'routine','Build failed twice.',40);
  open.r1different=await exception(p,w[1],'routine','A different failure.',45);
  open.r1otherOrigin=await exception(p,w[0],'routine','Build failed twice.',55);
  closed.dependencyOld=await exception(p,p.director,'dependency','Waiting for the payments service.',60);
  open.dependencyNewest=await exception(p,p.director,'dependency','Waiting for the payments service.',30);
  closed.securityOld=await exception(p,p.director,'security','Credential rotation pending.',60);
  open.securityNewest=await exception(p,p.director,'security','Credential rotation pending.',30);
  closed.objectiveOld=await exception(p,manager,'objective','Management session failed twice; saved decisions and charges retained.',60);
  open.objectiveNewest=await exception(p,manager,'objective','Management session failed twice; saved decisions and charges retained.',30);

  // R2: the worker that raised a routine row later completed really executed work.
  closed.r2=await exception(p,w[2],'routine','Unit tests failed.',30);
  const done=await assignment(p,m,w[2],{updatedMinutesAgo:20});
  open.r2completedBefore=await exception(p,w[3],'routine','Unit tests failed.',30);
  await assignment(p,m,w[3],{updatedMinutesAgo:40});
  open.r2neverExecuted=await exception(p,w[4],'routine','Unit tests failed.',30);
  await assignment(p,m,w[4],{updatedMinutesAgo:20,attempts:0});
  open.r2withoutResult=await exception(p,w[5],'routine','Unit tests failed.',30);
  await assignment(p,m,w[5],{updatedMinutesAgo:20,result:null});
  open.r2managerOrigin=await exception(p,manager,'routine','Component is not certifiable.',30,{owner:manager});
  await assignment(p,m,manager,{updatedMinutesAgo:20});
  closed.r2heartbeat=await exception(p,w[6],'routine','Unit tests failed.',30);
  const doneByHeartbeat=await assignment(p,m,w[6],{updatedMinutesAgo:40,heartbeatMinutesAgo:20});
  open.securityDespiteProgress=await exception(p,w[2],'security','Secret scanning reported a finding.',30);

  // R3: the worker's native task was claimed for dispatch again under a committed approval.
  closed.r3=await exception(p,w[7],'routine','Native run stopped.',30);
  const task=await assignment(p,m,w[7],{status:'failed',task:true}),taskApproval=await approval(p,task);
  const claim=await event(p,'developer_native_dispatch_claimed',{taskId:task,approvalId:taskApproval,releaseSha:hex('d',40)},10);
  open.r3currentBlocker=await exception(p,w[7],'routine','Native run stopped again.',5);
  open.objectiveDespiteRetry=await exception(p,w[7],'objective','The delegated objective cannot be met.',30);
  open.r3claimBefore=await exception(p,w[8],'routine','Native run stopped.',30);
  const earlierTask=await assignment(p,m,w[8],{status:'failed',task:true});
  await event(p,'developer_native_dispatch_claimed',{taskId:earlierTask,approvalId:await approval(p,earlierTask)},40);
  open.r3unknownApproval=await exception(p,w[9],'routine','Native run stopped.',30);
  await event(p,'developer_native_dispatch_claimed',{taskId:await assignment(p,m,w[9],{status:'failed',task:true}),approvalId:id()},10);
  open.r3otherTask=await exception(p,w[10],'routine','Native run stopped.',30);
  await approval(p,await assignment(p,m,w[10],{status:'failed',task:true}));
  open.r3taskCreatedLater=await exception(p,w[11],'routine','Native run stopped.',30);
  const laterTask=await assignment(p,m,w[11],{status:'failed',task:true,createdMinutesAgo:20});
  await event(p,'developer_native_dispatch_claimed',{taskId:laterTask,approvalId:await approval(p,laterTask)},10);

  // R4: the owner committed an authorization after a resources/authority row.
  closed.r4resources=await exception(p,w[1],'resources','Native work cannot fit delegated capacity.',30);
  closed.r4authority=await exception(p,p.director,'authority','Owner authority is required.',30,{status:'owner_required'});
  const approvedProposal=await proposal(p);await decide(approvedProposal,p.owner,'approved',20);
  closed.r4afterDecision=await exception(p,w[1],'resources','Package exposure exceeded delegated capacity.',15);
  const authorityEvent=await event(p,'organization_financial_authority',{ceilingMicrousd:'300000000'},8);
  open.r4currentBlocker=await exception(p,w[1],'resources','Delegated capacity is exhausted again.',2);
  await decide(await proposal(p),p.owner,'rejected',1);
  await decide(await proposal(p,id()),p.owner,'approved',1);
  const foreign=await seedProject(db);
  await decide(await proposal(foreign),foreign.owner,'approved',1);
  const foreignException=await exception(foreign,foreign.worker,'resources','Another project needs capacity.',30);

  // R5: the approved scope hash was granted to the origin, or below it, after the row.
  closed.r5=await exception(p,w[2],'scope','Paths outside the delegated scope are required.',30);
  await db.query('insert into project_organization_scope_grants(node_id,scope_hash,paths) values($1,$2,$3)',[w[2],p.scope,['app/']]);
  const approvalEvent=await event(p,'approve',{approval_hash:p.scope,previous_status:'awaiting_approval'},25);
  closed.r5subtree=await exception(p,manager,'scope','The directorate needs more paths.',30,{owner:manager});
  await db.query('insert into project_organization_scope_grants(node_id,scope_hash,paths) values($1,$2,$3)',[below,p.scope,['lib/']]);
  closed.r5grantDecision=await exception(p,w[3],'scope','Paths outside the delegated scope are required.',15);
  await db.query('insert into project_organization_scope_grants(node_id,scope_hash,paths) values($1,$2,$3)',[w[3],p.scope,['tests/']]);
  const grantDecision=await scalar(db,`insert into project_organization_decisions(project_id,node_id,assignment_id,decision,created_at)
   values($1,$2,$3,$4,now()-interval '12 minutes') returning id`,[p.project,p.director,id(),JSON.stringify([{action:'grant_scope',nodeId:w[3],paths:['tests/']}])]);
  open.r5grantWithoutLaterProof=await exception(p,w[4],'scope','Paths outside the delegated scope are required.',15);
  await db.query('insert into project_organization_scope_grants(node_id,scope_hash,paths) values($1,$2,$3)',[w[4],p.scope,['docs/']]);
  open.r5otherHash=await exception(p,w[5],'scope','Paths outside the delegated scope are required.',30);
  await db.query('insert into project_organization_scope_grants(node_id,scope_hash,paths) values($1,$2,$3)',[w[5],otherHash,['app/']]);
  open.r5noGrantOnOrigin=await exception(p,w[6],'scope','Paths outside the delegated scope are required.',30);

  // R6: a row that only restates other exceptions closes once all of them are resolved.
  closed.r6=await exception(p,manager,'routine',`Owned open exceptions ${closed.r1a}, ${closed.r2.toUpperCase()} remain unresolved.`,3,{owner:manager});
  closed.r6chain=await exception(p,manager,'routine',`Still open: ${closed.r6}.`,2,{owner:manager});
  open.r6quotesOpenRow=await exception(p,manager,'routine',`Exceptions ${closed.r1b} and ${open.r1newest} remain.`,3,{owner:manager});
  open.r6objective=await exception(p,manager,'objective',`See ${closed.r1a}.`,3,{owner:manager});
  open.r6foreign=await exception(p,manager,'routine',`See ${foreignException}.`,3,{owner:manager});
  const selfQuoting=id();open.r6self=await exception(p,manager,'routine',`This is exception ${selfQuoting}.`,3,{owner:manager,id:selfQuoting});
  await db.query('commit');

  const protectedTables=['benchmark_native_spending_approvals','benchmark_lifecycle_proposals','benchmark_lifecycle_decisions','mission_assignments','agent_tasks','agent_missions',
   'project_organization_nodes','project_organization_scope_grants','project_organization_decisions','project_organization_assignments','work_projects'];
  const snapshot=async tables=>{
   const saved={};
   for(const t of tables)saved[t]=(await db.query(`select to_jsonb(x) value from ${t} x order by to_jsonb(x)::text`)).rows.map(r=>r.value);
   return saved;
  };
  const authorityBefore=await snapshot(protectedTables),total=Object.keys(open).length+Object.keys(closed).length;
  assert.equal(await unresolved(p.project),total);

  assert.equal(await supersede(p.project),Object.keys(closed).length,'The function returns the number of rows it closed');
  for(const [name,e] of Object.entries(open)){
   const saved=await row(e);
   assert.notEqual(saved.status,'resolved',name+' has no later evidence, or a protected reason, and stays unresolved');
   assert.equal(saved.resolution,null,name+' keeps no resolution');
  }
  for(const [name,e] of Object.entries(closed))assert.equal((await row(e)).status,'resolved',name+' is superseded');
  const cites=async(e,pattern)=>assert.match((await row(e)).resolution,pattern);
  await cites(closed.r1a,new RegExp(`^superseded:R1 duplicate; evidence exception ${open.r1newest} at \\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z$`));
  await cites(closed.r1b,new RegExp(`^superseded:R1 duplicate; evidence exception ${open.r1newest} at `));
  await cites(closed.dependencyOld,new RegExp(`^superseded:R1 duplicate; evidence exception ${open.dependencyNewest} at `));
  await cites(closed.securityOld,new RegExp(`^superseded:R1 duplicate; evidence exception ${open.securityNewest} at `));
  await cites(closed.objectiveOld,new RegExp(`^superseded:R1 duplicate; evidence exception ${open.objectiveNewest} at `));
  await cites(closed.r2,new RegExp(`^superseded:R2 origin progressed; evidence assignment ${done} completed at `));
  await cites(closed.r2heartbeat,new RegExp(`^superseded:R2 origin progressed; evidence assignment ${doneByHeartbeat} completed at `));
  await cites(closed.r3,new RegExp(`^superseded:R3 retried; evidence dispatch claim event ${claim} at [^ ]+ under approval ${taskApproval}$`));
  await cites(closed.r4resources,new RegExp(`^superseded:R4 owner authorization; evidence approved lifecycle decision on proposal ${approvedProposal} at `));
  await cites(closed.r4authority,new RegExp(`^superseded:R4 owner authorization; evidence approved lifecycle decision on proposal ${approvedProposal} at `));
  await cites(closed.r4afterDecision,new RegExp(`^superseded:R4 owner authorization; evidence financial authority event ${authorityEvent} at `));
  await cites(closed.r5,new RegExp(`^superseded:R5 scope granted; evidence scope grant node ${w[2]} hash ${p.scope}; scope approval event ${approvalEvent} at `));
  await cites(closed.r5subtree,new RegExp(`^superseded:R5 scope granted; evidence scope grant node ${below} hash ${p.scope}; scope approval event ${approvalEvent} at `));
  await cites(closed.r5grantDecision,new RegExp(`^superseded:R5 scope granted; evidence scope grant node ${w[3]} hash ${p.scope}; grant decision ${grantDecision} at `));
  await cites(closed.r6,new RegExp(`^superseded:R6 meta; evidence quoted exceptions all resolved: ${[closed.r1a,closed.r2].sort().join(', ')}$`));
  await cites(closed.r6chain,new RegExp(`^superseded:R6 meta; evidence quoted exceptions all resolved: ${closed.r6}$`));
  // The cited evidence time is the evidence row's own time.
  const heartbeat=await scalar(db,'select heartbeat_at from mission_assignments where id=$1',[doneByHeartbeat]);
  assert.ok((await row(closed.r2heartbeat)).resolution.includes(stamp(heartbeat).slice(0,19)),'The completion time is the later of update and heartbeat');

  // One event per run that closed something: which rows, under which rule, on which evidence.
  const [record,...extra]=await supersededEvents(p.project);
  assert.equal(extra.length,0);
  assert.equal(record.count,Object.keys(closed).length);
  assert.deepEqual(record.rules,{R1:5,R2:2,R3:1,R4:3,R5:3,R6:2});
  assert.equal(record.remainingUnresolved,Object.keys(open).length);
  assert.deepEqual(record.closed.map(c=>c.id).sort(),Object.values(closed).sort());
  const recorded=Object.fromEntries(record.closed.map(c=>[c.id,c]));
  assert.deepEqual([recorded[closed.r1a].rule,recorded[closed.r1a].evidence.kind,recorded[closed.r1a].evidence.id],['R1','exception',open.r1newest]);
  assert.deepEqual([recorded[closed.r2].rule,recorded[closed.r2].evidence.id],['R2',done]);
  assert.deepEqual([recorded[closed.r3].rule,recorded[closed.r3].evidence.id,recorded[closed.r3].evidence.approvalId],['R3',claim,taskApproval]);
  assert.deepEqual([recorded[closed.r4authority].rule,recorded[closed.r4authority].evidence.kind,recorded[closed.r4authority].evidence.id],['R4','lifecycle_decision',approvedProposal]);
  assert.deepEqual([recorded[closed.r4afterDecision].evidence.kind,recorded[closed.r4afterDecision].evidence.id],['financial_authority_event',authorityEvent]);
  assert.deepEqual([recorded[closed.r5grantDecision].rule,recorded[closed.r5grantDecision].evidence.proof,recorded[closed.r5grantDecision].evidence.nodeId],['R5','grant_decision',w[3]]);
  assert.deepEqual([recorded[closed.r6chain].rule,recorded[closed.r6chain].evidence.ids],['R6',[closed.r6]]);
  assert.deepEqual(await snapshot(protectedTables),authorityBefore,'No approval, decision, proposal, assignment, task, grant or project row is touched');
  assert.equal((await row(foreignException)).status,'open','Another project is not touched');

  // Idempotent: nothing more to close, no second event, no row rewritten.
  const settled=await snapshot(['project_organization_exceptions','project_events']);
  assert.equal(await supersede(p.project),0);
  assert.deepEqual(await snapshot(['project_organization_exceptions','project_events']),settled);
  assert.equal(await supersede(null),0);
  assert.equal(await supersede(id()),0,'An unknown project closes nothing');

  // An owner authorization of another project, a rejection, or an approval by someone other than the proposal's owner answers nothing.
  assert.equal(await supersede(foreign.project),1,'The foreign project is answered only by its own approved decision');
  const unanswered=await seedProject(db);
  const waiting=await exception(unanswered,unanswered.worker,'resources','Capacity is required.',30);
  await decide(await proposal(unanswered),unanswered.owner,'rejected',5);
  await decide(await proposal(unanswered,id()),unanswered.owner,'approved',5);
  assert.equal(await supersede(unanswered.project),0);
  assert.equal((await row(waiting)).status,'open');

  // Scope rows need the project's approved hash to be the approved one, and accept an owner ratification as proof.
  const ratified=await seedProject(db),ratifiedScope=await exception(ratified,ratified.worker,'scope','More paths are required.',30);
  await db.query('insert into project_organization_scope_grants(node_id,scope_hash,paths) values($1,$2,$3)',[ratified.worker,ratified.scope,['app/']]);
  const ratification=await scalar(db,"insert into project_scope_ratification_approvals(project_id,scope_hash,approved_at) values($1,$2,now()-interval '10 minutes') returning proposal_id",[ratified.project,ratified.scope]);
  assert.equal(await supersede(ratified.project),1);
  assert.match((await row(ratifiedScope)).resolution,new RegExp(`^superseded:R5 scope granted; evidence scope grant node ${ratified.worker} hash ${ratified.scope}; scope ratification ${ratification} at `));
  const unapproved=await seedProject(db,{approvalHash:otherHash}),unapprovedScope=await exception(unapproved,unapproved.worker,'scope','More paths are required.',30);
  await db.query('insert into project_organization_scope_grants(node_id,scope_hash,paths) values($1,$2,$3)',[unapproved.worker,unapproved.scope,['app/']]);
  await event(unapproved,'approve',{approval_hash:unapproved.scope},10);
  assert.equal(await supersede(unapproved.project),0,'A scope awaiting re-approval proves nothing');
  assert.equal((await row(unapprovedScope)).status,'open');

  // Hygiene never breaks its caller: on an internal failure nothing is closed and nothing is raised.
  const fragile=await seedProject(db),fragileMission=await mission(fragile);
  const fragileRow=await exception(fragile,fragile.worker,'routine','Unit tests failed.',30);
  await assignment(fragile,fragileMission,fragile.worker,{updatedMinutesAgo:20});
  await db.query('alter table project_scope_ratification_approvals rename to project_scope_ratification_approvals_absent');
  warnings.length=0;
  assert.equal(await supersede(fragile.project),0);
  assert.equal((await row(fragileRow)).status,'open','A failed run leaves every row as it was');
  assert.equal((await supersededEvents(fragile.project)).length,0);
  assert.ok(warnings.some(text=>text.includes('closed nothing')),'The failure is reported as a warning');
  await db.query('alter table project_scope_ratification_approvals_absent rename to project_scope_ratification_approvals');
  assert.equal(await supersede(fragile.project),1);

  // Access: the service may call it; the public API roles may not.
  for(const role of ['anon','authenticated'])await assert.rejects(asRole(db,role,()=>db.query('select project_org_supersede_exceptions($1)',[p.project])),{code:'42501'});
  assert.deepEqual(await one(db,"select prosecdef,proconfig from pg_proc where oid='project_org_supersede_exceptions(uuid)'::regprocedure"),{prosecdef:true,proconfig:['search_path=public, pg_temp']});

  // Call site: the top of organization scheduling, before any management turn can be created.
  const scheduled=await seedProject(db),scheduledMission=await mission(scheduled);
  const stale=await exception(scheduled,scheduled.worker,'routine','Unit tests failed.',30);
  await assignment(scheduled,scheduledMission,scheduled.worker,{updatedMinutesAgo:20});
  await db.query('update work_projects set active_mission_id=$2 where id=$1',[scheduled.project,scheduledMission]);
  const scheduledLease=await lease(db,scheduled.project);
  assert.equal(await asRole(db,'service_role',()=>scalar(db,'select project_org_schedule($1,$2)',[scheduled.project,scheduledLease])),null);
  assert.equal((await row(stale)).status,'resolved','Scheduling supersedes before it looks for management work');
  assert.equal((await supersededEvents(scheduled.project)).length,1);
  assert.equal(await scalar(db,"select count(*)::int from agent_missions where project_id=$1 and project_kind='management'",[scheduled.project]),0);

  // Call site: a worker assignment fails again. The new row closes the older identical ones in the same statement.
  const elsewhere=await addNode(db,repeated.project,repeated.director,'worker');
  const sameTextOtherOrigin=await exception(repeated,elsewhere,'routine','Independent workflow tests blocked completion.',30);
  await db.query("update project_organization_nodes set decision_needed=false where project_id=$1",[repeated.project]);
  await db.query("update mission_assignments set status='running' where id=$1",[repeatedJob]);
  await failAssignment(repeatedJob,'Independent workflow tests blocked completion.');
  const newest=await scalar(db,"select id from project_organization_exceptions where project_id=$1 and origin_id=$2 and status='open'",[repeated.project,repeated.worker]);
  assert.ok(newest&&![firstRepeated,secondRepeated].includes(newest),'The newest row is kept open');
  for(const older of [firstRepeated,secondRepeated])await cites(older,new RegExp(`^superseded:R1 duplicate; evidence exception ${newest} at `));
  assert.equal((await row(sameTextOtherOrigin)).status,'open','Another origin with the same text is a different exception');
  assert.equal(await unresolved(repeated.project),2);
  const [sourceRecord,...sourceExtra]=await supersededEvents(repeated.project);
  assert.equal(sourceExtra.length,0);
  assert.deepEqual([sourceRecord.count,sourceRecord.rules,sourceRecord.remainingUnresolved,sourceRecord.closed.map(c=>c.id).sort()],[2,{R1:2},2,[firstRepeated,secondRepeated].sort()]);
  assert.equal(await scalar(db,'select decision_needed from project_organization_nodes where id=$1',[repeated.director]),true,'The responsible manager is still asked to decide');
  // A failure with different text is a different exception and closes nothing.
  await db.query("update mission_assignments set status='running' where id=$1",[repeatedJob]);
  await failAssignment(repeatedJob,'The repository could not be cloned.');
  assert.equal(await unresolved(repeated.project),3);
  assert.equal((await supersededEvents(repeated.project)).length,1);

  // Call site: a worker assignment completes. Later completed work is the evidence for its earlier routine rows.
  await db.query("update mission_assignments set status='running' where id=$1",[repeatedJob]);
  await db.query("update mission_assignments set status='completed',result=$2,updated_at=now() where id=$1",[repeatedJob,{output:'Corrected and verified.'}]);
  assert.equal(await unresolved(repeated.project),1,'Completion supersedes the worker\'s own routine rows only');
  assert.equal((await row(sameTextOtherOrigin)).status,'open');
  await cites(newest,new RegExp(`^superseded:R2 origin progressed; evidence assignment ${repeatedJob} completed at `));
  // An assignment that is not bound to a worker node changes nothing.
  const managerJob=await assignment(repeated,repeatedMission,repeated.director,{status:'running',result:null});
  await failAssignment(managerJob,'Management turn failed.');
  assert.equal(await unresolved(repeated.project),1);

  // Call site: the native task is claimed for dispatch again; the claim event is the evidence.
  const native=await seedProject(db),nativeMission=await mission(native,'blocked');
  const nativeTask=await assignment(native,nativeMission,native.worker,{status:'failed',task:true}),nativeApproval=await approval(native,nativeTask);
  const stopped=await exception(native,native.worker,'routine','Native run stopped.',30);
  const authorityRow=await exception(native,native.worker,'authority','Owner authority is required.',30,{status:'owner_required'});
  await db.query("insert into project_events(project_id,event,data) values($1,'wait',$2)",[native.project,{detail:'Polling.'}]);
  assert.equal((await row(stopped)).status,'open','Unrelated events supersede nothing');
  const nativeClaim=await scalar(db,"insert into project_events(project_id,event,data) values($1,'developer_native_dispatch_claimed',$2) returning id",
   [native.project,{taskId:nativeTask,approvalId:nativeApproval,releaseSha:hex('e',40)}]);
  await cites(stopped,new RegExp(`^superseded:R3 retried; evidence dispatch claim event ${nativeClaim} at [^ ]+ under approval ${nativeApproval}$`));
  assert.equal((await row(authorityRow)).status,'owner_required','A dispatch claim is not an owner authorization');

  // The migration fails closed when a function it patches is not the one it was written against.
  for(const [database,drift,refusal] of [
   ['drifted_declaration',"replace(pg_get_functiondef('project_org_worker_outcome()'::regprocedure),'declare n project_organization_nodes;begin','declare n project_organization_nodes;m integer;begin')",/Worker outcome declaration changed/],
   ['drifted_insert',"replace(pg_get_functiondef('project_org_worker_outcome()'::regprocedure),'inspect saved evidence','review saved evidence')",/Worker outcome exception insert changed/],
   ['drifted_scheduler',"replace(pg_get_functiondef('project_org_schedule(uuid,uuid)'::regprocedure),'katie.mission.state'',0));','katie.mission.state'',0)); ')",/Organization scheduler entry changed/]]){
   await db.query('create database '+database);
   const drifted=await cluster.connect(database);
   await installFixture(drifted);
   await drifted.query(`do $$begin execute ${drift};end$$`);
   const untouched=await installedCode(drifted);
   await assert.rejects(applyMigration(drifted,migrations.supersession),refusal);
   await drifted.query('rollback');
   assert.equal(await scalar(drifted,"select to_regprocedure('project_org_supersede_exceptions(uuid)') is null"),true,'A refused migration installs nothing');
   assert.deepEqual(await installedCode(drifted),untouched,'A refused migration changes nothing');
  }
 }finally{
  await cluster.stop();
 }
});
