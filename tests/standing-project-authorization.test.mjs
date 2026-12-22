import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';

// The server decides a covered project's first authorization and scope approval (see
// supabase/migrations/*_standing_project_authorization.sql). What the application says and shows follows the same
// coverage question. Synthetic owners, projects and repositories; no real identifiers.
const actor=randomUUID(),chat=randomUUID(),repo=randomUUID(),standing=randomUUID();

// A database that answers the two coverage questions and records every question asked.
function coverage(state){
 const db={calls:[],reads:[],inserts:[],async rpc(name,args){
  db.calls.push({name,args});
  if(name==='project_provider_mode')return state.providerError?{data:null,error:{message:'provider state unavailable'}}:{data:'provider' in state?state.provider:false,error:null};
  if(name==='project_standing_authorization')return state.coverageError?{data:null,error:{message:'coverage unavailable'}}:{data:state.standing??null,error:null};
  if(name==='project_publish')return {data:null,error:null};
  throw Error('Unexpected database function '+name);
 }};
 return db;
}

test('a project is decided on the standing authorization only as an organization project, outside a provider trial, and covered',async()=>{
 const {standingDecidesProject,projectStandingAuthorization}=modules()('@/lib/projects/standing-authorization');
 const id=randomUUID();let db=coverage({standing});
 assert.equal(await standingDecidesProject(db,{id,organization_version:1}),standing);
 assert.deepEqual(db.calls,[{name:'project_provider_mode',args:{p_project:id}},{name:'project_standing_authorization',args:{p_project:id}}]);
 for(const project of [{id,organization_version:0},{id,organization_version:null},{id},{id:'not-a-project',organization_version:1}]){
  db=coverage({standing});assert.equal(await standingDecidesProject(db,project),null,JSON.stringify(project));assert.deepEqual(db.calls,[]);
 }
 // A provider trial keeps its own controls; an unknown answer is not "no trial".
 for(const provider of [true,null,'false']){
  db=coverage({standing,provider});assert.equal(await standingDecidesProject(db,{id,organization_version:1}),null);
  assert.deepEqual(db.calls.map(c=>c.name),['project_provider_mode']);
 }
 for(const answer of [null,'not-a-uuid',42,{id:standing}])assert.equal(await projectStandingAuthorization(coverage({standing:answer}),id),null);
 for(const failure of [{providerError:true},{standing,coverageError:true}])
  await assert.rejects(standingDecidesProject(coverage(failure),{id,organization_version:1}),e=>e.name==='LifecycleImpediment'&&e.reason==='standing_authorization_unavailable');
});

// handleProjectChat with the project store and the database replaced. Every project it saves is an organization
// project; coverage is asked about the saved one. One loader serves every scenario.
let current=null;
const chatModules=modules({
 '@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>current.db},
 '@/lib/projects/store':{projectForChat:async(a,c)=>{assert.equal(a,actor);assert.equal(c,chat);return current.state.project;},
  projectRpc:async(name,args)=>{current.saved.push({name,args});return {...current.state.next,id:current.state.next.id??args.p_id};}},
});
const {handleProjectChat}=chatModules('@/lib/developer/project-conversation'),{projectMessage}=chatModules('@/lib/projects/contract');
function conversation(state){
 const db=coverage(state),saved=[];
 db.from=table=>{
  assert.equal(table,'repo_sync_runs');
  const q={select:()=>q,eq:()=>q,order:()=>q,limit:async()=>({data:[{id:repo,repository_full_name:'owner/inventory'}],error:null}),maybeSingle:async()=>({data:{id:repo},error:null})};
  return q;
 };
 // The conversation shows the project's latest message, as the chat does.
 const history=state.project?[{role:'assistant',content:projectMessage(state.project.id,state.project.status,state.project.detail)}]:[];
 const say=message=>{current={db,saved,state};return handleProjectChat({developerConversation:true,actorId:actor,chatId:chat,message,softwareBuildIntent:true},'request-'+randomUUID(),history,true);};
 return {db,saved,say};
}
const base={actor_id:actor,chat_id:chat,organization_version:1,profile:'software',objective:'Build an inventory dashboard with persistent records.',
 clarifications:'',repository_id:repo,repository_full_name:'owner/inventory',approved_hash:null,approval_hash:null,spec:null,cycles:0,max_cycles:8,active_mission_id:null};
const completed={...base,id:randomUUID(),status:'completed',phase:'assessment',verified_sha:'a'.repeat(40),baseline_sha:'b'.repeat(40),detail:'Delivered.'};
const running={...base,id:randomUUID(),status:'running',phase:'research',detail:'Researching the requested outcome.'};
const asking={...base,id:randomUUID(),status:'awaiting_input',phase:'research',repository_id:null,repository_full_name:null,detail:'Which repository should I use?'};
const replies=[
 {path:'creation',project:null,next:{...base,status:'running',phase:'research',detail:'Researching.'},message:'Build a saved checklist app',rpc:'create_work_project',
  covered:'Your standing authorization covers the project’s approvals, so none of them waits for you',ordinary:'request scoped coding approval'},
 {path:'change proposal',project:completed,next:{...base,id:randomUUID(),status:'running',phase:'research',detail:'Saved.'},message:'Can you add export support',rpc:'create_project_followup',
  covered:'Your standing authorization covers the new work’s approvals, so it starts without waiting for you.',ordinary:'The new work needs its own financial authorization and exact scope approval before coding.'},
 {path:'clarification',project:running,next:{...running,detail:'Your project clarification is saved. I will revise research/specification and request a new scope approval; prior work is preserved.'},message:'Please add CSV export to the inventory dashboard',rpc:'control_work_project',
  covered:'your standing authorization covers the new scope approval',ordinary:'request a new scope approval'},
 {path:'context',project:running,next:{...running,phase:'specification',detail:'Reviewed research retained; specification and approval will be refreshed.'},message:'Project context: the dashboard keeps the existing navigation.',rpc:'control_work_project',
  covered:'your standing authorization covers its scope approval',ordinary:'specification and approval will be refreshed'},
 {path:'repository answer',project:asking,next:{...asking,status:'running',repository_id:repo},message:'owner/inventory',rpc:'control_work_project',
  covered:'I saved the connected target repository and will prepare the current scope; your standing authorization covers its approval.',ordinary:'I saved the connected target repository and will prepare the current scope for approval.'},
];

test('every reply that used to announce an owner approval says that the standing authorization covers it, and only then',async t=>{
 const logged=[],error=console.error;console.error=(...args)=>logged.push(args.join(' '));t.after(()=>{console.error=error;});
 for(const r of replies){
  const covered=conversation({project:r.project,next:r.next,standing});
  const reply=await covered.say(r.message);
  assert.equal(covered.saved.length,1,r.path);assert.equal(covered.saved[0].name,r.rpc,r.path);
  assert.ok(reply.includes(r.covered),r.path+': '+reply);assert.ok(!reply.includes(r.ordinary),r.path+': '+reply);
  const savedId=r.next.id??covered.saved[0].args.p_id;
  assert.deepEqual(covered.db.calls.map(c=>[c.name,c.args.p_project]),[['project_provider_mode',savedId],['project_standing_authorization',savedId]],r.path+' asks about the saved project');
  for(const state of [{standing:null},{standing,provider:true},{standing,coverageError:true},{standing,providerError:true}]){
   const ordinary=conversation({project:r.project,next:r.next,...state});
   const text=await ordinary.say(r.message);
   assert.ok(text.includes(r.ordinary),r.path+' '+JSON.stringify(state)+': '+text);assert.ok(!/standing authorization/.test(text),r.path+': '+text);
   assert.deepEqual(ordinary.saved.map(s=>s.name),[r.rpc],'the decision itself is unchanged');
  }
  // A project outside the organization is never asked about.
  const legacy=conversation({project:r.project,next:{...r.next,organization_version:0},standing});
  assert.ok((await legacy.say(r.message)).includes(r.ordinary));assert.deepEqual(legacy.db.calls,[]);
 }
 assert.equal(logged.length,replies.length*2,'an unreadable coverage keeps the ordinary wording and is logged');
 assert.ok(logged.every(line=>line.startsWith('[Projects] Standing coverage unavailable for the reply')));
});

const spec={summary:'A saved checklist.',requirements:['Items persist after reload.'],allowedPaths:['app/checklist/'],
 milestones:[{title:'Checklist',instruction:'Build the checklist page.'}],finalContract:{scenarios:[{steps:['open the checklist','add an item']}]}};
const blocked={...base,id:randomUUID(),status:'blocked',phase:'specification',spec,token_allowance:60000,max_missions:64,
 deadline:'2099-01-01T00:00:00Z',budget_authorization_source:'legacy_default'};

function recovery(state){
 const db=coverage(state);db.from=table=>{
  db.reads.push(table);
  const q={select:()=>q,eq:()=>q,in:()=>q,order:()=>q,limit:()=>q,returns:()=>q,then:(resolve,reject)=>Promise.resolve({data:[],error:null}).then(resolve,reject),
   insert:async row=>{db.inserts.push(row);return {error:null};}};
  return q;
 };
 const {announceBlockedRecoveryResources}=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db}})('@/lib/projects/recovery-budget');
 return {db,announce:announceBlockedRecoveryResources};
}

test('a covered blocked project asks its owner for no spending approval; any other project still does',async()=>{
 const covered=recovery({standing});
 assert.equal(await covered.announce(blocked),false);
 assert.deepEqual(covered.db.calls.map(c=>c.name),['project_provider_mode','project_standing_authorization']);
 assert.deepEqual(covered.db.reads,[]);assert.deepEqual(covered.db.inserts,[]);
 for(const state of [{standing:null},{standing,provider:true}]){
  const ordinary=recovery(state);
  assert.equal(await ordinary.announce(blocked),true,JSON.stringify(state));
  assert.deepEqual(ordinary.db.inserts.map(row=>[row.project_id,row.event]),[[blocked.id,'developer_resource_approval_requested']]);
  assert.match(ordinary.db.calls.at(-1).args.p_text,/Additional spending approval is required/);
 }
 const legacy=recovery({standing});assert.equal(await legacy.announce({...blocked,organization_version:0}),true);
 assert.deepEqual(legacy.db.calls.map(c=>c.name),['project_publish']);
 await assert.rejects(recovery({standing,coverageError:true}).announce(blocked),e=>e.reason==='standing_authorization_unavailable');
});
