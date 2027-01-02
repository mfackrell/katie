import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {modules} from './helpers/load-project-modules.mjs';

// Software projects start only in a conversation opened for the Developer Orchestrator. A pasted chat with another
// assistant once started a project in an ordinary conversation, and "stop the developer orchestarors work" was then
// answered with "I can't". These tests run the statements of the real route that decide both. The texts are synthetic.
const actor=randomUUID(),chat=randomUUID(),repo=randomUUID(),id=randomUUID();
const plain=x=>JSON.parse(JSON.stringify(x));
const PASTE=`fix it. remove the export blockers, keep the size limit and get the nightly run going again today. dont change anything else.

The nightly run is working again. Verified at 2:45 PM.

    Export failures no longer end the run when a valid file was saved.

    The size limit remains enforced.

what did it export?

Not much, unfortunately. It exported two files and then ended by itself.

add another run this afternoon

I'll add one optional run from 4 to 5 PM today. Everything else stays as it is.`;
const project=(status='running',extra={})=>({id,actor_id:actor,chat_id:chat,profile:'software',status,phase:'research',objective:'Build an inventory dashboard with persistent records.',clarifications:'',
 repository_id:repo,repository_full_name:'owner/inventory',verified_sha:'a'.repeat(40),baseline_sha:'b'.repeat(40),preview:null,detail:'Researching the requested outcome.',result:null,spec:null,
 cycles:0,max_cycles:8,active_mission_id:null,organization_version:1,...extra});
const source=readFileSync('app/api/chat/route.ts','utf8');
const segment=(a,b)=>{const start=source.indexOf(a),end=source.indexOf(b,start);assert.ok(start>=0&&end>start,a);return source.slice(start,end);};
const early=segment('    const developerConversation =','    const repoInjectionEnabled =');
const classifier=segment('    let softwareBuildIntent =','    const pdfReviewContinuation =');
const dispatch=segment('    const executiveReply=null','    // A verified, file-only PDF upload');
const compile=s=>ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const NEW=message=>({executionKind:'software_build',executionSourceQuote:message.slice(0,60).trim(),action:'new',sourceQuote:message.slice(0,60).trim()});
const TALK=()=>({executionKind:'conversation',action:'same'});

function fixture({purpose='developer',saved=null,answer=NEW,history=[],repos=[{id:repo,repository_full_name:'owner/inventory'}],guest=false,used=null,authorized=null,owner=true}={}){
 const calls=[],prompts=[];
 const rpc=async(name,args)=>{
  if(name==='project_spending_hold')return used;if(name==='project_spending')return {ceiling:5000000,spent:1230000,reserved:0};
  calls.push({name,args:plain(args)});if(name==='project_authorize_spending')return authorized;
  const status=args.p_action==='stop'?'stopped':args.p_action==='pause'?'paused':'running';
  return {...(saved??project()),id:args.p_id,status,detail:args.p_action?`Project ${status}.`:'Researching.'};};
 const db={from:table=>({select(){return this;},eq(){return this;},order(){return this;},limit:async()=>({data:repos,error:null}),
  maybeSingle:async()=>({data:table==='chats'?{purpose}:null,error:null})})};
 const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/projects/store':{projectForChat:async()=>saved,projectRpc:rpc},
  '@/lib/projects/management-context-preflight':{preflightManagementResume:async()=>null}});
 const controls=load('@/lib/developer/project-conversation'),context=load('@/lib/developer/project-context');
 const progress=load('@/lib/chat/task-progress'),router=load('@/lib/router/model-intent');
 async function run(message){
  const provider={name:'openai',listModels:async()=>[],generate:async params=>{prompts.push(params.user);const value=answer(message);if(value===null)throw Error('provider down');
   return {text:JSON.stringify(value),model:params.modelId,provider:'openai'};}};
  // An active task in the ledger is what had the pasted text classified in the first place.
  const state=progress.applyUserToTaskProgress(progress.emptyTaskProgress(),{messageId:'earlier',text:'Write a CFO biography',projectTransition:{action:'new',sourceQuote:'Write a CFO biography'}});
  return plain(await vm.runInNewContext(compile(`(async()=>{${early}let contextClassification=null;${classifier}${dispatch}
   return {projectReply,softwareBuildIntent,note:developerConversationNote({developerConversation,message,softwareBuildIntent,project:savedDeveloperProject})};})()`),{
   ...controls,...context,...progress,actorId:actor,chatId:chat,message,requestId:'request-'+randomUUID(),requestTracked:true,
   isGuestSession:guest,currentAgentTask:()=>null,fileReferences:[],requestImages:[],newAttachments:[],
   getSupabaseAdminClient:()=>db,loadFullBenchmarkBinding:async()=>null,projectForChat:async()=>saved,
   priorTaskProgress:state,contextProjects:[],freshTaskEvidence:[],freshTaskDescriptions:new Map(),
   taskIdentityText:message,taskProgressUserMessageId:'new-user-turn',attachmentHistory:history,
   request:{headers:{get:()=>'stable'}},verifiedProjectOwnerSession:async()=>owner,getAvailableProviders:()=>[provider],selectControlPlaneDecisionModels:()=>[{provider,modelId:'gpt-5.6-sol'}],
   resolveProjectTransition:router.resolveProjectTransition,savedDraftReply:null,effectiveRepoId:null,process:{env:{}},console:{...console,info(){},warn(){},error(){}},Map,Set,
  }));
 }
 return {run,calls,prompts,controls};
}

test('an ordinary conversation starts, changes and resumes no project, whatever its text or its classification says',async()=>{
 for(const saved of [null,project('stopped'),project('completed'),project('failed')])
  for(const message of [PASTE,'Build a browser app that tracks inventory','Commission a NEW Developer Orchestrator project for an inventory app','Add CSV export to the app','Fix your GitHub repository routing code','Resume the project','build it']){
   const f=fixture({purpose:'conversation',saved}),out=await f.run(message);
   assert.equal(f.calls.length,0,message);assert.equal(out.projectReply,null,message);
  }
});

test('a project left in an ordinary conversation answers none of its messages',async()=>{
 // "actually ... done" and "I want ..." reached the saved project as commands and were answered with its status.
 for(const message of ['Actually I am done for today','I want to talk about your progress','Stop','also, status is not everything']){
  const f=fixture({purpose:'conversation',saved:project('stopped'),answer:TALK}),out=await f.run(message);
  assert.equal(out.projectReply,null,message);assert.equal(f.calls.length,0,message);assert.equal(f.prompts.length,0,message);
 }
});

test('a project still active in an ordinary conversation can be halted there and nothing else',async()=>{
 for(const [message,action] of [['stop the project','stop'],['Pause it','pause']]){
  const f=fixture({purpose:'conversation',saved:project()}),out=await f.run(message);
  assert.deepEqual(f.calls.map(c=>[c.name,c.args.p_action]),[['control_work_project',action]]);assert.match(out.projectReply,/Project (?:stopped|paused)/);
 }
 for(const message of ['Add export support','Resume the project','Keep the button blue',PASTE]){
  const f=fixture({purpose:'conversation',saved:project()}),out=await f.run(message);
  assert.equal(f.calls.length,0,message);assert.equal(out.projectReply,null,message);
 }
});

test('the answering model is told what an ordinary conversation cannot do, only when software projects are the topic',async()=>{
 for(const message of ['Build a browser app that tracks inventory','stop the developer orchestarors work']){
  const out=await fixture({purpose:'conversation'}).run(message);
  assert.match(out.note,/ordinary conversation/);assert.match(out.note,/never say or imply that it was/);assert.match(out.note,/“Developer Orchestrator” in the menu/);
 }
 assert.equal((await fixture({purpose:'conversation',answer:TALK}).run('What did you think of the movie?')).note,null);
});

test('a guest or an unreadable purpose never reaches a project',async()=>{
 const f=fixture({guest:true,saved:project()});assert.equal((await f.run('stop the project')).projectReply,null);assert.equal(f.calls.length,0);
 const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>({from:()=>({select(){return this;},eq(){return this;},maybeSingle:async()=>({data:null,error:{message:'down'}})})})}});
 await assert.rejects(load('@/lib/developer/project-conversation').isDeveloperConversation(actor,chat),/purpose unavailable/);
});

test('a Developer Orchestrator conversation starts a project from any wording',async()=>{
 for(const message of ['Commission a NEW Developer Orchestrator project for an inventory app','could you put together something that tracks our inventory','I want you to ship a stock page']){
  const f=fixture(),out=await f.run(message);
  assert.deepEqual(f.calls.map(c=>c.name),['create_work_project'],message);assert.equal(f.calls[0].args.p_objective,message);
  assert.equal(f.calls[0].args.p_repository,repo,'The only connected repository needs no question');assert.match(out.projectReply,/persistent project/);
 }
 const several=fixture({repos:[{id:repo,repository_full_name:'owner/inventory'},{id:randomUUID(),repository_full_name:'owner/other'}]});
 await several.run('I want you to ship a stock page');assert.equal(several.calls[0].args.p_repository,null,'Several repositories: the project asks');
 const talk=fixture({answer:TALK}),out=await talk.run('what can you do in here?');assert.equal(talk.calls.length,0);assert.equal(out.projectReply,null);assert.match(out.note,/no project in this conversation yet/);
});

test('a pasted conversation is asked about, never obeyed',async()=>{
 const pasted=message=>({...NEW(message),copiedReply:'Export failures no longer end the run when a valid file was saved.'});
 const f=fixture({answer:pasted}),out=await f.run(PASTE);
 assert.equal(f.calls.length,0);assert.equal(out.projectReply,f.controls.PASTED_CONVERSATION_QUESTION);assert.match(f.prompts[0],/Fill copiedReply first/);
 const active=fixture({saved:project(),answer:pasted}),reply=(await active.run(PASTE)).projectReply;
 assert.equal(active.calls.length,0);assert.match(reply,/haven’t changed the project/);
 const quoted=fixture({saved:project(),answer:message=>({...NEW(message),copiedReply:'It was killed.',control:'stop'})});await quoted.run('kill it now\n\nIt was killed.');
 assert.equal(quoted.calls.length,0,'A stop inside copied text is not the user stopping the project');
 // The sentence must really be in the message, and one line is never a copied conversation.
 for(const [message,copiedReply] of [['Build a stock page\nwith search','It is already live.'],['The export is done, now build the import','The export is done'],['Build a stock page\nwith search','']]){
  const own=fixture({answer:text=>({...NEW(text),copiedReply})});await own.run(message);assert.deepEqual(own.calls.map(c=>c.name),['create_work_project'],message);
 }
});

test('the answer to that question starts the project with the pasted text as reference only',async()=>{
 const question=fixture().controls.PASTED_CONVERSATION_QUESTION;
 const history=[{id:'1',role:'user',content:PASTE},{id:'2',role:'assistant',content:question}];
 for(const message of ['yes','yes, build the afternoon run']){
  const f=fixture({history}),out=await f.run(message);
  assert.deepEqual(f.calls.map(c=>c.name),['create_work_project'],message);const objective=f.calls[0].args.p_objective;
  assert.ok(objective.startsWith(message));assert.match(objective,/for reference only: establish what is already done/);assert.ok(objective.endsWith(PASTE));
  assert.match(out.projectReply,/persistent project/);assert.match(f.prompts[0],/just asked whether to build something from it/);
 }
 const no=fixture({history,answer:TALK});assert.equal((await no.run('no')).projectReply,null);assert.equal(no.calls.length,0);
 const later=fixture({history:[...history,{id:'3',role:'user',content:'no'},{id:'4',role:'assistant',content:'All right.'}]});
 await later.run('Build a stock page');assert.equal(later.calls[0].args.p_objective,'Build a stock page','An old question is not answered later');
});

test('any wording that means stop stops the project of that conversation',async()=>{
 for(const [control,message] of [['stop','stop the developer orchestarors work'],['stop','kill it'],['stop','please make it quit, I already have this'],['pause','give it a rest until tomorrow'],['resume','ok carry on with that']]){
  const f=fixture({saved:project(control==='resume'?'paused':'running'),answer:()=>({control,action:'same',executionKind:'software_build'})}),out=await f.run(message);
  assert.deepEqual(f.calls.map(c=>[c.name,c.args.p_action]),[['control_work_project',control]],message);assert.ok(out.projectReply,message);
 }
 // Fixed commands need no model at all.
 const direct=fixture({saved:project(),answer:()=>null});await direct.run('stop the project');assert.equal(direct.prompts.length,0);assert.equal(direct.calls[0].args.p_action,'stop');
});

test('only the signed-in owner raises the spending limit, with a clear total; "continue" is no amount',async()=>{
 const raise='raise the spending limit to $12.50',spent={ceiling:5000000,spent:30860000,reserved:0};
 const saved=(status,held=false)=>({...spent,ceiling:12500000,status,held});
 for(const [status,says] of [['running',/is now \$12\.50; \$30\.86 of \$12\.50 is used\. Work continues/],['paused',/stays paused until you say/]]){
  const f=fixture({saved:project('blocked'),authorized:saved(status),answer:()=>null}),out=await f.run(raise);
  assert.deepEqual(f.calls,[{name:'project_authorize_spending',args:{p_id:project().id,p_actor:actor,p_chat:chat,p_ceiling:12500000}}]);assert.match(out.projectReply,says);assert.ok(out.projectReply.includes(':'+status+' -->'));
 }
 assert.match((await fixture({saved:project('blocked'),authorized:saved('blocked',true),answer:()=>null}).run(raise)).projectReply,/can cost more than what is left, so it stays stopped/);
 for(const [message,options,says] of [[raise,{owner:false},/Only the signed-in owner/],['Raise the spending limit',{},/Tell me the new total/],['increase the project budget by $5',{},/Tell me the new total/],['raise the spending limit to $5 or $10',{},/Tell me the new total/],['Set the spending limit to $50 and warn the user',{},/inside the software/],['raise the spending limit to $10,000',{},/at most \$1,000/]]){
  const f=fixture({saved:project('blocked'),answer:()=>null,...options}),out=await f.run(message);assert.match(out.projectReply,says,message);assert.equal(f.calls.length,0,message);
 }
 for(const [message,amount] of [["Please raise Checkers' spending limit to $40",40],['set its spending cap to 15 dollars',15],['raise the spending limit to $1,000',1000],['raise the spending limit from $5 to $10.50 please.',10.5],['increase the spending limit of this project to $8 total',8],['Change the monthly spending limit to $500',null],['Set a spending limit of $50 per user',null],['Set the spending limit to $50 per user',0],['Should I raise the spending limit to $10?',null],['Set the font size limit to 20',null],['Change the spending chart to blue',null],['Do not raise the spending limit to $10',null]])
  assert.equal(fixture().controls.spendingLimitRequest(message),amount,message);
 // Nothing that the owner says to go on starts a project at its limit.
 for(const status of ['blocked','paused']){
  const f=fixture({saved:project(status),used:spent,answer:()=>null}),out=await f.run('continue');
  assert.match(out.projectReply,/has used \$30\.86 of \$5\.00, its spending limit, so nothing was started/);assert.equal(f.calls.length,0);
 }
});

test('an unclear wish is asked about and an unread message changes nothing',async()=>{
 const unclear=fixture({saved:project(),answer:()=>({control:'unclear',action:'same',executionKind:'conversation'})});
 assert.match((await unclear.run('hmm not sure about this one, maybe enough')).projectReply,/stop this project, pause it, or leave it/);assert.equal(unclear.calls.length,0);
 const down=fixture({saved:project(),answer:()=>null});
 assert.match((await down.run('call the whole thing off')).projectReply,/nothing was started, changed or stopped/);assert.equal(down.calls.length,0);
 for(const saved of [null,project('stopped'),project('completed')]){
  const none=fixture({saved,answer:()=>({control:'stop',action:'same',executionKind:'conversation'})});
  assert.match((await none.run('call it off')).projectReply,/nothing to stop/);assert.equal(none.calls.length,0);
 }
});

test('a wish to continue answers plainly when there is nothing to continue',async()=>{
 const answer=()=>({control:'resume',action:'same',executionKind:'conversation'});
 for(const [status,expected] of [['running',/already running/],['stopped',/can’t be continued/],['completed',/can’t be continued/]]){
  const f=fixture({saved:project(status),answer}),out=await f.run('ok go on with it');assert.match(out.projectReply,expected);assert.equal(f.calls.length,0,status);
 }
 const failed=fixture({saved:project('failed'),answer});await failed.run('ok go on with it');assert.deepEqual(failed.calls.map(c=>c.args.p_action),['resume']);
});

test('status and requirement changes are read by meaning in the saved project',async()=>{
 const status=fixture({saved:project(),answer:()=>({control:'status',action:'same',executionKind:'conversation'})});
 assert.match((await status.run('where are we with this?')).projectReply,/Current phase: research.*Spent: \$1\.23 of \$5\.00/);assert.equal(status.calls.length,0);
 const message='Could the header be blue instead',change=fixture({saved:project(),answer:()=>({executionKind:'software_build',executionSourceQuote:message,action:'amend',sourceQuote:message})});
 await change.run(message);assert.deepEqual(change.calls.map(c=>[c.name,c.args.p_action,c.args.p_text]),[['control_work_project','amend',message]]);
 const question=fixture({saved:project(),answer:TALK});await question.run('Does the header look blue to you?');assert.equal(question.calls.length,0);
});
