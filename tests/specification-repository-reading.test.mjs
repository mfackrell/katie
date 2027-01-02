import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
import {gameFixture} from './fixtures/game-project.mjs';
import {planRoom} from './helpers/plan-room.mjs';

// A specification names files, selectors, texts and tests. Its writer and reviewers used to have the research only, which
// reads the web, so plans were written against a repository nobody had looked at, and refused for that. These tests run
// the released worker over a whole specification mission; only the database, the repository host and the model are fakes.
const SHA='a'.repeat(40),PINNED='b'.repeat(40);
const board=['export const LINES = [];','export function chooseOpponentMove(board) {','  return randomFreeSquare(board);','}','export default function Page() {',
 '  return <button data-testid="square" aria-label="Square">Take turn</button>;','}'].join('\n');
const files={'app/board/page.tsx':board,'lib/sign-in.ts':"export async function requireOwner(request) {\n  return request.headers.get('x-owner');\n}\n",
 'tests/board/board.test.ts':"test('a taken square is refused', () => {});\n",...Object.fromEntries(Array.from({length:60},(_,i)=>[`lib/other/part-${i}.ts`,'export {};\n']))};

/** A source that fills a reading. */
const long=Array.from({length:3000},(_,i)=>`export const value${i} = "${'v'.repeat(30)}";`).join('\n');

// The modules are compiled once. desk is the world whose step runs.
let desk;
const shared=modules({'@octokit/rest':{Octokit:class{constructor(){return new desk.GitHub();}}},'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>desk.db},
 '@/lib/missions/store':{readMission:id=>desk.readMission(id),rpc:(name,args)=>desk.rpc(name,args)},
 '@/lib/projects/start-capacity':planRoom(modules())['@/lib/projects/start-capacity']});
const ADVICE='The restart control #restart does not exist in the repository.',FAILURE='#restart is not in app/board/page.tsx.',FAILED='requirement:assigned-outcome: '+FAILURE;
function world({profile='software',covered=true,repository=true,answers,evidence={},objective='Upgrade the live board so that its opponent plans ahead.',sources=files,down=false,savedNull=false,readFails='',oldSchema=false,earlier=[],result=null,advice=ADVICE,failure=FAILURE,earlierReadings}={}){
 const id=randomUUID,writer=id(),reviewer=id(),game=gameFixture(),faults={down,readFails};
 const mission={id:id(),project_id:id(),project_kind:'specification',objective,status:'running',deadline:new Date(Date.now()+3600000).toISOString(),max_calls:12,calls:0,token_allowance:120000,reserved_tokens:0,actual_tokens:0,repository_id:null,
  project_evidence:{...(profile==='game'?{projectProfile:'game'}:{}),specificationBudget:{version:1},reviewedResearch:{reviewedMissionId:id(),text:'Research about boards.'},...evidence},
  team:[writer,reviewer].map(agent=>({id:agent,version:1,archived:false,config:{instructions:'Preserve and independently verify every original requirement.',maxInputChars:16000}}))};
 const contract={path:'/board',scenarios:[{name:'Opponent plans',steps:[{action:'click',selector:'#move'},{action:'expectText',selector:'#state',value:'O'}]}]};
 const plan=profile==='game'?{name:'Counter',summary:'Controlled counter',requirements:['Increment and reject invalid actions'],allowedPaths:game.allowedPaths,milestones:[{title:'Complete counter',instruction:'Implement all original rules',contract:game.contract}],finalContract:game.contract,game:game.game}
  :{name:'Board',summary:'A planning opponent',requirements:['The opponent plans ahead'],allowedPaths:['app/board/'],milestones:[{title:'Opponent',instruction:'Change chooseOpponentMove so that it plans ahead',contract}],finalContract:contract};
 const make=(role,key,agent,dependencies)=>({id:id(),mission_id:mission.id,role,job_key:key,agent_id:agent,dependencies,instruction:'Complete only the assigned outcome.',payload:{},status:'queued',attempts:0,lease:null,lease_until:null,result:null});
 const jobs=[{...make('compose','compose',writer,[]),result},make('review','review',reviewer,['compose'])];
 const calls=[],questions=[],refs=[],commits=[],rpcs=[],claims=[],missionsRead=[];let reading=null;
 class GitHub{
  repos={get:async()=>({data:{default_branch:'main'}}),getCommit:async({ref})=>{refs.push(ref);if(faults.down)throw Error('Repository host unavailable');return{data:{sha:ref==='main'?SHA:ref,commit:{tree:{sha:'tree'}}}};}};
  git={getTree:async()=>({data:{truncated:false,tree:Object.entries(sources).map(([path,text])=>({path,type:'blob',mode:'100644',sha:path,size:text.length}))}}),
   getBlob:async({file_sha})=>({data:{encoding:'base64',content:Buffer.from(sources[file_sha]).toString('base64')}})};
 }
 const rows={work_projects:{repository_id:repository?'repo':null,objective:'OWNER OUTCOME '+objective,clarifications:'The owner clarified the difficulty.'},repo_sync_runs:{repository_full_name:'owner/repo'}};
 const db={from:table=>({select:()=>({eq:(_key,value)=>({maybeSingle:async()=>{
  if(table==='mission_repository_readings'){const saved=value===mission.id?reading:earlierReadings?.[value];return faults.readFails?{data:null,error:{message:faults.readFails}}:{data:saved?{reading:structuredClone(saved)}:null,error:null};}
  if(table in rows)return{data:rows[table],error:null};throw Error('Unexpected table '+table);}})})})};
 const rpc=async(name,args)=>{rpcs.push(name);
  if(oldSchema&&['project_usage_metered','checkpoint_mission_repository_reading'].includes(name))throw Error(`Mission state operation failed: function ${name} does not exist`);
  if(name==='claim_mission_work')return claims.shift()??null;if(/^(?:resume|activate|project_org_mission79)_/.test(name))return null;
  if(name==='project_usage_metered'){assert.equal(args.p_project,mission.project_id);return covered;}
  if(name==='project_org_plan_corrections')return{failed:0,allowed:2};
  if(name==='checkpoint_mission_repository_reading'){if(savedNull)return null;reading??=structuredClone(args.p_reading);return structuredClone(reading);}
  if(name==='commit_mission_work'){commits.push(args);return true;}throw Error('Unexpected rpc '+name);};
 const readMission=async wanted=>{missionsRead.push(wanted);return wanted===mission.id?{mission,jobs}:earlier.find(saved=>saved.mission.id===wanted);};
 const load=name=>{desk={GitHub,db,rpc,readMission};return shared(name);};
 const ids=load('@/lib/projects/completion').PROJECT_ACCEPTANCE_IDS;
 const verdict=approve=>JSON.stringify({verdict:approve?'approve':'revise',findings:approve?'Complete.':advice,optionalSuggestions:null,
  checks:Array.from(ids,(check,index)=>({id:check,passed:approve||index!==0,evidence:approve||index!==0?'Checked against the reading of the source.':failure}))});
 let approve=false;
 const model=async(claim,instruction,input,tools,format)=>{
  if(format==='source_selection'){questions.push({instruction,input:JSON.parse(input),length:input.length,claim});const answer=(answers??[{paths:['app/board/page.tsx','lib/sign-in.ts','lib/invented.ts'],find:['chooseOpponentMove']},{paths:['tests/board/board.test.ts'],find:[]}])[(questions.length-1)%2];if(answer instanceof Error)throw answer;return{text:JSON.stringify(answer)};}
  calls.push({role:claim.job.role,key:claim.job.job_key,instruction,input,tools,format,evidence:claim.mission.project_evidence});
  // A writer that is shown a version answers with the edits that turn it into the plan.
  const corrects=claim.job.role!=='review'&&JSON.parse(input).currentSpecification?JSON.stringify({edits:plan.requirements.map((value,i)=>({op:'set',path:`requirements[${i}]`,value}))}):null;
  return{text:claim.job.role==='review'?verdict(approve):corrects??JSON.stringify(plan),model:'fixture',provider:'openai',sources:[],calculations:[]};
 };
 const start=(key,attempts=1)=>Object.assign(jobs.find(j=>j.job_key===key),{status:'running',attempts,lease:id(),lease_until:new Date(Date.now()+360000).toISOString()});
 const run=async(key,act=model)=>{
  const job=start(key);
  // As in production: every step loads the mission anew.
  const before=commits.length;await load('@/lib/missions/worker').executeClaim({mission:structuredClone(mission),job:structuredClone(job)},act);
  assert.equal(commits.length,before+1,key+' committed');const commit=commits.at(-1);Object.assign(job,{status:'completed',result:commit.p_result});
  for(const child of commit.p_children)jobs.push({...make(child.role,child.key,child.agent_id,child.dependencies),instruction:child.instruction,payload:child.payload??{}});
  return{commit,call:calls.at(-1)};
 };
 /** One pass of the scheduler over a step: what becomes of the step, and what is saved about it. */
 const pass=async(key,act=model,attempts=1)=>{
  claims.push({mission:structuredClone(mission),job:structuredClone(start(key,attempts))});
  const {outcomes}=await load('@/lib/missions/worker').runMissionBatch(act);return{status:outcomes[0].status,commit:commits.at(-1)};
 };
 return{mission,jobs,plan,load,run,pass,model,faults,calls,questions,refs,rpcs,rows,missionsRead,setApprove:value=>{approve=value;},reading:()=>reading};
}
/** The draft of a game that lacks its scenarios; a large one is about as long as a draft gets. */
function rejectedGame(large){
 const {plan}=world({profile:'game'});plan.game.acceptance.scenarios=[];
 if(large){
  plan.requirements=Array.from({length:30},(_,i)=>`Requirement ${i} `+'q'.repeat(480));
  plan.milestones=Array.from({length:6},(_,i)=>({...plan.milestones[0],title:'Part '+i,instruction:`Part ${i} `+'m'.repeat(3400)}));
 }
 return plan;
}
/** A project whose reading and objective leave a large draft no room to spare. */
const LARGE={objective:'Upgrade the counter. '+'o'.repeat(20000),sources:{...files,'lib/long.ts':long},answers:[{paths:['lib/long.ts'],find:[]},{paths:[],find:[]}]};
const candidate=input=>JSON.parse(input.slice(input.indexOf('{',input.indexOf('Evidence and candidate:'))));
const before=process.env.GITHUB_TOKEN;process.env.GITHUB_TOKEN='fixture-only';
test.after(()=>{if(before===undefined)delete process.env.GITHUB_TOKEN;else process.env.GITHUB_TOKEN=before;});

// What the form of a plan refuses is said before the first draft, whether or not the repository could be read.
const FORM=/\nFORM OF THE PLAN: Each entry of allowedPaths names a file or a directory below app\/, .*never one of these directories itself, in letters, digits and _ \. - \[ \] only, with no \.env, \.github or node_modules in it\. Every scenario has an expectVisible or expectText step, and the selector of such a step names an element of the application, never html, body, :root or \*\. /;
test('one reading of the repository is made by the writer and seen by every later step of the mission',async()=>{
 const w=world(),compose=await w.run('compose');
 assert.equal(w.questions.length,2,'two choices, then the specification');assert.equal(w.calls.length,1);
 assert.match(w.questions[0].input.assignment,/OWNER OUTCOME Upgrade the live board[\s\S]*The owner clarified the difficulty/);
 assert.match(w.questions[1].input.alreadyRead[0].excerpt,/chooseOpponentMove/);
 const evidence=JSON.parse(compose.call.input).projectEvidence;
 assert.deepEqual(evidence.repositoryReading,w.reading());assert.equal(evidence.reviewedResearch.text,'Research about boards.');
 assert.deepEqual(w.reading().files.map(f=>f.path),['app/board/page.tsx','lib/sign-in.ts','tests/board/board.test.ts']);
 assert.equal(w.reading().sha,SHA);assert.equal(w.reading().kind,'read_only_repository_inspection');
 assert.match(w.reading().files[0].excerpt,/^6: .*data-testid="square"/m,'real selectors with their line');
 assert.match(w.reading().limitations.join(' '),/do not exist in this commit: lib\/invented\.ts/);
 assert.equal(w.reading().layout['app/board/'],'page.tsx');assert.equal(w.reading().layout['lib/other/'],60);
 assert.deepEqual(Object.keys(w.reading().files[0]),['path','totalLines','shownLines','truncated','excerpt'],'a plan needs no transport hashes');
 // What can never pass must not be asked of the contract, and it stays a requirement.
 const rules=/REPOSITORY READING: .*and its files are inside allowedPaths\. Such a new name needs no evidence[\s\S]*BROWSER CONTRACT: .*sandbox without network, credentials, sign-in or stored data, and again on its deployment in a signed-out browser.*stays a full requirement outside the contract/;
 assert.match(compose.call.instruction,rules);assert.match(compose.call.instruction,FORM);assert.doesNotMatch(compose.call.instruction,/do not claim to have inspected it/);
 assert.equal('repositoryReadingUnavailable' in compose.commit.p_result,false);
 for(const key of ['review','revision','review_again']){
  if(key==='review_again')w.setApprove(true);
  const {call}=await w.run(key);
  assert.deepEqual((key==='revision'?JSON.parse(call.input):candidate(call.input)).projectEvidence.repositoryReading,w.reading(),key);
  assert.match(call.instruction,rules,key);assert.match(call.instruction,FORM,key);
 }
 assert.equal(w.questions.length,2,'nobody reads another state of the repository');
 assert.equal(w.rpcs.filter(name=>name==='checkpoint_mission_repository_reading').length,1);
 assert.equal('repositoryReading' in w.mission.project_evidence,false,'the admitted mission itself is not changed');
});
test('a revision reads for the plan and its findings when the first writer could not read',async()=>{
 const w=world({down:true}),compose=await w.run('compose');
 assert.equal(compose.commit.p_result.repositoryReadingUnavailable,'Repository host unavailable','the reason is recorded');
 assert.match(compose.call.instruction,/do not claim to have inspected it/);assert.match(compose.call.instruction,FORM);assert.equal(JSON.parse(compose.call.input).projectEvidence.repositoryReading,undefined);
 const review=await w.run('review');assert.equal('repositoryReadingUnavailable' in review.commit.p_result,false,'a reviewer reads nothing itself');
 assert.equal(w.questions.length,0);
});
test('what is read for a revision contains the plan and what its reviews found',async()=>{
 const w=world({answers:[Error('no'),Error('no')]});
 // Without a choice nothing is read, and the work goes on.
 const compose=await w.run('compose');assert.match(compose.commit.p_result.repositoryReadingUnavailable,/./);
 await w.run('review');const asked=w.questions.length;await w.run('revision');
 const question=w.questions[asked].input.assignment;
 assert.match(question,/PLAN TO BE CHECKED OR REVISED:\napp\/board\/\nChange chooseOpponentMove/);
 assert.match(question,/WHAT ITS REVIEWS FOUND:\n.*#restart is not in app\/board\/page\.tsx/);
});
test('a choice that fails leaves no chance files behind: the next step that writes chooses itself',async()=>{
 const w=world();let up=false;const model=async(...args)=>{if(args[4]==='source_selection'&&!up)throw Error('Provider unavailable');return w.model(...args);};
 const {commit}=await w.run('compose',model);assert.equal(w.reading(),null);assert.match(commit.p_result.repositoryReadingUnavailable,/Provider unavailable/);
 up=true;await w.run('review',model);const {call}=await w.run('revision',model);
 assert.deepEqual(w.reading().files.map(f=>f.path),['app/board/page.tsx','lib/sign-in.ts','tests/board/board.test.ts']);
 assert.deepEqual(JSON.parse(call.input).projectEvidence.repositoryReading,w.reading());
 for(const answer of ['no list of files',{paths:['lib/invented.ts']}]){
  const odd=world({answers:[answer,answer]});assert.match((await odd.run('compose')).commit.p_result.repositoryReadingUnavailable,/./);assert.equal(odd.reading(),null);
 }
});
test('the finding that a revision has to answer comes before those of earlier missions',async()=>{
 const old=Array.from({length:9},(_,i)=>({sourceJobId:randomUUID(),sourceMissionId:randomUUID(),verdict:'changes_requested',findings:[`Earlier finding ${i}: ${'e'.repeat(i?700:9000)}`]}));
 const w=world({down:true,evidence:{specificationRecovery:{priorReviews:old}}});await w.run('compose');await w.run('review');
 w.faults.down=false;await w.run('revision');
 const {assignment}=w.questions[0].input;assert.match(assignment,/WHAT ITS REVIEWS FOUND:\n.*#restart is not in app\/board\/page\.tsx\.\nEarlier finding 0/);
 assert.ok(assignment.split('WHAT ITS REVIEWS FOUND:\n')[1].length<=6000);assert.match(assignment,/\nEarlier finding 7: /,'a long finding leaves room for the others');
});
test('an earlier plan and its reviews that are handed over by their ids are read where they were saved',async()=>{
 // A plan that is revised until it is approved has more findings than the evidence of a mission holds.
 const earlier=world();for(const key of ['compose','review','revision','review_again'])await earlier.run(key);
 const last=earlier.jobs.find(j=>j.job_key==='revision'),ids=job=>({sourceJobId:job.id,sourceMissionId:job.mission_id});
 const priorReviews=earlier.jobs.filter(j=>j.role==='review').reverse().map(job=>({...ids(job),verdict:job.result.verdict}));
 for(const valid of [true,false]){
  if(!valid)Object.assign(last,{status:'failed',result:{rejectedSpecification:last.result.text,specificationValidationFeedback:'It is too long.'}});
  const w=world({earlier:[earlier],evidence:{savedSpecificationCheckpoint:{...ids(last),status:'revise'},specificationRecovery:{priorReviews,diagnostics:[]}}});
  await w.run('compose');
  assert.match(w.questions[0].input.assignment,/PLAN TO BE CHECKED OR REVISED:\napp\/board\/\nChange chooseOpponentMove[^\n]*\n\nWHAT ITS REVIEWS FOUND:\n[^\n]*\n[^\n]*#restart is not in app\/board\/page\.tsx/,String(valid));
  assert.deepEqual(w.missionsRead.filter(id=>id!==w.mission.id),[earlier.mission.id],'each mission is read once');
 }
});
test('a mission that continues a refused plan reads for that plan and all its findings, and reuses its text unchanged',async()=>{
 // The next mission receives the refused plan exactly as the project worker hands it over.
 const earlier=world();for(const key of ['compose','review','revision','review_again'])await earlier.run(key);
 const {checkpoint,priorReviews,fingerprint,diagnostics}=earlier.load('@/lib/projects/specification-recovery').selectSpecificationRecovery(earlier.jobs.map((job,index)=>({...job,created_at:new Date(index*1000).toISOString(),updated_at:new Date(index*1000).toISOString()})),'the outcome');
 const w=world({evidence:{savedSpecificationCheckpoint:checkpoint,specificationRecovery:{fingerprint,priorReviews,diagnostics}}});
 const {commit}=await w.run('compose');
 assert.equal(w.calls.length,0,'the saved text is not written again');assert.equal(w.questions.length,2);
 assert.match(w.questions[0].input.assignment,/PLAN TO BE CHECKED OR REVISED:\napp\/board\/[\s\S]*WHAT ITS REVIEWS FOUND:\n.*\n.*#restart is not in app\/board\/page\.tsx/);
 assert.equal(JSON.parse(commit.p_result.text).name,'Board');
 const {call}=await w.run('review');assert.deepEqual(candidate(call.input).projectEvidence.repositoryReading,w.reading());
});
test('follow-up work is read at the commit it starts from',async()=>{
 const w=world({evidence:{priorVerifiedImplementation:{head:PINNED,changedFiles:[{path:'app/board/page.tsx'}]},priorProject:{savedSpecification:{allowedPaths:['app/board/']}}}});
 await w.run('compose');
 assert.deepEqual(w.refs,[PINNED]);assert.equal(w.reading().sha,PINNED);
 assert.match(w.questions[0].input.assignment,/FILES OF THE EARLIER WORK:\napp\/board\/\napp\/board\/page\.tsx/);
 const saved=world({evidence:{priorProject:{source:{startingCommit:PINNED}}}});await saved.run('compose');assert.deepEqual(saved.refs,[PINNED]);
});
test('a project whose usage is limited keeps its planned calls and requests',async()=>{
 for(const options of [{covered:false},{repository:false}]){
  const w=world(options);w.setApprove(true);
  const {call,commit}=await w.run('compose');
  assert.equal(w.questions.length,0);assert.deepEqual(w.refs,[]);assert.equal(w.reading(),null);
  assert.equal('repositoryReadingUnavailable' in commit.p_result,false,'nothing was tried');
  assert.equal('repositoryReading' in JSON.parse(call.input).projectEvidence,false);
  assert.match(call.instruction,/do not claim to have inspected it/);assert.match(call.instruction,FORM);assert.doesNotMatch(call.instruction,/REPOSITORY READING|BROWSER CONTRACT/);
  const review=await w.run('review');assert.equal('repositoryReading' in candidate(review.call.input).projectEvidence,false);
 }
});
test('a reading that cannot be saved or loaded does not stop the work, and nobody sees one that is not saved',async()=>{
 const lost=world({savedNull:true}),{call,commit}=await lost.run('compose');
 assert.match(commit.p_result.repositoryReadingUnavailable,/no longer authorized to save/);assert.equal(JSON.parse(call.input).projectEvidence.repositoryReading,undefined);
 const down=world({readFails:'down'});await assert.rejects(down.run('compose'),/Saved reading of the repository unavailable: down/,'a writer must not work without a reading that exists');
});
test('a saved reading that cannot be loaded for a moment is loaded by the next attempt, and any other reason is recorded',async()=>{
 const w=world({readFails:'fetch failed'});assert.equal((await w.pass('compose')).status,'retrying');assert.equal(w.calls.length,0);
 w.faults.readFails='';assert.equal((await w.pass('compose',w.model,2)).status,'processed');assert.equal(w.calls.length,1);
 const {status,commit}=await world({readFails:'permission denied'}).pass('compose');
 assert.equal(status,'blocked');assert.equal(commit.p_result.detail,'Saved reading of the repository unavailable: permission denied');
});
test('a server that runs before its migration writes and reviews without a reading',async()=>{
 for(const readFails of ['{"code":"PGRST205","message":"Could not find the table \'public.mission_repository_readings\' in the schema cache"}','{"code":"42P01","message":"missing"}','relation "public.mission_repository_readings" does not exist']){
  const w=world({readFails,oldSchema:true});w.setApprove(true);const {call,commit}=await w.run('compose');
  assert.match(commit.p_result.repositoryReadingUnavailable,/project_usage_metered does not exist/);assert.equal('repositoryReading' in JSON.parse(call.input).projectEvidence,false);
  assert.equal((await w.run('review')).commit.p_status,'completed');
 }
});
test('a text that runs out of time after the reading is written once more, with the reading that is saved',async()=>{
 const late=w=>async(...args)=>{if(args[4]!=='source_selection')throw Error('Mission execution time window exhausted before dispatch; saved work remains intact');return w.model(...args);};
 for(const key of ['compose','revision']){
  const w=world();if(key==='revision'){w.faults.down=true;await w.run('compose');await w.run('review');w.faults.down=false;}
  const {status,commit}=await w.pass(key,late(w));assert.equal(status,'retrying',key);assert.equal(commit.p_status,'queued');assert.equal(commit.p_mission_status,null);
  const calls=w.calls.length;assert.equal((await w.pass(key,w.model,2)).status,'processed');assert.equal(w.calls.length,calls+1);assert.equal(w.questions.length,2,'the files are not chosen again');
 }
 // Never a third time, and only because a reading took the time.
 const twice=world();assert.equal((await twice.pass('compose',late(twice),2)).status,'blocked');
 const limited=world({covered:false});assert.equal((await limited.pass('compose',late(limited))).status,'blocked');
 const review=world();await review.run('compose');assert.equal((await review.pass('review',late(review))).status,'blocked');
});
test('a revision gets the advice of its reviewer beside the checks that failed',async()=>{
 const instruction='Resolve these substantive independent findings: ',w=world();await w.run('compose');
 const {commit}=await w.run('review');assert.deepEqual(Array.from(commit.p_result.findings),[ADVICE,FAILED]);assert.equal(commit.p_children[0].instruction,instruction+ADVICE+'\n'+FAILED);
 assert.ok((await w.run('revision')).call.input.includes(ADVICE));
 // An instruction holds 5,000 characters. The findings stay complete.
 const advice='x'.repeat(4951)+'😀 and more',long=world({advice});await long.run('compose');
 const {commit:saved}=await long.run('review');assert.equal(saved.p_children[0].instruction,instruction+'x'.repeat(4951));assert.deepEqual(Array.from(saved.p_result.findings),[advice,FAILED]);
 assert.ok(JSON.parse((await long.run('revision')).call.input).priorReviewFindings[0].findings.includes(advice));
 for(const failure of [FAILURE,'y'.repeat(6000)]){
  const limited=world({covered:false,failure});await limited.run('compose');
  const {commit:kept}=await limited.run('review');
  assert.equal(kept.p_children[0].instruction,(instruction+'requirement:assigned-outcome: '+failure).slice(0,5000),'a limited project keeps its requests; a longer instruction cannot be saved');
  assert.ok(kept.p_result.findings.join('\n').includes(failure));
 }
});
test('a choice of files leaves the worker most of its time',async()=>{
 const w=world();await w.run('compose');
 for(const {claim} of w.questions){const left=Date.parse(claim.job.lease_until)-120000-Date.now();assert.ok(left<=45000&&left>30000,String(left));}
 const slow=world(),now=Date.now;
 try{await slow.run('compose',async(...call)=>{const answer=await slow.model(...call);if(call[4]==='source_selection')Date.now=()=>now()+80000;return answer;});}finally{Date.now=now;}
 assert.equal(slow.questions.length,1,'no second choice starts after a slow first one');assert.equal(slow.calls.length,1);
});
test('a large plan with many findings keeps every finding, and only the reading is shortened',async()=>{
 const findings=Array.from({length:12},(_,i)=>({sourceJobId:randomUUID(),verdict:'changes_requested',findings:`Finding ${i}: ${'f'.repeat(3500)}`,checks:[]}));
 const w=world({sources:{...files,'lib/long.ts':long},answers:[{paths:['lib/long.ts',...Object.keys(files)],find:[]},{paths:Object.keys(files),find:[]}],evidence:{reviewedResearch:{text:'r'.repeat(18000)},specificationRecovery:{priorReviews:findings}}});
 await w.run('compose');const full=JSON.stringify(w.reading()).length;assert.ok(full>40000&&full<56000,String(full));assert.equal(w.reading().files.length,12);
 assert.deepEqual(w.questions[1].input.files,w.questions[0].input.files,'the second choice sees all names beside the first excerpts');assert.ok(w.questions[1].length>48000);
 const {call}=await w.run('review'),seen=candidate(call.input);
 assert.ok(call.input.length<=96000,String(call.input.length));
 assert.ok(call.input.length>70000,'the case is as large as it means to be');
 assert.equal(JSON.stringify(seen).match(/Finding \d+: f{3500}/g).length>=12,true);
 assert.equal(seen.projectEvidence.repositoryReading.files.find(f=>f.path==='app/board/page.tsx').truncated,false);
});
test('a correction reads the files of the version it corrects and those its review names, and nobody chooses them again',async()=>{
 const named='lib/other/part-7.ts: its export is missing.',first=world({failure:named,advice:named,answers:[{paths:['app/board/page.tsx'],find:[],complete:true}]});
 await first.run('compose');assert.equal(first.questions.length,1,'one choice, because its chooser said that it is complete');await first.run('review');
 const [compose,review]=first.jobs,ids=job=>({sourceJobId:job.id,sourceMissionId:first.mission.id});
 const evidence={planRevision:true,savedSpecificationCheckpoint:{...ids(compose),status:'revise'},specificationRecovery:{priorReviews:[ids(review)],diagnostics:[]}};
 const next=(more={})=>{const w=world({earlier:[first],earlierReadings:{[first.mission.id]:first.reading()},evidence,...more});w.mission.project_id=first.mission.project_id;w.plan.requirements=['The opponent plans two moves ahead'];return w;};
 const same=next();await same.run('compose');
 assert.equal(same.questions.length,0);assert.deepEqual(same.reading().files.map(f=>f.path),['app/board/page.tsx','lib/other/part-7.ts']);
 const asked=next({objective:'Upgrade the live board so that two people can play.'});await asked.run('compose');
 assert.equal(asked.questions.length,2,'new words of the owner can need other files');
});
test('the next version of a large plan keeps the source, the plan and the newest review, however many reviews came before',async()=>{
 const earlier=world(),large=(plan,mark)=>{plan.requirements=Array.from({length:30},(_,i)=>`Requirement ${i} ${mark} `+'q'.repeat(470));plan.milestones[0].instruction='Change chooseOpponentMove '+'m'.repeat(3400);};
 large(earlier.plan,'refused');await earlier.run('compose');
 const reviews=Array.from({length:12},(_,i)=>({...earlier.jobs[1],id:randomUUID(),status:'completed',result:{verdict:'changes_requested',findings:[`Finding ${i} `+'f'.repeat(7000)],checks:[]}}));earlier.jobs.push(...reviews);
 const ids=job=>({sourceJobId:job.id,sourceMissionId:earlier.mission.id});
 const w=world({...LARGE,earlier:[earlier],evidence:{planRevision:true,reviewedResearch:{reviewedMissionId:randomUUID(),text:'r'.repeat(30000)},savedSpecificationCheckpoint:{...ids(earlier.jobs[0]),status:'revise'},specificationRecovery:{priorReviews:reviews.map(ids),diagnostics:[]}}});
 w.mission.project_id=earlier.mission.project_id;
 for(const [key,list,answer,shown] of [['compose','priorReviewFindings','second','refused'],['review','priorFindings','second','second'],['revision','priorReviewFindings','third','second'],['review_again','priorFindings','third','third']]){
  large(w.plan,answer);const {call}=await w.run(key),request=list==='priorFindings'?candidate(call.input):JSON.parse(call.input);
  assert.ok(call.input.length<=96000,key);assert.equal(request.objective,w.mission.objective);
  const [newest]=request[list];assert.ok(newest.findings.join('').length>=(key==='compose'||key==='review'?7000:ADVICE.length),key+' has the complete newest review');
  assert.ok(call.input.includes('Requirement 29 '+shown),key+' has the complete plan');
  assert.ok(request.projectEvidence.repositoryReading.files.map(f=>f.excerpt).join('').length>20000,key+' has the source');
  assert.ok(request.olderReviewsLeftOut>=11);
 }
});
test('a request whose other evidence leaves no room for the reading is sent without it and never cut',async()=>{
 const write=async length=>{const w=world({evidence:{reviewedResearch:{text:'r'.repeat(length)}}}),{call}=await w.run('compose'),request=JSON.parse(call.input);assert.ok(w.reading());return{input:call.input,request};};
 const {request}=await write(1000);assert.ok(request.projectEvidence.repositoryReading);delete request.projectEvidence.repositoryReading;
 const full=await write(1000+95950-JSON.stringify(request).length);
 assert.equal(full.input.length,95950);assert.equal('repositoryReading' in full.request.projectEvidence,false);
});
test('a game is commissioned with exactly the requests its reviewers and its reviser are given',async()=>{
 for(const options of [{},{sources:{...files,'lib/long.ts':long},answers:[{paths:['lib/long.ts','app/board/page.tsx'],find:[]},{paths:[],find:[]}],evidence:{reviewedResearch:{reviewedMissionId:randomUUID(),text:'r'.repeat(60000)}}}]){
  const w=world({profile:'game',...options});await w.run('compose');
  const saved=await w.load('@/lib/missions/specification-reading').withSavedReading(structuredClone(w.mission));
  assert.deepEqual(saved.project_evidence.repositoryReading,w.reading());
  for(const key of ['review','revision','review_again']){
   const job=w.jobs.find(j=>j.job_key===key),jobs=structuredClone(w.jobs);
   const prepared=key==='review'?w.load('@/lib/missions/initial-specification-review-request').initialSpecificationReviewRequest({mission:saved,job:structuredClone(job)},jobs)
    :w.load('@/lib/missions/specification-followup-request').specificationFollowupStage(saved,jobs)?.request;
   assert.ok(prepared,key+' has a prepared request');
   if(key==='review_again')w.setApprove(true);
   const {call}=await w.run(key);
   assert.equal(call.instruction,prepared.instruction,key);assert.equal(call.input,prepared.input,key);
   assert.ok(call.input.includes('chooseOpponentMove'),key);assert.match(call.instruction,/REPOSITORY READING/,key);
   assert.ok(call.input.length<=96000&&(!options.sources||call.input.length>90000),key+' '+call.input.length);
  }
 }
});
test('the retained correction of a game is written with the reading that its reviewers judge by',async()=>{
 for(const [covered,large] of [[true,false],[false,false],[true,true]]){
  const sourceJobId=randomUUID(),raw=JSON.stringify(rejectedGame(large)),sourceHash=createHash('sha256').update(raw).digest('hex');
  const w=world({profile:'game',covered,evidence:{rejectedSpecificationCheckpoint:{sourceJobId,sourceMissionId:randomUUID(),sourceHash}},result:{rejectedSpecification:raw,sourceCandidateId:sourceJobId,sourceCandidateHash:sourceHash,specificationValidationFeedback:'Cover every rule.'},...(large?LARGE:{})});
  const {retainedSpecificationRepairRequest}=w.load('@/lib/missions/specification-repair-request'),commissioned=retainedSpecificationRepairRequest({mission:w.mission,job:w.jobs[0]},w.jobs);
  const {call}=await w.run('compose'),{projectEvidence,...rest}=JSON.parse(call.input);
  assert.deepEqual(rest,JSON.parse(commissioned.input),'the commissioned correction itself is unchanged');assert.equal(/REPOSITORY READING/.test(call.instruction),covered);
  if(large)assert.ok(call.input.length<=96000&&call.input.length>90000&&projectEvidence.repositoryReading.files[0].shownLines>100,String(call.input.length));
  else assert.deepEqual(projectEvidence,covered?{repositoryReading:w.reading()}:undefined);
  if(!covered)assert.equal(call.instruction,commissioned.instruction);
 }
});
test('a rejected draft of a game is corrected with the reading, and the excerpts give way before the draft does',async()=>{
 const plan=rejectedGame(true),w=world({profile:'game',...LARGE,result:{rejectedSpecification:JSON.stringify(plan),specificationValidationFeedback:'Cover every rule.'}});
 const {call}=await w.run('compose'),{rejectedDraft,projectEvidence:{repositoryReading}}=JSON.parse(call.input);
 assert.ok(call.input.length<=96000&&call.input.length>90000,String(call.input.length));assert.match(call.instruction,/REPOSITORY READING/);
 assert.deepEqual(rejectedDraft.specification.requirements,plan.requirements);assert.deepEqual(rejectedDraft.specification.milestones.map(m=>m.instruction),plan.milestones.map(m=>m.instruction));
 assert.ok(repositoryReading.files[0].shownLines>100&&repositoryReading.files[0].shownLines<w.reading().files[0].shownLines);
});
test('a mission that is not a specification is loaded as it is, without a question to the database',async()=>{
 const {withSavedReading}=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>{throw Error('no query expected');}}})('@/lib/missions/specification-reading');
 for(const mission of [{id:'m',project_id:'p',project_kind:'research'},{id:'m',project_id:null,project_kind:'specification'}])assert.equal(await withSavedReading(mission),mission);
});
