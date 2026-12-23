import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
import {currentGameFixture} from './fixtures/current-game-project.mjs';
import {measuring} from './helpers/start-measure.mjs';

// The size of a plan is measured by the shared module. These tests give the measurement and follow what the mission
// worker does with it. One worker serves every test: its stubs read the state of the current test.
const plain=value=>JSON.parse(JSON.stringify(value));
let current;
const capacityModule=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>current.client()}})('@/lib/projects/start-capacity');
const {START_CAPACITY_PREFIX,startCapacityDetail,startCapacityFeedback,StartCapacityUnavailable}=capacityModule;
const load=modules({
 '@/lib/missions/specification-reading':{withRepositoryReading:async claim=>({mission:claim.mission})},
 '@/lib/missions/inspection':{workflowInspection:async()=>null},
 '@/lib/missions/store':{readMission:async()=>({mission:current.mission,jobs:current.jobs}),rpc:async(name,args)=>current.rpc(name,args)},
 '@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>current.client()},
 '@/lib/projects/start-capacity':{...capacityModule,planCapacityOfProject:async(db,projectId,plan)=>current.measure(db,projectId,plan)},
});
const worker=load('@/lib/missions/worker'),{MissionModelFailure}=load('@/lib/missions/model');
const {validateGameSpecificationResponse}=load('@/lib/projects/game-specification-transport');
const sha=text=>createHash('sha256').update(text).digest('hex');

const large=(chars=43370)=>({version:1,fits:false,checks:[{name:'development.objective',chars:9120,limit:12000,milestone:1},{name:'development.evidence',chars,limit:30000,milestone:1}]});
const small={version:1,fits:true,checks:[{name:'development.objective',chars:8100,limit:12000,milestone:1},{name:'development.evidence',chars:21000,limit:30000,milestone:1}]};
const unavailable=()=>{throw new StartCapacityUnavailable('the measuring function is not installed');};

const fixture=currentGameFixture();
const game=summary=>({name:'Counter',summary,requirements:['Increment and reject invalid actions'],allowedPaths:fixture.allowedPaths,milestones:[{title:'Complete game',instruction:'Build every approved rule',contract:fixture.contract}],finalContract:fixture.contract,game:fixture.game});
const compact=summary=>({specificationFormat:'registered-game-v1',name:'Counter',summary,requirements:['Increment and reject invalid actions'],allowedPaths:fixture.allowedPaths,milestones:[{title:'Complete game',instruction:'Build every approved rule'}],finalContract:{path:fixture.contract.path,firstscreen:fixture.contract.firstscreen},game:fixture.game});
const notes={path:'/notes',scenarios:[{name:'add',steps:[{action:'click',selector:'#add'},{action:'expectText',selector:'#count',value:'1'}]}]};
const software=summary=>({name:'Notes',summary,requirements:['Add a note'],allowedPaths:['app/notes/'],milestones:[{title:'Notes',instruction:'Build the notes page',contract:notes}],finalContract:notes});
const profiles={
 'a game':{evidence:{projectProfile:'game',specificationBudget:{version:1}},text:summary=>JSON.stringify(game(summary),null,1),plan:JSON.parse},
 'a game in the compact format':{evidence:{projectProfile:'game',specificationBudget:{version:2}},text:summary=>JSON.stringify(compact(summary)),plan:validateGameSpecificationResponse},
 'an ordinary application':{evidence:{projectProfile:'software',specificationBudget:{version:1}},text:summary=>JSON.stringify(software(summary),null,1),plan:JSON.parse},
};
const roles=['compose','revise'];

// The queue as the database keeps it: a commit replaces the saved result and its text, the claim of a queued assignment
// counts an attempt and the claim of a waiting one does not.
function start({profile='a game',role='compose',projectId=randomUUID(),attempts=0,saved=null,detail,evidence={},reviewed='The reviewed plan'}={}){
 const {evidence:own,text}=profiles[profile];
 const team=['Write the plan of the original outcome.','Review the plan against the original outcome.'].map(instructions=>({id:randomUUID(),config:{instructions}}));
 const mission={id:randomUUID(),project_id:projectId,project_kind:'specification',objective:'ORIGINAL USER OUTCOME: a counter that rejects invalid actions.',status:'running',team,
  project_evidence:{...own,reviewedResearch:{text:'REVIEWED RESEARCH SENTINEL'},...evidence}};
 const make=(role,key,over)=>({id:randomUUID(),mission_id:mission.id,job_key:key,role,agent_id:team[role==='review'?1:0].id,instruction:'Write the complete plan.',status:'completed',payload:{},result:null,detail:null,dependencies:[],attempts:1,lease:randomUUID(),...over});
 const job=make(role,role==='revise'?'revision':'compose',{status:'queued',attempts,result:saved,detail:detail===undefined?saved?.detail??null:detail});
 const jobs=role==='revise'?[make('compose','compose',{result:{text:JSON.stringify(profiles[profile].plan(text(reviewed)))}}),
  make('review','review',{result:{verdict:'changes_requested',findings:['State the reload behaviour.'],checks:[]}}),job]:[job];
 const run={mission,job,jobs,commits:[],measured:[],requests:[],archived:[],client:()=>({client:'admin'}),answer:()=>small,
  measure(db,id,plan){run.measured.push({db,projectId:id,plan:plain(plan)});return run.answer(plan);},
  async rpc(name,args){
   if(name==='claim_mission_work'){
    if(!['queued','waiting_external'].includes(job.status))return null;
    if(job.status==='queued')job.attempts++;
    job.status='running';job.lease=randomUUID();return structuredClone({mission,job});
   }
   if(name==='checkpoint_mission_specification_draft'){run.archived.push(args);return true;}
   if(name==='commit_mission_work'){
    assert.equal(args.p_lease,job.lease);run.commits.push(args);
    job.status=args.p_status;job.result=plain(args.p_result);job.detail=args.p_result.detail??null;return true;
   }
   return null;
  },
  /** One pass of the worker. `write` answers the model request; without it no model may be called. */
  async pass(write){
   current=run;const before=run.commits.length,log=console.error;console.error=()=>{};
   try{
    const {outcomes}=await worker.runMissionBatch(async(claim,instruction,input)=>{
     run.requests.push({instruction,input});
     assert.ok(write,'No model call may be made');
     return {text:await write(claim,input),model:'fixture',sources:[],calculations:[]};
    });
    assert.equal(run.commits.length,before+1,'One pass commits one outcome');
    return {...run.commits.at(-1),outcome:outcomes[0].status};
   }finally{console.error=log;}
  }};
 return run;
}
// A model that writes the plan with this summary, as a complete text or as the edits the request asks for.
const writes=(profile,summary)=>(claim,input)=>{
 if(!claim.job.payload.specificationPatchBaseHash)return profiles[profile].text(summary);
 const base=JSON.parse(input).candidate?.text??input,before=/"summary":"[^"]*"/.exec(typeof base==='string'?base:JSON.stringify(base))[0];
 return JSON.stringify({edits:[{before,after:'"summary":'+JSON.stringify(summary)}],composerNotes:''});
};
const summaryOf=text=>JSON.parse(text).summary;
const retryText='Repairing the saved validation failure with its rejected draft and actionable feedback.';
// What is kept of a draft that lacks only room.
const SAVED=['rejectedSpecification','specificationCharacters','specificationValidationFeedback','startCapacity'];

for(const profile of Object.keys(profiles))for(const role of roles){
 test(`${profile}, ${role}: a draft that fits its starts is committed after one measurement of the complete plan`,async()=>{
  const run=start({profile,role}),done=await run.pass(writes(profile,'A small plan'));
  assert.equal(done.p_status,'completed');assert.equal(done.p_mission_status,null,'A fitting plan still needs its independent review');
  assert.equal(done.p_final,null);assert.equal(summaryOf(done.p_result.text),'A small plan');
  assert.equal(run.measured.length,1);assert.equal(run.measured[0].projectId,run.mission.project_id);assert.deepEqual(run.measured[0].db,{client:'admin'});
  assert.equal(run.measured[0].plan.summary,'A small plan');
  assert.deepEqual(run.measured[0].plan.finalContract,run.measured[0].plan.milestones[0].contract,'The plan is measured with its complete contracts');
  if(profile==='an ordinary application'){
   assert.equal(done.p_result.text,profiles[profile].text('A small plan'),'The text of the writer stays as it is');assert.equal(done.p_result.specificationNormalization,undefined);
  }else{
   assert.deepEqual(JSON.parse(done.p_result.text),run.measured[0].plan);
   assert.equal(done.p_result.specificationNormalization.expandedHash,sha(done.p_result.text));assert.equal(done.p_result.specificationNormalization.independentReviewRequired,true);
  }
 });
 test(`${profile}, ${role}: a draft without room goes back with its numbers twice and stops with them the third time`,async()=>{
  const run=start({profile,role});
  for(const attempt of [1,2,3]){
   const capacity=large(43000+attempt);run.answer=()=>capacity;
   const done=await run.pass(writes(profile,'Large plan '+attempt));
   assert.equal(run.job.attempts,attempt);
   assert.equal(run.requests.length,attempt,'Every attempt pays for one draft');
   assert.equal(done.p_status,attempt<3?'queued':'failed');assert.equal(done.p_mission_status,attempt<3?null:'blocked');assert.equal(done.outcome,attempt<3?'retrying':'blocked');
   assert.equal(done.p_final,null);assert.deepEqual(done.p_children,[]);assert.equal(done.p_result.text,undefined,'A draft without room is no result');
   assert.equal(profiles[profile].plan(done.p_result.rejectedSpecification).summary,'Large plan '+attempt);
   assert.equal(done.p_result.specificationCharacters,done.p_result.rejectedSpecification.length);
   assert.deepEqual(done.p_result.startCapacity,capacity);
   assert.equal(done.p_result.specificationValidationFeedback,startCapacityFeedback(capacity));
   // The record is the draft and its numbers, the same before the stop and after it.
   assert.deepEqual(Object.keys(done.p_result).filter(key=>!['detail','diagnostic'].includes(key)).sort(),SAVED,'attempt '+attempt);
   if(attempt<3)assert.match(done.p_result.detail,/^Specification draft does not fit its start: development\.evidence 43,00\d of 30,000 characters/);
   else{assert.equal(done.p_result.detail,startCapacityDetail(capacity));assert.ok(done.p_result.detail.startsWith(START_CAPACITY_PREFIX));}
  }
 });
 test(`${profile}, ${role}: a draft that is no valid plan is returned for that and is not measured`,async()=>{
  const run=start({profile,role});
  const invalid=claim=>claim.job.payload.specificationPatchBaseHash?writes(profile,'')(claim,run.requests.at(-1).input):JSON.stringify({...JSON.parse(profiles[profile].text('x')),summary:''});
  const done=await run.pass(invalid);
  assert.equal(done.p_status,'queued');assert.equal(run.measured.length,0);
  assert.match(done.p_result.detail,profile==='an ordinary application'?/^Invalid project specification: /:/^Invalid game specification: /);
  assert.match(done.p_result.specificationValidationFeedback,/summary/);assert.equal(done.p_result.startCapacity,undefined);
 });
 test(`${profile}, ${role}: a saved draft that has room now is committed without a model call`,async()=>{
  const draft=profiles[profile].text('The saved plan');
  const run=start({profile,role,attempts:1,saved:{rejectedSpecification:draft,specificationValidationFeedback:'Start capacity exceeded: older numbers',startCapacity:large(),detail:'Specification draft does not fit its start: older numbers'}});
  const done=await run.pass();
  assert.equal(done.p_status,'completed');assert.equal(done.p_mission_status,null);assert.equal(summaryOf(done.p_result.text),'The saved plan');
  assert.deepEqual(plain(done.p_result.recovery),{kind:'revalidated_saved_specification',previousFailure:'Start capacity exceeded: older numbers'});
  assert.equal(run.measured.length,1);assert.equal(run.requests.length,0);
  assert.deepEqual(Object.keys(done.p_result).sort(),['calculations','recovery','sources','text'],'No model answered this pass, so nothing in its result says so');
 });
 test(`${profile}, ${role}: a writer that goes on after its stop has its saved draft measured first, and writes one more only when that has no room`,async()=>{
  const run=start({profile,role,attempts:2});run.answer=()=>large();
  assert.equal((await run.pass(writes(profile,'Draft 1'))).p_status,'failed');
  // A standing authorization queues the job again and keeps its result, its text and its attempts. The text decides nothing.
  for(const [round,text] of [[2,run.job.detail],[3,'Worker lease expired; prior model-call reservation remains charged.'],[4,retryText]]){
   Object.assign(run.job,{status:'queued',detail:text});run.measured.length=0;
   run.answer=plan=>large((plan.summary==='Draft '+round?40000:41000)+round);
   const again=await run.pass(writes(profile,'Draft '+round)),data=JSON.parse(run.requests.at(-1).input);
   assert.deepEqual([run.requests.length,run.job.attempts],[round,round+2],'One draft for each time it goes on');
   assert.deepEqual(run.measured.map(m=>m.plan.summary),['Draft '+(round-1),'Draft '+round]);
   assert.equal(data.specificationValidationFeedback??data.validation,startCapacityFeedback(large(41000+round)),'The writer reads the numbers of now');
   assert.equal(again.p_status,'failed');assert.equal(again.p_mission_status,'blocked');
   assert.equal(again.p_result.detail,startCapacityDetail(large(40000+round)),'The stop states the numbers of its last draft');
   assert.deepEqual(Object.keys(again.p_result).filter(key=>!['detail','diagnostic'].includes(key)).sort(),SAVED);
   assert.equal(profiles[profile].plan(again.p_result.rejectedSpecification).summary,'Draft '+round);
  }
  Object.assign(run.job,{status:'queued'});run.answer=()=>small;
  const done=await run.pass();
  assert.equal(done.p_status,'completed');assert.equal(done.p_mission_status,null);assert.equal(summaryOf(done.p_result.text),'Draft 4');
  assert.equal(run.requests.length,4,'A saved draft that has room now is used without another request');
  assert.deepEqual(plain(done.p_result.recovery),{kind:'revalidated_saved_specification',previousFailure:startCapacityFeedback(large(40004))});
 });
}

const rejected=(profile,summary,capacity=large(),over={})=>{
 const draft=profiles[profile].text(summary);
 return {rejectedSpecification:draft,specificationCharacters:draft.length,specificationValidationFeedback:startCapacityFeedback(capacity),startCapacity:capacity,detail:'Specification draft does not fit its start: '+startCapacityDetail(capacity).slice(START_CAPACITY_PREFIX.length),...over};
};

for(const profile of Object.keys(profiles))for(const role of roles)test(`${profile}, ${role}: the next request carries the draft and the numbers measured now`,async()=>{
 const run=start({profile,role,attempts:1,saved:rejected(profile,'A large plan',large(43370))});run.answer=()=>run.requests.length?small:large(41234);
 const done=await run.pass(writes(profile,'A shorter plan'));
 assert.equal(run.requests.length,1);const {instruction,input}=run.requests[0],data=JSON.parse(input);
 assert.equal(data.specificationValidationFeedback??data.validation,startCapacityFeedback(large(41234)));
 assert.deepEqual(data.startCapacity,large(41234).checks);assert.doesNotMatch(input,/43,370/);
 assert.equal(data.objective,run.mission.objective);
 if(profile==='a game in the compact format'){
  assert.equal(data.candidate.text,profiles[profile].text('A large plan'));assert.match(instruction,/TARGETED SPECIFICATION REPAIR/);
  assert.equal(done.p_result.revisionPatch.baseHash,sha(data.candidate.text),'The applied edits stay recorded');
 }
 else{
  assert.equal(data.rejectedDraft.specification.summary,'A large plan');assert.match(data.rejectedDraft.status,/REJECTED/);
  // The contract of the last milestone equals the final one, so the request holds it once.
  const {finalContract,milestones}=profiles[profile].plan(profiles[profile].text('A large plan')),[{contract:_contract,...milestone}]=milestones;
  assert.deepEqual(data.rejectedDraft.specification.milestones,[{...milestone,contractRef:'finalContract'}]);assert.deepEqual(data.rejectedDraft.specification.finalContract,finalContract);
  assert.match(data.rejectedDraft.instruction,profile==='a game'?/contractRef\/stepsRef resolve to the identical finalContract content\. Return fully expanded JSON, never references\./:/A contractRef in this draft stands for the identical finalContract; write every contract out\.$/);
 }
 assert.equal(done.p_status,'completed');assert.equal(summaryOf(done.p_result.text),'A shorter plan');
 for(const key of ['startCapacity','rejectedSpecification','specificationValidationFeedback'])assert.equal(done.p_result[key],undefined,'An accepted plan carries no finding of an earlier draft');
});
for(const [profile,role,limit] of [['a game','compose',96000],['a game','revise',96000],['an ordinary application','compose',48000],['an ordinary application','revise',96000]])test(`${profile}, ${role}: a request without room for the draft still carries the numbers`,async()=>{
 const request=async longer=>{
  const run=start({profile,role,attempts:1,saved:rejected(profile,'A large plan '+'x'.repeat(1500))});run.answer=()=>run.requests.length?small:large(41234);
  run.mission.objective+='x'.repeat(longer);
  await run.pass(writes(profile,'A shorter plan'));return run.requests[0].input;
 };
 const complete=await request(0);assert.equal(JSON.parse(await request(limit-complete.length)).rejectedDraft.specificationOmitted,undefined,'The draft stays while it fits');
 const input=await request(limit-complete.length+1),data=JSON.parse(input);assert.ok(input.length<=limit);
 assert.equal(data.rejectedDraft.specificationOmitted,true);assert.equal(data.rejectedDraft.specification,undefined);
 assert.equal(data.specificationValidationFeedback,startCapacityFeedback(large(41234)));assert.deepEqual(data.startCapacity,large(41234).checks);
 if(profile!=='a game')assert.match(input,/REVIEWED RESEARCH SENTINEL/,'A plan that is written again needs the reviewed research');
});

for(const [cause,answer] of Object.entries({'no measuring function':unavailable,'an error of the measurement itself':()=>{throw TypeError('Cannot read properties of undefined');}}))for(const profile of Object.keys(profiles)){
 test(`${profile}: with ${cause} the draft waits, keeps its attempt and is never returned to the writer for it`,async()=>{
  const run=start({profile});run.answer=answer;
  const wait=await run.pass(writes(profile,'A paid draft'));
  for(const done of [wait,await run.pass(),await run.pass()]){
   assert.equal(done.p_status,'waiting_external');assert.equal(done.p_mission_status,null);assert.equal(done.outcome,'waiting');assert.equal(done.p_final,null);
   assert.match(done.p_result.detail,/^Start capacity could not be measured: /);
   assert.equal(profiles[profile].plan(done.p_result.rejectedSpecification).summary,'A paid draft');
   assert.equal(done.p_result.specificationValidationFeedback,undefined);assert.equal(done.p_result.startCapacity,undefined);
   assert.equal(run.job.attempts,1,'Waiting uses no attempt');
  }
  assert.equal(run.requests.length,1);
  if(answer===unavailable)assert.equal(wait.p_result.detail,'Start capacity could not be measured: the measuring function is not installed');
  // The first measurement decides about the draft exactly as it would have decided when it was written.
  run.answer=()=>large();const back=await run.pass();
  assert.equal(back.p_status,'queued');assert.equal(back.p_result.specificationValidationFeedback,startCapacityFeedback(large()));assert.equal(run.job.attempts,1);assert.equal(run.requests.length,1);
  assert.equal(back.p_result.startCapacityUnavailable,undefined,'A measured draft is no longer recorded as one of unknown size');
  run.answer=()=>run.requests.length>1?small:large();
  const done=await run.pass(writes(profile,'A shorter plan'));assert.equal(done.p_status,'completed');assert.equal(run.job.attempts,2);assert.equal(run.requests.length,2);
 });
}
test('a waiting draft that fits is committed without another model call',async()=>{
 const run=start();run.answer=unavailable;await run.pass(writes('a game','A paid draft'));
 run.answer=()=>small;const done=await run.pass();
 assert.equal(done.p_status,'completed');assert.equal(summaryOf(done.p_result.text),'A paid draft');assert.equal(run.requests.length,1);
});
test('a wait keeps the whole record of the draft and what was decided about the next one',async()=>{
 const seed={sourceCandidateId:randomUUID(),sourceCandidateHash:'a'.repeat(64)};
 // A repair that was already due stays due.
 const run=start({attempts:1,saved:rejected('a game','A large plan',large(),seed)});run.answer=unavailable;
 const wait=await run.pass();assert.equal(wait.p_status,'waiting_external');assert.equal(run.job.attempts,2);
 for(const [key,value] of Object.entries({...seed,startCapacity:large(),specificationValidationFeedback:startCapacityFeedback(large())}))assert.deepEqual(wait.p_result[key],value,key);
 run.answer=()=>run.requests.length?small:large();
 assert.equal((await run.pass(writes('a game','A shorter plan'))).p_status,'completed');assert.equal(run.job.attempts,2,'The wait belongs to the attempt that was already counted');
 // So does the draft of a writer that goes on after its stop. It decides about the next one when the size is known.
 for(const detail of [startCapacityDetail(large()),retryText]){
  const stopped=start({attempts:3,saved:rejected('a game','A large plan',large()),detail});stopped.answer=unavailable;
  for(let pass=0;pass<3;pass++){
   const held=await stopped.pass();assert.equal(held.p_status,'waiting_external');assert.equal(held.p_mission_status,null);
   for(const key of SAVED)assert.deepEqual(held.p_result[key],rejected('a game','A large plan',large())[key],key);
  }
  assert.deepEqual([stopped.requests.length,stopped.job.attempts],[0,4]);
  stopped.answer=()=>large(41000);const failed=await stopped.pass(writes('a game','Another large plan'));
  assert.equal(failed.p_status,'failed');assert.equal(failed.p_result.detail,startCapacityDetail(large(41000)));assert.deepEqual([stopped.requests.length,stopped.job.attempts],[1,4]);
 }
});
test('a new draft that waits does not carry the numbers of the draft before it',async()=>{
 const run=start({attempts:1,saved:rejected('a game','A large plan')});run.answer=()=>run.requests.length?unavailable():large();
 const wait=await run.pass(writes('a game','A second draft'));
 assert.equal(wait.p_status,'waiting_external');assert.equal(summaryOf(wait.p_result.rejectedSpecification),'A second draft');
 assert.equal(wait.p_result.startCapacity,undefined);assert.equal(wait.p_result.specificationValidationFeedback,undefined);
});

test('a job that ends for another cause while its saved draft lacks only room names the size first and the cause after it',async()=>{
 const checks=['development.objective','development.evidence','development.input','development.marker','assessment.objective','assessment.evidence'].map(name=>({name,chars:104370,limit:100000,milestone:6}));
 const six={version:1,fits:false,checks};
 assert.ok(startCapacityFeedback(six).length<=2000,'The recovery of a saved draft reads at most this much feedback');
 for(const profile of Object.keys(profiles))for(const [capacity,cause] of [[large(41000),'No eligible model request fits the remaining mission allowance.'],[six,'A long cause. '.repeat(80)]]){
  const run=start({profile,attempts:1,saved:rejected(profile,'A large plan',large(43370))});run.answer=()=>capacity;
  const done=await run.pass(()=>{throw new MissionModelFailure(cause,{admissionDenied:true,admissionReason:cause});});
  assert.equal(done.p_status,'failed');assert.equal(done.p_mission_status,'blocked');
  assert.ok(done.p_result.detail.startsWith(startCapacityDetail(capacity)+' Last attempt: '+cause.slice(0,20)),done.p_result.detail);assert.ok(done.p_result.detail.length<=600);
  assert.deepEqual(done.p_result.startCapacity,capacity);assert.equal(done.p_result.specificationValidationFeedback,startCapacityFeedback(capacity));
  assert.equal(profiles[profile].plan(done.p_result.rejectedSpecification).summary,'A large plan');
  assert.equal(done.p_result.admissionDenied,true);
  // The writer goes on from here as after a stop for the size alone: with the saved draft, measured first.
  Object.assign(run.job,{status:'queued'});run.answer=()=>small;const again=await run.pass();
  assert.equal(again.p_status,'completed');assert.equal(summaryOf(again.p_result.text),'A large plan');assert.equal(run.requests.length,1);
 }
});
test('a job whose saved draft fits or was never measured keeps the text of its own failure',async()=>{
 for(const saved of [null,{rejectedSpecification:'{}',specificationValidationFeedback:'Required'},{rejectedSpecification:'{}',specificationValidationFeedback:'Required',startCapacity:small}]){
  const run=start({attempts:1,saved}),done=await run.pass(()=>{throw new MissionModelFailure('No eligible model request fits',{admissionDenied:true});});
  assert.equal(done.p_status,'failed');assert.equal(done.p_result.detail,'No eligible model request fits');
 }
});
test('the numbers stay with the draft they were measured for',async()=>{
 // A later draft that is no valid plan ends the job for its own defect.
 const run=start({attempts:2,saved:rejected('a game','A large plan')});run.answer=()=>large();
 const done=await run.pass(()=>JSON.stringify({...game('x'),summary:''}));
 assert.equal(done.p_status,'failed');assert.match(done.p_result.detail,/^Invalid game specification: /);
 assert.equal(done.p_result.startCapacity,undefined);assert.doesNotMatch(done.p_result.specificationValidationFeedback,/characters/);
 // Edits that do not apply leave the measured draft as it is.
 const profile='a game in the compact format',patch=start({profile,attempts:2,saved:rejected(profile,'A large plan')});patch.answer=()=>large(42000);
 const kept=await patch.pass(()=>JSON.stringify({edits:[{before:'text that is not in the draft',after:'x'}],composerNotes:''}));
 assert.equal(kept.p_status,'failed');assert.ok(kept.p_result.detail.startsWith(startCapacityDetail(large(42000))+' Last attempt: Invalid game specification: '));
 assert.deepEqual(kept.p_result.startCapacity,large(42000));assert.equal(kept.p_result.specificationValidationFeedback,startCapacityFeedback(large(42000)));assert.match(kept.p_result.specificationPatchFeedback,/exactly one|not/);
});
test('numbers that read like a transport status do not requeue a stopped job',async()=>{
 const numbers=large(45500);numbers.checks[1].limit=29429;
 for(const attempts of [2,3,6]){
  const run=start({attempts,saved:rejected('a game','A large plan',numbers)});run.answer=()=>numbers;
  const done=await run.pass(writes('a game','Another large plan'));
  assert.equal(done.p_result.detail,startCapacityDetail(numbers));assert.match(done.p_result.detail,/45,500 of 29,429/);
  assert.equal(done.p_status,'failed');assert.deepEqual([run.job.attempts,run.requests.length],[attempts+1,1]);
 }
});
// A passing fault ends one attempt. When a size refusal has used up another one already, the writer still gets a second try.
const faults={
 'a timeout':()=>Error('Request timed out'),'a status of the provider':()=>Object.assign(Error('The provider answered'),{status:503}),
 'an error the provider calls its own':()=>new MissionModelFailure('The provider failed',{providerErrorCode:'server_error'}),
};
for(const [name,fault] of Object.entries(faults))test(`${name} is tried once more, also after a draft that lacked room`,async()=>{
 const fails=()=>{throw fault();};
 for(const profile of Object.keys(profiles)){
  const run=start({profile});run.answer=()=>large();
  assert.equal((await run.pass(writes(profile,'A large plan'))).p_status,'queued');
  const again=await run.pass(fails);assert.deepEqual([again.p_status,again.p_mission_status,again.outcome,run.job.attempts],['queued',null,'retrying',2],profile);
  for(const key of SAVED)assert.deepEqual(again.p_result[key],rejected(profile,'A large plan')[key],key);
  // The third attempt is the last one, whatever ends it.
  const other=structuredClone({job:run.job}),ends=async write=>{Object.assign(run.job,structuredClone(other.job));run.answer=plan=>plan.summary==='A shorter plan'?small:large();return run.pass(write);};
  assert.equal(summaryOf((await ends(writes(profile,'A shorter plan'))).p_result.text),'A shorter plan');
  const stop=await ends(fails);
  assert.deepEqual([stop.p_status,stop.p_mission_status,run.job.attempts],['failed','blocked',3]);
  assert.equal(stop.p_result.detail,startCapacityDetail(large())+' Last attempt: '+fault().message);
  // Without a size refusal the bound is two attempts, as before.
  const fresh=start({profile});fresh.answer=()=>small;
  assert.equal((await fresh.pass(fails)).p_status,'queued');
  const last=await fresh.pass(fails);assert.deepEqual([last.p_status,last.p_result.detail],['failed',fault().message]);
 }
});
test('a denial after a draft that lacked room is not tried again',async()=>{
 for(const denied of [Object.assign(Error('Access denied before the timeout'),{status:403}),new MissionModelFailure('No eligible model request fits',{admissionDenied:true})]){
  const run=start();run.answer=()=>large();await run.pass(writes('a game','A large plan'));
  const done=await run.pass(()=>{throw denied;});
  assert.deepEqual([done.p_status,run.job.attempts],['failed',2]);assert.equal(done.p_result.detail,startCapacityDetail(large())+' Last attempt: '+denied.message);
 }
});

test('a saved composition of an earlier mission is measured before its review is paid for',async()=>{
 for(const profile of ['a game','an ordinary application']){
  const text=JSON.stringify(profiles[profile].plan(profiles[profile].text('The earlier plan'))),evidence={savedSpecificationCheckpoint:{status:'unreviewed',text}};
  const fits=start({profile,evidence}),done=await fits.pass();
  assert.equal(done.p_status,'completed');assert.equal(done.p_result.text,text);assert.equal(done.p_result.recovery.kind,'saved_composition_checkpoint');assert.equal(fits.measured.length,1);
  // Without room it becomes the first draft of this job and goes back like any other.
  const run=start({profile,evidence});run.answer=()=>large();
  const back=await run.pass();assert.equal(back.p_status,'queued');assert.equal(back.p_result.rejectedSpecification,text);assert.equal(back.p_result.specificationValidationFeedback,startCapacityFeedback(large()));assert.equal(run.requests.length,0);
  run.answer=()=>run.requests.length?small:large();
  const repaired=await run.pass(writes(profile,'A shorter plan'));assert.equal(repaired.p_status,'completed');assert.equal(summaryOf(repaired.p_result.text),'A shorter plan');
  // Its size can be unknown too.
  const waits=start({profile,evidence});waits.answer=unavailable;assert.equal((await waits.pass()).p_status,'waiting_external');
  waits.answer=()=>small;const later=await waits.pass();assert.equal(later.p_status,'completed');assert.equal(later.p_result.text,text);assert.equal(waits.requests.length,0);
 }
});
test('a saved composition comes before an older rejected draft until the job has returned it',async()=>{
 const text=JSON.stringify(game('The earlier plan')),evidence={savedSpecificationCheckpoint:{status:'unreviewed',text}};
 // A renewed mission starts with both: the reviewed composition and the last draft that was rejected.
 const seed={rejectedSpecification:profiles['a game'].text('An older rejected draft'),specificationValidationFeedback:'An older finding',sourceContinuationId:randomUUID()};
 const waits=start({evidence,saved:seed});waits.answer=unavailable;assert.equal((await waits.pass()).p_status,'waiting_external');waits.answer=()=>small;
 for(const run of [start({evidence,saved:seed}),waits]){
  const done=await run.pass();
  assert.equal(done.p_status,'completed');assert.equal(done.p_result.text,text);assert.equal(done.p_result.recovery.kind,'saved_composition_checkpoint');assert.equal(run.requests.length,0);
 }
 // Without room the composition goes back. From then on the job continues with its own drafts, even when one of them is no valid plan.
 const run=start({evidence,saved:seed});run.answer=()=>large();
 const back=await run.pass();assert.equal(back.p_status,'queued');assert.equal(back.p_result.rejectedSpecification,text);
 const invalid=await run.pass(()=>JSON.stringify({...game('x'),summary:''}));assert.equal(invalid.p_status,'queued');assert.match(invalid.p_result.detail,/^Invalid game specification: /);
 run.answer=()=>small;const done=await run.pass(writes('a game','A shorter plan'));
 assert.equal(done.p_status,'completed');assert.equal(summaryOf(done.p_result.text),'A shorter plan');assert.equal(run.requests.length,2);
});
test('a revision that still equals the reviewed plan is not committed as an answer to its findings',async()=>{
 for(const profile of Object.keys(profiles)){
  const run=start({profile,role:'revise',reviewed:'The reviewed plan',attempts:1,saved:{rejectedSpecification:profiles[profile].text('The reviewed plan'),specificationPatchFeedback:'Targeted revision changed too much content'}});
  const done=await run.pass(writes(profile,'An answered finding'));
  assert.equal(run.requests.length,1,profile);assert.equal(done.p_status,'completed');assert.equal(summaryOf(done.p_result.text),'An answered finding');
  // Nor when its writer goes on after a stop: only the new draft is measured.
  const stopped=start({profile,role:'revise',reviewed:'The reviewed plan',attempts:3,saved:rejected(profile,'The reviewed plan')}),next=await stopped.pass(writes(profile,'An answered finding'));
  assert.deepEqual(stopped.measured.map(m=>m.plan.summary),['An answered finding'],profile);assert.equal(next.p_status,'completed');assert.equal(stopped.requests.length,1);
 }
});
test('a plan that no database can store goes back to its writer with the reason, and is not measured',async()=>{
 for(const profile of Object.keys(profiles))for(const character of ['\\u0000','\\ud83d','\\udfb2']){
  // The writer spells the character as an escape, which is valid JSON.
  const run=start({profile}),spelled=text=>text.replace('CHARACTER',character),done=await run.pass(()=>spelled(profiles[profile].text('A plan CHARACTER')));
  assert.equal(done.p_status,'queued');assert.equal(run.measured.length,0);assert.equal(done.p_result.startCapacity,undefined);
  assert.match(done.p_result.specificationValidationFeedback,/null character or half of a surrogate pair \(a broken emoji\), which no database can store; remove it/,`${profile} ${character}`);
  const next=await run.pass(writes(profile,'A plan'));assert.equal(next.p_status,'completed',`${profile} ${character}`);assert.equal(run.requests.length,2);
 }
});
test('a correction that was started from a saved draft carries the numbers measured now',async()=>{
 const draft=profiles['a game'].text('A large plan'),source={sourceJobId:randomUUID(),sourceHash:sha(draft)};
 const run=start({evidence:{rejectedSpecificationCheckpoint:source},saved:{rejectedSpecification:draft,specificationValidationFeedback:startCapacityFeedback(large()),specificationCharacters:draft.length,sourceCandidateId:source.sourceJobId,sourceCandidateHash:source.sourceHash}});
 run.answer=()=>run.requests.length?small:large(41234);
 const done=await run.pass(writes('a game','A shorter plan')),data=JSON.parse(run.requests[0].input);
 assert.deepEqual(data.evidence,[],'It is the request that was counted when the correction was assigned');
 assert.equal(data.specificationValidationFeedback,startCapacityFeedback(large(41234)));assert.equal(data.rejectedDraft.specification.summary,'A large plan');
 assert.equal(done.p_status,'completed');assert.equal(summaryOf(done.p_result.text),'A shorter plan');
});
test('a game plan without its game is returned for that, new or saved, and is not measured',async()=>{
 const text=JSON.stringify(software('No game contract'));
 const run=start(),back=await run.pass(()=>text);
 assert.equal(back.p_status,'queued');assert.match(back.p_result.detail,/^Invalid game specification: .+; Game specification requires source-grounded rules, a pure engine and registered acceptance$/);assert.equal(run.measured.length,0);
 const done=await run.pass(writes('a game','A complete plan'));
 assert.equal(run.requests.length,2,'The saved text is not committed as a game plan');assert.equal(done.p_status,'completed');assert.equal(run.measured.length,1);
});
test('a specification without a project starts nothing and is not measured',async()=>{
 const run=start({projectId:null});run.answer=()=>large();
 const done=await run.pass(writes('a game','A plan'));assert.equal(done.p_status,'completed');assert.equal(run.measured.length,0);
});

test('the measurement reads the saved project of the mission and returns a plan of the wrong size with its real numbers',async()=>{
 const project={id:randomUUID(),profile:'game',organization_version:0,phase:'specification',objective:'A counter that rejects invalid actions.',clarifications:'',milestone_index:0,approved_hash:null,completion_contract:{ownerAgentId:randomUUID(),stoppingCondition:'Everything works.'}};
 const run=start({projectId:project.id}),read=[];
 const from=table=>{const query={select:()=>query,eq:(column,value)=>{read.push([table,column,value]);return query;},maybeSingle:async()=>({data:project,error:null})};return query;};
 run.client=()=>measuring({from,rpc:async()=>({data:null,error:null})},project);
 run.measure=(...given)=>capacityModule.planCapacityOfProject(...given);
 const wide=structuredClone(game('A plan with one entry for every square'));
 wide.game.acceptance.scenarios[0].steps=wide.game.acceptance.scenarios[0].steps.concat(Array.from({length:18},(_,i)=>({action:{type:'invalid',i},expectedState:{count:1,board:Array(64).fill(null).map((_,square)=>({square,piece:null}))}})));
 const done=await run.pass(()=>JSON.stringify(wide));
 assert.equal(done.p_status,'queued',done.p_result.detail);assert.deepEqual(read,[['work_projects','id',project.id]]);
 const evidence=done.p_result.startCapacity.checks.find(check=>check.name==='development.evidence'),marker=done.p_result.startCapacity.checks.find(check=>check.name==='development.marker');
 assert.ok(evidence.chars<evidence.limit,'the game is cited');assert.ok(marker.chars>marker.limit);assert.equal(marker.limit,32000);assert.match(done.p_result.specificationValidationFeedback,/^Start capacity exceeded: development\.marker [\d,]+ of 32,000 bytes/);
 const next=await run.pass(writes('a game','A small plan'));assert.equal(next.p_status,'completed');
 // The server is newer than its database, or it cannot reach the database at all.
 for(const client of [()=>({from,rpc:async()=>({data:null,error:{message:'Could not find the function public.project_start_measure in the schema cache'}})}),()=>{throw Error('Missing required env var');}]){
  const waits=start({projectId:project.id});waits.client=client;waits.measure=run.measure;
  const wait=await waits.pass(writes('a game','A small plan'));assert.equal(wait.p_status,'waiting_external');assert.match(wait.p_result.detail,/^Start capacity could not be measured: /);
 }
});
