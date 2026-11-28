import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync,spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {runScenarios} from '../../scripts/project-browser-engine.mjs';
import {assertDirectProjectCommissioning} from './assert-direct-project-commissioning.mjs';
import {modules} from './load-project-modules.mjs';

// External services are a controlled transport over actual local Git, Node and
// Chromium. Provider responses are explicit deterministic fixtures; no external
// inference, GitHub mutation or Vercel deployment occurs. All internal authority,
// claims, SMART admission, model-call accounting and completion use native RPCs.
export async function assertDirectProjectCompletion(db,rival,assertClosure,options={}){
 const root=mkdtempSync(join(tmpdir(),'direct-completion-')),workspace=join(root,'source');mkdirSync(workspace);
 const git=(...args)=>execFileSync('git',args,{cwd:workspace,encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
 const file=(path,value)=>{mkdirSync(dirname(join(workspace,path)),{recursive:true});writeFileSync(join(workspace,path),value);};
 let server;const priorToken=process.env.GITHUB_TOKEN;
 try{
  process.env.GITHUB_TOKEN='controlled-local-transport';
  git('init','-q');git('config','user.name','Deterministic fixture');git('config','user.email','fixture@example.test');
  file('README.md','Approved small objective test repository\n');git('add','.');git('commit','-qm','Approved baseline');
  const baseline=git('rev-parse','HEAD');
  const one=async(sql,args=[])=> (await db.query(sql,args)).rows[0];
  const readMission=async(id)=>({mission:(await one('select to_jsonb(m) m from agent_missions m where id=$1',[id])).m,jobs:(await db.query('select to_jsonb(j) j from mission_assignments j where mission_id=$1 order by created_at,job_key',[id])).rows.map(r=>r.j)});
  const rpc=async(name,args={})=>{
   assert.match(name,/^[a-z_]+$/);
   const entries=Object.entries(args),values=entries.map(([,v])=>Array.isArray(v)?JSON.stringify(v):v);
   const names=entries.map(([key],i)=>{assert.match(key,/^p_[a-z_]+$/);return key+'=>'+('$'+(i+1));});
   return (await one('select '+name+'('+names.join(',')+') v',values)).v;
  };
  // Drive the first real worker claim through approval, native task creation
  // and immutable input preparation. Only the external dispatch/reconciliation
  // transport pauses immediately before its external call; the same durable
  // task and live lease continue below with actual native admission RPCs.
  const initialLoad=modules({
   '@/lib/missions/store':{rpc,readMission},'@/lib/agents/store':{agentRpc:rpc},
   '@/lib/missions/inspection':{workflowInspection:async()=>null,repositoryInspection:async()=>assert.fail('Unrequested inspection'),readOnlyRepositoryObjective:()=>false},
   '@/lib/projects/store':{projectRpc:rpc,getDevelopmentProjectContext:async id=>(await one('select r.binding from project_runs r join mission_assignments j on j.mission_id=r.mission_id where j.id=$1',[id])).binding,acceptanceBinding:b=>({projectId:b.projectId,contractHash:b.contractHash,scenarioNames:b.contract.scenarios.map(x=>x.name)})},
   '@/lib/agents/development':{dispatchDevelopment:async task=>{assert.equal(task.status,'dispatching');assert.ok(task.initial_input.includes('MISSION OBJECTIVE'));throw Error('Controlled native transport boundary');},reconcileDevelopment:async task=>task},
  });
  const initialWorker=claim=>assert.rejects(initialLoad('@/lib/missions/worker').executeClaim(claim,async()=>assert.fail('Coding preparation must not buy inference')),/Controlled native transport boundary/);
  const c=await assertDirectProjectCommissioning(db,rival,{baseline,developmentTokens:220000,packageTokens:290000,actualClaims:true,initialWorker,transactional:options.transactional});
  // Isolate this rollback-only project's claims from the enclosing fixture's
  // unrelated runnable examples. This does not change this project's authority.
  await db.query('reset role');
  await db.query("update work_projects set status='paused' where id<>$1 and status='running'",[c.project]);
  await db.query("update agent_missions set status='stopped' where project_id is distinct from $1 and status='running'",[c.project]);
  await db.query('set role service_role');

  file('app/pilot/sum.mjs',"export const sum=(a,b)=>a+b;\nexport const render=()=>'<p id=\"state\">'+sum(2,3)+'</p>';\n");
  file('app/pilot/sum.test.mjs',"import assert from 'node:assert/strict';import {sum,render} from './sum.mjs';assert.equal(sum(2,3),5);assert.equal(sum(-2,3),1);assert.equal(render(),'<p id=\"state\">5</p>');\n");
  git('add','app');git('commit','-qm','Implement the approved sum');
  const head=git('rev-parse','HEAD'),tree=git('rev-parse','HEAD^{tree}');
  const tested=spawnSync(process.execPath,['--test','app/pilot/sum.test.mjs'],{cwd:workspace,encoding:'utf8',timeout:15000});assert.equal(tested.status,0,tested.stdout+tested.stderr);
  const changedFiles=git('diff','--name-only',baseline,head).split('\n').map(path=>({path,patch:git('diff',baseline,head,'--',path)}));
  assert.ok(changedFiles.every(f=>c.run.allowedPaths.includes(f.path)));
  const html=execFileSync(process.execPath,['--input-type=module','-e',"import {render} from './app/pilot/sum.mjs';process.stdout.write(render());"],{cwd:workspace,encoding:'utf8'});
  server=createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end(html);});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));const origin='http://127.0.0.1:'+server.address().port;
  const browserChecks=await runScenarios(c.contract,origin,{timeout:4000});assert.ok(browserChecks.every(check=>check.passed));
  const preview={url:origin+'/',headSha:head,deploymentId:501,statusId:502,provider:'vercel',immutable:true};
  const browser={version:1,projectId:c.project,contractHash:c.run.contractHash,...preview,checkedAt:new Date().toISOString(),passed:true,checks:browserChecks};
  const acceptance={version:1,projectId:c.project,contractHash:c.run.contractHash,headSha:head,passed:true,checks:browserChecks};
  let verification={pullRequest:'https://github.com/mfackrell/katie/pull/501',draft:true,observedHeadSha:head,testedHeadSha:head,reviewedHeadSha:head,sourceTreeSha:tree,changedFiles,packageDelta:{baseSha:baseline,headSha:head,changedFiles},projectAcceptance:acceptance,preview,localTest:{command:['node','--test','app/pilot/sum.test.mjs'],exitCode:0,stdout:tested.stdout},validation:{technicalReview:'Controlled independent review of immutable source and actual test/browser outputs',sourceTreeSha:tree}};
  const receipt={version:1,repository:'mfackrell/katie',issue_number:501,run_id:501,outcome:'READY',checks:{build:'success',test:'true',review:'pass',repair:'skipped',retest:'skipped',final_review:'skipped'},projectAcceptance:acceptance,pr_url:'https://github.com/mfackrell/katie/pull/501',tested_head_sha:head,reviewed_head_sha:head};

  // The real native claim freezes original package approval before SMART
  // admission. The worker must not attempt a later fingerprint mutation.
  const claimedDevelopment=await readMission(c.mission);let dev={mission:claimedDevelopment.mission,job:claimedDevelopment.jobs.find(j=>j.id===c.job.id)};
  assert.equal(dev.job.payload.approved,true);assert.equal(dev.job.lease,c.lease);
  const release='e'.repeat(40),token=randomBytes(32).toString('hex');
  assert.equal((await one('select developer_claim_dispatch($1,$2) ok',[c.approval.id,release])).ok,true);
  const grant=(await one('select developer_issue_execution_grant($1,$2,$3,$4) g',[c.approval.id,c.job.id,token,release])).g;
  const nativeCall=(await one('select developer_native_reserve($1,$2,$3,$4,$5,100) id',[token,c.project,grant.executionEpoch,randomUUID(),c.approval.model])).id;
  const linked=(await one('select legacy_mission_call_id id from benchmark_budget_calls where id=$1',[nativeCall])).id;
  await db.query('select benchmark_reconcile_provider_usage($1,$2,$3,true)',[linked,'controlled-native-response-'+nativeCall,{input_tokens:3,output_tokens:2,total_tokens:5}]);
  dev=await rpc('claim_mission_work');assert.equal(dev.job.id,c.job.id);
  const dispatchedTask=await one('select external from agent_tasks where id=$1',[c.job.id]);
  const observed=await rpc('save_project_development_dispatch',{p_id:c.job.id,p_lease:dev.job.lease,p_status:'ready',p_detail:'Immutable source passed actual Node and Chromium checks.',p_external:{...dispatchedTask.external,issueNumber:501,prNumber:501,prUrl:receipt.pr_url,receipt}});
  assert.equal(observed.status,'ready','Native workflow observation preserves the current task, lease and dispatch markers');assert.equal(observed.external.receipt.outcome,'READY');
  const calls=[];
  const model=async(claim,_instruction,input)=>{
   assert.ok(['compose','revise','review'].includes(claim.job.role),'Only genuine composition/review invokes the controlled model');
   if(claim.mission.project_kind==='assessment')assert.ok(input.includes(head),'Whole-project assessment receives immutable source evidence');
   const call=randomUUID();
   assert.ok(await rpc('benchmark_reserve_mission_call',{p_job:claim.job.id,p_lease:claim.job.lease,p_call:call,p_model:'openai:gpt-5.3-codex',p_tokens:100,p_routing:false}));
   await rpc('benchmark_reconcile_provider_usage',{p_call:call,p_provider_request:'controlled-ordinary-response-'+call,p_usage:{input_tokens:3,output_tokens:2,total_tokens:5},p_linked:true});
   const revise=options.assessmentRevision&&claim.mission.project_kind==='assessment';
   const failedFirstReview=revise&&claim.job.job_key==='review';
   if(revise&&claim.job.job_key==='review_again')assert.ok(input.includes('factual-support')&&input.includes('renders 6'),'Re-review receives retained substantive findings');
   const checks=['requirement:assigned-outcome','criterion:1','criterion:2','overall-objective','factual-support','prior-findings'].map(id=>({id,passed:!(failedFirstReview&&id==='factual-support'),evidence:failedFirstReview&&id==='factual-support'?'The candidate says renders 6; actual source and executed Node/browser evidence show 5.':'Actual sum source '+head+' passes its Node tests and the approved rendered-state browser scenario; no unresolved defect is suppressed.'}));
   const body=claim.job.role==='review'?{verdict:failedFirstReview?'revise':'approve',findings:failedFirstReview?'Correct renders 6 to the actual verified result 5.':'Complete approved sum outcome is supported by immutable source and executed checks.',checks}:{deliverable:'The approved sum application renders '+(revise&&claim.job.role==='compose'?'6':'5')+' and passes its original browser contract. Preview: '+preview.url,composerNotes:'Based only on the supplied immutable source and executed evidence.'};
   calls.push({id:call,assignmentId:claim.job.id,role:claim.job.role,phase:claim.mission.project_kind,response:body});
   return {text:claim.job.role==='review'?JSON.stringify(body):body.deliverable,...(body.composerNotes?{composerNotes:body.composerNotes}:{}),model:'gpt-5.3-codex',sources:[],calculations:[]};
  };
  // Exercise the real receipt parser and immutable GitHub evidence validator;
  // only its HTTP/database transports are local deterministic fixtures.
  const sourceFiles=changedFiles.map(f=>({filename:f.path,status:'added',additions:git('show',head+':'+f.path).split('\n').length,deletions:0,patch:f.patch}));
  const pr={html_url:receipt.pr_url,draft:true,state:'open',merged:false,changed_files:sourceFiles.length,head:{sha:head,ref:'fixture/sum',repo:{full_name:'mfackrell/katie'}},base:{sha:baseline,repo:{full_name:'mfackrell/katie'}}};
  const github={pulls:{get:async()=>{assert.equal(git('rev-parse','HEAD'),head);return {data:pr};}},actions:{listJobsForWorkflowRun:async()=>({data:{jobs:[{id:501,name:'build',conclusion:'success',html_url:'https://github.com/mfackrell/katie/actions/runs/501/job/501'}]}}),downloadJobLogsForWorkflowRun:async()=>({data:'PASS: actual Node focused tests and approved Chromium scenario completed on '+head+'\n'+tested.stdout})},repos:{compareCommitsWithBasehead:async request=>{assert.equal(request.basehead,baseline+'...'+head);return {data:{files:sourceFiles,status:'ahead',merge_base_commit:{sha:baseline}}};}}};
  const actualDevelopment=modules({'@octokit/rest':{Octokit:class {constructor(){return github;}}},'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>({from:table=>{assert.equal(table,'repo_sync_runs');const query={select:()=>query,eq:(_key,id)=>{assert.equal(id,c.repo);return query;},maybeSingle:async()=>({data:await one('select repository_full_name from repo_sync_runs where id=$1',[c.repo]),error:null})};return query;}})}})('@/lib/agents/development');
  const load=modules({
   '@/lib/missions/store':{rpc,readMission},
   '@/lib/missions/inspection':{workflowInspection:async()=>null,repositoryInspection:async()=>assert.fail('Unrequested external repository inspection'),readOnlyRepositoryObjective:()=>false},
   '@/lib/projects/store':{projectRpc:rpc,getDevelopmentProjectContext:async id=>{assert.equal(id,c.job.id);return {...c.run,organizationVersion:1};},acceptanceBinding:b=>({projectId:b.projectId,contractHash:b.contractHash,scenarioNames:b.contract.scenarios.map(x=>x.name)})},
   '@/lib/agents/development':{developmentEvidence:async(task,binding)=>{assert.equal(task.status,'ready');assert.equal(binding.contractHash,c.run.contractHash);verification={...verification,...await actualDevelopment.developmentEvidence(task,{...binding,packageScope:{baseSha:baseline,paths:c.run.allowedPaths}})};return verification;}},
  });
  const execute=load('@/lib/missions/worker').executeClaim;
  await execute(dev,model);
  for(const role of ['compose','review']){const claim=await rpc('claim_mission_work');assert.equal(claim.mission.id,c.mission);assert.equal(claim.job.role,role);await execute(claim,model);}
  const developed=await readMission(c.mission);assert.equal(developed.mission.status,'completed');
  assert.equal(developed.jobs.find(j=>j.id===c.job.id).result.verification.testedHeadSha,head);
  // The actual root management decision evaluates this actual terminal attempt.
  const turn=await c.session();assert.equal(turn.node.id,c.director.id);
  await c.decide(turn,[{action:'evaluate_package',packageId:c.pkg.id,assignmentId:c.job.id,accepted:true,checks:c.pkg.contract.acceptance.map(criterion=>({criterion,passed:true,assignmentId:c.job.id,evaluation:'Node and Chromium evidence on immutable '+head}))}]);
  const finish=async(action,data={})=>rpc('finish_work_project',{p_id:c.project,p_lease:await c.leaseProject(),p_action:action,p_data:data});
  const assertLifecycleReachable=async()=>{if(assertClosure)assert.equal(await rpc('project_org_schedule',{p_project:c.project,p_lease:await c.leaseProject()}),null,'Accepted whole-goal package reaches the ordinary lifecycle without extra management');};
  await assertLifecycleReachable();
  assert.equal(await finish('advance',{head,taskId:c.job.id,verification,summary:developed.mission.result}),true);
  assert.equal((await one('select phase from work_projects where id=$1',[c.project])).phase,'delivery');
  await assertLifecycleReachable();
  assert.equal(await finish('preview',preview),true);
  await assertLifecycleReachable();
  // Re-run the entire original browser contract on the same immutable build.
  const finalChecks=await runScenarios(c.contract,origin,{timeout:4000});assert.ok(finalChecks.every(check=>check.passed));browser.checks=finalChecks;
  assert.equal(await finish('browser',browser),true);
  const outcome=(await one('select outcome from project_runs where mission_id=$1',[c.mission])).outcome;
  const acceptedPreview=(await one('select preview from work_projects where id=$1',[c.project])).preview;
  const assessmentEvidence={approvedScopeHash:c.scope,approvedFinalContract:c.contract,preview:acceptedPreview,finalIntegratedEvidence:outcome};
  assert.equal(await finish('child',{kind:'assessment',objective:c.p.objective+'\nAssess every approved requirement against immutable source and all six independent checks.',evidence:assessmentEvidence}),true);
  const assessmentId=(await one('select active_mission_id id from work_projects where id=$1',[c.project])).id;
  // Ordinary phase jobs require the actual immediate owner's SMART command.
  // The normal assessment planner creates its distinct composition/review pair.
  const commissionPending=async()=>{
   const turn=await c.session();assert.equal(turn.node.id,c.director.id);
   const pending=(await db.query("select id,role from mission_assignments where mission_id=$1 and status in ('queued','awaiting_approval') order by created_at,job_key",[assessmentId])).rows;
   await c.decide(turn,pending.map(job=>({action:'authorize_assignment',assignmentId:job.id,smart:c.task(job.role,[])})));
  };
  await commissionPending();
  const plan=await rpc('claim_mission_work');assert.equal(plan.mission.id,assessmentId);assert.equal(plan.job.role,'plan');await execute(plan,model);
  await commissionPending();
  let writer,reviewer;
  for(const role of ['compose','review']){const claim=await rpc('claim_mission_work');assert.equal(claim.mission.id,assessmentId);assert.equal(claim.job.role,role);if(role==='compose')writer=claim.job;else reviewer=claim.job;await execute(claim,model);}
  assert.notEqual(writer.agent_id,reviewer.agent_id);
  if(options.assessmentRevision){
   const first=await readMission(assessmentId);const failed=first.jobs.find(j=>j.job_key==='review');
   assert.equal(failed.result.verdict,'changes_requested');assert.equal(first.mission.status,'running');
   assert.equal(first.jobs.find(j=>j.job_key==='revision').agent_id,writer.agent_id);
   const prior=JSON.stringify(failed.result);await commissionPending();
   for(const role of ['revise','review']){const claim=await rpc('claim_mission_work');assert.equal(claim.mission.id,assessmentId);assert.equal(claim.job.role,role);if(role==='revise')writer=claim.job;else reviewer=claim.job;await execute(claim,model);}
   assert.equal(JSON.stringify((await readMission(assessmentId)).jobs.find(j=>j.job_key==='review').result),prior,'Original failed review remains unchanged');
  }
  const assessment=await readMission(assessmentId);assert.equal(assessment.mission.status,'completed');
  const reviewResult=assessment.jobs.find(j=>j.id===reviewer.id).result;
  assert.equal(reviewResult.verdict,'pass');assert.equal(reviewResult.checks.length,6);
  await assertLifecycleReachable();
  const finalProject=(await one('select to_jsonb(p) p from work_projects p where id=$1',[c.project])).p;
  const completion={result:assessment.mission.result,preview,verified_head:head,reviewedMissionId:assessmentId,receipt:{version:1,projectId:c.project,taskId:c.job.id,developmentMissionId:c.mission,assessmentMissionId:assessmentId,verifiedSha:head,approvedScopeHash:c.scope,finalContractHash:c.run.contractHash,browserAcceptance:browser}};
  const context={...c,head,tree,preview,browser,verification,outcome,assessmentId,assessment,writer,reviewer,calls,completion,complete:()=>finish('complete',completion),finalProject,one,rpc};
  if(assertClosure)await assertClosure(context);
  else{
   await assert.rejects(context.complete(),/Project Director closure authorization required|Organizations or exceptions/);
   console.log('DIRECT_PROJECT_REAL_ASSESSMENT_READY_PASS: actual Git, Node, Chromium, READY receipt, root package acceptance, source-bound delivery and genuine six-check worker assessment; closure dependency remains explicit');
  }
  return context;
 }finally{if(priorToken===undefined)delete process.env.GITHUB_TOKEN;else process.env.GITHUB_TOKEN=priorToken;if(server)await new Promise(done=>server.close(done));rmSync(root,{recursive:true,force:true});}
}
