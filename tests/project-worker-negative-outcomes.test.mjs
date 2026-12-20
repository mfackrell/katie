import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';

// A negative outcome of an organization project goes to the manager responsible for it: a failed final assessment
// or deployed check reopens the package that carries the verified head (PostgreSQL verifies the failure and
// decides), a failed lifecycle job or a mission stopped by its own window waits for that manager's bounded
// decision, and a missing final binding is a named stop. Legacy projects keep their existing behaviour.
// The real coordinator runs against a recording store; synthetic identifiers only.
const contract={path:'/pilot',scenarios:[
 {name:'Move token',steps:[{action:'click',selector:'#move'},{action:'expectText',selector:'#state',value:'Moved'}]},
 {name:'Reset board',steps:[{action:'click',selector:'#reset'},{action:'expectText',selector:'#state',value:'Ready'}]},
]};
const plan={name:'Token board',summary:'A usable board',requirements:['Move the token and reset the board.'],allowedPaths:['app/pilot/'],
 milestones:[{title:'Board',instruction:'Build the board and moves',contract},{title:'Reset',instruction:'Add the reset',contract}],finalContract:contract};
const head='d'.repeat(40),scope='b'.repeat(64);

function project(overrides={}){
 return {id:randomUUID(),actor_id:randomUUID(),chat_id:randomUUID(),objective:'Create a browser token board with a reset.',clarifications:'',
  repository_id:randomUUID(),status:'running',phase:'assessment',spec:plan,approval_hash:scope,approved_hash:scope,baseline_sha:'a'.repeat(40),
  verified_sha:head,preview:{url:'https://pilot.vercel.app/pilot',headSha:head,deploymentId:1,statusId:2,browserAcceptance:{passed:true}},
  milestone_index:2,cycles:0,max_cycles:8,max_missions:12,deadline:new Date(Date.now()+3600000).toISOString(),active_mission_id:null,
  lease:randomUUID(),detail:null,result:null,organization_version:1,...overrides};
}

function coordinator(p,{mission=null,jobs=[],runs=[],answers={},deployed=null}={}){
 const calls=[],missions=new Map();
 if(mission){p.active_mission_id=mission.id;missions.set(mission.id,{mission:{project_id:p.id,...mission},jobs});}
 const rpc=async(name,args)=>{
  calls.push({name,args:structuredClone(args)});
  if(name==='claim_work_project')return p.status==='running'?structuredClone(p):null;
  if(name in answers)return answers[name];
  if(name==='project_provider_mode')return false;
  if(name==='project_dispatch_recovery_candidates')return [];
  if(name==='finish_work_project')return true;
  return null;
 };
 const query={select(){return this;},eq(){return this;},neq(){return this;},not(){return this;},in(){return this;},is(){return this;},lt(){return this;},
  gt(){return this;},order(){return this;},range(){return this;},limit:async()=>({data:[],error:null}),maybeSingle:async()=>({data:null,error:null}),
  single:async()=>({data:null,error:null}),then(ok){return Promise.resolve({data:[],error:null}).then(ok);}};
 const db={from:()=>Object.create(query)};
 const development=modules()('@/lib/agents/development');
 const {runProjectBatch}=modules({
  '@/lib/projects/store':{projectRpc:rpc,projectRuns:async()=>runs,milestoneEvidence:async()=>[],
   acceptanceBinding:c=>({projectId:c.projectId,contractHash:c.contractHash,scenarioNames:c.contract.scenarios.map(s=>s.name)})},
  '@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},
  '@/lib/missions/store':{readMission:async id=>missions.get(id)},
  '@/lib/agents/store':{readTask:async taskId=>({id:taskId})},
  '@/lib/agents/development':{dispatchOwnerRenewedNativeDevelopment:async()=>false,recoverUnusedNativeStartup:async()=>false,
   projectAcceptanceSchema:development.projectAcceptanceSchema,developmentPreview:async()=>null,maintainDeliveryAuthorizations:async()=>{}},
  '@/lib/projects/organization':{organizationProjectEvidence:async()=>({})},
  '@/lib/projects/preview':{advanceDeployedPreview:async()=>deployed,verifyDeployedPreview:async()=>{throw Error('not used');},PreviewAccessUnavailable:class extends Error{}},
 })('@/lib/projects/worker');
 const quiet=console.error,warn=console.warn,info=console.info;
 const tick=async()=>{console.error=()=>{};console.warn=()=>{};console.info=()=>{};try{return await runProjectBatch();}finally{console.error=quiet;console.warn=warn;console.info=info;}};
 return {tick,calls,finishes:()=>calls.filter(c=>c.name==='finish_work_project').map(c=>c.args),named:name=>calls.filter(c=>c.name===name)};
}

// The final development run that carries the verified head under the approved scope.
const finalRun=()=>({mission_id:randomUUID(),kind:'development',ordinal:2,milestone_index:1,outcome:{head,taskId:randomUUID()},
 binding:{version:1,scopeHash:scope,baseSha:'c'.repeat(40),contractHash:'e'.repeat(64),contract}});
const failedReview=()=>({id:randomUUID(),role:'review',job_key:'review',status:'completed',
 result:{verdict:'changes_requested',checks:[{id:'R1',passed:true,evidence:'Moves work'},{id:'R2',passed:false,evidence:'Reset keeps the previous position'}]}});

const reopenedAnswer={project_org_reopen_verified_package:{reopened:true,packageId:randomUUID(),managerId:randomUUID()}};
test('a failed final assessment of an organization project reopens the verified package for its manager; no repair cycle',async()=>{
 const p=project(),mission={id:randomUUID(),project_kind:'assessment',status:'blocked',detail:'Review requested changes'};
 const f=coordinator(p,{mission,jobs:[failedReview()],runs:[finalRun()],answers:reopenedAnswer});
 assert.deepEqual(await f.tick(),{claimed:1,status:'processed'});
 const reopen=f.named('project_org_reopen_verified_package');
 assert.equal(reopen.length,1);
 // The database derives and bounds the findings from the stored review; the worker sends none.
 assert.deepEqual(reopen[0].args,{p_project:p.id,p_lease:p.lease,p_source:'assessment_review'});
 assert.deepEqual(f.finishes().map(a=>a.p_action),['wait']);
 assert.match(f.finishes()[0].p_data.detail,/responsible manager decides the bounded repair of the package that carries the verified head/);
});

for(const refusal of [{reopened:false,limit:'no single accepted package carries the verified head'},null])
 test(`a failed final assessment that reopens no package ${refusal?'names the limit the database recorded':'is a named stop'}; no repair cycle`,async()=>{
  const p=project(),mission={id:randomUUID(),project_kind:'assessment',status:'blocked',detail:'Review requested changes'};
  const f=coordinator(p,{mission,jobs:[failedReview()],runs:[finalRun()],answers:{project_org_reopen_verified_package:refusal}});
  await f.tick();
  assert.equal(f.named('project_org_reopen_verified_package').length,1);
  const [finish,...rest]=f.finishes();assert.equal(rest.length,0);
  assert.equal(finish.p_action,'block');
  assert.equal(finish.p_data.detail,'Final package repair unavailable within its bounded authority: '+(refusal?refusal.limit:'no bounded repair remains')
   +'. Saved work, findings and usage records are retained.');
 });

test('a legacy project keeps the targeted repair of a failed final assessment',async()=>{
 const p=project({organization_version:null}),mission={id:randomUUID(),project_kind:'assessment',status:'blocked',detail:'Review requested changes'};
 const f=coordinator(p,{mission,jobs:[failedReview()],runs:[finalRun()]});
 await f.tick();
 assert.equal(f.named('project_org_reopen_verified_package').length,0);
 const [finish]=f.finishes();assert.equal(finish.p_action,'retry');assert.match(finish.p_data.detail,/^TARGETED REPAIR ONLY/);
 assert.deepEqual(finish.p_data.findings,['R2: Reset keeps the previous position']);
});

for(const [organization_version,answer] of [[1,reopenedAnswer],[1,{project_org_reopen_verified_package:{reopened:false,limit:'the failure could not be verified against its stored result'}}],[null,{}]])
 test(`a failed deployed browser check ${organization_version?(answer.project_org_reopen_verified_package.reopened?'reopens the verified package for its manager':'that reopens nothing is a named stop'):'keeps its legacy repair'}`,async()=>{
 const p=project({phase:'browser_check',organization_version,preview:{url:'https://pilot.vercel.app/pilot',headSha:head,deploymentId:1,statusId:2}});
 const deployed={state:'complete',platformFindings:[],result:{passed:false,headSha:head,deploymentId:1,statusId:2,checks:[
  {name:'Move token',passed:true,detail:'Moved'},{name:'Reset board',passed:false,detail:'Expected Ready, saw Moved'}]}};
 const f=coordinator(p,{runs:[finalRun()],deployed,answers:answer});
 await f.tick();
 const reopen=f.named('project_org_reopen_verified_package'),[finish]=f.finishes();
 if(organization_version){
  assert.deepEqual(reopen.map(c=>c.args),[{p_project:p.id,p_lease:p.lease,p_source:'deployed_browser'}]);
  if(answer.project_org_reopen_verified_package.reopened){
   assert.equal(finish.p_action,'wait');assert.match(finish.p_data.detail,/Actual deployed browser acceptance failed; the responsible manager decides/);
  }else{
   assert.equal(finish.p_action,'block');
   assert.equal(finish.p_data.detail,'Final package repair unavailable within its bounded authority: the failure could not be verified against its stored result. Saved work, findings and usage records are retained.');
  }
 }else{
  assert.equal(reopen.length,0);assert.equal(finish.p_action,'retry');assert.deepEqual(finish.p_data.findings,['Reset board: Expected Ready, saw Moved']);
 }
});

for(const attention of [true,false])test(`a failed lifecycle job ${attention?'waits for its manager\'s bounded rerun decision':'without a manager decision stays a named block'}`,async()=>{
 const p=project({phase:'research',approved_hash:null,approval_hash:null,verified_sha:null,preview:null,milestone_index:0});
 const mission={id:randomUUID(),project_kind:'research',status:'blocked',detail:'A worker failed'};
 const f=coordinator(p,{mission,jobs:[{id:randomUUID(),role:'compose',status:'failed',detail:'Provider request timed out'}],answers:{project_org_manager_attention:attention}});
 await f.tick();
 assert.deepEqual(f.named('project_org_manager_attention').map(c=>c.args),[{p_mission:mission.id}]);
 const [finish]=f.finishes();
 if(attention){assert.equal(finish.p_action,'wait');assert.match(finish.p_data.detail,/A failed research assignment waits for its responsible manager's bounded decision/);}
 else{assert.equal(finish.p_action,'block');assert.match(finish.p_data.detail,/The research worker failed before its result could be verified: Provider request timed out/);}
});

for(const [reopenable,attention] of [[true,true],[true,false],[false,true]])test(`a lifecycle mission stopped by its own window ${reopenable&&attention?'waits for its manager to reopen it':'without a reopen decision stays blocked'} (reopenable=${reopenable}, attention=${attention})`,async()=>{
 const p=project({phase:'assessment',preview:{url:'https://pilot.vercel.app/pilot',headSha:head,deploymentId:1,statusId:2,browserAcceptance:{passed:true}}});
 const mission={id:randomUUID(),project_kind:'assessment',status:'blocked',detail:'Mission deadline reached. Inspect partial results; no new work will start.'};
 const f=coordinator(p,{mission,jobs:[{id:randomUUID(),role:'plan',status:'queued'}],runs:[finalRun()],
  answers:{project_org_mission_reopenable:reopenable,project_org_manager_attention:attention}});
 await f.tick();
 const [finish]=f.finishes();
 if(reopenable&&attention){assert.equal(finish.p_action,'wait');assert.match(finish.p_data.detail,/The assessment window ended; its responsible manager decides whether to reopen it within the project deadline/);}
 else{assert.equal(finish.p_action,'block');assert.match(finish.p_data.detail,/^A project milestone is blocked: Mission deadline reached/);}
});

for(const organization_version of [1,null])test(`a missing final verified binding is ${organization_version?'a named stop of the organization project':'still a coordination error of a legacy project'}`,async()=>{
 const p=project({organization_version}),mission={id:randomUUID(),project_kind:'assessment',status:'completed',result:'Assessment complete'};
 const f=coordinator(p,{mission,runs:[]});
 await f.tick();
 const [finish]=f.finishes();
 if(organization_version){assert.equal(finish.p_action,'block');assert.match(finish.p_data.detail,/^Final verified task binding is missing; completion and repair wait until the verified binding is restored\./);}
 else{assert.equal(finish.p_action,'error');assert.match(finish.p_data.detail,/Final verified task binding is missing$/);}
});
