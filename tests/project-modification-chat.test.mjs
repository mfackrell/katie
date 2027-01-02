import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {modules} from './helpers/load-project-modules.mjs';
const actor=randomUUID(),chat=randomUUID(),id=randomUUID(),repo=randomUUID();
const plain=x=>JSON.parse(JSON.stringify(x));
const project=()=>({id,actor_id:actor,chat_id:chat,profile:'software',status:'completed',phase:'assessment',objective:'Build an inventory dashboard with persistent records.',clarifications:'Retain keyboard navigation.',repository_id:repo,repository_full_name:'owner/inventory',verified_sha:'a'.repeat(40),baseline_sha:'b'.repeat(40),spec:{requirements:['Inventory records persist.'],allowedPaths:['app/inventory/']},preview:{url:'https://preview.example/inventory',headSha:'a'.repeat(40),deploymentId:1,statusId:2},active_mission_id:null,detail:'Saved state'});
const source=readFileSync('app/api/chat/route.ts','utf8');
const segment=(a,b)=>{const start=source.indexOf(a),end=source.indexOf(b,start);assert.ok(start>=0&&end>start);return source.slice(start,end);};
const early=segment('    const savedDeveloperProject =','    const repoInjectionEnabled =');
const classifier=segment('    let softwareBuildIntent =','    const pdfReviewContinuation =');
const dispatch=segment('    const executiveReply=null','    // A verified, file-only PDF upload');
const compile=s=>ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function fixture(p=project(),options={}){
 const calls=[],prompts=[],before=plain(p),rpc=async(name,args)=>{if(name==='project_spending_hold')return null;if(name==='project_spending')return {ceiling:5000000,spent:0,reserved:0};calls.push({name,args:plain(args)});if(options.rpcError)throw Error(options.rpcError);return {...p,id:args.p_id??p?.id,status:'awaiting_input',spec:null,approval_hash:null,approved_hash:null,verified_sha:null,detail:'Fresh authorization required'};};
 let reads=0;
 const db={from:()=>({select(){return this;},order(){return this;},limit:async()=>({data:[],error:null})})};
 const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/projects/store':{projectForChat:async(a,c)=>{assert.equal(a,actor);assert.equal(c,chat);return options.race&&reads++?{...p,id:randomUUID()}:p;},projectRpc:rpc}});
 const controls=load('@/lib/developer/project-conversation'),context=load('@/lib/developer/project-context');
 const progress=load('@/lib/chat/task-progress'),router=load('@/lib/router/model-intent');
 async function run(message){
  const state=progress.applyUserToTaskProgress(progress.emptyTaskProgress(),{messageId:'unrelated-professional-task',text:'Write a CFO biography',projectTransition:{action:'new',sourceQuote:'Write a CFO biography'}});
  const provider={name:'openai',listModels:async()=>[],generate:async params=>{prompts.push(params.user);return {text:JSON.stringify({executionKind:options.kind??'software_build',executionSourceQuote:options.quote??message,action:options.action??'amend',sourceQuote:message,...(options.action==='ambiguous'?{clarification:'Which project?'}:{})}),model:params.modelId,provider:'openai'};}};
  const result=await vm.runInNewContext(compile(`(async()=>{${early}let contextClassification=null;${classifier}${dispatch}return {projectReply,pdfProgress,softwareBuildIntent,savedProjectChange};})()`),{
   ...controls,...context,...progress,actorId:actor,chatId:chat,message,requestId:'stable-change',requestTracked:options.tracked!==false,
   isGuestSession:false,currentAgentTask:()=>null,developerConversation:options.developer!==false,fileReferences:[],requestImages:[],newAttachments:[],
   getSupabaseAdminClient:()=>({}),
   projectForChat:async(a,c)=>{assert.equal(a,actor);assert.equal(c,chat);return p;},
   priorTaskProgress:state,contextProjects:[],freshTaskEvidence:[],freshTaskDescriptions:new Map(),
   taskIdentityText:message,taskProgressUserMessageId:'new-user-turn',attachmentHistory:[],
   request:{headers:{get:()=> 'stable-change'}},getAvailableProviders:()=>[provider],selectControlPlaneDecisionModels:()=>[{provider,modelId:'gpt-5.6-sol'}],resolveProjectTransition:router.resolveProjectTransition,
   savedDraftReply:null,effectiveRepoId:null,process,console,Map,Set,
  });
  assert.deepEqual(plain(p),before,'Original project is immutable');
  if(result.savedProjectChange)assert.deepEqual(plain(result.pdfProgress),plain(state),'Developer request must not overwrite ordinary task context');
  return plain(result);
 }
 return {run,calls,prompts,controls};
}
test('actual route binds feature, interface and repair requests to saved software source before prose routing',async()=>{
 for(const [objective,message] of [
  ['Build a browser board game.','Can you add the ability to play against an ai opponent'],
  ['Build an inventory dashboard.','Please add CSV export and filters'],
  ['Build a booking portal.','Can you fix the mobile interface'],
  ['Build a JSON API.','Modify the endpoint to return pagination'],
 ]){
  const p={...project(),objective},f=fixture(p),result=await f.run(message);
  assert.equal(f.prompts.length,1);assert.ok(f.prompts[0].includes(objective));assert.ok(f.prompts[0].includes('owner/inventory'));assert.ok(f.prompts[0].includes(p.verified_sha));assert.ok(f.prompts[0].includes(p.preview.url));
  assert.equal(result.savedProjectChange,true);assert.equal(f.calls.length,1);assert.equal(f.calls[0].name,'create_project_followup');assert.deepEqual(f.calls[0].args,{p_source:id,p_id:loadId('stable-change'),p_request:'stable-change',p_actor:actor,p_chat:chat,p_text:message});
  assert.match(result.projectReply,/own financial authorization and exact scope approval/);
 }
});
function loadId(request){return modules()('@/lib/projects/contract').projectId(request);}
test('discussion, unrelated requests, forged quotes and another objective never modify the saved source',async()=>{
 for(const [message,options] of [['Add milk to my shopping list',{kind:'conversation',action:'new'}],['Change the wording of my biography',{kind:'conversation',action:'new'}],['Can you add export',{quote:'An earlier message authorized this'}]]){
  const f=fixture(project(),options),out=await f.run(message);assert.equal(f.calls.length,0);assert.equal(out.savedProjectChange,false);
 }
 const f=fixture(project(),{kind:'conversation',action:'same'});await f.run('How would an AI opponent work?');assert.equal(f.calls.length,0);
});
test('active scoped work keeps existing amendment authority and a stale project cannot be changed',async()=>{
 const f=fixture({...project(),status:'running',phase:'development'});await f.run('Add export support');assert.equal(f.calls[0].name,'control_work_project');assert.equal(f.calls[0].args.p_action,'amend');
 const stale=fixture();await assert.rejects(stale.controls.handleProjectChat({developerConversation:true,actorId:actor,chatId:chat,message:'Add export support',softwareBuildIntent:true,savedProjectId:randomUUID()},'stale',[],true),/Saved project changed/);assert.equal(stale.calls.length,0);
 const cross=fixture({...project(),actor_id:randomUUID()});await assert.rejects(cross.run('Add export support'),/ownership changed/);assert.equal(cross.calls.length,0);
});
test('failed/stopped and drained blocked final-source requests use new proposals, never resume old authority',async()=>{
 for(const status of ['failed','stopped','blocked'])for(const phase of status==='blocked'?['assessment','browser_check','delivery']:['assessment']){
  const f=fixture({...project(),status,phase}),out=await f.run('Can you add export support');assert.equal(f.calls[0].name,'create_project_followup');assert.match(out.projectReply,/has not been accepted as complete/);
 }
 const busy=fixture({...project(),status:'blocked',active_mission_id:randomUUID()});const out=await busy.run('Can you add export support');assert.equal(busy.prompts.length,1);assert.equal(busy.calls.length,0);assert.match(out.projectReply,/pending work/);
 const denied=fixture({...project(),status:'blocked'},{rpcError:'Pending provider requests'});await assert.rejects(denied.run('Can you add export support'),/Pending provider/);assert.deepEqual(denied.calls.map(c=>c.name),['create_project_followup']);
});
test('fresh interface creation remains a semantic candidate and untracked proposals cannot write',async()=>{
 const f=fixture();for(const text of ['Build a responsive interface','Create a landing page','Implement an API endpoint']){assert.equal(f.controls.startProjectIntent(text),true,text);const fresh=fixture(null,{action:'new'});await fresh.run(text);assert.equal(fresh.calls[0]?.name,'create_work_project');assert.equal(fresh.calls[0].args.p_objective,text);}
 await assert.rejects(f.controls.handleProjectChat({developerConversation:true,actorId:actor,chatId:chat,message:'Add export support',softwareBuildIntent:true,savedProjectId:id},'untracked',[],false),/Durable tracking/);assert.equal(f.calls.length,0);
});

test('actual route resumes bare and modal failed-project controls without classifier calls or fallback',async()=>{
 for(const message of ['Resume','Can you resume?','Please resume the project']){
  const f=fixture({...project(),status:'failed'});await f.run(message);assert.equal(f.prompts.length,0);assert.deepEqual(f.calls.map(c=>[c.name,c.args.p_action]),[['control_work_project','resume']]);
 }
 const untracked=fixture({...project(),status:'failed'},{tracked:false});await assert.rejects(untracked.run('Resume'),/Durable tracking/);assert.equal(untracked.calls.length,0);assert.equal(untracked.prompts.length,0);
 const denied=fixture({...project(),status:'failed'},{rpcError:'Scope is not eligible for recovery'});await assert.rejects(denied.run('Can you resume?'),/not eligible/);assert.deepEqual(denied.calls.map(c=>c.name),['control_work_project']);assert.equal(denied.prompts.length,0);
});

test('semantic new software in a terminal project chat creates a fresh ordinary proposal without predecessor authority',async()=>{
 for(const status of ['completed','failed','stopped'])for(const message of ['I want a new inventory dashboard','Add a feature to a separate new app','Build a separate booking portal']){
  const f=fixture({...project(),status},{action:'new'}),out=await f.run(message);
  assert.equal(f.prompts.length,1);assert.equal(out.savedProjectChange,false);assert.equal(f.calls.length,1);assert.equal(f.calls[0].name,'create_work_project');assert.equal(f.calls[0].args.p_objective,message);assert.equal(f.calls[0].args.p_repository,null);
  assert.equal('p_source' in f.calls[0].args,false);assert.equal('p_baseline' in f.calls[0].args,false);assert.match(out.projectReply,/request scoped coding approval/);
 }
 const active=fixture({...project(),status:'running',phase:'development'},{action:'new'}),out=await active.run('I want a new inventory dashboard');assert.equal(active.calls.length,0);assert.match(out.projectReply,/Start a separate chat/);
 const untracked=fixture(project(),{action:'new',tracked:false});await assert.rejects(untracked.run('I want a new inventory dashboard'),/Durable chat request tracking/);assert.equal(untracked.calls.length,0);
 const denied=fixture(project(),{action:'new',rpcError:'Another active project prevents creation'});await assert.rejects(denied.run('I want a new inventory dashboard'),/active project/);assert.deepEqual(denied.calls.map(c=>c.name),['create_work_project']);
});

const contextOverflow='Required management decision evidence exceeds bounded context; do not omit current contracts, unresolved exceptions, or necessary assignment results.';
function managementResumeFixture(options={}){
 const missionId=randomUUID(),jobId=randomUUID(),principalId=randomUUID(),agentId=randomUUID();
 const p={...project(),status:'paused',phase:'research',organization_version:1,active_mission_id:missionId,updated_at:'2026-11-30T01:56:49.225758+00:00',...options.project};
 const tables={
  work_projects:[{...p}],
  agent_missions:[{id:missionId,project_id:id,project_kind:'management',project_evidence:{organizationNodeId:principalId},status:'blocked',detail:contextOverflow,calls:0,routing_calls:0,actual_tokens:0,reserved_tokens:0}],
  mission_assignments:[{id:jobId,mission_id:missionId,role:'work',status:'failed',detail:contextOverflow,agent_id:agentId,payload:{organizationNodeId:principalId}}],
  project_organization_assignments:[{assignment_id:jobId,node_id:principalId}],
  project_organization_nodes:[{id:principalId,project_id:id,agent_id:agentId,kind:'director',status:'active'}],
 };
 options.change?.(tables);
 const calls=[],preflights=[],order=[],reads=[];
 const db={from(table){
  reads.push(table);const filters=[];let rowLimit,range;
  const result=()=>{let data=(tables[table]??[]).filter(row=>filters.every(([key,value,op])=>op==='in'?value.includes(row[key]):row[key]===value));if(range)data=data.slice(range[0],range[1]+1);return {data:data.slice(0,rowLimit),error:null};};
  return {select(){return this;},eq(key,value){filters.push([key,value]);return this;},in(key,value){filters.push([key,value,'in']);return this;},order(){return this;},range(a,b){range=[a,b];return this;},limit(n){rowLimit=n;return this;},async returns(){return result();},async maybeSingle(){const out=result();return {...out,data:out.data[0]??null};},async single(){const out=result();return {...out,data:out.data[0]??null};},then(ok){return Promise.resolve(result()).then(ok);}};
 }};
 const {handleProjectChat}=modules({
  '@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},
  '@/lib/projects/store':{projectForChat:async()=>p,projectRpc:async(name,args)=>{if(name==='project_spending_hold')return null;order.push('resume');calls.push({name,args:plain(args)});return {...p,status:'running',detail:'Continuing the saved work.'};}},
  '@/lib/projects/management-context':{...modules()('@/lib/projects/management-context'),buildManagementDecisionContext:(input)=>{
   order.push('preflight');preflights.push([input.project.id,input.principalId]);
   assert.equal(input.evidence.find(e=>e.id===jobId).status,'running');
   options.onPreflight?.(tables);if(options.preflightError)throw Error(options.preflightError);
   return 'x'.repeat(options.preflightChars??95000);
  }},
 })('@/lib/developer/project-conversation');
 const expectedHash='management-context-preparation-v1:'+createHash('sha256').update(JSON.stringify(['management-context-preparation-v1',p.id,p.status,p.active_mission_id,p.updated_at])).digest('hex');
 return {calls,preflights,order,reads,principalId,expectedHash,run:(message='Resume this project.')=>handleProjectChat({developerConversation:true,actorId:actor,chatId:chat,message},'same-project-resume',[],true)};
}

test('ordinary resume preflights the exact bound management principal before the existing writer',async()=>{
 const f=managementResumeFixture();assert.match(await f.run(),/Continuing the saved work/);
 assert.deepEqual(f.preflights,[[id,f.principalId]]);assert.deepEqual(f.order,['preflight','resume']);
 assert.deepEqual(f.calls,[{name:'control_work_project',args:{p_id:id,p_actor:actor,p_chat:chat,p_action:'resume',p_hash:f.expectedHash}}]);
});
test('management resume cannot write while required context still exceeds its existing bound',async()=>{
 for(const options of [{preflightError:contextOverflow},{preflightChars:96001}]){
  const f=managementResumeFixture(options);await assert.rejects(f.run(),/bounded context|cannot fit/);
  assert.equal(f.preflights.length,1);assert.equal(f.calls.length,0);
 }
});
test('resume snapshot retains the original owner state and timestamp precision across async preflight',async()=>{
 const f=managementResumeFixture({onPreflight:t=>{t.work_projects[0].updated_at='2026-11-30T01:56:49.225759+00:00';}});
 await f.run();assert.equal(f.calls[0].args.p_hash,f.expectedHash,'SQL must receive the original snapshot and reject a later owner action');
 const missing=managementResumeFixture({project:{updated_at:undefined}});await assert.rejects(missing.run(),/recovery version/);assert.equal(missing.calls.length,0);
});
test('management resume refuses mismatched assignment, principal and prior inference before preflight or writes',async()=>{
 for(const change of [
  t=>{t.project_organization_assignments[0].node_id=randomUUID();},
  t=>{t.project_organization_nodes[0].project_id=randomUUID();},
  t=>{t.project_organization_nodes[0].agent_id=randomUUID();},
  t=>{t.project_organization_nodes[0].kind='worker';},
  t=>{t.project_organization_nodes[0].status='retired';},
  t=>{t.mission_assignments[0].detail='Different operation failed';},
  t=>{t.mission_assignments.push({...t.mission_assignments[0],id:randomUUID()});},
  t=>{t.agent_missions[0].project_id=randomUUID();},
  t=>{t.agent_missions[0].project_evidence.organizationNodeId=randomUUID();},
  ...['calls','routing_calls','actual_tokens','reserved_tokens'].map(key=>t=>{t.agent_missions[0][key]=1;}),
 ]){
  const f=managementResumeFixture({change});await assert.rejects(f.run(),/recovery|assignment|principal/);
  assert.equal(f.preflights.length,0);assert.equal(f.calls.length,0);
 }
});
test('unrelated saved resume and pause controls retain their existing path',async()=>{
 const ordinary=managementResumeFixture({change:t=>{t.agent_missions[0].project_kind='research';}});
 await ordinary.run();assert.equal(ordinary.preflights.length,0);assert.equal(ordinary.calls[0].args.p_action,'resume');
 for(const message of ['Pause this project.','Stop this project.']){
  const f=managementResumeFixture();await f.run(message);assert.equal(f.reads.length,0);assert.equal(f.preflights.length,0);assert.equal(f.calls.length,1);
 }
});
test('a project in its release is not complete: a change alters nothing, and its status says so',async()=>{
 const p={...project(),status:'verifying',detail:'Production runs the change; live acceptance is running.',result:'Ready for deployment: Inventory.'};
 const change=fixture(p),answer=await change.run('Please add CSV export and filters');
 assert.equal(change.calls.length,0);assert.match(answer.projectReply,/not complete until every requirement is proven/);
 const asked=await fixture(p).run('project status');
 assert.match(asked.projectReply,/live acceptance is running[\s\S]*not marked this project complete/);
});
