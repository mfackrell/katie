import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {readFileSync} from 'node:fs';
import {modules} from './helpers/load-project-modules.mjs';
import {measuring} from './helpers/start-measure.mjs';
import {gameFixture} from './fixtures/game-project.mjs';
import {currentGamePlan} from './fixtures/current-game-project.mjs';
const id=randomUUID(),sourceId=randomUUID(),actor=randomUUID(),chat=randomUUID(),repo=randomUUID();
const head='a'.repeat(40),base='b'.repeat(40),main='c'.repeat(40);
const contract={path:'/inventory',scenarios:[{name:'Saved stock remains',steps:[{action:'expectText',selector:'#stock',value:'10'}]}]};
const spec={name:'Inventory',summary:'Persistent stock dashboard',requirements:['Retain every inventory record.','Support keyboard navigation.'],allowedPaths:['app/inventory/','lib/inventory/'],milestones:[{title:'Inventory',instruction:'Build inventory controls',contract}],finalContract:contract};
const project=()=>({id,actor_id:actor,chat_id:chat,profile:'software',repository_id:repo,repository_full_name:null,status:'running',phase:'research',objective:'Add export to the saved inventory dashboard.',clarifications:'Retain existing records.',spec:null,approval_hash:null,approved_hash:null,baseline_sha:null,verified_sha:null,preview:null,milestone_index:0,cycles:0,max_cycles:8,max_missions:20,token_allowance:600000,deadline:new Date(Date.now()+3600000).toISOString(),active_mission_id:null,lease:randomUUID(),detail:null,result:null});
const source=()=>({sourceProjectId:sourceId,requestedChange:'Add export support',verifiedSource:true,acceptedOriginal:true,source:{status:'completed',profile:'software',objective:'Build inventory controls.',clarifications:'Preserve stored records.',repositoryId:repo,repositoryFullName:'owner/inventory',baselineSha:base,verifiedSha:head,preview:{url:'https://preview.example/inventory',headSha:head},approvedScopeHash:'d'.repeat(64),approvalHash:'d'.repeat(64),spec}});
process.env.PROJECT_PREVIEW_REPOSITORIES='owner/inventory';
const receiptTools=modules()('@/lib/agents/development');
// The files a target is asked for. The older tools know a version 1 game; the current ones are those of this repository.
const WORKFLOW='.github/workflows/autonomous-development.yml';
const olderTools={[WORKFLOW]:'project-browser-check.mjs projectAcceptance project-game-check.mjs project-game-rules.mjs','scripts/project-context.mjs':'export const GAME_PROJECT_CONTEXT_VERSION = 1;','scripts/project-ci.mjs':'checkGameModel(context,root,dependencies)','scripts/project-game-check.mjs':'runGameModelAcceptance','scripts/project-game-rules.mjs':'export function validateGameAcceptance export function runGameModelAcceptance'};
function fixture(p=project(),checkpoint=source(),options={}){
 const calls=[],github=[],read=[];
 const db={from(table){const result={data:[],error:null};return {select(){return this;},update(){return this;},eq(){return this;},not(){return this;},in(){return this;},order(){return this;},limit(){return this;},returns(){return this;},then(yes,no){return Promise.resolve(result).then(yes,no);},async maybeSingle(){return {data:table==='repo_sync_runs'?{repository_full_name:'owner/inventory'}:table==='project_runs'?options.history?.run??null:table==='agent_missions'?options.mission??options.history?.mission??null:table==='mission_assignments'?options.history?.job??null:null,error:null};}};}};
 const rpc=async(name,args)=>{calls.push({name,args});if(name==='project_followup_source')return checkpoint;if(name==='project_development_review_settlement')return options.history?.settlement??null;if(name==='claim_work_project')return p;if(name==='project_dispatch_recovery_candidates')return [];if(name==='finish_work_project')return true;return null;};
 class Octokit{repos={get:async()=>({data:{default_branch:'main',owner:{type:'User'}}}),getContent:async({path})=>{read.push(path);const text=(options.tools??olderTools)[path];if(text===undefined)throw Error('Not Found');return {data:{content:Buffer.from(text).toString('base64')}};},getBranch:async()=>{github.push({main:true});return {data:{commit:{sha:main}}};},getCommit:async args=>{github.push(args);if(options.commitMissing)throw Error('Not found');return {data:{sha:options.commitSha??args.ref}};}};users={getAuthenticated:async()=>({data:{type:'User',login:'owner'}})};}
 const runs=p.phase==='specification'?[{kind:'research',mission_id:randomUUID(),milestone_index:0,ordinal:1,outcome:{reviewedMissionId:'reviewed-research'}}]:[];
 const load=modules({'@octokit/rest':{Octokit},'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>measuring(db,p)},
  '@/lib/projects/store':{projectRpc:rpc,getDevelopmentProjectContext:async()=>options.history?.context??null,projectRuns:async()=>runs,milestoneEvidence:async()=>runs.map(r=>({phase:r.kind,index:0,missionStatus:'completed',result:options.research??'Reviewed new export API constraints.',evidence:r.outcome}))},
  '@/lib/projects/specification-recovery':{loadSpecificationRecovery:async()=>null,specificationProjectAdmission:()=>({requiredTokens:10000,requiredMissionSlots:3})},
  '@/lib/projects/specialist-dispatch':{runSpecialistResourceBatch:async()=>{}},
  '@/lib/agents/store':{readTask:async()=>options.history?.task},
  '@/lib/agents/development':{parseCompletionReceipt:receiptTools.parseCompletionReceipt,projectAcceptanceSchema:receiptTools.projectAcceptanceSchema,dispatchOwnerRenewedNativeDevelopment:async()=>false,recoverUnusedNativeStartup:async()=>false},
 });
 return {worker:load('@/lib/projects/worker'),followup:load('@/lib/projects/followup'),calls,github,read,p};
}
test('follow-up baseline pins exact retained commit after repository checks rather than newer main',async()=>{
 const f=fixture(),before=structuredClone(f.p);assert.equal(await f.worker.baseline(f.p),head);assert.equal(f.github.length,1);assert.equal(f.github[0].ref,head);assert.deepEqual(f.p,before);
 const missing=fixture(project(),source(),{commitMissing:true});await assert.rejects(missing.worker.baseline(missing.p),/Not found/);assert.equal(missing.github.some(x=>x.main),false);
 const wrong=fixture(project(),source(),{commitSha:main});await assert.rejects(wrong.worker.baseline(wrong.p),/Exact follow-up/);
 const changed=fixture({...project(),baseline_sha:main});await assert.rejects(changed.worker.baseline(changed.p),/immutable source/);assert.equal(changed.github.length,0);
 const ordinary=fixture(project(),null);assert.equal(await ordinary.worker.baseline(ordinary.p),main);assert.equal(ordinary.github[0].main,true);
});
test('partial failed/stopped/blocked sources retain raw verified commits without claiming accepted delivery',async()=>{
 for(const status of ['failed','stopped','blocked']){
  const cp=source();Object.assign(cp,{verifiedSource:false,acceptedOriginal:false});Object.assign(cp.source,{status,preview:null});
  const f=fixture(project(),cp);assert.equal(await f.worker.baseline(f.p),head);const [evidence]=f.followup.projectFollowupPlanningEvidence(await f.followup.loadProjectFollowupSource(f.p),f.p.objective);assert.equal(evidence.acceptedOriginal,false);assert.equal(evidence.verifiedSource,false);assert.equal(evidence.savedSpecification.scopeApproved,true);assert.match(evidence.note,/Unaccepted original work remains unaccepted/);
  cp.source.approvedScopeHash=null;const [pending]=f.followup.projectFollowupPlanningEvidence(await f.followup.loadProjectFollowupSource(f.p),f.p.objective);assert.equal(pending.savedSpecification.scopeApproved,false);
  cp.source.verifiedSha=null;assert.equal(await f.worker.baseline(f.p),base);
  cp.source.baselineSha=null;await assert.rejects(f.worker.baseline(f.p),/no exact retained commit/);
 }
});
test('real research and specification dispatch preserve prior requirements, source paths and optional rules',async()=>{
 for(const phase of ['research','specification'])for(const game of [false,true]){
  const cp=source(),p={...project(),phase};if(game){p.profile='game';cp.source.profile='game';cp.source.spec={...spec,game:{enginePath:'lib/inventory/engine.mjs',rules:{sources:[{url:'https://rules.example/edition',quote:'Existing edition rule'}],mechanics:['Retain original turns']},acceptance:{scenarios:[{id:'saved-rule',kind:'model',expected:'exact original'}]}}};}
  const f=fixture(p,cp);const result=await f.worker.runProjectBatch();assert.equal(result.status,'processed');const child=f.calls.find(x=>x.name==='finish_work_project'&&x.args.p_action==='child');assert.ok(child,JSON.stringify(f.calls));
  const prior=child.args.p_data.evidence.priorProject;assert.deepEqual(JSON.parse(JSON.stringify(prior.savedSpecification.requirements)),spec.requirements);assert.deepEqual(JSON.parse(JSON.stringify(prior.savedSpecification.allowedPaths)),spec.allowedPaths);assert.equal(prior.source.startingCommit,head);assert.equal(prior.sourceProjectId,sourceId);assert.match(prior.note,/own financial and exact scope approval/);assert.equal('game' in prior.savedSpecification,game);if(game)assert.deepEqual(JSON.parse(JSON.stringify(prior.savedSpecification.game)),cp.source.spec.game);
  assert.equal(p.verified_sha,null);assert.equal(p.approved_hash,null);assert.equal(p.spec,null);
  if(phase==='specification')assert.equal(child.args.p_data.evidence.reviewedResearch.text,'Reviewed new export API constraints.');
 }
});
test('a source with another identity fails closed',async()=>{
 for(const patch of [{sourceProjectId:id},{source:{...source().source,repositoryId:randomUUID()}},{source:{...source().source,profile:'game'}},{verifiedSource:false}]){
  const f=fixture(project(),{...source(),...patch});await assert.rejects(f.followup.loadProjectFollowupSource(f.p));
 }
 const conflict=fixture({...project(),repository_full_name:'different/project'});await assert.rejects(conflict.followup.loadProjectFollowupSource(conflict.p),/repository/);
 const wrongRepo=source();wrongRepo.source.repositoryFullName='other/project';const mismatch=fixture(project(),wrongRepo);await assert.rejects(mismatch.worker.baseline(mismatch.p),/connected target/);
});
// A shorter form leaves out what stands elsewhere, and says so. No text of the owner is cut.
test('a predecessor that is too large in every form is a named stop with its numbers, and is never cut to fit',async()=>{
 for(const phase of ['research','specification']){
  const start=async length=>{
   const cp=source();cp.source.clarifications='A'.repeat(length);const f=fixture({...project(),phase},cp);
   assert.equal((await f.worker.runProjectBatch()).status,'processed');
   const [{p_action,p_data},...others]=f.calls.filter(x=>x.name==='finish_work_project').map(x=>x.args);assert.equal(others.length,0);return [p_action,p_data];
  };
  const [action,{detail,capacity}]=await start(25000),{chars,limit}=capacity.checks[0];
  assert.equal(action,'block');assert.equal(limit,24000);assert.ok(chars>25000&&chars<30000,String(chars));
  assert.deepEqual(JSON.parse(JSON.stringify(capacity)),{version:1,fits:false,checks:[{name:`${phase}.evidence`,chars,limit}]});
  assert.equal(detail,`Start capacity exceeded: ${phase}.evidence ${chars.toLocaleString('en-US')} of 24,000 characters (${(chars-limit).toLocaleString('en-US')} over).`);
  const room=limit-(chars-25000),[started,{evidence}]=await start(room);
  assert.equal(started,'child');assert.equal(evidence.priorProject.clarifications,'A'.repeat(room));assert.equal(JSON.stringify(evidence.priorProject).length,limit);assert.equal('shorterForm' in evidence.priorProject,false);
  assert.equal((await start(room+1))[1].capacity.checks[0].chars,limit+1);
 }
});
// The objective of a follow-up project states what its owner asked for, then and now (create_project_followup).
const composed=cp=>`ORIGINAL USER OUTCOME:\n${cp.source.objective}\n\nSAVED USER CLARIFICATIONS:\n${cp.source.clarifications}\n\nREQUESTED CHANGE:\n${cp.requestedChange}`;
test('a predecessor without room for its complete record starts in the longest form that has room, which says what it leaves out',async()=>{
 const plain=value=>JSON.parse(JSON.stringify(value)),steps=(name,count)=>Array.from({length:count},(_,i)=>({action:'expectText',selector:`#${name}-${i}`,value:'The saved value '.repeat(3).trim()}));
 const checks=[...Array.from({length:12},(_,i)=>({name:`Check ${i+1}`,passed:true,detail:'8 rendered application assertion(s) passed'})),{name:'Check 13',passed:false,detail:'The total is not shown'}],profiles=['mobile-390-light','desktop-dark'].map((id,i)=>({id,passed:i>0,screenshotSha256:'4'.repeat(64)}));
 const source13=(browser,model)=>{
  const cp=source(),finalContract={path:'/inventory',scenarios:Array.from({length:13},(_,i)=>({name:`Check ${i+1}`,steps:steps(`check-${i+1}`,browser)}))};
  const game=model===undefined?undefined:{enginePath:'lib/inventory/engine.mjs',rules:{rules:[{id:'turn',description:'One move for each turn'}]},acceptance:{schemaVersion:1,scenarios:[{id:'engine',kind:'model',ruleIds:['turn'],steps:steps('engine',model)},{id:'Check 1',kind:'browser',ruleIds:['turn'],steps:finalContract.scenarios[0].steps}]}};
  Object.assign(cp,{requestedChange:'Add export. '.repeat(60).trim()});
  Object.assign(cp.source,{profile:game?'game':'software',objective:'Build inventory controls. '.repeat(100).trim(),clarifications:'Preserve stored records. '.repeat(100).trim(),preview:{url:'https://preview.example/inventory',headSha:head,browserAcceptance:{passed:false,checks,visualAcceptance:{passed:false,profiles}}},
   spec:{...spec,requirements:Array.from({length:12},(_,i)=>`Requirement ${i+1} `.padEnd(300,'r')),milestones:[{title:'Inventory',instruction:'Build it',contract:finalContract}],finalContract,...(game?{game}:{})}});
  return cp;
 };
 const hidden=scenario=>({...scenario,steps:scenario.steps.length+' steps, not shown'}),by={shown:scenario=>scenario,hidden};
 // The complete record, the record without what stands elsewhere, and the two forms that count steps.
 for(const [browser,model,engineSteps,browserSteps] of [[1,undefined],[1,1],[10,undefined,null,'shown'],[17,undefined,null,'hidden'],[8,20,'shown','shown'],[9,80,'hidden','shown'],[17,80,'hidden','hidden']])for(const phase of ['research','specification']){
  const cp=source13(browser,model),plan=cp.source.spec,p={...project(),phase,profile:cp.source.profile,objective:composed(cp),clarifications:''},history=technicalHistory('ready'),f=fixture(p,cp,{history}),label=`${phase} ${browser} ${model}`;
  assert.equal((await f.worker.runProjectBatch()).status,'processed');
  const child=f.calls.find(x=>x.name==='finish_work_project')?.args;assert.equal(child.p_action,'child',label+JSON.stringify(child.p_data).slice(0,300));
  const prior=child.p_data.evidence.priorProject,{technicalHistory:shownHistory,preview,savedSpecification,...rest}=plain(prior);
  assert.ok(JSON.stringify(prior).length<=24000,label);
  const [forms]=[f.followup.projectFollowupPlanningEvidence(await f.followup.loadProjectFollowupSource(p),p.objective)],sizes=forms.map(form=>JSON.stringify(form).length);
  assert.deepEqual([plain(forms[0]),sizes],[plain(prior),[...sizes].sort((a,b)=>b-a)],'the longest form comes first');
  // Every form names what the owner approved, where the work stands and what is not accepted.
  assert.deepEqual([savedSpecification.requirements,savedSpecification.allowedPaths,savedSpecification.name,savedSpecification.summary,rest.source.startingCommit,rest.sourceProjectId,rest.acceptedOriginal],[plan.requirements,plan.allowedPaths,plan.name,plan.summary,head,sourceId,true],label);
  assert.equal(shownHistory.headSha,head);assert.equal(shownHistory.acceptsChangedCode,false);
  if(browserSteps===undefined){
   assert.deepEqual([rest.shorterForm,rest.objective,rest.clarifications,rest.requestedChange],[undefined,cp.source.objective,cp.source.clarifications,cp.requestedChange],label);
   assert.deepEqual([preview,savedSpecification.finalContract,savedSpecification.game],[plain(cp.source.preview),plain(plan.finalContract),plan.game&&plain(plan.game)],label);
   continue;
  }
  assert.match(rest.shorterForm,/^This start has no room for the complete record of the prior project/,label);
  for(const key of ['objective','clarifications','requestedChange'])assert.equal(key in rest,false,label);
  assert.deepEqual(preview.browserAcceptance,{passed:false,checks:[checks[12]],visualAcceptance:{passed:false,profiles:[profiles[0]]}},'what failed is named');
  assert.deepEqual(savedSpecification.finalContract,plain({...plan.finalContract,scenarios:plan.finalContract.scenarios.map(by[browserSteps])}),label);
  if(!plan.game)continue;
  const [engine,{steps:same,...played}]=plan.game.acceptance.scenarios;
  assert.deepEqual(savedSpecification.game,plain({...plan.game,acceptance:{...plan.game.acceptance,scenarios:[by[engineSteps](engine),{...played,stepsRef:'finalContract.scenarios[name=Check 1].steps'}]}}),label);
 }
 // A text of the owner that the new project does not state itself stays in every form.
 const cp=source13(17),f=fixture({...project(),objective:'Another wording.'},cp),[only]=f.followup.projectFollowupPlanningEvidence(await f.followup.loadProjectFollowupSource(f.p),f.p.objective);
 assert.deepEqual([only.objective,only.clarifications,only.requestedChange],[cp.source.objective,cp.source.clarifications,cp.requestedChange]);assert.match(only.shorterForm,/has no room/);
});

function technicalHistory(kind='retained'){
 const {digest}=modules()('@/lib/projects/contract'),missionId=randomUUID(),taskId=randomUUID(),scopeHash='d'.repeat(64),contractHash=digest(contract),sourceTreeSha='e'.repeat(40),receiptId=randomUUID(),authorizationId=randomUUID();
 const binding={version:1,projectId:sourceId,baseSha:base,baselineSha:base,scopeHash,contractHash,allowedPaths:spec.allowedPaths,contract};
 const acceptance={version:1,projectId:sourceId,contractHash,headSha:head,passed:true,checks:[{name:contract.scenarios[0].name,passed:true,detail:'Actual prior browser assertion passed'}]};
 const workflowReceipt={version:1,repository:'owner/inventory',run_id:71,issue_number:72,pr_url:kind==='ready'?'https://github.com/owner/inventory/pull/73':null,outcome:kind==='ready'?'READY':'BLOCKED',checks:{build:'success',test:'true',review:'pass',repair:'skipped',retest:'skipped',final_review:'skipped'},...(kind==='ready'?{tested_head_sha:head,reviewed_head_sha:head,projectAcceptance:acceptance}:{})};
 const verification={observedHeadSha:head,testedHeadSha:head,reviewedHeadSha:head,sourceTreeSha,baseSha:base,changedFiles:[{path:'app/inventory/page.tsx'}],projectAcceptance:acceptance,validation:{kind:'retained-native-verification',runId:'71',verificationDigest:'f'.repeat(64)},...(kind==='ready'?{pullRequest:workflowReceipt.pr_url}:{reviewSettlement:{kind:'retained-final-review-settlement',receiptId,authorizationId,sourceTreeSha,scopeHash,contractHash,workflowOutcome:'BLOCKED'}})};
 const run={project_id:sourceId,mission_id:missionId,kind:'development',binding,outcome:{head,taskId,verification}};
 const mission={id:missionId,project_id:sourceId,project_kind:'development',status:'completed'};
 const job={id:taskId,mission_id:missionId,role:'development',status:'completed',result:{verification:structuredClone(verification)}};
 const task={id:taskId,status:kind==='ready'?'ready':'blocked',repository_id:repo,repository_full_name:'owner/inventory',external:{issueNumber:72,receipt:workflowReceipt}};
 const settlement=kind==='ready'?null:{receiptId,authorizationId,projectId:sourceId,packageId:randomUUID(),missionId,assignmentId:taskId,candidateSha:head,sourceTreeSha,scopeHash,contractHash,binding,
  workflowReceipt,qualification:{kind:'retained-final-review-settlement',candidateSha:head,sourceTreeSha,scopeHash,contractHash,runId:'71',workflowConclusion:'failure',phase:'final-review',terminalEvent:'turn.completed',exitCode:0,findings:'PASS the retained source meets its technical contract',artifactId:74,artifactSha256:'f'.repeat(64),verificationDigest:'f'.repeat(64)},consumed:{verification:structuredClone(verification),browserAcceptance:acceptance}};
 return {run,mission,job,task,context:binding,settlement};
}
test('retained review stays historical BLOCKED-workflow evidence and reaches both planning phases without new execution',async()=>{
 for(const phase of ['research','specification']){
  const history=technicalHistory(),cp=source();cp.source.status='blocked';cp.acceptedOriginal=false;
  const f=fixture({...project(),phase},cp,{history}),before=structuredClone({history,cp,p:f.p});
  assert.equal((await f.worker.runProjectBatch()).status,'processed');const child=f.calls.find(c=>c.args?.p_action==='child');const prior=child.args.p_data.evidence.priorProject;
  assert.equal(prior.acceptedOriginal,false);assert.equal(prior.technicalHistory.headSha,head);assert.equal(prior.technicalHistory.workflowReceipt.outcome,'BLOCKED');assert.equal(prior.technicalHistory.review.receiptId,history.settlement.receiptId);assert.equal(prior.technicalHistory.review.qualification.findings,history.settlement.qualification.findings);
  assert.equal(prior.technicalHistory.acceptsChangedCode,false);assert.equal(prior.technicalHistory.authorizesChild,false);assert.match(prior.technicalHistory.note,/Do not purchase a repeat review/);assert.match(prior.technicalHistory.note,/different candidate cannot reuse/);
  assert.deepEqual({history,cp,p:f.p},before);assert.equal(f.github.length,0);assert.ok(f.calls.every(c=>['project_followup_source','project_development_review_settlement','claim_work_project','project_dispatch_recovery_candidates','finish_work_project'].includes(c.name)));
 }
});
test('ordinary READY history is retained only for its exact source and is never new child acceptance',async()=>{
 const history=technicalHistory('ready'),f=fixture(project(),source(),{history});const read=await f.followup.loadProjectFollowupSource(f.p);const [{technicalHistory:proof}]=f.followup.projectFollowupPlanningEvidence(read,f.p.objective);
 assert.equal(proof.workflowReceipt.outcome,'READY');assert.equal(proof.review.kind,'successful-native-workflow');assert.equal(proof.headSha,head);assert.equal(proof.acceptsChangedCode,false);assert.equal(proof.authorizesChild,false);
 assert.equal(f.p.verified_sha,null);assert.equal(f.p.approved_hash,null);assert.equal(f.calls.some(c=>c.name==='project_development_review_settlement'),false);
});
test('prior review rejects changed candidate, task, mission, scope, contract and consumed evidence associations',async()=>{
 const mutations=[
  h=>h.run.outcome.head=main,h=>h.run.binding.projectId=randomUUID(),h=>h.run.binding.contractHash='0'.repeat(64),
  h=>h.run.outcome.verification.reviewedHeadSha=main,h=>h.mission.project_id=randomUUID(),h=>h.mission.status='blocked',
  h=>h.job.mission_id=randomUUID(),h=>h.job.result.verification.testedHeadSha=main,h=>h.task.repository_id=randomUUID(),
  h=>h.settlement.candidateSha=main,h=>h.settlement.scopeHash='0'.repeat(64),h=>h.settlement.contractHash='0'.repeat(64),
  h=>h.settlement.consumed.verification.validation={},h=>h.settlement.receiptId=randomUUID(),h=>h.settlement.qualification.findings='FAIL original review',
 ];
 for(const mutate of mutations){const history=technicalHistory();mutate(history);const f=fixture(project(),source(),{history});await assert.rejects(f.followup.loadProjectFollowupSource(f.p));}
 const ready=technicalHistory('ready');ready.task.external.receipt.reviewed_head_sha=main;const wrong=fixture(project(),source(),{history:ready});await assert.rejects(wrong.followup.loadProjectFollowupSource(wrong.p));
});
test('injected or absent review history cannot manufacture a technical pass or transfer prior scope',async()=>{
 const cp={...source(),technicalHistory:{headSha:head,acceptsChangedCode:true,review:{verdict:'pass'}}},f=fixture(project(),cp);assert.equal((await f.followup.loadProjectFollowupSource(f.p)).technicalHistory,null);
 const history=technicalHistory(),amended=source();amended.source.approvedScopeHash='0'.repeat(64);const prior=fixture(project(),amended,{history});const read=await prior.followup.loadProjectFollowupSource(prior.p);assert.equal(read.technicalHistory.currentSourceScopeMatchesReview,false);assert.equal(read.technicalHistory.reviewedScopeHash,'d'.repeat(64));assert.equal(read.technicalHistory.authorizesChild,false);
});
test('a plan in the current format is coded only against tools that know it, and a version 1 plan against the tools there are',async()=>{
 const currentTools=Object.fromEntries(Object.keys(olderTools).map(path=>[path,readFileSync(path,'utf8')])),game=gameFixture(),options={};
 const earlier=()=>({...structuredClone(spec),allowedPaths:game.allowedPaths,milestones:[{title:'Game',instruction:'Build the game',contract:game.contract}],finalContract:game.contract,game:game.game});
 const listed=plan=>{const next=structuredClone(plan),{selector}=next.finalContract.scenarios[0].steps.find(step=>step.action.startsWith('expect'));for(const c of [next.finalContract,next.milestones.at(-1).contract])c.firstscreen=[{selector}];return next;};
 const staged=structuredClone(spec);staged.milestones.unshift({title:'Shelf',instruction:'Build the shelf',contract:listed(spec).finalContract});
 const f=fixture(project(),null,options),REFUSED='Target verification tools are older than this plan and cannot judge its first screen, game positions or computer player; upgrade the connected target before coding starts';
 // Both ways to the coding of a plan: the reviewed plan of a specification, and a saved plan that waits for its start.
 const ways={specification:plan=>{options.mission={id:randomUUID(),project_id:id,project_kind:'specification',status:'completed',result:JSON.stringify(plan)};Object.assign(f.p,{phase:'specification',spec:null,active_mission_id:options.mission.id});},
  approval:plan=>Object.assign(f.p,{phase:'approval',spec:plan,active_mission_id:null})};
 const outcome=async(way,profile,plan,tools)=>{
  f.p.profile=profile;ways[way](plan);options.tools=tools;f.calls.length=0;f.read.length=0;const quiet=console.error;console.error=()=>{};
  try{await f.worker.runProjectBatch();}finally{console.error=quiet;}
  const [{p_action,p_data},...others]=f.calls.filter(c=>c.name==='finish_work_project').map(c=>c.args);assert.deepEqual(others,[]);
  return p_action==='spec'?(assert.equal(p_data.baseline,main),assert.deepEqual(JSON.parse(JSON.stringify(p_data.spec)),plan),'ready'):p_action+': '+p_data.detail;
 };
 const refusal='error: Project coordination error: Error; '+REFUSED,all=Object.keys(olderTools);
 for(const way of Object.keys(ways)){
  for(const plan of [currentGamePlan(),listed(earlier())]){
   assert.equal(await outcome(way,'game',plan,olderTools),refusal);assert.equal(await outcome(way,'game',plan,currentTools),'ready');assert.deepEqual([...f.read].sort(),[...all].sort(),'No file is read twice');
   // Each part names itself, and none of them stands for another.
   for(const [path,marker] of [['scripts/project-context.mjs','FIRST_SCREEN_VERSION'],['scripts/project-game-rules.mjs','GAME_ACCEPTANCE_VERSIONS'],[WORKFLOW,'project-game-probe.mjs']]){
    assert.ok(currentTools[path].includes(marker),marker);assert.equal(await outcome(way,'game',plan,{...currentTools,[path]:currentTools[path].replaceAll(marker,'renamed')}),refusal,marker);
   }
   assert.equal(await outcome(way,'game',plan,{...currentTools,'scripts/project-game-rules.mjs':olderTools['scripts/project-game-rules.mjs']+'\nexport const GAME_ACCEPTANCE_VERSIONS=Object.freeze([1]);'}),refusal,'Tools of an earlier version say so');
  }
  // The version of the acceptance alone asks for them: such a plan may have come from a composition saved before.
  const bare=currentGamePlan();for(const c of [bare.finalContract,...bare.milestones.map(m=>m.contract)])delete c.firstscreen;
  assert.equal(await outcome(way,'game',bare,olderTools),refusal);assert.equal(await outcome(way,'game',bare,currentTools),'ready');
  for(const tools of [olderTools,currentTools]){assert.equal(await outcome(way,'game',earlier(),tools),'ready');assert.deepEqual([...f.read].sort(),[...all].sort());assert.equal(await outcome(way,'software',structuredClone(spec),tools),'ready');assert.deepEqual(f.read,[WORKFLOW],'A plan without the new parts asks for nothing more');}
  for(const plan of [listed(spec),staged]){assert.equal(await outcome(way,'software',plan,olderTools),refusal);assert.equal(await outcome(way,'software',plan,currentTools),'ready');assert.deepEqual(f.read,[WORKFLOW,'scripts/project-context.mjs']);}
 }
});
