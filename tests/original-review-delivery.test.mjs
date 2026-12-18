import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {executeNativeDevelopmentLifecycle} from '../scripts/benchmark/native-development-lifecycle.mjs';
import {forwardAuthorizedModelRequest} from '../scripts/benchmark/authenticated-native-gateway.mjs';
import {assertVisualReviewAvailable,bindVisualReview,VISUAL_PROFILES,visualHash} from '../scripts/project-visual-check.mjs';

// Offline exercise of the trusted controller, request gateway and native workflow predicate.
// Provider, DB, candidate commits, verdicts and image bytes are synthetic and in memory.
const projectId='synthetic-game',model='gpt-5.3-codex';
const saved='a'.repeat(40),engine='b'.repeat(40),mobile='c'.repeat(40);
// Changed deliberately: the resumed candidate is verified again first; it still fails, so the run goes
// straight to repair (no paid initial review of a candidate that failed deterministic checks).
const phaseOrder=['repair','final-review','repair','final-review'];
const minimum=[2,3,2,3],multiTool=[11,6,11,6];
const sourcePeak=28000,visualPeak=47000;
const budget={calls:34,tokens:22*sourcePeak+12*visualPeak};

function simulatedMeter({calls,tokens}){
 const reserved=new Map(),receipts=new Set();
 let forwarded=0,held=0;
 const db={async rpc(name,args){
  assert.equal(args.p_project,projectId);
  if(name==='developer_gateway_execution_live')return {data:true};
  assert.equal(name,'developer_native_reserve');
  assert.equal(args.p_model,model);
  assert.ok(!reserved.has(args.p_request_key));
  if(reserved.size>=calls||held+args.p_tokens>tokens)return {error:'outside synthetic limit'};
  held+=args.p_tokens;
  const id='operation-'+reserved.size;
  reserved.set(args.p_request_key,id);
  return {data:id};
 }};
 return {
  totals:()=>({calls:reserved.size,tokens:held,forwarded,settled:receipts.size}),
  async request(images,accepted){
   const inputTokens=(images.length?visualPeak:sourcePeak)-4096-1024;
   const upstream=async()=>({providerRequestId:'synthetic-'+(++forwarded),actualTokens:inputTokens+500});
   upstream.countInputTokens=async body=>({inputTokens,requestHash:visualHash(JSON.stringify(body))});
   const imageProvenance=metadata=>images.some(bytes=>visualHash(bytes)===metadata.sha256);
   imageProvenance.accepted=metadata=>metadata.forEach(image=>accepted.add(image.sha256));
   const content=[{type:'input_text',text:'Synthetic review or repair'},...images.map(bytes=>({
    type:'input_image',image_url:'data:image/jpeg;base64,'+bytes.toString('base64')
   }))];
   await forwardAuthorizedModelRequest({
    db,grantToken:'fixture-only-'.repeat(4),developerProjectId:projectId,executionEpoch:1,model,
    requestBody:{model,input:[{role:'user',content}],max_output_tokens:4096},upperTokens:120000,
    requireInputCount:true,upstream,imageProvenance,providerNamespace:'offline',
    async recordReceipt({requestKey,operationId}){
     assert.equal(reserved.get(requestKey),operationId);
     assert.ok(!receipts.has(operationId));
     receipts.add(operationId);
    }
   });
  }
 };
}

// The first repaired head exposes an invisible cell. The next review must compare
// each new screenshot to that exact prior head, including the failed profile.
function visualFixture(head){
 const compare=head===mobile;
 const frame=(round,index)=>Buffer.from([255,216,round,index,255,217]);
 const images=VISUAL_PROFILES.map((_,i)=>frame(compare?3:1,i));
 const profiles=VISUAL_PROFILES.map(({id},i)=>({
  id,screenshot:{sha256:visualHash(frame(compare?2:1,i))},
  ...(compare?{previousScreenshot:{sha256:visualHash(frame(1,i))},reviewScreenshot:{sha256:visualHash(images[i])}}:{})
 }));
 const manifest={projectId,headSha:head,contractHash:'e'.repeat(64),profiles,...(compare?{previousHeadSha:engine}:{})};
 const review=profiles.map(({id})=>{
  const passed=compare||id!=='mobile-390-dark';
  return {id,passed,findings:passed?'Visible controls':'Invisible empty cell',comparison:compare?{regression:false,findings:'Cell borders preserved or restored'}:null};
 });
 return {images,evidence:{manifest,manifestHash:visualHash(JSON.stringify(manifest))},review};
}

function rehearsal({counts=multiTool,limits=budget,failLast=false,omitImage=false,staleReview=false}={}){
 const meter=simulatedMeter(limits),phases=[],verified=[],iterations=[],checkpoints=[];
 const recovery={phase:'review',completedCheckpointSha:saved,verification:'unverified',
  lastCompleted:{verification:{head:saved,passed:false,detail:'Six registered state scenarios failed'},
   adaptiveRepair:{version:2,nextAction:'review',iteration:0,candidateHead:saved}}};
 let head=saved;
 async function runPhase(phase,findings,binding){
  const count=counts[phases.length];
  assert.equal(phase,phaseOrder[phases.length]);
  phases.push(phase);
  if(head===saved)assert.match(findings,/Six registered state scenarios failed/);
  if(phase==='repair'&&head===engine)assert.match(findings,/mobile-390-dark: changes requested: Invisible empty cell/);
  const visual=phase==='final-review'?visualFixture(head):null;
  const accepted=new Set(),images=visual?.images??[];
  if(omitImage&&head===mobile)images.pop();
  if(phase!=='repair'){
   assert.equal(binding.candidateHead,head);
   assertVisualReviewAvailable(phase,checkpoints.at(-1)?.verification??recovery.lastCompleted.verification,visual?.evidence);
  }
  for(let i=0;i<count;i++)await meter.request(images,accepted);
  if(phase==='repair')return;
  if(!visual)return {verdict:'changes_requested',findings:'Restore the registered engine state',reviewedHeadSha:head};
  const decision={verdict:'pass',visualReview:{headSha:head,profiles:visual.review}};
  const visualEvidence=bindVisualReview(visual.evidence,decision,accepted);
  return {verdict:visualEvidence.passed?'pass':'changes_requested',findings:'Source reviewed',visualEvidence,
   reviewedHeadSha:staleReview&&head===mobile?engine:head};
 }
 const run=()=>executeNativeDevelopmentLifecycle({
  recovery,runPhase,maxRepairIterations:2,
  commitCandidate(){assert.equal(phases.at(-1),'repair');return head=head===saved?engine:mobile;},
  verifyCandidate(candidate){
   assert.equal(candidate,head);verified.push(head);
   const passed=head!==saved&&!(failLast&&head===mobile);
   return {head,passed,detail:head===saved?'Six registered state scenarios failed':passed?'Model and browser checks passed':'Reset regression'};
  },
  onCompleted:e=>checkpoints.push(structuredClone(e)),
  onIteration:e=>iterations.push(e)
 });
 return {run,meter,phases,verified,iterations,checkpoints};
}

function workflowAccepts(lifecycle,testedHead){
 const workflow=readFileSync('.github/workflows/autonomous-development.yml','utf8');
 const predicate=workflow.match(/jq -e --arg head "\$TEST_HEAD" --arg project "\$PROJECT_ID" --arg mode "\$PROVIDER_EXECUTION" '([\s\S]+?)'\s+"\$evidence"/)?.[1];
 assert.ok(predicate);
 const result=spawnSync('jq',['-e','--arg','head',testedHead,'--arg','project',projectId,'--arg','mode','false',predicate],
  {input:JSON.stringify({version:1,metered:true,completed:true,projectId,reviewedHeadSha:lifecycle.candidateHead,...lifecycle}),encoding:'utf8'});
 assert.ifError(result.error);
 assert.ok([0,1].includes(result.status),result.stderr);
 return result.status===0;
}

for(const counts of [minimum,multiTool]){
 const calls=counts.reduce((sum,n)=>sum+n);
 test('saved review through engine and visual repairs, '+calls+' simulated requests',async()=>{
  const f=rehearsal({counts}),result=await f.run();
  assert.deepEqual(f.phases,phaseOrder);
  assert.deepEqual(f.verified,[saved,engine,mobile]);
  assert.deepEqual(f.iterations.map(i=>i.reason),['repair_required','verified']);
  assert.ok(f.iterations[1].resolvedFindings.some(x=>x.includes('Invisible empty cell')));
  assert.deepEqual(result.repairVerification,{before:{head:saved,passed:false},after:{head:mobile,passed:true}});
  assert.equal(result.reviewRepair.before.head,engine);
  assert.equal(result.finalReview.visualEvidence.previousHeadSha,engine);
  assert.equal(result.finalReview.reviewedHeadSha,mobile);
  assert.equal(f.checkpoints.at(-1).lastVerifiedCandidate,mobile);
  const visualCalls=counts[1]+counts[3];
  assert.deepEqual(f.meter.totals(),{calls,tokens:(calls-visualCalls)*sourcePeak+visualCalls*visualPeak,forwarded:calls,settled:calls});
  assert.equal(workflowAccepts(result,mobile),true);
  assert.equal(workflowAccepts(result,engine),false);
 });
}

test('a final review pass cannot override a new failed deterministic check',async()=>{
 const f=rehearsal({failLast:true});
 await assert.rejects(f.run(),/NATIVE_MANAGEMENT_CORRECTION_REQUIRED/);
 const last=f.checkpoints.at(-1);
 assert.equal(last.verification.detail,'Reset regression');
 // Changed deliberately: the head that failed deterministic checks gets no review at all, so no review can override it.
 assert.notEqual(last.review?.reviewedHeadSha,mobile);
 assert.equal(f.phases.at(-1),'repair');
 assert.equal(last.adaptiveRepair.nextAction,'repair');
 assert.ok(f.checkpoints.every(c=>!c.lastVerifiedCandidate));
});

test('all six comparison images and an independent review of the latest head are required',async()=>{
 await assert.rejects(rehearsal({omitImage:true}).run(),/NATIVE_VISUAL_REVIEW_IMAGE_NOT_TRANSMITTED/);
 await assert.rejects(rehearsal({staleReview:true}).run(),/NATIVE_REVIEW_CANDIDATE_MISMATCH/);
});

test('an exhausted native call or token allowance stops before the provider and preserves the last candidate',async()=>{
 for(const limits of [{...budget,calls:budget.calls-1},{...budget,tokens:budget.tokens-1}]){
  const f=rehearsal({limits});
  await assert.rejects(f.run(),/GATEWAY_ADMISSION_DENIED/);
  assert.deepEqual(f.meter.totals(),{calls:33,tokens:budget.tokens-visualPeak,forwarded:33,settled:33});
  assert.equal(f.checkpoints.at(-1).adaptiveRepair.nextAction,'final-review');
  assert.ok(f.checkpoints.every(c=>!c.lastVerifiedCandidate));
 }
});
