import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';

// The research of a covered project is one report by one researcher and one independent review of it: two model requests.
// Nothing is planned, divided, or written a second time. The real mission worker runs on a recording store.
const {PROJECT_ACCEPTANCE_IDS:IDS}=modules()('@/lib/projects/completion');
let desk;
const {executeClaim}=modules({'@/lib/missions/inspection':{workflowInspection:async()=>null},'@/lib/missions/store':{readMission:async()=>({mission:desk.mission,jobs:desk.jobs}),
 rpc:async(name,args)=>{if(name==='project_usage_metered')return desk.covered;assert.equal(name,'commit_mission_work');desk.commits.push(args);return true;}}})('@/lib/missions/worker');
const ID=Object.fromEntries(['developer','reviewer','researcher','analyst','a','b'].map(name=>[name,randomUUID()]));
const agent=(name,config={})=>({id:ID[name],config:{name,instructions:'Work as '+name+'.',...config}});
const TEAM=[agent('developer',{development:true,research:true}),agent('reviewer'),agent('researcher',{research:true})];
function research({team=TEAM,covered=true,report='The rules are settled. https://rules.example.org/a'}={}){
 const mission={id:randomUUID(),project_id:randomUUID(),project_kind:'research',objective:'Research the rules of the game. Give findings in at most 20 words.',status:'running',project_evidence:{},team},inputs=[];
 desk={mission,jobs:[],commits:[],covered};const own=desk;
 const run=async(key,role='plan',more={})=>{
  const job=own.jobs.find(j=>j.job_key===key)??{id:randomUUID(),mission_id:mission.id,job_key:key,role,agent_id:team[0].id,instruction:'Plan.',dependencies:[],payload:{},result:null};
  if(!own.jobs.includes(job))own.jobs.push(job);Object.assign(job,{status:'running',attempts:1,lease:randomUUID(),...more});desk=own;
  await executeClaim({mission,job},async(claim,instruction,input,tools)=>{inputs.push({role:claim.job.role,agent:claim.job.agent_id,input,tools});
   return claim.job.role==='review'?{text:JSON.stringify({verdict:'approve',findings:'Checked.',optionalSuggestions:null,checks:IDS.map(id=>({id,passed:true,evidence:'Checked.'}))}),model:'judge',provider:'anthropic',sources:[],calculations:[]}
    :claim.job.role==='plan'?{text:JSON.stringify({assignments:[{key:'scan',agentId:team[0].id,capability:'analysis',instruction:'Scan.',dependencies:[]}],deliverable:'Findings.'}),model:'planner'}
    :claim.job.role==='compose'?{text:'Short.',model:'writer',provider:'openai',sources:[],calculations:[]}
    :{text:report,model:'finder',provider:'grok',sources:[{url:'https://rules.example.org/a',title:'Rules'}],calculations:[]};});
  const commit=own.commits.at(-1);Object.assign(job,{status:'completed',result:commit.p_result});
  for(const c of commit.p_children)own.jobs.push({id:randomUUID(),mission_id:mission.id,job_key:c.key,role:c.role,agent_id:c.agent_id,instruction:c.instruction,dependencies:c.dependencies,payload:c.payload??{},status:'queued',attempts:0,result:null});
  return commit;
 };
 return {run,inputs,jobs:own.jobs,commits:own.commits};
}

test('one researcher writes the report and another worker reviews exactly that report: two requests in all',async()=>{
 const h=research(),planned=await h.run('plan');
 assert.equal(h.inputs.length,0,'nobody is asked how to divide one report');
 assert.deepEqual(planned.p_children.map(c=>[c.key,c.role,c.agent_id,c.dependencies]),[['report','work',ID.researcher,[]],['compose','compose',ID.researcher,['report']],['review','review',ID.reviewer,['compose']]],
  'who develops neither researches nor reviews while another worker can');
 const report=(await h.run('report')).p_result,composed=(await h.run('compose')).p_result;
 assert.equal(h.inputs.length,1);assert.equal(h.inputs[0].tools,'research');
 assert.deepEqual([composed.text,composed.sources,composed.model,composed.provider,composed.composedFrom],[report.text,report.sources,'finder','grok','report']);
 const approved=await h.run('review');
 assert.deepEqual([h.inputs.length,h.inputs[1].agent,approved.p_mission_status,approved.p_final],[2,ID.reviewer,'completed',report.text]);
 assert.equal(h.inputs[1].input.split('The rules are settled.').length-1,1,'the report is sent once');
 assert.match(h.inputs[1].input,/rules\.example\.org/);
});

test('only a report above its word limit is shortened by a model',async()=>{
 const h=research({report:'word '.repeat(21)+'https://rules.example.org/a'});
 await h.run('plan');await h.run('report');const composed=(await h.run('compose')).p_result;
 assert.equal(h.inputs.length,2);assert.equal(composed.text,'Short.');assert.equal(composed.composedFrom,undefined);
 await h.run('review');assert.match(h.inputs[2].input,/word word word/,'and its reviewer sees what it was shortened from');
});

test('without a researcher, without anyone else to review, or outside a covered project the phase is planned as before',async()=>{
 for(const setup of [{team:[agent('a'),agent('b')]},{covered:false}]){const h=research(setup);await h.run('plan');assert.equal(h.inputs[0].role,'plan');}
 // Two workers are enough: the one who can research writes, the other one reviews.
 const pair=research({team:[agent('developer',{development:true}),agent('analyst',{research:true})]});
 assert.deepEqual((await pair.run('plan')).p_children.map(c=>c.agent_id),[ID.analyst,ID.analyst,ID.developer]);
});
