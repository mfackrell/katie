import test from 'node:test';
import assert from 'node:assert/strict';
import {executeSharedNativePhase} from '../scripts/benchmark/shared-native-phase.mjs';
import {executeNativeDevelopmentLifecycle} from '../scripts/benchmark/native-development-lifecycle.mjs';
import {VISUAL_PROFILES,assertVisualReviewAvailable} from '../scripts/project-visual-check.mjs';
const args={arm:'full',phase:'review',gateway:'http://127.0.0.1:43181/v1',bearer:'synthetic',model:'gpt-5.3-codex',home:'/tmp/synthetic',state:'/tmp/synthetic/.codex',root:'/work',prompt:'Inspect actual trusted captures.'};
test('existing SDK review request receives all6 local image inputs including repair comparisons',async()=>{
 let inputs=[],threads=0;class Codex{startThread(){threads++;return{runStreamed:async input=>{inputs.push(input);return{events:(async function*(){yield{type:'item.completed',item:{type:'agent_message',text:'PASS synthetic review'}};yield{type:'turn.completed'};})()};}};}}
 for(const prefix of ['', 'review-']){const reviewImages=VISUAL_PROFILES.map(p=>'/trusted/visual/'+prefix+p.id+'.jpg');await executeSharedNativePhase({...args,Codex,reviewImages});assert.deepEqual(inputs.at(-1),[{type:'text',text:args.prompt},...reviewImages.map(path=>({type:'local_image',path}))]);}
 assert.equal(threads,2);for(const reviewImages of [['/tmp/arbitrary.jpg'],VISUAL_PROFILES.map(p=>'https://remote.test/'+p.id+'.jpg'),VISUAL_PROFILES.map(p=>'/trusted/visual/'+p.id+'.jpg').slice(0,5)])await assert.rejects(executeSharedNativePhase({...args,Codex,reviewImages}),/VISUAL_INPUT_INVALID/);
 await assert.rejects(executeSharedNativePhase({...args,Codex,phase:'implementation',reviewImages:VISUAL_PROFILES.map(p=>'/trusted/visual/'+p.id+'.jpg')}),/VISUAL_INPUT_INVALID/);assert.equal(threads,2);
});
// Changed deliberately: a resumed candidate is verified again first (no model call); without trusted captures it still cannot spend.
test('resumed review and final-review cannot spend before trusted captures are available',async()=>{
 for(const phase of ['review','final-review']){let paid=0;const head='a'.repeat(40),verification={head,passed:true};const recovery={phase,completedCheckpointSha:head,lastCompleted:{verification,adaptiveRepair:{version:2,nextAction:phase,candidateHead:head,iteration:0}}};await assert.rejects(executeNativeDevelopmentLifecycle({recovery,runPhase:async p=>{assertVisualReviewAvailable(p,verification,null);paid++;},verifyCandidate:async h=>({head:h,passed:true}),commitCandidate:async()=>{throw Error('Unexpected implementation');}}),/VISUAL_CAPTURE_REQUIRED_BEFORE_REVIEW/);assert.equal(paid,0);}
});
