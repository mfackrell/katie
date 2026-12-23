import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
import {gameFixture} from './fixtures/game-project.mjs';
function fixture(){
 const id=()=>randomUUID(),writer=id(),reviewer=id(),f=gameFixture();
 const mission={id:id(),project_id:id(),project_kind:'specification',objective:'Specify the original counter completely using reviewed requirements.',status:'running',deadline:new Date(Date.now()+3600000).toISOString(),project_evidence:{projectProfile:'game',specificationBudget:{version:1},reviewedResearch:{reviewedMissionId:id(),text:'Preserve the increment rule and invalid-action boundaries.'}},team:[writer,reviewer].map(id=>({id,version:1,config:{instructions:'Preserve and independently verify every original requirement.',maxInputChars:16000}}))};
 const text=JSON.stringify({name:'Counter',summary:'Controlled counter',requirements:['Increment and reject invalid actions'],allowedPaths:f.allowedPaths,milestones:[{title:'Complete counter',instruction:'Implement all original rules',contract:f.contract}],finalContract:f.contract,game:f.game});
 const result={text,provider:'openai',model:'gpt-5.3-codex',specificationNormalization:{operation:'canonical-validation-and-contract-expansion',expandedHash:createHash('sha256').update(text).digest('hex'),independentReviewRequired:true}};
 const make=(role,key,agent,dependencies)=>({id:id(),mission_id:mission.id,role,job_key:key,agent_id:agent,dependencies,instruction:'Complete only the assigned outcome.',payload:{},status:'queued',attempts:0,lease:null,lease_until:null,result:null});
 const compose={...make('compose','compose',writer,[]),status:'completed',attempts:1,result};
 const ids=modules()('@/lib/projects/completion').PROJECT_ACCEPTANCE_IDS;
 const review={...make('review','review',reviewer,['compose']),status:'completed',attempts:1,result:{verdict:'changes_requested',findings:['Explicitly preserve the invalid-action requirement.'],checks:Array.from(ids,id=>({id,passed:id!=='criterion:1',evidence:'Checked the original increment and invalid-action requirements.'}))}};
 const revision=make('revise','revision',writer,['review']),again=make('review','review_again',reviewer,['revision']),jobs=[compose,review,revision,again];
 const load=modules({'@/lib/missions/inspection':{workflowInspection:async()=>null},'@/lib/missions/specification-reading':{withRepositoryReading:async claim=>({mission:claim.mission})},'@/lib/missions/store':{readMission:async()=>({mission,jobs}),rpc:async name=>{throw Error('Unexpected mutation '+name);}}});
 return {mission,jobs,compose,review,revision,again,load};
}
for(const stageName of ['revision','review_again'])test('saved specification '+stageName+' uses the exact counted worker request and retains independent findings',async()=>{
 const f=fixture();if(stageName==='review_again'){f.revision.status='completed';f.revision.result=structuredClone(f.compose.result);}
 const target=stageName==='revision'?f.revision:f.again;
 const stage=f.load('@/lib/missions/specification-followup-request').specificationFollowupStage(f.mission,f.jobs);
 assert.equal(stage.target.id,target.id);assert.equal(stage.request.stageTokens,stageName==='revision'?40000:24000);
 assert.ok(stage.request.input.length<48000);assert.match(stage.request.input,/Explicitly preserve the invalid-action requirement/);assert.match(stage.request.input,/Preserve the increment rule and invalid-action boundaries/);
 let captured;target.status='running';target.attempts=1;target.lease=randomUUID();
 await assert.rejects(f.load('@/lib/missions/worker').executeClaim({mission:f.mission,job:target},async(_,instruction,input,tools,format)=>{captured={instruction,input,tools,format};throw Error('Captured before provider');}),/Captured before provider/);
 assert.equal(captured.instruction,stage.request.instruction);assert.equal(captured.input,stage.request.input);assert.equal(captured.tools,'none');
 assert.equal(captured.format,stageName==='revision'?undefined:'comparison');
 assert.equal(f.review.result.verdict,'changes_requested');assert.equal(f.compose.result.text,JSON.stringify(JSON.parse(f.compose.result.text)));
});
test('changed candidate hash, independence, lineage and essential clarification cannot enter fixed follow-up',()=>{
 for(const mutate of [f=>{f.compose.result.text+=' ';},f=>{f.again.agent_id=f.compose.agent_id;},f=>{f.revision.dependencies=['compose'];},f=>{f.review.result.clarification={essential:true};},f=>{f.review.result.checks.pop();}]){
  const f=fixture();mutate(f);assert.equal(f.load('@/lib/missions/specification-followup-request').specificationFollowupStage(f.mission,f.jobs),null);
 }
});
