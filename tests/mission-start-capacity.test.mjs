import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
import {gameFixture} from './fixtures/game-project.mjs';
import {measuring} from './helpers/start-measure.mjs';

// The size of a plan is measured by the shared module. These tests give the measurement and follow what the mission
// worker does with it. One worker serves every test: its stubs read the state of the current test.
const plain=value=>JSON.parse(JSON.stringify(value));
let current;
const capacityModule=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>current.client()}})('@/lib/projects/start-capacity');
const {START_CAPACITY_PREFIX,startCapacityDetail,startCapacityFeedback,StartCapacityUnavailable}=capacityModule;
const load=modules({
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

const fixture=gameFixture();
const game=summary=>({name:'Counter',summary,requirements:['Increment and reject invalid actions'],allowedPaths:fixture.allowedPaths,milestones:[{title:'Complete game',instruction:'Build every approved rule',contract:fixture.contract}],finalContract:fixture.contract,game:fixture.game});
const compact=summary=>({specificationFormat:'registered-game-v1',name:'Counter',summary,requirements:['Increment and reject invalid actions'],allowedPaths:fixture.allowedPaths,milestones:[{title:'Complete game',instruction:'Build every approved rule'}],finalContract:{path:fixture.contract.path},game:fixture.game});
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
   if(attempt<3){assert.match(done.p_result.detail,/^Specification draft does not fit its start: development\.evidence 43,00\d of 30,000 characters/);assert.equal(done.p_result.startCapacityStopped,undefined);}
   else{assert.equal(done.p_result.detail,startCapacityDetail(capacity));assert.ok(done.p_result.detail.startsWith(START_CAPACITY_PREFIX));assert.equal(done.p_result.startCapacityStopped,true);}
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
  assert.equal(Boolean(done.p_result.specificationNormalization),profile!=='an ordinary application','Its review is commissioned like that of a new draft');
 });
 test(`${profile}, ${role}: a job that stopped for its size measures again when it is requeued and pays for no further draft`,async()=>{
  const run=start({profile,role,attempts:2});run.answer=()=>large();
  const stop=await run.pass(writes(profile,'The last draft'));assert.equal(stop.p_status,'failed');
  // The requeue of a standing authorization keeps the result and its text.
  for(const text of [run.job.detail,'Worker lease expired; prior model-call reservation remains charged.']){
   Object.assign(run.job,{status:'queued',detail:text});run.answer=()=>large(41000);
   const again=await run.pass();
   assert.equal(again.p_status,'failed');assert.equal(again.p_mission_status,'blocked');
   assert.equal(again.p_result.detail,startCapacityDetail(large(41000)),'The stop states the current numbers');
   assert.equal(again.p_result.rejectedSpecification,stop.p_result.rejectedSpecification);assert.equal(again.p_result.startCapacityStopped,true);
  }
  assert.equal(run.requests.length,1);
  Object.assign(run.job,{status:'queued'});run.answer=()=>small;
  const done=await run.pass();assert.equal(done.p_status,'completed');assert.equal(summaryOf(done.p_result.text),'The last draft');assert.equal(run.requests.length,1);
 });
}

const rejected=(profile,summary,capacity=large(),over={})=>{
 const draft=profiles[profile].text(summary);
 return {rejectedSpecification:draft,specificationCharacters:draft.length,specificationValidationFeedback:startCapacityFeedback(capacity),startCapacity:capacity,detail:'Specification draft does not fit its start: '+startCapacityDetail(capacity).slice(START_CAPACITY_PREFIX.length),...over};
};
const retryText='Repairing the saved validation failure with its rejected draft and actionable feedback.';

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
 else{assert.equal(data.rejectedDraft.specification.summary,'A large plan');assert.match(data.rejectedDraft.status,/REJECTED/);}
 assert.equal(done.p_status,'completed');assert.equal(summaryOf(done.p_result.text),'A shorter plan');
 for(const key of ['startCapacity','rejectedSpecification','specificationValidationFeedback'])assert.equal(done.p_result[key],undefined,'An accepted plan carries no finding of an earlier draft');
});
for(const [profile,limit] of [['a game',96000],['an ordinary application',48000]])test(`${profile}: a request without room for the draft still carries the numbers`,async()=>{
 const request=async longer=>{
  const run=start({profile,attempts:1,saved:rejected(profile,'A large plan '+'x'.repeat(1500))});run.answer=()=>run.requests.length?small:large(41234);
  run.mission.objective+='x'.repeat(longer);
  await run.pass(writes(profile,'A shorter plan'));return run.requests[0].input;
 };
 const complete=await request(0);assert.equal(JSON.parse(await request(limit-complete.length)).rejectedDraft.specificationOmitted,undefined,'The draft stays while it fits');
 const input=await request(limit-complete.length+1),data=JSON.parse(input);assert.ok(input.length<=limit);
 assert.equal(data.rejectedDraft.specificationOmitted,true);assert.equal(data.rejectedDraft.specification,undefined);
 assert.equal(data.specificationValidationFeedback,startCapacityFeedback(large(41234)));assert.deepEqual(data.startCapacity,large(41234).checks);
 if(profile!=='a game')assert.match(input,/REVIEWED RESEARCH SENTINEL/,'A plan that is written again needs the reviewed research');
});
test('a retry the owner asked for after the stop pays for one more draft',async()=>{
 for(const profile of Object.keys(profiles)){
  const run=start({profile,attempts:3,saved:rejected(profile,'A large plan',large(),{startCapacityStopped:true,detail:startCapacityDetail(large())}),detail:retryText});
  run.answer=()=>run.requests.length?small:large();
  const done=await run.pass(writes(profile,'A shorter plan'));
  assert.equal(done.p_status,'completed',profile);assert.equal(run.requests.length,1);
 }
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
 // A job that stopped for its size stays stopped.
 const stopped=start({attempts:3,saved:rejected('a game','A large plan',large(),{startCapacityStopped:true,detail:startCapacityDetail(large())})});stopped.answer=unavailable;
 assert.equal((await stopped.pass()).p_status,'waiting_external');assert.equal((await stopped.pass()).p_result.startCapacityStopped,true);
 stopped.answer=()=>large();const failed=await stopped.pass();
 assert.equal(failed.p_status,'failed');assert.equal(failed.p_result.detail,startCapacityDetail(large()));assert.equal(stopped.requests.length,0);
 // A retry the owner asked for stays allowed.
 const asked=start({attempts:3,saved:rejected('a game','A large plan',large(),{startCapacityStopped:true,detail:startCapacityDetail(large())}),detail:retryText});asked.answer=unavailable;
 assert.equal((await asked.pass()).p_status,'waiting_external');asked.answer=()=>asked.requests.length?small:large();
 assert.equal((await asked.pass(writes('a game','A shorter plan'))).p_status,'completed');assert.equal(asked.requests.length,1);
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
  assert.equal(done.p_result.admissionDenied,true);assert.equal(done.p_result.startCapacityStopped,true);
  // It counts as a stop for its size: a requeue that keeps the text pays for nothing.
  Object.assign(run.job,{status:'queued'});const again=await run.pass();assert.equal(again.p_status,'failed');assert.equal(again.p_result.detail,startCapacityDetail(capacity));
 }
});
test('a job whose saved draft fits or was never measured keeps the text of its own failure',async()=>{
 for(const saved of [null,{rejectedSpecification:'{}',specificationValidationFeedback:'Required'},{rejectedSpecification:'{}',specificationValidationFeedback:'Required',startCapacity:small}]){
  const run=start({attempts:1,saved}),done=await run.pass(()=>{throw new MissionModelFailure('No eligible model request fits',{admissionDenied:true});});
  assert.equal(done.p_status,'failed');assert.equal(done.p_result.detail,'No eligible model request fits');assert.equal(done.p_result.startCapacityStopped,undefined);
 }
});
test('the numbers stay with the draft they were measured for',async()=>{
 // A later draft that is no valid plan ends the job for its own defect.
 const run=start({attempts:2,saved:rejected('a game','A large plan')});run.answer=()=>large();
 const done=await run.pass(()=>JSON.stringify({...game('x'),summary:''}));
 assert.equal(done.p_status,'failed');assert.match(done.p_result.detail,/^Invalid game specification: /);
 assert.equal(done.p_result.startCapacity,undefined);assert.equal(done.p_result.startCapacityStopped,undefined);assert.doesNotMatch(done.p_result.specificationValidationFeedback,/characters/);
 // Edits that do not apply leave the measured draft as it is.
 const profile='a game in the compact format',patch=start({profile,attempts:2,saved:rejected(profile,'A large plan')});patch.answer=()=>large(42000);
 const kept=await patch.pass(()=>JSON.stringify({edits:[{before:'text that is not in the draft',after:'x'}],composerNotes:''}));
 assert.equal(kept.p_status,'failed');assert.ok(kept.p_result.detail.startsWith(startCapacityDetail(large(42000))+' Last attempt: Invalid game specification: '));
 assert.deepEqual(kept.p_result.startCapacity,large(42000));assert.equal(kept.p_result.specificationValidationFeedback,startCapacityFeedback(large(42000)));assert.match(kept.p_result.specificationPatchFeedback,/exactly one|not/);
});
test('numbers that read like a transport status do not requeue a stopped job',async()=>{
 const numbers=large(45500);numbers.checks[1].limit=29429;
 const run=start({attempts:0,saved:rejected('a game','A large plan',numbers,{startCapacityStopped:true,detail:startCapacityDetail(numbers)})});run.answer=()=>numbers;
 const done=await run.pass();assert.equal(run.job.attempts,1);assert.equal(done.p_status,'failed');assert.equal(run.requests.length,0);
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
 assert.equal(back.p_status,'queued');assert.match(back.p_result.detail,/^Invalid game specification: Game specification requires source-grounded rules/);assert.equal(run.measured.length,0);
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
