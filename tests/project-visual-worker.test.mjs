import test from 'node:test';
import assert from 'node:assert/strict';
import {modules} from './helpers/load-project-modules.mjs';
import {VISUAL_PROFILES,visualManifest,bindVisualReview} from '../scripts/project-visual-check.mjs';
const id='12345678-1234-4234-8234-123456789abc',head='a'.repeat(40),contract={path:'/pilot',scenarios:[{name:'State',steps:[{action:'expectText',selector:'#state',value:'Ready'}]}]};
const load=modules(),hash=load('@/lib/projects/contract').digest(contract);
const p={id,verified_sha:head,approved_hash:'f'.repeat(64),spec:{finalContract:contract,milestones:[],requirements:[]},preview:{url:'https://pilot-abcdef123.vercel.app/pilot',headSha:head,deploymentId:12,statusId:14,browserAcceptance:{passed:true,headSha:head,contractHash:hash,deploymentId:12,statusId:14,url:'https://pilot-abcdef123.vercel.app/pilot'}}};
const captures=VISUAL_PROFILES.map(profile=>({...profile,passed:true,issues:[],controlsInspected:1,image:Buffer.from([255,216,255,217])}));
const manifest=()=>visualManifest({projectId:id,headSha:head,contractHash:hash,deploymentId:12,statusId:14,url:p.preview.url},captures);
const native=()=>bindVisualReview({manifest:{...manifest(),profiles:manifest().profiles.map(profile=>({...profile,screenshot:{...profile.screenshot,sha256:'c'.repeat(64)}}))},manifestHash:'d'.repeat(64)},{verdict:'pass',visualReview:{headSha:head,profiles:VISUAL_PROFILES.map(profile=>({id:profile.id,passed:true,findings:'Controlled source receipt fixture',comparison:null}))}},new Set(['c'.repeat(64)]));
test('native review and deployed captures bind separate exact domains and every required profile',()=>{
 const {boundVisualReview,boundDeployedVisual}=load('@/lib/projects/visual-acceptance'),review=native(),deployed=manifest();assert.equal(boundVisualReview(p,review),true);assert.equal(boundDeployedVisual(p,deployed),true);assert.notEqual(review.profiles[0].screenshotSha256,deployed.profiles[0].screenshot.sha256,'Distinct local and deployed images need not have equal hashes');
 for(const change of [{projectId:'foreign'},{headSha:'e'.repeat(40)},{contractHash:'e'.repeat(64)},{manifestHash:'invalid'},{passed:false},{profiles:review.profiles.slice(1)},{profiles:review.profiles.map((v,i)=>i===1?review.profiles[0]:v)},{profiles:review.profiles.map(v=>({...v,reviewImageSha256:'invalid'}))}])assert.equal(boundVisualReview(p,{...review,...change}),false);
 for(const change of [{projectId:'foreign'},{headSha:'e'.repeat(40)},{contractHash:'e'.repeat(64)},{deploymentId:13},{statusId:15},{url:p.preview.url+'?other=1'},{profiles:deployed.profiles.slice(1)},{profiles:deployed.profiles.map((v,i)=>i===1?deployed.profiles[0]:v)},{profiles:deployed.profiles.map(v=>({...v,width:777}))},{profiles:deployed.profiles.map(v=>({...v,screenshot:{...v.screenshot,sha256:'invalid'}}))}])assert.equal(boundDeployedVisual(p,{...deployed,...change}),false);
});
test('saved exact visual evidence avoids replay; failed fresh visual-only capture preserves old receipt and blocks without paid review',async()=>{
 let fresh=0,returned=manifest();const {projectVisualAcceptance}=modules({'@/lib/projects/preview':{verifyDeployedVisual:async(preview,c,pid)=>{fresh++;assert.equal(preview,p.preview);assert.equal(c,contract);assert.equal(pid,id);return{manifest:returned,images:[{data:Buffer.from('not database JSON')}]};}}})('@/lib/projects/visual-acceptance');
 const saved={...p,preview:{...p.preview,browserAcceptance:{...p.preview.browserAcceptance,visualAcceptance:manifest()}}};assert.equal((await projectVisualAcceptance(saved,{visualReview:native()})).passed,true);assert.equal(fresh,0);
 const old=structuredClone(p.preview.browserAcceptance);returned=manifest();returned.passed=false;returned.profiles[0].passed=false;returned.profiles[0].issues=[{code:'undiscernible-control',element:'#board',detail:'No visible fill or border'}];const failure=await projectVisualAcceptance(p,{visualReview:native()});assert.equal(failure.passed,false);assert.match(failure.detail,/#board/);assert.equal(fresh,1);assert.deepEqual(p.preview.browserAcceptance,old);assert.equal(JSON.stringify(failure).includes('not database JSON'),false);
 returned=manifest();assert.equal((await projectVisualAcceptance(p,{})).passed,false,'Heuristic pass cannot substitute for independent screenshot review');assert.equal((await projectVisualAcceptance(p,{visualReview:native()})).passed,true);
});
test('assessment evidence retains authenticated native visual review instead of dropping its provenance',()=>{
 const {projectAssessmentEvidence}=load('@/lib/projects/game-evidence'),review=native();const result=projectAssessmentEvidence(p,[],{head,taskId:'task',verification:{observedHeadSha:head,testedHeadSha:head,reviewedHeadSha:head,visualReview:review,changedFiles:[]}});assert.deepEqual(JSON.parse(JSON.stringify(result.finalIntegratedEvidence.verification.visualReview)),review);
 const {jsonbTextSize}=load('@/lib/projects/game-evidence'),visual=length=>projectAssessmentEvidence(p,[],null,{detail:'x'.repeat(length)}),room=29000-jsonbTextSize(visual(0));
 assert.equal(jsonbTextSize(visual(room)),29000);
 assert.throws(()=>visual(room+1),error=>/assessment envelope/.test(error.message)&&error.chars===29001&&error.limit===29000,'New visual evidence cannot exceed the envelope of the finished work');
});

test('protected Preview capture failures return bounded missing evidence rather than throwing',async()=>{
 class PreviewAccessUnavailable extends Error{}
 const {projectVisualAcceptance}=modules({'@/lib/projects/preview':{PreviewAccessUnavailable,verifyDeployedVisual:async()=>{throw new PreviewAccessUnavailable('private token');}}})('@/lib/projects/visual-acceptance');
 const result=await projectVisualAcceptance(p,{visualReview:native()});assert.equal(result.passed,false);assert.equal(result.visualAcceptance,null);assert.match(result.detail,/authenticated acceptance connection/);assert.doesNotMatch(result.detail,/private token/);
});
test('incremental deployed capture: pending waits and an exhausted infrastructure bound is never a visual failure',async()=>{
 const fresh={...p,preview:{...p.preview,browserAcceptance:undefined}};
 const queue=[{state:'pending',reason:'network',detail:'Deployed acceptance in progress: 2 of 12 units complete; infrastructure fault network (net::ERR_CONNECTION_RESET), retrying on a later tick.'},{state:'unavailable',reason:'network',detail:'Deployed acceptance unit control:mobile-390-light stayed inconclusive after 4 attempts: network'}];
 const {projectVisualAcceptance}=modules({'@/lib/projects/preview':{PreviewAccessUnavailable:class extends Error{},advanceDeployedVisual:async()=>queue.shift()}})('@/lib/projects/visual-acceptance');
 const waiting=await projectVisualAcceptance(fresh,{visualReview:native()});
 assert.equal(waiting.passed,false);assert.equal(waiting.waiting,true);assert.match(waiting.detail,/bounded steps/);
 const stopped=await projectVisualAcceptance(fresh,{visualReview:native()});
 assert.equal(stopped.passed,false);assert.equal(stopped.waiting,undefined);assert.deepEqual(stopped.infrastructure,{kind:'deployed_acceptance_infrastructure',reason:'network'});
 assert.match(stopped.detail,/no visual failure was found/);assert.doesNotMatch(stopped.detail,/Actual deployed visual acceptance failed/);
});
