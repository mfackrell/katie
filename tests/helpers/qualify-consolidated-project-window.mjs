import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';

// This branch is a disposable PostgreSQL projection of the exact production
// organization shape. Install the existing table DDL and deadline guard, not
// a second renewal implementation. The surrounding test then rolls back and
// independently runs the real authenticated browser and native host.
export async function qualifyConsolidatedProjectWindow(db,{ids,expiredId,route,request,ledger,authorityHistory,release}){
 // Unlike the surrounding table/column/value helper, this fixture executes complete parameterized SELECT statements.
 const one=async(sql,params=[]) => (await db.query(sql,params)).rows[0];
 const extract=(file,name)=>{
  const s=readFileSync('supabase/migrations/'+file,'utf8');
  const m=s.match(new RegExp('create table (?:public\\.)?'+name+'\\s*\\([\\s\\S]*?\\);','i'));
  assert.ok(m,'Existing DDL required: '+name);return m[0];
 };
 const hierarchy='20261109172739_project_management_hierarchy.sql';
 const packages='20261109204356_director_work_packages.sql';
 const smart='20261109215345_smart_worker_admission.sql';
 const windows='20261112020746_organizational_contract_amendments.sql';
 await db.query('reset role');
 await db.query('alter table work_projects add column if not exists organization_version integer not null default 0');
 // installHistoricalStartMeasure leaves empty tables without a primary key under three of these names. The complete tables replace them.
 for(const name of ['project_organization_nodes','project_work_packages','project_worker_contracts'])
  if((await one("select exists(select 1 from pg_class c where c.oid=to_regclass($1) and not exists(select 1 from pg_constraint k where k.conrelid=c.oid and k.contype='p')) placeholder",['public.'+name])).placeholder)await db.query('drop table public.'+name);
 for(const [file,names] of [[hierarchy,['project_organization_nodes','project_organization_decisions','project_organization_work','project_organization_authority']],
  [packages,['project_work_packages','project_work_package_attempts']],
  [smart,['project_worker_contracts','project_worker_admissions']],
  [windows,['project_execution_windows','project_organization_contract_changes']]]){
  for(const name of names)if(!(await one("select to_regclass($1) present",['public.'+name])).present)await db.query(extract(file,name));
 }
 await db.query('alter table project_organization_nodes add column if not exists management_contract jsonb;alter table project_organization_nodes add column if not exists completion_submission jsonb;');
 if(!(await one("select to_regprocedure('public.project_org_change_allowed(uuid,uuid,uuid,timestamptz,timestamptz,text[],text[])') present")).present){
  const h=readFileSync('supabase/migrations/'+hierarchy,'utf8');
  const start=h.indexOf('create function project_org_identity_guard()'),end=h.indexOf('create function project_org_leadership_record()',start);
  assert.ok(start>=0&&end>start);await db.query(h.slice(start,end));
  const w=readFileSync('supabase/migrations/'+windows,'utf8');
  const begin=w.indexOf('create function public.project_org_change_allowed'),finish=w.indexOf('create function public.project_org_amend_delegation',begin);
  assert.ok(begin>=0&&finish>begin);await db.query(w.slice(begin,finish));
 }
 // Test-only expired clock shape, not a production authority change.
 const p=(await one('select to_jsonb(p) p from work_projects p where id=$1',[ids.project])).p;
 const m=(await one('select to_jsonb(m) m from agent_missions m where id=$1',[ids.mission])).m;
 const job=(await one('select to_jsonb(j) j from mission_assignments j where id=$1',[ids.task])).j;
 const review=(await one("select to_jsonb(j) j from mission_assignments j where mission_id=$1 and role='review' limit 1",[ids.mission])).j;
 const managerAgent=(await one('select id from managed_agents where id<>$1 and id<>$2 order by id limit 1',[job.agent_id,review.agent_id])).id;
 const root=randomUUID(),coder=randomUUID(),reviewer=randomUUID(),packageId=randomUUID(),windowId=randomUUID(),decisionId=randomUUID(),contractId=randomUUID();
 const cutoff=(await one("select (date_trunc('second',clock_timestamp())-interval '5 seconds')::text cutoff")).cutoff;
 await db.query("update work_projects set organization_version=1,deadline=$2::timestamptz where id=$1",[ids.project,cutoff]);
 await db.query("update agent_missions set deadline=$2::timestamptz,status='blocked',detail='Mission deadline reached. Inspect partial results; no new work will start.' where id=$1",[ids.mission,cutoff]);
 for(const [id,parent,agent,kind,tools] of [[root,null,managerAgent,'project_director',['manage','analysis']],[coder,root,job.agent_id,'worker',['development','analysis']],[reviewer,root,review.agent_id,'worker',['analysis']]]){
  await db.query("insert into project_organization_nodes(id,project_id,parent_id,agent_id,kind,name,objective,acceptance,scope_paths,tools,token_limit,deadline,depth,status) values($1,$2,$3,$4,$5,$6,'Retained original outcome','[\"Original evidence\"]',$7,$8,$9,$10::timestamptz,$11,'active')",[id,ids.project,parent,agent,kind,kind,p.spec.allowedPaths,tools,parent?150000:p.token_allowance,cutoff,parent?1:0]);
 }
 await db.query("insert into project_organization_decisions(id,project_id,node_id,assignment_id,decision) values($1,$2,$3,$4,'[{\"action\":\"ready\"}]')",[decisionId,ids.project,root,review.id]);
 await db.query("insert into project_execution_windows(id,project_id,owner_id,release_sha,decision_id,prior_cutoff,cutoff) values($1,$2,$3,$4,$5,$6::timestamptz-interval '1 day',$6::timestamptz)",[windowId,ids.project,ids.owner,release,decisionId,cutoff]);
 const objectiveHash=(await one("select encode(sha256(convert_to($1,'UTF8')),'hex') hash",[p.objective+p.clarifications])).hash;
 const financial=(await one("insert into project_organization_authority(project_id,owner_id,objective_hash,ceiling_microusd,per_call_microusd,autonomous_execution) values($1,$2,$3,9000000,500000,true) returning to_jsonb(project_organization_authority) f",[ids.project,ids.owner,objectiveHash])).f;
 await db.query("insert into project_events(project_id,event,created_at,data) select $1,'organization_financial_authority',created_at,jsonb_build_object('owner',owner_id,'objectiveHash',objective_hash,'ceilingMicrousd',ceiling_microusd,'perCallMicrousd',per_call_microusd,'autonomousExecution',true,'terms',jsonb_build_object('deadline',$2::timestamptz,'limits',jsonb_build_object('codingJobs',$3::int,'missions',$4::int,'modelTokens',$5::int))) from project_organization_authority where project_id=$1",[ids.project,cutoff,p.max_cycles,p.max_missions,p.token_allowance]);
 const pkgContract={deadline:cutoff,scope:p.spec.allowedPaths};
 await db.query("insert into project_work_packages(id,project_id,manager_id,worker_id,writer_id,reviewer_id,milestone_index,scope_hash,contract,contract_hash,paths,token_limit,ceiling_microusd,deadline,max_attempts,status,commissioned_by) values($1,$2,$3,$4,$4,$5,0,$6,$7,repeat('c',64),$8,150000,9000000,$9::timestamptz,2,'review',$10)",[packageId,ids.project,root,coder,reviewer,p.approved_hash,pkgContract,p.spec.allowedPaths,cutoff,review.id]);
 await db.query("insert into project_work_package_attempts(package_id,attempt,mission_id,base_sha) values($1,1,$2,$3)",[packageId,ids.mission,p.baseline_sha]);
 for(const [role,node,id] of [['development',coder,contractId],['compose',coder,randomUUID()],['review',reviewer,randomUUID()]]){
  await db.query("insert into project_worker_contracts(id,project_id,manager_id,worker_id,decision_assignment,package_id,role,contract,scope_hash,parent_hash,agent_version,token_limit,deadline,max_assignments) values($1,$2,$3,$4,$5,$6,$7,$8,$9,repeat('d',64),1,60000,$10::timestamptz,1)",[id,ids.project,root,node,review.id,packageId,role,{deadline:cutoff,role},p.approved_hash,cutoff]);
 }
 await db.query("insert into project_worker_admissions(assignment_id,contract_id,fingerprint) values($1,$2,repeat('f',64))",[ids.task,contractId]);
 const tables=['project_execution_windows','project_organization_nodes','project_worker_contracts','project_work_packages','project_work_package_attempts','project_organization_authority','project_organization_contract_changes'];
 const snap=async()=>Object.fromEntries(await Promise.all(tables.map(async t=>[t,(await db.query('select to_jsonb(x) x from '+t+' x order by to_jsonb(x)::text')).rows.map(r=>r.x)])));
 const before=await snap(),old=await one("select to_jsonb(a) a from benchmark_native_spending_approvals a where id=$1",[expiredId]),oldLedger=await ledger(),history=await authorityHistory();
 // All reads/writes now use the same real owner route and actual decision RPC.
 await db.query('set role service_role');
 const offerResponse=await route.GET(request('GET'));assert.equal(offerResponse.status,200,await offerResponse.clone().text());
 const offer=await offerResponse.json();assert.equal(offer.state,'pending',JSON.stringify(offer));
 assert.ok(offer.proposal.renewal.projectWindow,'Existing project window included in the consolidated owner proposal');
 assert.equal(offer.proposal.renewal.projectWindow.priorWindowId,windowId);
 assert.equal(offer.proposal.proposed.expiresAt,null);
 assert.ok(Object.values(offer.proposal.additions).every(n=>n===0));
 const decision={taskId:ids.task,proposalId:offer.proposal.id,decision:'approved'};
 await db.query('savepoint changed_org_window');await db.query('reset role');
 await db.query("update project_work_packages set deadline=deadline+interval '1 second' where id=$1",[packageId]);
 await db.query('set role service_role');assert.ok((await route.POST(request('POST',decision))).status>=400,'Changed delegated deadline invalidates the exact owner proposal');await db.query('rollback to savepoint changed_org_window');await db.query('release savepoint changed_org_window');
 const committed=await route.POST(request('POST',decision));assert.equal(committed.status,200,await committed.clone().text());const result=await committed.json();assert.ok(result.approvalId);
 const replay=await route.POST(request('POST',decision));assert.equal(replay.status,200);assert.equal((await replay.json()).decision.developer_approval_id,result.approvalId);
 const after=await snap();
 const child=(await one('select to_jsonb(a) a from benchmark_native_spending_approvals a where id=$1',[result.approvalId])).a;
 const resumed=(await one('select to_jsonb(p) p from work_projects p where id=$1',[ids.project])).p;
 const mission=(await one('select to_jsonb(m) m from agent_missions m where id=$1',[ids.mission])).m;
 assert.equal(resumed.status,'running');assert.equal(mission.status,'running');assert.equal(resumed.active_mission_id,ids.mission);
 assert.equal(child.deadline,resumed.deadline);assert.equal(mission.deadline,resumed.deadline);
 assert.ok(Date.parse(resumed.deadline)>Date.now()+30*60000,'New owner window leaves meaningful execution time');
 for(const k of ['token_allowance','max_missions','max_cycles','cycles','approved_hash','approval_hash','completion_contract'])assert.deepEqual(resumed[k],p[k],k+' unchanged');
 assert.deepEqual(child.developer_authority.limits,old.a.developer_authority.limits);
 assert.deepEqual(child.developer_authority.checkpoint,old.a.developer_authority.checkpoint);
 assert.deepEqual((await one('select to_jsonb(a) a from benchmark_native_spending_approvals a where id=$1',[expiredId])).a,old.a);
 assert.deepEqual(await ledger(),oldLedger);assert.deepEqual(after.project_work_package_attempts,before.project_work_package_attempts);
 assert.equal(after.project_execution_windows.length,before.project_execution_windows.length+1);
 const window=after.project_execution_windows.find(x=>x.id===child.id);assert.equal(window.cutoff,resumed.deadline);assert.equal(window.owner_id,ids.owner);
 for(const n of before.project_organization_nodes){const x=after.project_organization_nodes.find(y=>y.id===n.id);assert.deepEqual(x,{...n,deadline:resumed.deadline});}
 for(const c of before.project_worker_contracts){const x=after.project_worker_contracts.find(y=>y.id===c.id);assert.deepEqual(x,{...c,deadline:resumed.deadline});}
 assert.deepEqual(after.project_work_packages.find(x=>x.id===packageId),{...before.project_work_packages.find(x=>x.id===packageId),deadline:resumed.deadline,status:'running'});
 assert.deepEqual(after.project_organization_authority.map(({created_at,...x})=>x),before.project_organization_authority.map(({created_at,...x})=>x));
 for(const x of history.proposals)assert.deepEqual((await authorityHistory()).proposals.find(y=>y.id===x.id),x);
 for(const x of history.decisions)assert.deepEqual((await authorityHistory()).decisions.find(y=>y.proposal_id===x.proposal_id),x);
 assert.equal((await one('select count(*)::int n from benchmark_execution_grants where developer_approval_id=$1',[child.id])).n,0,'Owner approval itself is not an execution grant');
 console.log('CONSOLIDATED_PROJECT_WINDOW_PASS: expired project and native authority, real owner transaction, existing node/window guards, exact same mission/package/attempt, unchanged financial/token/call limits');
}
