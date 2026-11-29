import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
const id=randomUUID(),sourceId=randomUUID(),actor=randomUUID(),chat=randomUUID(),repo=randomUUID();
const head='a'.repeat(40),base='b'.repeat(40),main='c'.repeat(40);
const contract={path:'/inventory',scenarios:[{name:'Saved stock remains',steps:[{action:'expectText',selector:'#stock',value:'10'}]}]};
const spec={name:'Inventory',summary:'Persistent stock dashboard',requirements:['Retain every inventory record.','Support keyboard navigation.'],allowedPaths:['app/inventory/','lib/inventory/'],milestones:[{title:'Inventory',instruction:'Build inventory controls',contract}],finalContract:contract};
const project=()=>({id,actor_id:actor,chat_id:chat,profile:'software',repository_id:repo,repository_full_name:null,status:'running',phase:'research',objective:'Add export to the saved inventory dashboard.',clarifications:'Retain existing records.',spec:null,approval_hash:null,approved_hash:null,baseline_sha:null,verified_sha:null,preview:null,milestone_index:0,cycles:0,max_cycles:8,max_missions:20,token_allowance:600000,deadline:new Date(Date.now()+3600000).toISOString(),active_mission_id:null,lease:randomUUID(),detail:null,result:null});
const source=()=>({sourceProjectId:sourceId,requestedChange:'Add export support',verifiedSource:true,acceptedOriginal:true,source:{status:'completed',profile:'software',objective:'Build inventory controls.',clarifications:'Preserve stored records.',repositoryId:repo,repositoryFullName:'owner/inventory',baselineSha:base,verifiedSha:head,preview:{url:'https://preview.example/inventory',headSha:head},approvedScopeHash:'d'.repeat(64),approvalHash:'d'.repeat(64),spec}});
process.env.PROJECT_PREVIEW_REPOSITORIES='owner/inventory';
function fixture(p=project(),checkpoint=source(),options={}){
 const calls=[],github=[];
 const db={from(table){const result={data:[],error:null};return {select(){return this;},eq(){return this;},not(){return this;},in(){return this;},order(){return this;},limit(){return this;},returns(){return this;},then(yes,no){return Promise.resolve(result).then(yes,no);},async maybeSingle(){return {data:table==='repo_sync_runs'?{repository_full_name:'owner/inventory'}:null,error:null};}};}};
 const rpc=async(name,args)=>{calls.push({name,args});if(name==='project_followup_source')return checkpoint;if(name==='claim_work_project')return p;if(name==='project_dispatch_recovery_candidates')return [];if(name==='finish_work_project')return true;return null;};
 class Octokit{repos={get:async()=>({data:{default_branch:'main',owner:{type:'User'}}}),getContent:async({path})=>({data:{content:Buffer.from(path==='.github/workflows/autonomous-development.yml'?'project-browser-check.mjs projectAcceptance project-game-check.mjs project-game-rules.mjs':path.endsWith('project-context.mjs')?'export const GAME_PROJECT_CONTEXT_VERSION = 1;':path.endsWith('project-ci.mjs')?'checkGameModel(context,root,dependencies)':path.endsWith('project-game-check.mjs')?'runGameModelAcceptance':'export function validateGameAcceptance export function runGameModelAcceptance').toString('base64')}}),getBranch:async()=>{github.push({main:true});return {data:{commit:{sha:main}}};},getCommit:async args=>{github.push(args);if(options.commitMissing)throw Error('Not found');return {data:{sha:options.commitSha??args.ref}};}};users={getAuthenticated:async()=>({data:{type:'User',login:'owner'}})};}
 const runs=p.phase==='specification'?[{kind:'research',mission_id:randomUUID(),milestone_index:0,ordinal:1,outcome:{reviewedMissionId:'reviewed-research'}}]:[];
 const load=modules({'@octokit/rest':{Octokit},'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},
  '@/lib/projects/store':{projectRpc:rpc,projectRuns:async()=>runs,milestoneEvidence:async()=>runs.map(r=>({phase:r.kind,index:0,missionStatus:'completed',result:'Reviewed new export API constraints.',evidence:r.outcome}))},
  '@/lib/projects/specification-recovery':{loadSpecificationRecovery:async()=>null,specificationProjectAdmission:()=>({requiredTokens:10000,requiredMissionSlots:3})},
  '@/lib/projects/specialist-dispatch':{runSpecialistResourceBatch:async()=>{}},
  '@/lib/agents/development':{dispatchOwnerRenewedNativeDevelopment:async()=>false,recoverUnusedNativeStartup:async()=>false},
 });
 return {worker:load('@/lib/projects/worker'),followup:load('@/lib/projects/followup'),calls,github,p};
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
  const f=fixture(project(),cp);assert.equal(await f.worker.baseline(f.p),head);const evidence=f.followup.projectFollowupPlanningEvidence(await f.followup.loadProjectFollowupSource(f.p));assert.equal(evidence.acceptedOriginal,false);assert.equal(evidence.verifiedSource,false);assert.equal(evidence.savedSpecification.scopeApproved,true);assert.match(evidence.note,/Unaccepted original work remains unaccepted/);
  cp.source.approvedScopeHash=null;const pending=f.followup.projectFollowupPlanningEvidence(await f.followup.loadProjectFollowupSource(f.p));assert.equal(pending.savedSpecification.scopeApproved,false);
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
test('source identity and oversized complete evidence fail closed rather than dropping requirements',async()=>{
 for(const patch of [{sourceProjectId:id},{source:{...source().source,repositoryId:randomUUID()}},{source:{...source().source,profile:'game'}},{verifiedSource:false}]){
  const f=fixture(project(),{...source(),...patch});await assert.rejects(f.followup.loadProjectFollowupSource(f.p));
 }
 const conflict=fixture({...project(),repository_full_name:'different/project'});await assert.rejects(conflict.followup.loadProjectFollowupSource(conflict.p),/repository/);
 const wrongRepo=source();wrongRepo.source.repositoryFullName='other/project';const mismatch=fixture(project(),wrongRepo);await assert.rejects(mismatch.worker.baseline(mismatch.p),/connected target/);
 const cp=source();cp.source.clarifications='A'.repeat(25000);const f=fixture(project(),cp);await assert.rejects(f.worker.runProjectBatch().then(r=>{assert.equal(r.status,'error_recorded');throw Error(f.calls.find(x=>x.args?.p_action==='error').args.p_data.detail);}),/not truncated/);assert.equal(f.calls.some(x=>x.args?.p_action==='child'),false);
});
