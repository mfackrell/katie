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

function world({profile='software',covered=true,repository=true,answers,evidence={},objective='Upgrade the live board so that its opponent plans ahead.',sources=files,down=false,savedNull=false,readFails=false}={}){
 const id=randomUUID,writer=id(),reviewer=id(),game=gameFixture();
 const mission={id:id(),project_id:id(),project_kind:'specification',objective,status:'running',deadline:new Date(Date.now()+3600000).toISOString(),max_calls:12,calls:0,token_allowance:120000,reserved_tokens:0,actual_tokens:0,repository_id:null,
  project_evidence:{...(profile==='game'?{projectProfile:'game'}:{}),specificationBudget:{version:1},reviewedResearch:{reviewedMissionId:id(),text:'Research about boards.'},...evidence},
  team:[writer,reviewer].map(agent=>({id:agent,version:1,archived:false,config:{instructions:'Preserve and independently verify every original requirement.',maxInputChars:16000}}))};
 const contract={path:'/board',scenarios:[{name:'Opponent plans',steps:[{action:'click',selector:'#move'},{action:'expectText',selector:'#state',value:'O'}]}]};
 const plan=profile==='game'?{name:'Counter',summary:'Controlled counter',requirements:['Increment and reject invalid actions'],allowedPaths:game.allowedPaths,milestones:[{title:'Complete counter',instruction:'Implement all original rules',contract:game.contract}],finalContract:game.contract,game:game.game}
  :{name:'Board',summary:'A planning opponent',requirements:['The opponent plans ahead'],allowedPaths:['app/board/'],milestones:[{title:'Opponent',instruction:'Change chooseOpponentMove so that it plans ahead',contract}],finalContract:contract};
 const make=(role,key,agent,dependencies)=>({id:id(),mission_id:mission.id,role,job_key:key,agent_id:agent,dependencies,instruction:'Complete only the assigned outcome.',payload:{},status:'queued',attempts:0,lease:null,lease_until:null,result:null});
 const jobs=[make('compose','compose',writer,[]),make('review','review',reviewer,['compose'])];
 const calls=[],questions=[],refs=[],commits=[],rpcs=[];let reading=null;
 class GitHub{
  repos={get:async()=>({data:{default_branch:'main'}}),getCommit:async({ref})=>{refs.push(ref);if(down)throw Error('Repository host unavailable');return{data:{sha:ref==='main'?SHA:ref,commit:{tree:{sha:'tree'}}}};}};
  git={getTree:async()=>({data:{truncated:false,tree:Object.entries(sources).map(([path,text])=>({path,type:'blob',mode:'100644',sha:path,size:text.length}))}}),
   getBlob:async({file_sha})=>({data:{encoding:'base64',content:Buffer.from(sources[file_sha]).toString('base64')}})};
 }
 const rows={work_projects:{repository_id:repository?'repo':null,objective:'OWNER OUTCOME '+objective,clarifications:'The owner clarified the difficulty.'},repo_sync_runs:{repository_full_name:'owner/repo'}};
 const db={from:table=>({select:()=>({eq:()=>({maybeSingle:async()=>{
  if(table==='mission_repository_readings')return readFails?{data:null,error:{message:'down'}}:{data:reading?{reading:structuredClone(reading)}:null,error:null};
  if(table in rows)return{data:rows[table],error:null};throw Error('Unexpected table '+table);}})})})};
 const rpc=async(name,args)=>{rpcs.push(name);
  if(name==='project_usage_metered'){assert.equal(args.p_project,mission.project_id);return covered;}
  if(name==='checkpoint_mission_repository_reading'){if(savedNull)return null;reading??=structuredClone(args.p_reading);return structuredClone(reading);}
  if(name==='commit_mission_work'){commits.push(args);return true;}throw Error('Unexpected rpc '+name);};
 const overrides={'@octokit/rest':{Octokit:GitHub},'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/missions/store':{readMission:async()=>({mission,jobs}),rpc},'@/lib/projects/start-capacity':planRoom(modules())['@/lib/projects/start-capacity']};
 const load=modules(overrides);
 const ids=load('@/lib/projects/completion').PROJECT_ACCEPTANCE_IDS;
 const verdict=approve=>JSON.stringify({verdict:approve?'approve':'revise',findings:approve?'Complete.':'The restart control #restart does not exist in the repository.',optionalSuggestions:null,
  checks:Array.from(ids,(check,index)=>({id:check,passed:approve||index!==0,evidence:approve||index!==0?'Checked against the reading of the source.':'#restart is not in app/board/page.tsx.'}))});
 let approve=false;
 const model=async(claim,instruction,input,tools,format)=>{
  if(format==='source_selection'){questions.push({instruction,input:JSON.parse(input),length:input.length,claim});const answer=(answers??[{paths:['app/board/page.tsx','lib/sign-in.ts','lib/invented.ts'],find:['chooseOpponentMove']},{paths:['tests/board/board.test.ts'],find:[]}])[(questions.length-1)%2];if(answer instanceof Error)throw answer;return{text:JSON.stringify(answer)};}
  calls.push({role:claim.job.role,key:claim.job.job_key,instruction,input,tools,format,evidence:claim.mission.project_evidence});
  return{text:claim.job.role==='review'?verdict(approve):JSON.stringify(plan),model:'fixture',provider:'openai',sources:[],calculations:[]};
 };
 const run=async key=>{
  const job=jobs.find(j=>j.job_key===key);Object.assign(job,{status:'running',attempts:1,lease:id(),lease_until:new Date(Date.now()+360000).toISOString()});
  // As in production: every step loads the mission anew.
  const before=commits.length;await load('@/lib/missions/worker').executeClaim({mission:structuredClone(mission),job:structuredClone(job)},model);
  assert.equal(commits.length,before+1,key+' committed');const commit=commits.at(-1);Object.assign(job,{status:'completed',result:commit.p_result});
  for(const child of commit.p_children)jobs.push({...make(child.role,child.key,child.agent_id,child.dependencies),instruction:child.instruction,payload:child.payload??{}});
  return{commit,call:calls.at(-1)};
 };
 return{mission,jobs,plan,load,run,calls,questions,refs,rpcs,rows,setApprove:value=>{approve=value;},reading:()=>reading,overrides};
}
const candidate=input=>JSON.parse(input.slice(input.indexOf('{',input.indexOf('Evidence and candidate:'))));
const before=process.env.GITHUB_TOKEN;process.env.GITHUB_TOKEN='fixture-only';
test.after(()=>{if(before===undefined)delete process.env.GITHUB_TOKEN;else process.env.GITHUB_TOKEN=before;});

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
 assert.match(w.reading().limitations.join(' '),/do not exist among the readable files of this commit: lib\/invented\.ts/);
 assert.deepEqual(Object.keys(w.reading().files[0]),['path','totalLines','shownLines','truncated','excerpt'],'a plan needs no transport hashes');
 assert.match(compose.call.instruction,/REPOSITORY READING/);assert.doesNotMatch(compose.call.instruction,/do not claim to have inspected it/);
 assert.equal('repositoryReadingUnavailable' in compose.commit.p_result,false);
 for(const key of ['review','revision','review_again']){
  if(key==='review_again')w.setApprove(true);
  const {call}=await w.run(key);
  assert.deepEqual((key==='revision'?JSON.parse(call.input):candidate(call.input)).projectEvidence.repositoryReading,w.reading(),key);
  assert.match(call.instruction,/REPOSITORY READING/,key);
 }
 assert.equal(w.questions.length,2,'nobody reads another state of the repository');
 assert.equal(w.rpcs.filter(name=>name==='checkpoint_mission_repository_reading').length,1);
 assert.equal('repositoryReading' in w.mission.project_evidence,false,'the admitted mission itself is not changed');
});
test('a revision reads for the plan and its findings when the first writer could not read',async()=>{
 const w=world({down:true}),compose=await w.run('compose');
 assert.equal(compose.commit.p_result.repositoryReadingUnavailable,'Repository host unavailable','the reason is recorded');
 assert.match(compose.call.instruction,/do not claim to have inspected it/);assert.equal(JSON.parse(compose.call.input).projectEvidence.repositoryReading,undefined);
 const review=await w.run('review');assert.equal('repositoryReadingUnavailable' in review.commit.p_result,false,'a reviewer reads nothing itself');
 assert.equal(w.questions.length,0);
});
test('what is read for a revision contains the plan and what its reviews found',async()=>{
 const w=world({answers:[Error('no'),Error('no')],sources:{'lib/unrelated/zzz.ts':'export {};\n'}});
 // Neither a choice nor a name that is close: there is nothing to read, and the work goes on.
 const compose=await w.run('compose');assert.match(compose.commit.p_result.repositoryReadingUnavailable,/./);
 await w.run('review');const asked=w.questions.length;await w.run('revision');
 const question=w.questions[asked].input.assignment;
 assert.match(question,/PLAN TO BE CHECKED OR REVISED:\napp\/board\/\nChange chooseOpponentMove/);
 assert.match(question,/WHAT ITS REVIEWS FOUND:\n.*#restart is not in app\/board\/page\.tsx/);
});
test('a mission that continues a refused plan reads for that plan and all its findings, and reuses its text unchanged',async()=>{
 // The next mission receives the refused plan exactly as the project worker hands it over.
 const earlier=world();for(const key of ['compose','review','revision','review_again'])await earlier.run(key);
 const {checkpoint,priorReviews,fingerprint,diagnostics}=earlier.load('@/lib/projects/specification-recovery').selectSpecificationRecovery(earlier.jobs.map((job,index)=>({...job,created_at:new Date(index*1000).toISOString(),updated_at:new Date(index*1000).toISOString()})),'the outcome');
 const w=world({evidence:{savedSpecificationCheckpoint:checkpoint,specificationRecovery:{fingerprint,priorReviews,diagnostics}}});
 const {commit}=await w.run('compose');
 assert.equal(w.calls.length,0,'the saved text is not written again');assert.equal(w.questions.length,2);
 assert.match(w.questions[0].input.assignment,/PLAN TO BE CHECKED OR REVISED:\napp\/board\/[\s\S]*WHAT ITS REVIEWS FOUND:\n.*#restart is not in app\/board\/page\.tsx/);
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
  assert.equal('repositoryReading' in JSON.parse(call.input).projectEvidence,false);assert.match(call.instruction,/do not claim to have inspected it/);
  const review=await w.run('review');assert.equal('repositoryReading' in candidate(review.call.input).projectEvidence,false);
 }
});
test('a reading that cannot be saved or loaded does not stop the work, and nobody sees one that is not saved',async()=>{
 const lost=world({savedNull:true}),{call,commit}=await lost.run('compose');
 assert.match(commit.p_result.repositoryReadingUnavailable,/no longer authorized to save/);assert.equal(JSON.parse(call.input).projectEvidence.repositoryReading,undefined);
 const down=world({readFails:true});await assert.rejects(down.run('compose'),/Saved reading of the repository unavailable/,'a writer must not work without a reading that exists');
});
test('a choice of files leaves the worker most of its time',async()=>{
 const w=world();await w.run('compose');
 for(const {claim} of w.questions){const left=Date.parse(claim.job.lease_until)-120000-Date.now();assert.ok(left<=45000&&left>30000,String(left));}
});
test('a large plan with many findings keeps every finding, and only the reading is shortened',async()=>{
 const long=Array.from({length:3000},(_,i)=>`export const value${i} = "${'v'.repeat(30)}";`).join('\n');
 const findings=Array.from({length:12},(_,i)=>({sourceJobId:randomUUID(),verdict:'changes_requested',findings:`Finding ${i}: ${'f'.repeat(3500)}`,checks:[]}));
 const w=world({sources:{...files,'lib/long.ts':long},answers:[{paths:['lib/long.ts','app/board/page.tsx'],find:[]},{paths:[],find:[]}],evidence:{reviewedResearch:{text:'r'.repeat(18000)},specificationRecovery:{priorReviews:findings}}});
 await w.run('compose');const full=JSON.stringify(w.reading()).length;assert.ok(full>25000&&full<42000,String(full));
 const {call}=await w.run('review'),seen=candidate(call.input);
 assert.ok(call.input.length<=96000,String(call.input.length));
 assert.ok(call.input.length>70000,'the case is as large as it means to be');
 assert.equal(JSON.stringify(seen).match(/Finding \d+: f{3500}/g).length>=12,true);
 assert.equal(seen.projectEvidence.repositoryReading.files.find(f=>f.path==='app/board/page.tsx').truncated,false);
});
test('a game is commissioned with exactly the requests its reviewers and its reviser are given',async()=>{
 const w=world({profile:'game'});await w.run('compose');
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
 }
});
test('a mission that is not a specification is loaded as it is, without a question to the database',async()=>{
 const {withSavedReading}=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>{throw Error('no query expected');}}})('@/lib/missions/specification-reading');
 for(const mission of [{id:'m',project_id:'p',project_kind:'research'},{id:'m',project_id:null,project_kind:'specification'}])assert.equal(await withSavedReading(mission),mission);
});
