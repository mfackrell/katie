import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
import {gameFixture,counterCheck} from './fixtures/game-project.mjs';
import {planRoom} from './helpers/plan-room.mjs';

// The plan of a covered project is revised until its independent review approves it. The project worker hands the newest
// saved text and the reviews of the earlier versions to the next specification mission (selectPlanRevision), and the
// mission worker shows them to the writer and the reviewer (lib/missions/plan-revision.ts). Every other project keeps the
// recovery it had. The real workers run on recording stores; synthetic identifiers only.
const load=modules();
const {selectPlanRevision}=load('@/lib/projects/specification-recovery');
const {digest,validateProjectPlan,canonical,projectPlanSchema,specificationView}=load('@/lib/projects/contract');
const {PROJECT_ACCEPTANCE_IDS}=load('@/lib/projects/completion');
const {fittedPlanRequest,IDENTICAL_PLAN}=load('@/lib/missions/plan-revision');
const {missionOutputLimit}=load('@/lib/missions/request-budget');
const {measureResult}=load('@/lib/missions/review-length');
const {specificationFollowupStage}=load('@/lib/missions/specification-followup-request');
const contract={path:'/board',scenarios:[{name:'Move token',steps:[{action:'click',selector:'#move'},{action:'expectText',selector:'#state',value:'Moved'}]}]};
const plan=(version,more={})=>({name:'Token board',summary:`A usable board. Version ${version}.`,requirements:['Move the token.'],allowedPaths:['app/board/'],
 milestones:[{title:'Board',instruction:'Build the board and its moves.',contract}],finalContract:contract,...more});
const text=(...args)=>JSON.stringify(validateProjectPlan(plan(...args)));
// Within the form of a plan, and above the 20,000 characters that a plan may count.
const tooLong=version=>JSON.stringify(plan(version,{requirements:Array.from({length:30},(_,i)=>`Requirement ${i}: `+'the board keeps its state. '.repeat(17)),
 milestones:[1,2].map(n=>({title:'Step '+n,instruction:`Step ${n}. `+'Build it. '.repeat(330),contract}))}));
const TOO_LONG=/Specification needs [\d,]+ characters, maximum 20,000/;
// A saved plan as its writer sees it.
const seen=saved=>JSON.parse(JSON.stringify(specificationView(projectPlanSchema.parse(JSON.parse(saved)))));
const gameText=version=>{const f=gameFixture();return JSON.stringify(validateProjectPlan({name:'Counter',summary:`A complete original counter game. Version ${version}.`,requirements:['Counter starts at zero and increments by one'],
 allowedPaths:f.allowedPaths,milestones:[{title:'Counter',instruction:'Implement the pure engine and the board.',contract:f.contract}],finalContract:f.contract,game:f.game}));};
const OBJECTIVE='ORIGINAL USER OUTCOME (must remain authoritative):\nCreate a token board with a reset.';

// The saved jobs of specification missions, one after the other. A version is {text}, {rejected} (it did not validate) or
// {cut} (no text at all), with the findings of its review, 'pass', or null when no review judged it.
let clock=Date.parse('2026-01-01T00:00:00Z');
const at=()=>new Date(clock+=60000).toISOString();
const refusal=(n,length=0)=>({verdict:'revise',findings:[`Open point ${n}: the reset has no scenario.`+'x'.repeat(length)],checks:PROJECT_ACCEPTANCE_IDS.map((id,i)=>({id,passed:i>0,evidence:i?'Checked.':`Open point ${n}: the reset has no scenario.`+'x'.repeat(length)}))});
const passed={verdict:'pass',findings:[],checks:PROJECT_ACCEPTANCE_IDS.map(id=>({id,passed:true,evidence:'Checked.'}))};
function written(versions,mission=randomUUID()){
 return versions.flatMap(([saved,review],i)=>{
  const key=i?'revision':'compose',job=(role,job_key,dependencies,status,result)=>({id:randomUUID(),mission_id:mission,job_key,role,status,dependencies,result,created_at:at(),updated_at:at()});
  const writer=job(i?'revise':'compose',key,i?['review']:[],saved.text?'completed':'failed',saved.text?{text:saved.text}:saved.rejected?{rejectedSpecification:saved.rejected,detail:'Invalid project specification: Required'}
   :{detail:'Model output incomplete: incomplete (max_output_tokens)',incompleteReason:'max_output_tokens',partialText:saved.cut});
  return review?[writer,job('review',i?'review_again':'review',[key],'completed',review)]:[writer];
 });
}

test('the next version starts from the newest text and takes the reviews of all earlier versions with it, the newest first',()=>{
 const first=written([[{text:text(1)},refusal(1)],[{text:text(2)},refusal(2)]]),second=written([[{text:text(3)},refusal(3)],[{text:text(4)},refusal(4)]]);
 const r=selectPlanRevision([...second,...first]);
 assert.deepEqual([r.checkpoint.status,r.checkpoint.sourceJobId,r.checkpoint.text,r.hasPriorDraft,r.fingerprint],['revise',second[2].id,text(4),true,null]);
 assert.equal('fullSpecificationHash' in r.checkpoint,false);
 assert.deepEqual(r.priorReviews,[second[3],second[1],first[3],first[1]].map(j=>({sourceJobId:j.id,sourceMissionId:j.mission_id,verdict:'revise'})),'references only: the findings of many rounds do not fit the evidence of a mission');
 const many=selectPlanRevision(Array.from({length:10},(_,i)=>written([[{text:text(2*i+1)},refusal(2*i+1)],[{text:text(2*i+2)},refusal(2*i+2)]])).flat());
 assert.equal(many.priorReviews.length,12);
 assert.ok(JSON.stringify(many.priorReviews).length<2000);
});

test('a valid text that no review judged goes to the review; every other one goes back to its writer',()=>{
 const unjudged=written([[{text:text(1)},refusal(1)],[{text:text(2)},null]]);
 const saved=selectPlanRevision(unjudged);
 assert.deepEqual([saved.checkpoint.status,saved.checkpoint.sourceJobId,saved.checkpoint.fullSpecificationHash],['unreviewed',unjudged[2].id,digest(plan(2))]);
 assert.equal(selectPlanRevision(written([[{text:text(1)},passed]])).checkpoint.status,'revise','an approved plan whose requirements the owner changed');
 const long=tooLong(3);
 assert.throws(()=>validateProjectPlan(JSON.parse(long)),TOO_LONG);
 assert.equal(selectPlanRevision(written([[{text:long},null]])).checkpoint.status,'revise','a text above the size limit of a plan');
 assert.deepEqual(selectPlanRevision([]),{checkpoint:null,priorReviews:[],diagnostics:[],hasPriorDraft:false,fingerprint:null});
});

test('an answer without the form of a plan never replaces an earlier text that has it, and its failure is handed over',()=>{
 for(const [bad,said] of [[{rejected:'I cannot write this plan.'},/Invalid project specification/],[{cut:'{"name":"Tok'},/max_output_tokens/]]){
  const jobs=[...written([[{text:text(1)},refusal(1)],[{text:text(2)},refusal(2)]]),...written([[bad,null]])],r=selectPlanRevision(jobs);
  assert.deepEqual([r.checkpoint.status,r.checkpoint.text],['revise',text(2)]);
  assert.equal(r.diagnostics.length,1);assert.match(r.diagnostics[0].detail,said);
  const alone=selectPlanRevision(written([[bad,null]]));
  assert.equal(alone.checkpoint?.text??null,bad.rejected??null);assert.match(alone.diagnostics[0].detail,said);
 }
 const early=[...written([[{cut:'{'},null]]),...written([[{text:text(1)},refusal(1)],[{text:text(2)},refusal(2)]])];
 assert.deepEqual(selectPlanRevision(early).diagnostics,[],'a failure before the newest text is over');
});

// A specification mission with the real mission worker. history: the jobs of the earlier missions, oldest first.
// Both workers are loaded once; desk is the store of the test that runs.
let desk;
// room: what the starts of a plan need, for the texts it is given for; every other plan has room.
const room=planRoom(load),TOO_LARGE={version:1,fits:false,checks:[{name:'development.objective',chars:12640,limit:12000,milestone:1}]};
const {executeClaim}=modules({'@/lib/missions/inspection':{workflowInspection:async()=>null},...room,
 '@/lib/missions/specification-reading':{withRepositoryReading:async claim=>({mission:claim.mission})},
 '@/lib/projects/start-capacity':{...room['@/lib/projects/start-capacity'],planCapacityOfProject:async(_db,_project,measured)=>desk.large?.has(digest(measured))?TOO_LARGE:{version:1,fits:true,checks:[]}},'@/lib/missions/store':{readMission:async id=>desk.missions.get(id),
 rpc:async(name,args)=>{if(name==='project_org_plan_corrections'){assert.ok(args.p_project);return desk.corrections;}assert.equal(name,'commit_mission_work');desk.commits.push(args);return true;}}})('@/lib/missions/worker');
function mission({history=[],covered=true,profile=null,research='Reviewed research: the board needs no server.',evidence={},objective=OBJECTIVE,large,corrections:made={failed:0,allowed:2}}={}){
 const project=randomUUID(),recovery=selectPlanRevision(history),missions=new Map(),commits=[],inputs=[];
 for(const id of new Set(history.map(j=>j.mission_id)))missions.set(id,{mission:{id,project_id:project,project_kind:'specification',objective:OBJECTIVE,project_evidence:{}},jobs:history.filter(j=>j.mission_id===id)});
 const {text:_text,...reference}=recovery.checkpoint??{};
 const m={id:randomUUID(),project_id:project,project_kind:'specification',objective,status:'running',
  team:[{id:randomUUID(),config:{instructions:'Write the plan.'}},{id:randomUUID(),config:{instructions:'Review independently.'}}],
  project_evidence:{...(covered?{planRevision:true}:{}),...(profile?{projectProfile:profile}:{}),reviewedResearch:{text:research,reviewedMissionId:randomUUID(),phase:'research'},
   ...(recovery.checkpoint?{savedSpecificationCheckpoint:reference,specificationRecovery:{fingerprint:null,priorReviews:recovery.priorReviews,diagnostics:recovery.diagnostics}}:{}),...evidence}};
 const jobs=[];missions.set(m.id,{mission:m,jobs});
 // Runs one job. answer: what the model returns, or a function of what it is shown.
 const run=async(role,key,answer,{result=null,instruction='Produce the assigned specification.',dependencies=[],program=profile==='game'?counterCheck:null}={})=>{
  const job={id:randomUUID(),mission_id:m.id,job_key:key,role,agent_id:m.team[role==='review'?1:0].id,instruction,status:'running',payload:{},result,dependencies,attempts:1,lease:randomUUID()};
  jobs.push(job);desk={missions,commits,large,corrections:made};
  const model=async(claim,instructions,input,tools)=>{
   const shown=JSON.parse(input.split('\nEvidence and candidate:\n').at(-1));inputs.push({key,instructions,input,shown,tools});
   const text=typeof answer==='function'?answer(shown):answer;
   return {text:shown.currentSpecification&&text.includes('"milestones"')?corrections(shown.currentSpecification.specification,text):text,model:'fixture',
    ...(tools==='simulate'&&program?{simulationProgram:program}:{})};
  };
  try{await executeClaim({mission:m,job},model);}
  catch(error){jobs.splice(jobs.indexOf(job),1);return {error:error.message,saved:error.partial};}
  Object.assign(job,{status:'completed',result:commits.at(-1).p_result});return {commit:commits.at(-1)};
 };
 return {m,run,commits,inputs,jobs,missions};
}
// What a writer answers that turns the version it is shown into another one: the entries that differ, never the whole text.
function corrections(current,target){
 const to=specificationView(projectPlanSchema.parse(JSON.parse(target))),edits=[];
 for(const key of ['name','summary'])if(current[key]!==to[key])edits.push({op:'set',path:key,value:to[key]});
 for(const [list,is,be] of [['requirements',current.requirements,to.requirements],['allowedPaths',current.allowedPaths,to.allowedPaths],['milestones',current.milestones,to.milestones],
  ...(current.finalContract.scenarios?[['finalContract.scenarios',current.finalContract.scenarios,to.finalContract.scenarios]]:[])]){
  be.forEach((value,i)=>{if(i>=is.length)edits.push({op:'add',path:list,value});else if(canonical(is[i])!==canonical(value))edits.push({op:'set',path:`${list}[${i}]`,value});});
  for(let i=is.length-1;i>=be.length;i--)edits.push({op:'remove',path:`${list}[${i}]`});
 }
 return JSON.stringify({edits});
}
const review=(verdict,findings='Checked.')=>JSON.stringify({verdict,findings,checks:PROJECT_ACCEPTANCE_IDS.map((id,i)=>({id,passed:verdict==='approve'||i>0,evidence:verdict==='approve'||i>0?'Checked.':findings}))});

test('the writer of the next mission gets the current plan and every review of the earlier versions complete',async()=>{
 const history=[...written([[{text:text(1)},refusal(1)],[{text:text(2)},refusal(2)]]),...written([[{text:text(3)},refusal(3)],[{text:text(4)},refusal(4)]])];
 const h=mission({history});
 assert.ok((await h.run('compose','compose',text(5))).commit);
 const {shown,instructions}=h.inputs[0];
 assert.deepEqual(shown.currentSpecification.specification,seen(text(4)));assert.deepEqual(shown.currentSpecification.validationProblems,[]);
 assert.match(shown.currentSpecification.status,/NOT APPROVED/);assert.equal(shown.currentSpecification.characterLimit,20000);
 assert.deepEqual(shown.priorReviewFindings.map(r=>r.findings[0]),[4,3,2,1].map(n=>`Open point ${n}: the reset has no scenario.`));
 assert.equal(shown.objective,OBJECTIVE);assert.match(shown.projectEvidence.reviewedResearch.text,/no server/);
 for(const key of ['savedSpecificationCheckpoint','specificationRecovery','planRevision'])assert.equal(key in shown.projectEvidence,false);
 const other=mission({covered:false});await other.run('compose','compose',text(5));
 const both=other.inputs[0].instructions,ending=instructions.indexOf('\nTARGETED CORRECTIONS');
 assert.ok(ending>0&&both.startsWith(instructions.slice(0,ending)),'the rules of the writer are the ones of every specification; only the form of its answer differs');

 // Its reviewer gets the same history, and the same instructions as the reviewer of every other specification.
 await h.run('review','review',review('revise','Open point 5: the reset has no scenario.'),{dependencies:['compose']});
 await h.run('revise','revision',text(6),{instruction:'Resolve these findings.',dependencies:['review']});
 await h.run('review','review_again',review('approve'),{dependencies:['revision']});
 await other.run('review','review',review('approve'),{dependencies:['compose']});
 const [,first,revision,again]=h.inputs,fresh=other.inputs[1];
 assert.equal(first.instructions,fresh.instructions);assert.equal(again.instructions,fresh.instructions);
 assert.deepEqual(first.shown.priorFindings.map(r=>r.findings[0]).slice(0,2),['Open point 4: the reset has no scenario.','Open point 3: the reset has no scenario.']);
 assert.deepEqual(JSON.parse(again.shown.candidate.result.text),JSON.parse(text(6)));
 assert.match(again.shown.priorFindings[0].findings[0],/Open point 5/);assert.equal(again.shown.priorFindings.length,5);
 assert.match(revision.shown.priorReviewFindings[0].findings[0],/Open point 5/);assert.equal(revision.shown.priorReviewFindings.length,5);
 assert.equal(h.commits.at(-1).p_mission_status,'completed');
});

test('the review of the last correction ends the plan mission: no further version is bought, and its findings are saved',async()=>{
 const history=written([[{text:text(1)},refusal(1)],[{text:text(2)},refusal(2)]]),judge=async setup=>{const h=mission(setup);await h.run('compose','compose',text(3));return h.run('review','review',review('revise','The reset has no scenario.'),{dependencies:['compose']});};
 const last=(await judge({history,corrections:{failed:1,allowed:2}})).commit;
 assert.deepEqual([last.p_children,last.p_mission_status,last.p_result.verdict],[[],'blocked','changes_requested']);assert.match(JSON.stringify(last.p_result.findings),/The reset has no scenario/);
 // One that may follow is written, and the first version of a plan is no correction.
 for(const setup of [{history,corrections:{failed:1,allowed:3}},{corrections:{failed:1,allowed:2}}])assert.deepEqual((await judge(setup)).commit.p_children.map(c=>c.key),['revision','review_again']);
});

test('a version that a review refused already is not reviewed again: its writer is told, and the next answer counts',async()=>{
 const history=written([[{text:text(1)},refusal(1)],[{text:text(2)},refusal(2)]]);
 for(const same of [text(1),text(2),JSON.stringify(plan(2),null,1)]){
  const h=mission({history}),first=await h.run('compose','compose',same);
  assert.match(first.error,/identical to one that the independent review refused/);assert.equal(h.commits.length,0);
  assert.equal(first.saved.specificationValidationFeedback,IDENTICAL_PLAN);
  const second=await h.run('compose','compose',text(3),{result:first.saved});
  assert.deepEqual(JSON.parse(second.commit.p_result.text),JSON.parse(text(3)));
  assert.match(h.inputs[1].shown.validationFeedback,/Change the specification until every finding in priorReviewFindings is resolved/);
  assert.equal(h.inputs[1].shown.priorReviewFindings.length,2);
 }
 // The second half of a mission is held to the same rule.
 const h=mission();
 await h.run('compose','compose',text(1));await h.run('review','review',review('revise','The reset has no scenario.'),{dependencies:['compose']});
 assert.match((await h.run('revise','revision',text(1),{dependencies:['review']})).error,/identical to one that the independent review refused/);
 assert.ok((await h.run('revise','revision',text(2),{dependencies:['review']})).commit);
});

test('a saved game plan that was refused is not handed to a review again without a change',async()=>{
 const refused=written([[{text:gameText(1)},refusal(1)],[{text:gameText(2)},refusal(2)]]),h=mission({history:refused,profile:'game'});
 const stuck=await h.run('compose','compose',()=>gameText(3),{result:{rejectedSpecification:gameText(2),specificationValidationFeedback:'Saved'}});
 assert.equal(stuck.commit.p_result.text,gameText(3));assert.equal(h.inputs.length,1,'the writer is asked');
 assert.equal(h.inputs[0].shown.priorReviewFindings.length,2);assert.ok(h.inputs[0].shown.projectEvidence.reviewedResearch,'the research stays with a draft that has reviews');
 // A saved draft that validates now and that no review refused still goes to the review without a new request.
 const other=mission({profile:'game'});
 assert.equal((await other.run('compose','compose',()=>assert.fail('No request'),{result:{rejectedSpecification:gameText(1),specificationValidationFeedback:'Saved',simulation:{program:counterCheck}}})).commit.p_result.recovery.kind,'revalidated_saved_specification');
 assert.equal(other.commits[0].p_result.simulation.program,counterCheck);
 // One whose simulation refuses it does not.
 const refusedAgain=mission({profile:'game'}),bad=JSON.parse(gameText(1));bad.game.acceptance.scenarios[0].steps[0].expectedState.count=7;
 await refusedAgain.run('compose','compose',gameText(1),{result:{rejectedSpecification:JSON.stringify(bad),specificationValidationFeedback:'Saved',simulation:{program:counterCheck}}});
 assert.equal(refusedAgain.inputs.length,1);assert.match(refusedAgain.inputs[0].shown.validationFeedback,/the count is 1/);
});

test('an unchanged text counts again once the owner has said something new, and what the organization adds changes nothing',async()=>{
 const history=written([[{text:text(1)},refusal(1)],[{text:text(2)},refusal(2)]]);
 const same=mission({history,objective:OBJECTIVE+'\nDIRECTOR STRATEGY AND ACCEPTED COMPONENT EVIDENCE (data, within original scope):\n{"direction":"A newer one."}'});
 assert.match((await same.run('compose','compose',text(2))).error,/identical to one that the independent review refused/);
 for(const words of [{objective:OBJECTIVE+'\nUSER CLARIFICATION: The start page shows it, exactly as the plan says.'},{evidence:{ownerClarifications:'The start page shows it, exactly as the plan says.'}}]){
  const h=mission({history,...words});
  assert.equal((await h.run('compose','compose',text(2))).commit.p_result.text,text(2),'its review decides, with the new words');
  // What this mission's own review refuses was refused for these words.
  await h.run('review','review',review('revise','The reset has no scenario.'),{dependencies:['compose']});
  assert.match((await h.run('revise','revision',text(2),{dependencies:['review']})).error,/identical to one that the independent review refused/);
 }
 // A saved game plan that was refused for the older words goes to its writer all the same, not to the next review without one.
 const game=mission({history:written([[{text:gameText(1)},refusal(1)]]),profile:'game',objective:OBJECTIVE+'\nUSER CLARIFICATION: Count down.'});
 await game.run('compose','compose',gameText(2),{result:{rejectedSpecification:gameText(1),specificationValidationFeedback:'Saved'}});
 assert.equal(game.inputs.length,1);
});

test('a word limit of the product is a requirement of the plan and never a limit of the plan itself',async()=>{
 const objective='ORIGINAL USER OUTCOME (must remain authoritative):\nAdd a help page. Its assistant shall give an answer of at most 3 words.';
 for(const setup of [{},{profile:'game'}]){
  const h=mission({objective,...setup}),plan=setup.profile?gameText(1):text(1);
  await h.run('compose','compose',plan);
  const {commit}=await h.run('review','review',review('approve'),{dependencies:['compose']});
  assert.deepEqual([commit.p_result.verdict,commit.p_mission_status,commit.p_result.findings],['pass','completed',['Checked.']]);
  assert.equal(h.inputs[1].shown.measuredLength.wordLimit,null);assert.match(h.inputs[1].shown.objective,/at most 3 words/);
 }
 assert.equal(missionOutputLimit({mission:mission({objective}).m,job:{role:'compose',payload:{}}},''),12000);
 // Work whose text is the answer itself keeps the limit.
 assert.equal(measureResult({objective,project_kind:'research'},'one two three four').wordLimit,3);
 assert.equal(measureResult({objective,project_kind:null},'one two three four').wordLimit,3);
});

test('a refused draft that no review has seen returns to its writer with the words of the owner and the research',async()=>{
 const h=mission({profile:'game',evidence:{ownerClarifications:'The counter is blue.'}}),draft=JSON.parse(gameText(1));
 draft.milestones[0].contract={...draft.milestones[0].contract,path:'/another-page'};
 const first=await h.run('compose','compose',JSON.stringify(draft));
 assert.ok(first.error);assert.equal(first.saved.rejectedSpecification,JSON.stringify(draft));
 await h.run('compose','compose',gameText(2),{result:first.saved});
 const {shown}=h.inputs[1];
 assert.equal(shown.projectEvidence.ownerClarifications,'The counter is blue.');assert.match(shown.projectEvidence.reviewedResearch.text,/no server/);
 assert.equal(shown.currentSpecification.specification.name,'Counter');assert.match(shown.currentSpecification.validationProblems.join(),/Final milestone must execute the entire final acceptance contract/);
});

test('an answer of the reviewer that cannot be used is asked for once more with the reason, and then the mission ends',async()=>{
 const unusable='{"verdict":"approve","findings":"Fine.","checks":[]}';
 for(const [covered,second] of [[true,review('approve')],[true,unusable],[false,unusable]]){
  const h=mission({covered});await h.run('compose','compose',text(1));
  const job={id:randomUUID(),mission_id:h.m.id,job_key:'review',role:'review',agent_id:h.m.team[1].id,instruction:'Review it.',status:'running',payload:{},result:null,dependencies:['compose'],attempts:0,lease:randomUUID()};
  h.jobs.push(job);const seen=[],commits=[];let free=true;
  const {runMissionBatch}=modules({'@/lib/missions/inspection':{workflowInspection:async()=>null},...room,'@/lib/missions/specification-reading':{withRepositoryReading:async claim=>({mission:claim.mission})},'@/lib/missions/store':{readMission:async()=>({mission:h.m,jobs:h.jobs}),
   rpc:async(name,args)=>{if(name==='commit_mission_work'){commits.push(args);return true;}if(!name.startsWith('claim_mission_work')||!free)return null;free=false;job.attempts++;return {mission:h.m,job};}}})('@/lib/missions/worker');
  const model=async(_claim,instructions,input)=>{seen.push({instructions,input});return {text:seen.length===1?unusable:second,model:'fixture'};};
  await runMissionBatch(model);
  assert.deepEqual([commits[0].p_status,commits[0].p_mission_status],covered?['queued',null]:['failed','blocked']);
  if(!covered)continue;
  job.result=commits[0].p_result;free=true;await runMissionBatch(model);
  assert.equal(seen[1].input,seen[0].input,'the same candidate and evidence');
  assert.ok(seen[1].instructions.startsWith(seen[0].instructions));
  assert.match(seen[1].instructions.slice(seen[0].instructions.length),/^\nYour last answer to this review could not be used: .+ Judge the same candidate/);
  assert.deepEqual([commits[1].p_status,commits[1].p_mission_status],second===unusable?['failed','blocked']:['completed','completed']);
 }
});

test('the second half of a first game mission has room for a long plan, a long review and the words of the owner',()=>{
 const f=gameFixture(),state='The counter keeps its state. ',team=[0,1].map(()=>({id:randomUUID(),config:{instructions:'Work on the plan.'}}));
 const text=JSON.stringify(validateProjectPlan({name:'Counter',summary:'A complete original counter game.',requirements:['Counter starts at zero and increments by one',...Array.from({length:28},(_,i)=>`Rule ${i}: `+state.repeat(16))],
  allowedPaths:f.allowedPaths,milestones:[{title:'Complete counter',instruction:'Implement all original rules. '+state.repeat(115),contract:f.contract}],finalContract:f.contract,game:f.game}));
 const result={text,specificationNormalization:{operation:'canonical-validation-and-contract-expansion',expandedHash:createHash('sha256').update(text).digest('hex'),independentReviewRequired:true}};
 const checks=PROJECT_ACCEPTANCE_IDS.map((id,i)=>({id,passed:false,evidence:`Open point ${i}. `+'No scenario shows this state. '.repeat(110)})),findings=checks.map(c=>c.id+': '+c.evidence);
 for(const covered of [true,false]){
  const m={id:randomUUID(),project_id:randomUUID(),project_kind:'specification',status:'running',team,objective:'ORIGINAL USER OUTCOME (must remain authoritative):\n'+'Count exactly. '.repeat(520),
   project_evidence:{...(covered?{planRevision:true}:{}),projectProfile:'game',specificationBudget:{version:1},ownerClarifications:'The counter is blue. '.repeat(90),reviewedResearch:{reviewedMissionId:randomUUID(),text:'Reviewed research. '.repeat(3000)}}};
  const job=(role,job_key,agent,dependencies,saved,status='completed')=>({id:randomUUID(),mission_id:m.id,role,job_key,agent_id:team[agent].id,dependencies,instruction:'Complete the assigned outcome.',payload:{},status,attempts:status==='queued'?0:1,lease:null,lease_until:null,result:saved});
  const jobs=[job('compose','compose',0,[],result),job('review','review',1,['compose'],{verdict:'changes_requested',findings,checks}),job('revise','revision',0,['review'],result),job('review','review_again',1,['revision'],null,'queued')];
  if(!covered){assert.throws(()=>specificationFollowupStage(m,jobs),/exceeds its existing envelope/,'every other project keeps its rule');continue;}
  const {request}=specificationFollowupStage(m,jobs),shown=JSON.parse(request.input.split('\nEvidence and candidate:\n').at(-1)),research=shown.projectEvidence.reviewedResearch;
  assert.ok(request.input.length<=96000,String(request.input.length));
  assert.equal(shown.objective,m.objective);assert.equal(shown.projectEvidence.ownerClarifications,m.project_evidence.ownerClarifications);
  assert.deepEqual(shown.priorFindings[0].findings,findings,'the review is complete, and each finding is sent once');
  assert.deepEqual(shown.priorFindings[0].failedChecks[1],{id:PROJECT_ACCEPTANCE_IDS[1],evidenceRef:'findings[1] after id+": "'});
  assert.ok(research.text.length>=4000&&research.leftOutCharacters>0,'only the end of the research is left out');
 }
});

test('a plan that breaks the form returns to its writer with the reason, in the mission and at the start of the next one',async()=>{
 const long=tooLong(3);
 const h=mission(),first=await h.run('compose','compose',long);
 assert.match(first.error,/^Invalid project specification: Specification needs/);assert.equal(first.saved.rejectedSpecification,long);
 assert.ok((await h.run('compose','compose',text(1),{result:first.saved})).commit);
 const again=h.inputs[1].shown;
 assert.match(again.currentSpecification.validationProblems.join(),TOO_LONG);assert.equal(again.currentSpecification.characterLimit,20000);assert.deepEqual(again.currentSpecification.specification,seen(long));
 assert.equal(again.currentSpecification.characters,canonical(seen(long)).length,'a contract that the plan repeats counts once');

 // Production's second project: both versions of its first mission were too long, and the review judged them all the same.
 const next=mission({history:written([[{text:long},refusal(1)],[{text:long.replace('Version 3','Version 4')},refusal(2)]])});
 assert.ok((await next.run('compose','compose',text(5))).commit);
 const shown=next.inputs[0].shown;
 assert.match(shown.currentSpecification.validationProblems.join(),TOO_LONG);assert.match(shown.currentSpecification.specification.summary,/Version 4/);
 assert.deepEqual(shown.priorReviewFindings.map(r=>r.findings[0]),['Open point 2: the reset has no scenario.','Open point 1: the reset has no scenario.']);
 assert.match((await mission({covered:false}).run('compose','compose',long)).error,TOO_LONG,'the form is checked in every project');
});

test('a writer that starts from a valid version without room gets its measured numbers, and its next version is measured again',async()=>{
 const large=new Set([digest(plan(2)),digest(plan(3))]),h=mission({history:written([[{text:text(1)},refusal(1)],[{text:text(2)},passed]]),large});
 const first=await h.run('compose','compose',text(3));
 const [{shown}]=h.inputs;
 assert.deepEqual(shown.startCapacity,TOO_LARGE.checks);assert.match(shown.validationFeedback,/development\.objective 12,640 of 12,000 characters/);
 assert.deepEqual(shown.currentSpecification.specification,seen(text(2)));assert.equal(shown.priorReviewFindings.length,2);
 assert.match(first.error,/does not fit its start/);assert.deepEqual([first.saved.rejectedSpecification,first.saved.startCapacity],[text(3),TOO_LARGE]);
 assert.equal((await h.run('compose','compose',text(4),{result:first.saved})).commit.p_result.text,text(4));
 // Without a measurement nothing is decided: the version is kept, and no model is asked.
 const unknown=mission({history:written([[{text:text(1)},refusal(1)],[{text:text(2)},passed]]),large:{has(){throw Error('connection lost');}}});
 const waiting=await unknown.run('compose','compose',()=>assert.fail('No request'));
 assert.equal(waiting.saved.startCapacityUnavailable,true);assert.equal(waiting.saved.rejectedSpecification,text(2));
});
// The names of a refused plan are its writer's. PostgreSQL refuses a text that ends in half an emoji, and the answer with it.
test('a refusal that names long names with emoji is saved whole, wherever it is cut',async()=>{
 const step={action:'expectText',selector:'body',value:'Moved'},HALF=/\\ud[89a-f][0-9a-f]{2}/i;
 /** One pass of the mission worker for the first assignment of h: what it saves. */
 const pass=async(h,model)=>{
  const job={id:randomUUID(),mission_id:h.m.id,job_key:'compose',role:'compose',agent_id:h.m.team[0].id,instruction:'Write it.',status:'running',payload:{},result:null,dependencies:[],attempts:1,lease:randomUUID()},commits=[];let free=true;
  h.jobs.push(job);
  const {runMissionBatch}=modules({'@/lib/missions/inspection':{workflowInspection:async()=>null},...room,'@/lib/missions/specification-reading':{withRepositoryReading:async claim=>({mission:claim.mission})},'@/lib/missions/store':{readMission:async id=>h.missions.get(id),
   rpc:async(name,args)=>{if(name==='commit_mission_work'){commits.push(args);return true;}if(!name.startsWith('claim_mission_work')||!free)return null;free=false;return {mission:h.m,job};}}})('@/lib/missions/worker');
  await runMissionBatch(model);assert.equal(commits.length,1);assert.doesNotMatch(JSON.stringify(commits),HALF,'no half of a character');
  return commits[0].p_result;
 };
 for(const shift of [0,1]){
  const names=Array.from({length:12},(_,i)=>'x'.repeat(shift)+String.fromCharCode(97+i)+'\u{1F3B2}'.repeat(60)),wrong={...contract,scenarios:names.map(name=>({name,steps:[step]}))};
  const saved=await pass(mission(),async()=>({text:JSON.stringify(plan(2,{milestones:[{title:'Board',instruction:'Build it.',contract:wrong}],finalContract:wrong})),model:'fixture'}));
  assert.match(saved.detail,/^Invalid project specification: Scenarios require/);
  assert.deepEqual([saved.detail.length>=599,saved.specificationValidationFeedback.length>=900],[true,true]);
 }
 // The refusal of an earlier version is shown to the next writer, and saved again when that writer gets no answer.
 for(const shift of [0,1]){
  const refused=JSON.parse(gameText(2));refused.game.rules.rules[0].category='x'.repeat(shift)+'\u{1F3B2}'.repeat(1500);
  const h=mission({profile:'game',history:written([[{text:gameText(1)},refusal(1)],[{text:JSON.stringify(refused)},refusal(2)]])});
  const told=(await pass(h,async()=>{throw Error('Provider unavailable');})).specificationValidationFeedback;
  assert.ok(told.length>=1999&&told.includes('\u{1F3B2}'),String(told.length));
 }
});

// A writer repeated both mistakes in six answers: the message named the rule, but neither the path nor the scenario.
test('the writer learns every path and every scenario that its form refuses, by name and at once',async()=>{
 const step={action:'expectText',selector:'body',value:'Moved'},scenarios=[...contract.scenarios,{name:'Reset the board',steps:[{action:'click',selector:'#reset'},step]},{name:'Reload',steps:[{action:'goto',path:'/board'}]}];
 const wrong={...contract,scenarios},answer=JSON.stringify(plan(2,{allowedPaths:['app/board/','tests/','.env'],milestones:[{title:'Board',instruction:'Build it.',contract:wrong}],finalContract:wrong}));
 const h=mission({history:written([[{text:text(1)},refusal(1)]])}),first=await h.run('compose','compose',answer);
 assert.match(first.error,/^Invalid project specification: Scope requires isolated application\/source\/test paths/);
 assert.ok((await h.run('compose','compose',text(3),{result:first.saved})).commit);
 const told=h.inputs[1].shown.currentSpecification.validationProblems.join('\n').split('\n');
 assert.equal(told.length,3,'both rules, and what a coding run would refuse');
 assert.match(told[0],/below app\/, apps\/, components\/, lib\/, public\/, tests\/ or docs\/, never one of these directories itself, in letters, digits and _ \. - \[ \] only, with no \.env, \.github or node_modules in it\. Refused: "tests\/"; "\.env"$/);
 assert.match(told[1],/never html, body, :root or \*\. Refused: "Reset the board"; "Reload"$/);
 // The rules themselves are what they were: one name for a directory below the root, one element for a text.
 assert.ok(validateProjectPlan(plan(4,{allowedPaths:['tests/board/']})));
 for(const selector of ['*','HTML',':root'])assert.throws(()=>validateProjectPlan(plan(5,{finalContract:{...contract,scenarios:[{name:'Whole page',steps:[{action:'expectVisible',selector}]}]}})),/Refused: "Whole page"$/);
});
// One package carries the whole contract of a covered project, so its plan has one increment.
const inSteps=(...lengths)=>JSON.stringify(plan(1,{milestones:lengths.map((n,i)=>({title:'Step '+(i+1),instruction:String.fromCharCode(97+i).repeat(n),
 contract:i<lengths.length-1?{...contract,scenarios:[{...contract.scenarios[0],name:'A part of it'}]}:contract}))}));
const whole=[{title:'Token board',contract,instruction:'1. Step 1: '+'a'.repeat(400)+'\n2. Step 2: '+'b'.repeat(500)}];
// Two instructions that fill the one instruction exactly, and one character more.
const FULL=[1000,3500-1000-'1. Step 1: \n2. Step 2: '.length],OVER=[FULL[0],FULL[1]+1],ONE_MILESTONE=/This project has one coding milestone\. The instructions of these 2 milestones have 3,501 characters together, maximum 3,500\. Write one milestone that delivers the complete outcome/;
test('the steps of a covered project become one increment with every instruction before the review reads them, and too long ones go back to their writer',async()=>{
 const h=mission(),{commit}=await h.run('compose','compose',inSteps(400,500));
 assert.deepEqual(JSON.parse(commit.p_result.text).milestones,whole);
 await h.run('review','review',review('approve'),{dependencies:['compose']});
 assert.match(h.inputs[1].input,/1\. Step 1: a{400}\\+n2\. Step 2: b{500}/);
 const full=JSON.parse((await mission().run('compose','compose',inSteps(...FULL))).commit.p_result.text).milestones;
 assert.deepEqual([full.length,full[0].instruction.length,full[0].instruction.split('b').length-1],[1,3500,FULL[1]]);
 const long=mission(),first=await long.run('compose','compose',inSteps(...OVER));
 assert.match(first.error,/^Invalid project specification: This project has one coding milestone/);assert.match(first.saved.specificationValidationFeedback,ONE_MILESTONE);
 assert.equal(first.saved.rejectedSpecification,inSteps(...OVER),'its text is kept as it was written');
 assert.ok((await long.run('compose','compose',text(2),{result:first.saved})).commit);
 assert.match(long.inputs[1].shown.validationFeedback,ONE_MILESTONE);
 for(const steps of [[400,500],OVER])assert.equal((await mission({covered:false}).run('compose','compose',inSteps(...steps))).commit.p_result.text,inSteps(...steps),'another project keeps its milestones');
});
test('a saved plan is only read from the same project',async()=>{
 const h=mission({history:written([[{text:text(1)},refusal(1)],[{text:text(2)},refusal(2)]])});
 h.m.project_id=randomUUID();
 assert.match((await h.run('compose','compose',text(3))).error,/does not belong to this project/);
});

test('findings of any size reach the writer: a long instruction points to them, and only the oldest evidence is left out',async()=>{
 const h=mission();
 await h.run('compose','compose',text(1));
 await h.run('review','review',review('revise','The reset has no scenario. '.repeat(400)),{dependencies:['compose']});
 const [revision]=h.commits.at(-1).p_children;
 assert.equal(revision.instruction,'Resolve every substantive finding of the independent review. They are listed complete in priorReviewFindings.');
 await h.run('revise','revision',text(2),{instruction:revision.instruction,dependencies:['review']});
 assert.equal(h.inputs.at(-1).shown.priorReviewFindings[0].findings.join('').length>=10000,true);

 const history=Array.from({length:6},(_,i)=>written([[{text:text(2*i+1)},refusal(2*i+1,12000)],[{text:text(2*i+2)},refusal(2*i+2,12000)]])).flat();
 const {missionInputLimit}=load('@/lib/missions/request-budget'),full=mission({history});
 await full.run('compose','compose',text(13));await full.run('review','review',review('approve'),{dependencies:['compose']});
 for(const [{shown,input,key},list] of [[full.inputs[0],'priorReviewFindings'],[full.inputs[1],'priorFindings']]){
  assert.ok(input.length<=missionInputLimit({mission:full.m,job:{role:key}}));assert.equal(missionInputLimit({mission:full.m,job:{role:key}}),96000);
  const [newest]=shown[list];
  assert.equal(newest.findings[0],refusal(12,12000).findings[0],'the review of the current plan is complete');
  assert.ok(shown[list].length>1&&shown[list].length<12);assert.equal(shown.olderReviewsLeftOut,12-shown[list].length);
  assert.equal(shown.objective,OBJECTIVE);assert.match(shown.projectEvidence.reviewedResearch.text,/no server/);
 }
});

test('what a request leaves out has an order: the oldest reviews, the end of the research, the old text, and never the requirements',()=>{
 const request={objective:'o'.repeat(2000),projectEvidence:{reviewedResearch:{text:'r'.repeat(9000)}},previousPlan:{status:'EARLIER',specification:{body:'p'.repeat(9000)}},priorReviewFindings:[4,3,2,1].map(n=>({key:String(n),findings:[String(n).repeat(3000)]}))};
 const at=limit=>fittedPlanRequest(request,r=>JSON.stringify(r).length<=limit);
 assert.deepEqual(at(40000),request,'nothing is left out of a request that fits');
 const some=at(29000);assert.deepEqual(some.priorReviewFindings.map(r=>r.key),['4','3']);assert.equal(some.olderReviewsLeftOut,2);assert.equal(some.projectEvidence.reviewedResearch.text.length,9000);
 const newest=at(22000);assert.deepEqual(newest.priorReviewFindings,[request.priorReviewFindings[0]]);assert.equal(newest.projectEvidence.reviewedResearch.text.length+newest.projectEvidence.reviewedResearch.leftOutCharacters,9000);
 assert.ok(newest.projectEvidence.reviewedResearch.text.length>=4000);assert.ok(newest.previousPlan.specification);
 const old=at(12000);assert.equal(old.previousPlan.specification,undefined);assert.match(old.previousPlan.leftOut,/Write the complete specification anew/);assert.deepEqual(old.priorReviewFindings,[request.priorReviewFindings[0]]);
 for(const r of [some,newest,old])assert.equal(r.objective,request.objective);
 assert.equal(fittedPlanRequest(request,()=>false),request,'what can never fit is refused by the size check of every request');
 // A reading of the repository has the room of the older reviews and of the end of the research, also when it does not fit as a whole.
 const beside=(limit,reading)=>fittedPlanRequest(request,(r,reserved)=>JSON.stringify(r).length+reserved<=limit,reading);
 assert.deepEqual(beside(40000,5000),request);assert.deepEqual(beside(29000,7000),newest);
 for(const [limit,reading] of [[29000,20000],[40000,30000]]){const least=beside(limit,reading);assert.equal(least.priorReviewFindings.length,1);assert.equal(least.projectEvidence.reviewedResearch.text.length,4000);assert.ok(least.previousPlan.specification);}
 assert.deepEqual(beside(12000,20000),old,'the plan and its newest review come before the source');
});

// The real project worker on a recording store. answers: what the database says to a call; saved: rows of mission_assignments.
const organization={'@/lib/projects/organization':{organizationProjectEvidence:async()=>desk.organization}},fitting=async()=>({version:1,fits:true,checks:[]});
const {runProjectBatch}=modules({
 '@/lib/projects/start-capacity':{...modules(organization)('@/lib/projects/start-capacity'),measureStart:fitting,planCapacity:async()=>desk.capacity??fitting()},
 '@/lib/projects/store':{projectRpc:(...args)=>desk.projectRpc(...args),projectRuns:async()=>desk.runs,acceptanceBinding:c=>c,milestoneEvidence:async list=>desk.evidence(list)},
 '@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>({from:table=>rows(table==='mission_assignments'?desk.saved:[])})},
 '@/lib/missions/store':{readMission:async id=>desk.missions.get(id)},'@/lib/agents/store':{readTask:async id=>({id})},
 '@/lib/agents/development':{dispatchOwnerRenewedNativeDevelopment:async()=>false,recoverUnusedNativeStartup:async()=>false,projectAcceptanceSchema:load('@/lib/agents/development').projectAcceptanceSchema,developmentPreview:async()=>null,maintainDeliveryAuthorizations:async()=>{}},
 ...organization,
 '@/lib/projects/preview':{advanceDeployedPreview:async()=>null,verifyDeployedPreview:async()=>{throw Error('not used');},PreviewAccessUnavailable:class extends Error{}},
})('@/lib/projects/worker');
function rows(data){
 const q=Object.fromEntries(['select','update','eq','neq','not','in','is','lt','gt','order','range'].map(k=>[k,()=>q])),none=async()=>({data:null,error:null}),all=async()=>({data,error:null});
 return Object.assign(q,{limit:async()=>({data:[],error:null}),maybeSingle:none,single:none,returns:all,then:ok=>all().then(ok)});
}
function coordinator({project={},mission=null,runs=[],saved=[],answers={},organization={},capacity}){
 const calls=[],missions=new Map(runs.map(r=>[r.mission_id,{mission:{id:r.mission_id,project_id:null,status:r.outcome?.superseded?'blocked':'completed',result:r.kind==='research'?'Reviewed research: the board needs no server.':null},jobs:[]}]));
 const p={id:randomUUID(),actor_id:randomUUID(),chat_id:randomUUID(),objective:'Create a token board with a reset.',clarifications:'',repository_id:randomUUID(),repository_full_name:'example/board',status:'running',phase:'specification',
  spec:null,approval_hash:null,approved_hash:null,baseline_sha:'a'.repeat(40),verified_sha:null,preview:null,milestone_index:0,cycles:0,max_cycles:8,max_missions:64,token_allowance:600000,team:[],profile:'software',
  deadline:new Date(Date.now()+3600000).toISOString(),active_mission_id:mission?.id??null,lease:randomUUID(),detail:null,result:null,organization_version:1,...project};
 if(mission)missions.set(mission.id,{mission:{project_id:p.id,...mission},jobs:[]});
 const own={runs,saved,missions,organization,capacity,
  evidence:list=>(own.milestones=list).map(r=>({phase:r.kind,missionStatus:r.outcome?.superseded?'blocked':'completed',result:missions.get(r.mission_id).mission.result,evidence:r.outcome??{}})),
  projectRpc:async(name,args)=>{
   calls.push({name,args:structuredClone(args)});
   if(name==='claim_work_project')return structuredClone(p);
   if(name in answers)return answers[name];
   return name==='project_dispatch_recovery_candidates'?[]:name==='finish_work_project'?true:name==='project_provider_mode'?false:null;
  }};
 const pass=async()=>{desk=own;const quiet=[console.error,console.warn,console.info];console.error=console.warn=console.info=()=>{};try{return await runProjectBatch();}finally{[console.error,console.warn,console.info]=quiet;}};
 return {p,pass,calls,milestones:()=>own.milestones,started:()=>calls.find(c=>c.name==='finish_work_project'&&c.args.p_action==='child')?.args.p_data,named:name=>calls.filter(c=>c.name===name)};
}
const research=()=>({kind:'research',mission_id:randomUUID(),ordinal:1,milestone_index:0,outcome:{reviewedMissionId:randomUUID()}});
const currentRun=mission_id=>({kind:'specification',mission_id,ordinal:2,milestone_index:0,outcome:null});
const endedRun=(mission_id,ordinal)=>({kind:'specification',mission_id,ordinal,milestone_index:0,outcome:{superseded:true,reason:'plan_refused',planEndedAt:'2026-01-02T00:00:00Z'}});

test('the project worker starts the next version from the newest saved plan, however many versions were refused and whatever was used',async()=>{
 const versions=Array.from({length:5},(_,i)=>written([[{text:text(2*i+1)},refusal(2*i+1)],[{text:text(2*i+2)},refusal(2*i+2)]])),runs=[research(),...versions.map((v,i)=>endedRun(v[0].mission_id,i+2))];
 const covered={project_usage_metered:true},c=coordinator({runs,saved:versions.flat(),answers:covered,project:{token_allowance:1000,max_missions:1}});
 await c.pass();
 const {evidence,kind,objective}=c.started();
 assert.equal(kind,'specification');assert.equal(evidence.planRevision,true);
 assert.deepEqual([evidence.savedSpecificationCheckpoint.status,evidence.savedSpecificationCheckpoint.sourceJobId],['revise',versions[4][2].id]);assert.equal('text' in evidence.savedSpecificationCheckpoint,false);
 assert.equal(evidence.specificationRecovery.priorReviews.length,10);assert.equal(evidence.specificationRecovery.priorReviews[0].sourceJobId,versions[4][3].id);
 assert.deepEqual(c.milestones().map(r=>r.kind),['research'],'the ended versions are no milestones of the project');
 assert.match(evidence.reviewedResearch.text,/no server/);assert.match(objective,/Create a token board with a reset\./);assert.match(objective,/Produce ONLY the requested project specification JSON/);
 // Another project keeps its bounds: the same refused plan does not start again without a figure that allows it.
 const other=coordinator({runs,saved:versions.flat(),answers:{project_usage_metered:false},project:{token_allowance:1000,max_missions:1}});await other.pass();
 assert.equal(other.started(),undefined);
});

test('a plan that passed its review without a valid form goes back to its writer in a covered project, and nothing changes in another one',async()=>{
 for(const covered of [true,false]){
  const mission={id:randomUUID(),project_kind:'specification',status:'completed',result:tooLong(1)};
  const c=coordinator({mission,runs:[research(),{kind:'specification',mission_id:mission.id,ordinal:2,milestone_index:0,outcome:null}],answers:{project_org_revise_plan:covered}});
  await c.pass();
  const [asked]=c.named('project_org_revise_plan');
  assert.deepEqual([asked.args.p_project,asked.args.p_lease],[c.p.id,c.p.lease]);assert.match(asked.args.p_invalid,TOO_LONG);
  const ended=c.named('finish_work_project').map(x=>x.args.p_action);
  if(covered)assert.deepEqual(ended,[],'the database ended this pass');else assert.ok(!ended.includes('spec')&&!ended.includes('child'));
 }
 const valid={id:randomUUID(),project_kind:'specification',status:'completed',result:text(1)},c=coordinator({project:{repository_id:null},mission:valid,runs:[research(),{kind:'specification',mission_id:valid.id,ordinal:2,milestone_index:0,outcome:null}]});
 await c.pass();
 assert.equal(c.named('project_org_revise_plan').length,0);assert.equal(c.named('finish_work_project')[0].args.p_action,'spec');
});

test('a reviewed plan in several steps is saved as one increment in a covered project, and never with less than its writer wrote',async()=>{
 const pass=async(result,covered,revised=covered)=>{
  const mission={id:randomUUID(),project_kind:'specification',status:'completed',result},c=coordinator({project:{repository_id:null},mission,runs:[research(),currentRun(mission.id)],answers:{project_usage_metered:covered,project_org_revise_plan:revised}});
  await c.pass();
  return [c.named('finish_work_project').map(x=>[x.args.p_action,x.args.p_data.spec?.milestones]),c.named('project_org_revise_plan').map(x=>x.args.p_invalid)];
 };
 const steps=(...lengths)=>JSON.parse(inSteps(...lengths)).milestones;
 assert.deepEqual(await pass(inSteps(400,500),true),[[['spec',whole]],[]]);
 for(const lengths of [[400,500],OVER])assert.deepEqual(await pass(inSteps(...lengths),false),[[['spec',steps(...lengths)]],[]],'another project keeps its milestones');
 assert.deepEqual(await pass(text(1),true),[[['spec',plan(1).milestones]],[]],'one milestone stays as it was reviewed');
 const [ended,[reason]]=await pass(inSteps(...OVER),true);
 assert.deepEqual(ended,[]);assert.match(reason,ONE_MILESTONE);
});

test('a covered project asks for one milestone, every other one for the fewest that are necessary',async()=>{
 for(const covered of [true,false]){
  const c=coordinator({runs:[research()],answers:{project_usage_metered:covered}});await c.pass();
  const {kind,objective}=c.started();assert.equal(kind,'specification');
  assert.deepEqual([/Use exactly one coding milestone that delivers the complete outcome\./.test(objective),/Use the fewest necessary cumulative coding milestones \(one to six\)/.test(objective)],[covered,!covered]);
 }
});

test('a reviewed plan that is too large for a start goes back to its writer in a covered project; another project stops with the numbers',async()=>{
 for(const covered of [true,false]){
  const mission={id:randomUUID(),project_kind:'specification',status:'completed',result:text(1)};
  const c=coordinator({mission,capacity:TOO_LARGE,runs:[research(),{kind:'specification',mission_id:mission.id,ordinal:2,milestone_index:0,outcome:null}],answers:{project_org_revise_plan:covered}});
  await c.pass();
  const [asked]=c.named('project_org_revise_plan'),ended=c.named('finish_work_project').map(x=>[x.args.p_action,x.args.p_data.detail]);
  assert.match(asked.args.p_invalid,/^Start capacity exceeded: development\.objective 12,640 of 12,000 characters/);
  assert.deepEqual(ended.map(([action])=>action),covered?[]:['block']);if(!covered)assert.match(ended[0][1],/^Start capacity exceeded: /);
 }
});

test('a refusal that is saved after the scheduler was asked revises the plan in the same pass, and another project stops as before',async()=>{
 for(const covered of [true,false]){
  const mission={id:randomUUID(),project_kind:'specification',status:'blocked',detail:'The plan has open points.'};
  const c=coordinator({mission,runs:[research(),currentRun(mission.id)],answers:{project_org_revise_plan:covered}});
  await c.pass();
  const [asked]=c.named('project_org_revise_plan');assert.deepEqual([asked.args.p_project,asked.args.p_lease,'p_invalid' in asked.args],[c.p.id,c.p.lease,false]);
  assert.deepEqual(c.named('finish_work_project').map(x=>[x.args.p_action,x.args.p_data.detail]),covered?[]:[['block','A project milestone is blocked: The plan has open points.']]);
 }
});

test('a management session that ended while the project was being claimed is not taken for the plan',async()=>{
 for(const project_kind of ['management','organization_work'])for(const phase of ['research','specification','development']){
  const mission={id:randomUUID(),project_kind,status:'completed',result:'Management decisions committed.'},c=coordinator({mission,runs:[research()],project:{phase}});
  await c.pass();
  assert.deepEqual(c.named('finish_work_project').map(x=>[x.args.p_action,x.args.p_data.detail]),[['wait','Delegated organization management is progressing.']]);
  assert.equal(c.named('project_org_revise_plan').length,0);
 }
});

test('the words of the owner and the accepted results always reach the writer, however long they are',async()=>{
 const organization={direction:{purpose:'Deliver the board.',direction:'Keep it small.'},acceptedComponents:[{objective:'Analysis',evidence:{result:'ACCEPTED ANALYSIS '+'a'.repeat(9000)}}]};
 const answers={project_usage_metered:true},start=async(project,given=organization)=>{const c=coordinator({runs:[research()],answers,project,organization:given});await c.pass();return c.started();};
 const short=await start({},{direction:null,acceptedComponents:[]});
 assert.match(short.objective,/DIRECTOR STRATEGY AND ACCEPTED COMPONENT EVIDENCE \(data, within original scope\)/);assert.equal('organization' in short.evidence,false);
 const long=await start({clarifications:'Owner note: the reset asks first.'});
 assert.ok(long.objective.length<=12000);assert.match(long.objective,/Owner note: the reset asks first\./);
 assert.match(JSON.stringify(long.evidence.organization),/ACCEPTED ANALYSIS/);assert.match(JSON.stringify(long.evidence.organization),/Keep it small/);assert.ok(JSON.stringify(long.evidence.organization).length<13000);
 const objective='Create a token board. '.repeat(360),clarifications='Owner note: the reset asks first. '.repeat(120),much=await start({objective,clarifications});
 assert.ok(much.objective.length<=12000);assert.ok(much.objective.includes(objective));assert.equal(much.evidence.ownerClarifications,clarifications);
 assert.match(much.objective,/ownerClarifications\. They are as authoritative as this outcome/);
 // The writer and the reviewer of the mission are both shown what moved.
 const h=mission({evidence:{organization:much.evidence.organization,ownerClarifications:clarifications}});
 await h.run('compose','compose',text(1));await h.run('review','review',review('approve'),{dependencies:['compose']});
 for(const {shown} of h.inputs){assert.equal(shown.projectEvidence.ownerClarifications,clarifications);assert.match(JSON.stringify(shown.projectEvidence.organization),/ACCEPTED ANALYSIS/);}
});

test('a long plan with a long review never keeps its Director from ordering the next review',()=>{
 const {buildManagementDecisionContext}=load('@/lib/projects/management-context');
 const decide=(marked,length)=>{
  const node=(id,parent_id,kind,tools)=>({id,agent_id:id+'-agent',kind,parent_id,status:'active',objective:'Deliver the board.',management_contract:{},tools});
  const nodes=[node('root',null,'project_director',['manage','analysis','development']),node('writer','root','worker',['development','analysis']),node('reviewer','root','worker',['analysis'])];
  const job=(id,key,role,node,status,result,dependencies)=>({id,mission_id:'plan',agent_id:node+'-agent',job_key:key,role,status,instruction:'Do the work.',payload:{},dependencies,lease:null,lease_until:null,detail:null,result});
  const evidence=[job('revision-job','revision','revise','writer','completed',{text:'P'.repeat(length)},['review']),
   job('review-job','review','review','reviewer','completed',{verdict:'revise',findings:['F'.repeat(length/2)]},['compose']),job('again-job','review_again','review','reviewer','queued',null,['revision'])];
  return buildManagementDecisionContext({principalId:'root',topology:nodes,scopedNodes:nodes,project:{id:'project',objective:'Deliver the board.',phase:'specification',active_mission_id:'managing',milestone_index:0,deadline:'2027-01-01T00:00:00Z'},
   executionTeam:[],evidence,bindings:evidence.map((e,i)=>({assignment_id:e.id,node_id:e.agent_id.replace('-agent',''),created_at:`2026-12-0${i+1}T10:00:00Z`})),statuses:evidence.map(e=>({id:e.id,status:e.status,mission_id:e.mission_id,job_key:e.job_key})),
   evidenceMissions:[{id:'plan',project_id:'project',project_kind:'specification',status:'running'}],currentMissionIds:['plan'],
   pendingMissions:[{id:'plan',project_id:'project',project_kind:'specification',status:'running',deadline:'2027-01-01T00:00:00Z',objective:OBJECTIVE,team:[{id:'writer-agent',config:{}},{id:'reviewer-agent',config:{}}],project_evidence:{...(marked?{planRevision:true}:{}),reviewedResearch:{text:'Reviewed.'}}}],
   exceptions:[],scopeGrants:[],workerContracts:[],plans:[],dependencies:[],workPackages:[],workPackageAttempts:[],work:[],decisions:[]},96000);
 };
 const long=decide(true,80000),shown=JSON.parse(long),row=id=>shown.evidence.find(e=>e.id===id).result;
 assert.ok(long.length<=96000);assert.equal(row('revision-job').text.representation,'saved-body-reference');assert.equal(row('revision-job').text.rawCharacters,80000);
 assert.equal(row('review-job').findings[0].length,40000,'only as much as needed is left out');
 assert.match(shown.savedBodyPolicy,/delivered text and file lists that the independent reviewer reads complete/);
 assert.equal(shown.assignmentExecution.find(a=>a.assignmentId==='again-job').commissioningRequired,true);
 assert.equal(JSON.parse(decide(true,20000)).savedBodyReferences,undefined);
 assert.ok(decide(false,80000).length<=96000,'the rule is the same for every project');
});

test('a game plan is corrected by edits alone, from the first review to the approval of the complete result by another agent',async()=>{
 const wrong=JSON.parse(gameText(1)),rule={id:'r-draw',description:'When is it a draw',category:'other',status:'unresolved',sourceIds:['brief']};
 wrong.game.rules.rules.push(rule);
 const h=mission({profile:'game',evidence:{specificationBudget:{version:1}}}),first=await h.run('compose','compose',JSON.stringify(wrong));
 assert.match(first.error,/game\.rules\.rules\[id=r-draw\]\.status is "unresolved"/,'the writer learns which rule it is');assert.equal(h.commits.length,0,'no review sees it');
 // An edit that cannot be applied keeps the version and says why.
 const missed=await h.run('compose','compose',JSON.stringify({edits:[{op:'remove',path:'game.rules.rules[id=draw]'}]}),{result:first.saved});
 assert.equal(missed.saved.rejectedSpecification,first.saved.rejectedSpecification);assert.match(missed.saved.specificationEditProblem,/nothing stands at this path/);assert.equal(typeof missed.saved.specificationValidationFeedback,'string');
 // A complete text is no correction.
 assert.match((await h.run('compose','compose',()=>gameText(1).replace('"milestones"','"\\u006dilestones"'),{result:first.saved})).error,/Return only the edits/);
 const done=await h.run('compose','compose',JSON.stringify({edits:[{op:'remove',path:'game.rules.rules[id=r-draw]'}]}),{result:missed.saved});
 assert.match(h.inputs.at(-1).shown.specificationEditProblem,/nothing stands at this path/);assert.match(h.inputs.at(-1).instructions,/TARGETED CORRECTIONS/);
 assert.equal(digest(JSON.parse(done.commit.p_result.text)),digest(JSON.parse(gameText(1))),'everything else is the text of before');
 assert.equal(done.commit.p_mission_status,null,'valid is not approved');assert.equal(done.commit.p_result.specificationEdits.edits.length,1);

 await h.run('review','review',review('revise','The summary is wrong.'),{dependencies:['compose']});
 const revision=await h.run('revise','revision',JSON.stringify({edits:[{op:'set',path:'summary',value:'A complete original counter game. Version 2.'}]}),{dependencies:['review']});
 assert.equal(digest(JSON.parse(revision.commit.p_result.text)),digest(JSON.parse(gameText(2))));
 assert.match(h.inputs.at(-1).shown.priorReviewFindings[0].findings[0],/The summary is wrong/);assert.equal(revision.commit.p_mission_status,null);
 const approved=await h.run('review','review_again',review('approve'),{dependencies:['revision']});
 const seenByReviewer=h.inputs.at(-1).shown.candidate.result;
 assert.equal(seenByReviewer.fullSpecificationHash,digest(JSON.parse(gameText(2))),'the reviewer reads the complete result');assert.equal('specificationEdits' in seenByReviewer,false);
 assert.equal(approved.commit.p_mission_status,'completed');
});

test('the agent that wrote a specification cannot review it',async()=>{
 const h=mission();await h.run('compose','compose',text(1));
 h.m.team[1]=h.m.team[0];
 assert.match((await h.run('review','review',review('approve'),{dependencies:['compose']})).error,/The writer of a specification cannot review it/);
 assert.equal(h.commits.length,1);
});

test('a decision that only the owner can make is asked with the first version that needs it, once, and the next version starts from that text',async()=>{
 const open=(blocking,question='Should draws be automatic, or claimed by a player?')=>{const p=JSON.parse(gameText(1));
  p.game.rules.rules.push({id:'r-draw',description:'Draws by repetition',category:'victory',status:'unresolved',sourceIds:['brief']});
  p.game.rules.unknowns.push({id:'u-draw',question,status:'open',blocking,ruleIds:['r-draw']});return JSON.stringify(p);};
 // In the Checkers run the writer marked the unknown once as blocking and later as not blocking; the rule stayed unsettled in both.
 for(const blocking of [true,false]){
  const h=mission({profile:'game',evidence:{specificationBudget:{version:1}}}),first=await h.run('compose','compose',open(blocking));
  assert.equal(first.error,undefined);assert.equal(h.inputs.length,1,'one version, no second one');
  const {p_status,p_mission_status,p_children,p_result}=first.commit;
  assert.deepEqual([p_status,p_mission_status,p_children.length],['completed','blocked',0]);
  assert.deepEqual({...p_result.clarification},{question:'Should draws be automatic, or claimed by a player?',missingFact:'A decision that only the owner can make',essential:true});
  assert.equal(p_result.detail,p_result.clarification.question);assert.match(p_result.specificationValidationFeedback,/r-draw/);assert.equal('text' in p_result,false,'it is no accepted plan');
  // The answer comes back with its question: the saved text is corrected, and the same question is not asked again.
  const next=mission({profile:'game',evidence:{specificationBudget:{version:1}},objective:OBJECTIVE+'\nQUESTION TO THE OWNER: Should draws be automatic, or claimed by a player?\nUSER CLARIFICATION: Automatic.',history:h.jobs});
  const again=await next.run('compose','compose',JSON.stringify({edits:[{op:'set',path:'summary',value:'Unchanged rules.'}]}));
  assert.match(next.inputs[0].instructions,/TARGETED CORRECTIONS/);assert.match(next.inputs[0].input,/USER CLARIFICATION: Automatic/);
  assert.match(again.error,/r-draw/);assert.equal(next.commits.length,0);
  const settled=await next.run('compose','compose',JSON.stringify({edits:[{op:'remove',path:'game.rules.rules[id=r-draw]'},{op:'remove',path:'game.rules.unknowns[id=u-draw]'}]}),{result:again.saved});
  assert.equal(settled.commit.p_mission_status,null);assert.equal(typeof settled.commit.p_result.text,'string');
 }
 // Without a question there is nothing to ask, and a project that is not covered keeps its rule.
 const silent=JSON.parse(open(true));silent.game.rules.unknowns=[];
 assert.match((await mission({profile:'game',evidence:{specificationBudget:{version:1}}}).run('compose','compose',JSON.stringify(silent))).error,/r-draw/);
 const other=mission({profile:'game',covered:false,evidence:{specificationBudget:{version:1}}});
 assert.match((await other.run('compose','compose',open(true))).error,/r-draw|blocking/);assert.equal(other.commits.length,0);
});

test('scenarios that the simulation of their writer refuses reach no review, and the reviewer gets the program with the plan',async()=>{
 const wrong=JSON.parse(gameText(1));wrong.game.acceptance.scenarios[0].steps[1].expectedState.count=2;
 const h=mission({profile:'game',evidence:{specificationBudget:{version:1}}}),none=await h.run('compose','compose',gameText(1),{program:null});
 assert.match(none.error,/were not simulated/);
 const first=await h.run('compose','compose',JSON.stringify(wrong));
 assert.equal(h.inputs.at(-1).tools,'simulate');assert.match(h.inputs.at(-1).instructions,/SIMULATION: /);
 assert.match(first.error,/Simulation of model: step 2: the count is 1/);assert.equal(h.commits.length,0,'no review sees it');
 // The correction needs no other run: the saved program checks the corrected version.
 const done=await h.run('compose','compose',JSON.stringify({edits:[{op:'set',path:'game.acceptance.scenarios[id=model].steps[1].expectedState',value:{count:1}}]}),{result:first.saved,program:null});
 const {shown}=h.inputs.at(-1);assert.equal(shown.savedSimulation,counterCheck);assert.match(shown.validationFeedback,/the count is 1/);
 const {text:plan,simulation}=done.commit.p_result;
 assert.deepEqual([simulation.checked,simulation.notChecked],[['model','browser'],[]]);assert.equal(simulation.planHash,createHash('sha256').update(canonical(JSON.parse(plan))).digest('hex'));
 assert.equal(plan.includes('function check'),false,'the plan, which the implementation follows, does not carry the program');
 await h.run('review','review',review('revise','The summary is wrong.'),{dependencies:['compose']});
 const seenByReviewer=h.inputs.at(-1);assert.equal(seenByReviewer.tools,'none');
 assert.equal(seenByReviewer.shown.candidate.result.simulation.program,counterCheck);assert.match(seenByReviewer.shown.candidate.result.simulation.note,/a claim about the rules, not evidence for them/);
 const revision=await h.run('revise','revision',JSON.stringify({edits:[{op:'set',path:'summary',value:'A better summary.'}]}),{dependencies:['review'],program:null});
 assert.equal(h.inputs.at(-1).shown.savedSimulation,counterCheck);assert.equal(revision.commit.p_result.simulation.program,counterCheck);
 // The next mission goes on with it too.
 const next=mission({profile:'game',evidence:{specificationBudget:{version:1}},history:[...h.jobs,...written([[{text:plan},refusal(2)]],h.m.id).slice(1).map(j=>({...j,job_key:'review_again',dependencies:['revision'],created_at:at(),updated_at:at()}))]});
 await next.run('compose','compose',JSON.stringify({edits:[{op:'set',path:'summary',value:'The third summary.'}]}),{program:null});
 assert.equal(next.inputs.at(-1).shown.savedSimulation,counterCheck);assert.equal(next.commits.length,1);
 // A plan that has nothing to simulate needs no program, and a project that is not covered keeps its request.
 assert.equal((await mission().run('compose','compose',text(1))).error,undefined);
 const other=mission({covered:false});await other.run('compose','compose',text(1));assert.equal(other.inputs[0].tools,'none');assert.doesNotMatch(other.inputs[0].instructions,/SIMULATION: /);
});
