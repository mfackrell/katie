import assert from 'node:assert/strict';

// Continuation of the real ordinary Git/Node/Chromium/worker fixture. Every
// negative runs in a savepoint; canonical provider and management receipts stay
// immutable. The fixture uses controlled transport, never external paid calls.
export async function assertDirectPackageClosure(db,c){
 await db.query(c.transactional?'savepoint direct_closure_checks':'begin');
 try{
 const one=async(sql,args=[])=> (await db.query(sql,args)).rows[0];
 const events=async()=> (await one("select count(*)::int n from project_events where project_id=$1 and event='single_package_project_accepted'",[c.project])).n;
 const reject=async(mutate,pattern=/Actual independent direct-package|Final assessment|Project Director closure|SMART.*immutable|assignment is immutable/i)=>{
  await db.query('savepoint direct_closure_negative');
  try{
   await assert.rejects(async()=>{await mutate();await c.complete();},pattern);
  }finally{await db.query('rollback to savepoint direct_closure_negative');await db.query('release savepoint direct_closure_negative');}
  assert.equal(await events(),0,'A rejected transition must not append acceptance');
 };
 const jobs=c.assessment.jobs;
 const reviewer=jobs.find(j=>j.job_key==='review_again')??jobs.find(j=>j.job_key==='review');
 const composer=jobs.find(j=>j.job_key===(reviewer.job_key==='review_again'?'revision':'compose'));
 assert.equal(composer.result.model,'gpt-5.3-codex');assert.equal(reviewer.result.model,'gpt-5.3-codex');
 assert.notEqual(composer.agent_id,reviewer.agent_id);
 const hierarchy=(await db.query('select to_jsonb(n) node from project_organization_nodes n where project_id=$1 order by id',[c.project])).rows;
 const history=(await one('select count(*)::int n from agent_missions where project_id=$1',[c.project])).n;
 const paid=(await db.query(`select call.job_id,paid.provider_namespace,paid.provider_request_id,paid.provider_usage,paid.state
  from mission_calls call join benchmark_budget_calls paid on paid.legacy_mission_call_id=call.id
  join benchmark_mission_bindings binding on binding.account_id=paid.account_id and binding.mission_id=$1
  where call.job_id=any($2::uuid[]) and binding.developer_project_id=$3`,[c.assessmentId,[composer.id,reviewer.id],c.project])).rows;
 for(const job of [composer,reviewer])assert.ok(paid.some(p=>p.job_id===job.id&&p.state==='settled'&&p.provider_namespace==='openai-responses'&&p.provider_request_id&&p.provider_usage));

 // Runtime cannot call the private source predicate as an authority endpoint.
 await db.query('savepoint private_direct_source');
 try{await assert.rejects(db.query('select project_org_direct_package_evidence($1)',[c.project]),/permission denied/);}
 finally{await db.query('rollback to savepoint private_direct_source');await db.query('release savepoint private_direct_source');}
 await db.query('reset role');
 const source=(await one('select project_org_direct_package_evidence($1) evidence',[c.project])).evidence;
 assert.equal(source?.assignmentId,c.job.id);assert.equal(source?.head,c.head);assert.equal(source?.packageId,c.pkg.id);
 await db.query('set role service_role');

 // This call is in the same position as the real project worker: before its
 // completed-assessment branch. It must not commission a redundant root turn.
 const lease=await c.leaseProject();
 assert.equal((await one('select project_org_schedule($1,$2) result',[c.project,lease])).result,null);
 assert.equal((await one('select count(*)::int n from agent_missions where project_id=$1',[c.project])).n,history);
 await reject(()=>db.query("update agent_missions set result='Unreviewed replacement' where id=$1",[c.assessmentId]));
 await reject(()=>db.query("update mission_assignments set result=jsonb_set(result,'{model}','\"different-model\"') where id=$1",[composer.id]));
 await reject(()=>db.query("update mission_assignments set result=jsonb_set(result,'{checks,0,passed}','\"true\"') where id=$1",[reviewer.id]));
 await reject(()=>db.query("update mission_assignments set result=jsonb_set(result,'{checks,0,evidence}','42') where id=$1",[reviewer.id]));
 await reject(()=>db.query("update mission_assignments set result=jsonb_set(result,'{clarification}',$2::jsonb) where id=$1",[reviewer.id,{question:'Missing fact?',missingFact:'A material original requirement',essential:true}]));
 await reject(()=>db.query("update mission_assignments set result=jsonb_set(result,'{verdict}','\"changes_requested\"') where id=$1",[reviewer.id]));
 if(reviewer.job_key==='review_again'){
  await reject(async()=>{
   await db.query("update mission_assignments set result=jsonb_set(result,'{verdict}','\"pass\"') where mission_id=$1 and job_key='review'",[c.assessmentId]);
   await db.query("update mission_assignments set result=jsonb_set(result,'{verdict}','\"changes_requested\"') where id=$1",[reviewer.id]);
  });
  await reject(async()=>{
   await db.query("update mission_assignments set result=jsonb_set(result,'{verdict}','\"pass\"') where mission_id=$1 and job_key='review'",[c.assessmentId]);
   await db.query("update mission_assignments set status='queued' where id=$1",[reviewer.id]);
  });
 }
 await reject(()=>db.query("update mission_assignments set dependencies=array['plan'] where id=$1",[reviewer.id]));
 await reject(()=>db.query('update mission_assignments set agent_id=$2 where id=$1',[reviewer.id,composer.agent_id]));
 await reject(()=>db.query("update work_projects set preview=jsonb_set(preview,'{browserAcceptance,headSha}',to_jsonb(repeat('f',40))) where id=$1",[c.project]),/Final assessment|Independent integrated project assessment/);
 await reject(()=>db.query("update project_work_packages set evidence=jsonb_set(evidence,'{head}',to_jsonb(repeat('f',40))) where id=$1",[c.pkg.id]),/permission denied/);
 await reject(()=>db.query('update work_projects set milestone_index=2 where id=$1',[c.project]));
 await reject(()=>db.query("update agent_tasks set initial_input=initial_input||' changed' where id=$1",[c.job.id]));
 await reject(()=>db.query("update agent_tasks set external=jsonb_set(external,'{receipt,outcome}','\"BLOCKED\"') where id=$1",[c.job.id]));

 assert.equal(await c.complete(),true);
 const accepted=await one("select data from project_events where project_id=$1 and event='single_package_project_accepted'",[c.project]);
 assert.equal(accepted.data.source,'actual independent whole-project assessment of accepted direct package');
 assert.equal(accepted.data.assignmentId,c.job.id);assert.equal(accepted.data.assessmentMissionId,c.assessmentId);
 assert.equal(accepted.data.composeAssignmentId,composer.id);assert.equal(accepted.data.reviewAssignmentId,reviewer.id);
 assert.equal(accepted.data.assessmentResult,c.assessment.mission.result);
 assert.equal(accepted.data.review.checks.length,6);assert.deepEqual(accepted.data.browserAcceptance,c.browser);
 assert.equal((await one('select status from work_projects where id=$1',[c.project])).status,'completed');
 assert.equal((await one('select count(*)::int n from project_organization_closures where project_id=$1',[c.project])).n,0);
 assert.deepEqual((await db.query('select to_jsonb(n) node from project_organization_nodes n where project_id=$1 order by id',[c.project])).rows,hierarchy);
 await db.query('reset role');await db.query('savepoint immutable_direct_acceptance');
 try{await assert.rejects(db.query("update project_events set data='{}' where project_id=$1 and event='single_package_project_accepted'",[c.project]),/append-only/);}
 finally{await db.query('rollback to savepoint immutable_direct_acceptance');await db.query('release savepoint immutable_direct_acceptance');}
 console.log(reviewer.job_key==='review_again'?'DIRECT_PACKAGE_REVISED_FINAL_CLOSURE_NATIVE_PASS':'DIRECT_PACKAGE_ACTUAL_FINAL_CLOSURE_NATIVE_PASS');
 }finally{
  if(c.transactional){await db.query('rollback to savepoint direct_closure_checks');await db.query('release savepoint direct_closure_checks');}
  else await db.query('rollback');
 }
}
