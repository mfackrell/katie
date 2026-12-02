import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
import {VISUAL_PROFILES,visualManifest,bindVisualReview} from '../scripts/project-visual-check.mjs';
const load=modules(),{digest}=load('@/lib/projects/contract');
const boundary=load('@/lib/projects/visual-acceptance');
const clone=value=>JSON.parse(JSON.stringify(value));
const uuid=randomUUID;
function fixture(){
 const id=uuid(),head='a'.repeat(40),authorizationId=uuid(),contract={path:'/accepted',scenarios:[{name:'Saved state',steps:[{action:'expectText',selector:'#state',value:'Ready'}]}]};
 const preview={url:'https://accepted-abcdef123.vercel.app/accepted',headSha:head,deploymentId:12,statusId:14,browserAcceptance:{passed:true,headSha:head,contractHash:digest(contract),deploymentId:12,statusId:14,url:'https://accepted-abcdef123.vercel.app/accepted'}};
 const p={id,verified_sha:head,approved_hash:'b'.repeat(64),spec:{finalContract:contract},preview};
 const context={authorizationId,checkpointAuthorizationId:uuid(),projectId:id,packageId:uuid(),scopeHash:p.approved_hash,candidateSha:head,cutoff:new Date(Date.now()+1200000).toISOString(),preview,contract};
 const captures=VISUAL_PROFILES.map((profile,index)=>({...profile,passed:true,issues:[],controlsInspected:1,image:Buffer.from([255,216,index,255,217])}));
 const manifest=visualManifest({projectId:id,headSha:head,contractHash:digest(contract),deploymentId:12,statusId:14,url:preview.url},captures);
 const visual={authorizationId,manifest,images:captures.map((capture,index)=>({profile:capture.id,...manifest.profiles[index].screenshot,data:capture.image}))};
 const team=[{id:uuid(),config:{instructions:'Inspect the actual supplied evidence.',research:false}},{id:uuid(),config:{instructions:'Independent reviewer',research:false}}];
 const mission={id:uuid(),project_id:id,project_kind:'assessment',project_evidence:{acceptedAssessmentAuthorizationId:authorizationId,packageExecutionAuthorizationId:uuid()},objective:'Assess the accepted implementation against the approved requirements.',status:'running',team,deadline:context.cutoff,repository_id:null,max_calls:2,token_allowance:60000};
 const job={id:uuid(),mission_id:mission.id,agent_id:team[1].id,role:'review',job_key:'review',instruction:'Independently verify completed outcome.',dependencies:['compose'],payload:{},status:'running',attempts:1,lease:uuid(),lease_until:new Date(Date.now()+360000).toISOString(),result:null};
 const compose={...job,id:uuid(),agent_id:team[0].id,role:'compose',job_key:'compose',status:'completed',result:{text:'The accepted app implements the approved requirements; immutable technical and deployed interaction evidence is saved.'}};
 const decision={verdict:'approve',findings:'All original requirements supported.',optionalSuggestions:'',clarification:null,checks:load('@/lib/projects/completion').PROJECT_ACCEPTANCE_IDS.map(id=>({id,passed:true,evidence:'Retained acceptance and actual supplied image evidence checked.'})),visualReview:{headSha:head,profiles:VISUAL_PROFILES.map(profile=>({id:profile.id,passed:true,findings:'Actual screenshot shows visible controls and legible complete content.',comparison:null}))}};
 const receipt={authorizationId,projectId:id,assignmentId:job.id,requestHash:'c'.repeat(64),providerReceipt:'resp-independent',manifestHash:digest(manifest),imageHashes:visual.images.map(image=>image.sha256)};
 return{p,context,visual,mission,job,compose,decision,receipt};
}

test('authorized preflight records deterministic capture while independent screenshot review remains pending',async()=>{
 const f=fixture(),before=clone(f.p);let captures=0;
 const {projectVisualAcceptance}=modules({'@/lib/projects/preview':{verifyDeployedVisual:async()=>{captures++;return{manifest:f.visual.manifest,images:f.visual.images};}}})('@/lib/projects/visual-acceptance');
 const pending=await projectVisualAcceptance(f.p,{},f.context);
 assert.equal(pending.passed,false);assert.equal(pending.pendingAssessmentReview,true);assert.match(pending.detail,/pending/);
 assert.equal((await projectVisualAcceptance(f.p,{})).pendingAssessmentReview,false);
 for(const changed of [{authorizationId:'invalid',projectId:'foreign'},{candidateSha:'d'.repeat(40)},{scopeHash:'e'.repeat(64)},{cutoff:new Date(Date.now()-1000).toISOString()},{preview:{...f.context.preview,deploymentId:13}}])assert.equal((await projectVisualAcceptance(f.p,{}, {...f.context,...changed})).pendingAssessmentReview,false);
 assert.deepEqual(f.p,before);assert.equal(captures,7);
 const failed=clone(f.visual.manifest);failed.passed=false;failed.profiles[0].passed=false;failed.profiles[0].issues=[{code:'invisible-control',element:'#board',detail:'Invisible'}];
 const fail=modules({'@/lib/projects/preview':{verifyDeployedVisual:async()=>({manifest:failed})}})('@/lib/projects/visual-acceptance');
 assert.equal((await fail.projectVisualAcceptance(f.p,{},f.context)).pendingAssessmentReview,false);
});

test('actual six JPEGs bind exact deployment identity; replaced bytes and untrusted or incomplete evidence fail before dispatch',()=>{
 const f=fixture(),transport=boundary.assessmentVisualContent(f.context,f.visual);
 const images=transport.content.filter(part=>part.type==='input_image');assert.equal(images.length,6);
 images.forEach((part,index)=>assert.deepEqual(Buffer.from(part.image_url.split(',')[1],'base64'),f.visual.images[index].data));
 assert.equal(transport.manifestHash,digest(f.visual.manifest));
 assert.throws(()=>boundary.assessmentVisualContent(f.context,{...f.visual,images:f.visual.images.slice(1)}),/manifest/);
 const tampered={...f.visual,images:f.visual.images.map((image,index)=>index?image:{...image,data:Buffer.from([255,216,99,255,217])})};
 assert.throws(()=>boundary.assessmentVisualContent(f.context,tampered),/integrity/);
 assert.throws(()=>boundary.assessmentVisualContent({...f.context,authorizationId:uuid()},f.visual),/authority/);
 assert.throws(()=>boundary.assessmentVisualContent({...f.context,cutoff:'invalid'},f.visual),/authority/);
});

function modelFixture(f,{nativeContext=f.context,controlled=true,settled=true}={}){
 const events=[],requests=[];let catalogs=0;
 const rpc=async(name,args)=>{
  events.push({name,args});
  if(name==='project_provider_mode')return controlled;
  if(name==='project_provider_mission_live')return true;
  if(name==='project_org_accepted_assessment_visual_context')return nativeContext;
  if(name==='project_provider_request')return true;
  if(name==='project_org_package_capture_response')return settled;
  if(name==='project_provider_mission_stop')return true;
  throw Error('Unexpected RPC '+name);
 };
 const model=modules({
  '@/lib/missions/store':{rpc},
  '@/lib/providers':{getAvailableProviders:()=>[{name:'openai',listModels:async()=>{catalogs++;return['gpt-5.4'];}}]},
  '@/lib/orchestration/bounded-provider':{boundedProvider:()=>({
   post:async()=>{throw Error('Provider-controlled path does not reserve token counters');},
   responses:{create:async request=>{requests.push(request);return{id:'resp-settled-visual',status:'completed',output_text:JSON.stringify(f.decision),output:[],usage:{total_tokens:123}};}}
  })}
 })('@/lib/missions/model').missionModel;
 return{run:(visual=f.visual,format='comparison_visual')=>model({mission:f.mission,job:f.job},'Independent review','Independent assessment:\nComplete unchanged candidate','none',format,visual),requests,events,catalogs:()=>catalogs};
}

test('existing single provider comparison transmits all six images and authenticates their hash in the settled request',async()=>{
 const f=fixture(),native=modelFixture(f),result=await native.run();
 assert.equal(native.requests.length,1);assert.equal(native.catalogs(),1);
 const request=native.requests[0],parts=request.input[0].content;
 assert.equal(parts.filter(part=>part.type==='input_image').length,6);
 assert.equal(request.text.format.name,'mission_review_comparison_visual');
 const expected=createHash('sha256').update(JSON.stringify(request)).digest('hex');
 assert.equal(result.visualReviewReceipt.requestHash,expected);assert.equal(result.visualReviewReceipt.providerReceipt,'resp-settled-visual');
 assert.deepEqual(clone(result.visualReviewReceipt.imageHashes),f.receipt.imageHashes);
 const saved=native.events.find(event=>event.name==='project_org_package_capture_response');
 assert.equal(saved.args.p_hash,expected);assert.equal(saved.args.p_receipt,'resp-settled-visual');assert.equal(saved.args.p_response.text,JSON.stringify(f.decision));
 assert.deepEqual(clone(saved.args.p_response.visualInput),{authorizationId:f.context.authorizationId,manifestHash:digest(f.visual.manifest),imageHashes:f.receipt.imageHashes});
 const textOnly=modelFixture(f);await assert.rejects(textOnly.run(null,'comparison'),/restricted/);assert.equal(textOnly.requests.length,0);assert.equal(textOnly.catalogs(),0);
 for(const options of [{nativeContext:null},{nativeContext:{...f.context,authorizationId:uuid()}},{controlled:false}]){
  const denied=modelFixture(f,options);await assert.rejects(denied.run(),/authority|restricted/);assert.equal(denied.requests.length,0);assert.equal(denied.catalogs(),0);
 }
 const unsettled=modelFixture(f,{settled:false});await assert.rejects(unsettled.run(),/checkpoint could not be confirmed/);assert.equal(unsettled.requests.length,1);assert.equal(unsettled.events.filter(event=>event.name==='project_provider_mission_stop').length,1);
});

test('the one independent assessment review binds images and blocks material visual failures without a technical replay or repair child',async()=>{
 for(const outcome of ['pass','visual-failure','missing-receipt']){
  const f=fixture(),events=[];let captures=0,models=0;
  if(outcome==='visual-failure'){f.decision.visualReview.profiles[1].passed=false;f.decision.visualReview.profiles[1].findings='Board controls are invisible in the actual dark screenshot.';}
  const worker=modules({'@/lib/projects/preview':{verifyDeployedVisual:async()=>{captures++;return{manifest:f.visual.manifest,images:f.visual.images};}},'@/lib/missions/store':{readMission:async()=>({mission:f.mission,jobs:[f.compose,f.job]}),rpc:async(name,args)=>{events.push({name,args});if(name==='project_org_accepted_assessment_visual_context')return f.context;if(name==='commit_mission_work')return true;throw Error('Unexpected RPC '+name);}}})('@/lib/missions/worker');
  const execute=()=>worker.executeClaim({mission:f.mission,job:f.job},async(claim,instruction,input,tools,format,visual)=>{models++;assert.equal(claim.job.id,f.job.id);assert.equal(format,'comparison_visual');assert.equal(tools,'none');assert.match(instruction,/Inspect EVERY image/);assert.equal(visual.images.length,6);assert.equal(input.includes('base64'),false);return{text:JSON.stringify(f.decision),model:'independent',sources:[],calculations:[],...(outcome==='missing-receipt'?{}:{visualReviewReceipt:f.receipt})};});
  if(outcome==='missing-receipt'){await assert.rejects(execute(),/actual settled image request/);assert.equal(events.filter(event=>event.name==='commit_mission_work').length,0);}
  else{await execute();const saved=events.find(event=>event.name==='commit_mission_work').args;assert.equal(saved.p_mission_status,outcome==='pass'?'completed':'blocked');assert.equal(saved.p_result.visualReview.passed,outcome==='pass');assert.deepEqual(clone(saved.p_result.visualReviewReceipt),f.receipt);assert.equal(saved.p_children.length,0);assert.equal(boundary.boundAssessmentVisualReview(f.p,f.context,saved.p_result,f.job.id),outcome==='pass');}
  assert.equal(captures,1);assert.equal(models,1);
 }
});

test('final visual binding rejects foreign, missing, stale or altered receipts and survives database JSON key ordering',()=>{
 const f=fixture(),review=bindVisualReview({manifest:f.visual.manifest,manifestHash:digest(f.visual.manifest)},{...f.decision,verdict:'pass'},new Set(f.receipt.imageHashes));
 const result={visualAcceptance:f.visual.manifest,visualReview:review,visualReviewReceipt:f.receipt};
 const sorted=value=>Array.isArray(value)?value.map(sorted):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,sorted(value[key])])):value;
 assert.equal(boundary.boundAssessmentVisualReview(f.p,f.context,sorted(result),f.job.id),true);
 for(const changes of [{authorizationId:uuid()},{assignmentId:uuid()},{projectId:uuid()},{requestHash:'invalid'},{providerReceipt:''},{manifestHash:'d'.repeat(64)},{imageHashes:[...f.receipt.imageHashes].reverse()}])assert.equal(boundary.boundAssessmentVisualReview(f.p,f.context,{...result,visualReviewReceipt:{...f.receipt,...changes}},f.job.id),false);
 const wrong=clone(result);wrong.visualReview.profiles[0].reviewImageSha256='e'.repeat(64);assert.equal(boundary.boundAssessmentVisualReview(f.p,f.context,wrong,f.job.id),false);
});

test('review capture failures and missing native authority block before the paid comparison and retain bounded diagnostics',async()=>{
 for(const failure of ['authority','access','measurement']){
  const f=fixture();let models=0,captures=0;
  if(failure==='measurement'){f.visual.manifest.passed=false;f.visual.manifest.profiles[0].passed=false;f.visual.manifest.profiles[0].issues=[{code:'hidden',element:'#board',detail:'Invisible control'}];}
  const worker=modules({'@/lib/projects/preview':{verifyDeployedVisual:async()=>{captures++;if(failure==='access')throw Error('private-cookie-value');return{manifest:f.visual.manifest,images:f.visual.images};}},'@/lib/missions/store':{readMission:async()=>({mission:f.mission,jobs:[f.compose,f.job]}),rpc:async(name)=>{if(name==='project_org_accepted_assessment_visual_context')return failure==='authority'?null:f.context;throw Error('Unexpected RPC '+name);}}})('@/lib/missions/worker');
  await assert.rejects(worker.executeClaim({mission:f.mission,job:f.job},async()=>{models++;throw Error('No paid call expected');}),error=>{assert.doesNotMatch(error.message,/private-cookie/);if(failure==='measurement')assert.equal(error.partial.visualAcceptance.profiles[0].issues[0].element,'#board');return /authority|screenshots|visual evidence/.test(error.message);});
  assert.equal(models,0);assert.equal(captures,failure==='authority'?0:1);
 }
});
