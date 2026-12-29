import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';

function evidence(){
 const head='a'.repeat(40),scope='b'.repeat(64),contract='c'.repeat(64),tree='d'.repeat(40);
 return {priorProject:{sourceProjectId:'original',acceptedOriginal:false,
  savedSpecification:{requirements:['Original rules remain authoritative'],finalContract:{scenarios:[{name:'Original game regression',steps:['retained step']}] }},
  technicalHistory:{kind:'prior-source-technical-history',sourceProjectId:'original',headSha:head,
   authorizesChild:false,acceptsChangedCode:false,reviewedScopeHash:scope,reviewedContractHash:contract,
   verificationDigest:'historical-digest',verification:{baseSha:'baseline',sourceTreeSha:tree,
    observedHeadSha:head,testedHeadSha:head,reviewedHeadSha:head,
    projectAcceptance:{version:1,passed:true,projectId:'original',headSha:head,contractHash:contract,
     checks:[{name:'Original game regression',passed:true,detail:'Duplicate rendered assertion prose'}]}},
   review:{kind:'successful-native-workflow',runId:'run',checks:{build:'success'}},
   workflowReceipt:{outcome:'READY',run_id:'run',checks:{build:'success'},tested_head_sha:head,
    findings:'OLD_STDOUT '.repeat(1000)}
  }},currentFinding:'The new mobile behavior remains unverified'};
}

test('research history transport preserves requirements and the receipt without repeated stdout',()=>{
 const input=evidence(),before=JSON.stringify(input);
 const {researchRecoveryEvidence}=modules()('@/lib/missions/research-evidence');
 const result=researchRecoveryEvidence(input,false),history=result.priorProject.technicalHistory;
 assert.equal(JSON.stringify(input),before,'Durable source is never mutated');
 assert.equal(JSON.stringify(result.priorProject.savedSpecification),JSON.stringify(input.priorProject.savedSpecification));
 assert.equal(result.currentFinding,input.currentFinding);
 assert.equal(result.priorProject.acceptedOriginal,false);
 assert.equal(history.authorizesChild,false);assert.equal(history.acceptsChangedCode,false);
 assert.deepEqual({...history.workflowReceipt},{outcome:'READY',run_id:'run',checks:{build:'success'},tested_head_sha:'a'.repeat(40)});
 assert.equal(history.review.kind,'successful-native-workflow');
 assert.equal(history.transportSummary.completeHistorySha256,createHash('sha256').update(JSON.stringify(input.priorProject.technicalHistory)).digest('hex'));
 assert.ok(!JSON.stringify(result).includes('OLD_STDOUT'));
 assert.ok(JSON.stringify(result).length<before.length);
});

test('mismatched heads, changed scope and failed historical checks retain complete evidence',()=>{
 const {researchRecoveryEvidence}=modules()('@/lib/missions/research-evidence');
 for(const mutate of [
  x=>{x.priorProject.technicalHistory.verification.reviewedHeadSha='changed';},
  x=>{x.priorProject.technicalHistory.reviewedContractHash='changed';},
  x=>{x.priorProject.technicalHistory.verification.projectAcceptance.checks[0].passed=false;},
  x=>{x.priorProject.technicalHistory.review.kind='another-review';},
  x=>{x.priorProject.technicalHistory.authorizesChild=true;},
 ]){
  const input=evidence();mutate(input);
  assert.equal(JSON.stringify(researchRecoveryEvidence(input,false)),JSON.stringify(input));
 }
});
