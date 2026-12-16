import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';

// Exercise the real request transforms without a provider or a database. Start
// after browser schema validation, with a synthetic already-bound contract.
const source=path=>readFileSync(path,'utf8').replace(/^import .*$/gm,'').replaceAll('export ','');
const contractSource=source('lib/projects/contract.ts');
const api=new Function('createHash','browserContract',stripTypeScriptTypes([
 contractSource.slice(contractSource.indexOf('function canonical'),contractSource.indexOf('function validateProjectPlan')),
 source('lib/missions/development-package-evidence.ts'),source('lib/projects/game-evidence.ts')
].join('\n'))+';return {digest,encodeDevelopmentPackageEvidence,nativePackageJsonText,projectAssessmentEvidence,assessmentRequestEvidence,jsonbTextSize}')(createHash,{parse:value=>value});
const {digest,encodeDevelopmentPackageEvidence:encode,nativePackageJsonText,projectAssessmentEvidence:assess,assessmentRequestEvidence:restore,jsonbTextSize}=api;
const bytes=value=>JSON.stringify(value).length;
const pad=(value,n)=>{const obj={...value,notes:''};obj.notes='x'.repeat(n-bytes(obj));return obj;};
const head='a'.repeat(40),scopeHash='d'.repeat(64),projectId='12345678-0000-4000-8000-123456789abc',taskId='12345678-0000-4000-8000-123456789abd';
function fixture(){
 const scenarios=[0,1,2].map(i=>({name:'check-'+i,steps:Array.from({length:30},(_,j)=>({action:'expectText',selector:'#row-'+j,value:'Expected '+i}))}));
 const contract={path:'/fixture',scenarios},contractHash=digest(contract);
 const rules=pad({game:{id:'fixture'}},6800);
 const game=pad({rules,acceptance:{scenarios:scenarios.map(s=>({id:s.name,steps:s.steps,kind:'browser'}))}},21000);
 const work=pad({milestone:{contract}},7300);
 const objective='x'.repeat(3250)+'\nDIRECTOR WORK PACKAGE (within approved milestone):\n'+nativePackageJsonText(work);
 const projectEvidence=pad({approvedScopeHash:scopeHash,approvedMilestone:{browserContractHash:contractHash},gameContract:game},25000);
 const projectAcceptance={projectId,contractHash,headSha:head,passed:true,checks:scenarios.map(s=>({name:s.name,passed:true,detail:'Pass'}))};
 const visualReview={...projectAcceptance,manifestHash:digest('manifest'),previousHeadSha:'b'.repeat(40),
  profiles:['mobile-390-light','mobile-390-dark','mobile-430-light','mobile-430-dark','desktop-light','desktop-dark'].map(id=>({
   id,passed:true,screenshotSha256:digest(id),reviewImageSha256:digest(id+'review'),previousScreenshotSha256:digest(id+'previous'),
   findings:id+' visible '.repeat(45),comparison:{regression:false,findings:id+' unchanged'.repeat(40)}}))};
 const pr='https://github.com/example/fixture/pull/42';
 const changedFiles=[6000,2900,1500,1100,500].map((n,i)=>({path:'app/fixture/'+i+'.ts',status:'added',patch:'+'+String(i).repeat(n-1)}));
 const verification={pullRequest:pr,draft:true,observedHeadSha:head,testedHeadSha:head,reviewedHeadSha:head,projectAcceptance,visualReview,changedFiles};
 const receipt={outcome:'READY',pr_url:pr,tested_head_sha:head,reviewed_head_sha:head,...structuredClone({projectAcceptance,visualReview})};
 const data={objective,projectPhase:'development',assignment:'x'.repeat(350),projectEvidence,evidence:[{key:'implement',instruction:'x'.repeat(790),
  result:{external:{prUrl:pr,receipt},verification,output:'x'.repeat(1800)}}]};
 const run={kind:'development',binding:{projectId,scopeHash,contractHash},outcome:{taskId,head,verification}};
 const p={id:projectId,approved_hash:scopeHash,verified_sha:head,spec:{game,finalContract:contract},preview:pad({headSha:head,browserAcceptance:projectAcceptance},3500)};
 return {data,run,p};
}

test('writer uses whole verified patch references only on overflow and reviewer receives all source and findings',()=>{
 const {data}=fixture(),before=structuredClone(data);
 const review=encode(data,'development'),writer=encode(data,'development',48000);
 assert.ok(bytes(review)>48000&&bytes(review)+16000<96000);
 assert.ok(bytes(writer)<=48000);
 const result=writer.evidence[0].result,proof=result.verification,original=data.evidence[0].result.verification;
 assert.equal(result.external.receipt.visualReviewRef,'evidence[0].result.verification.visualReview');
 assert.deepEqual(proof.visualReview,original.visualReview);
 assert.deepEqual(proof.projectAcceptance,original.projectAcceptance);
 assert.deepEqual(review.evidence[0].result.verification,original);
 assert.ok(proof.changedFiles.some(f=>f.patchRef));
 for(const [i,file] of proof.changedFiles.entries()){
  const source=original.changedFiles[i];
  if(file.patchRef)assert.deepEqual(file.patchRef,{headSha:head,path:source.path,pullRequest:original.pullRequest,
   sha256:createHash('sha256').update(source.patch).digest('hex'),bytes:Buffer.byteLength(source.patch)});
  else assert.deepEqual(file,source);
 }
 assert.deepEqual(data,before);
});
test('changed receipt, wrong head, spoofed references and oversized source remain fail-closed',()=>{
 for(const mutate of [
  r=>{r.external.receipt.visualReview.profiles[0].findings='unique finding';},
  r=>{r.external.receipt.reviewed_head_sha='c'.repeat(40);},
  r=>{r.external.receipt.projectAcceptanceRef='evidence[0].result.verification.projectAcceptance';},
  r=>{r.verification.changedFiles[0].patch+='!';}
 ]){
  const {data}=fixture(),result=data.evidence[0].result;mutate(result);
  const writer=encode(data,'development',48000);
  assert.ok(bytes(writer)>48000);
  assert.deepEqual(writer.evidence[0].result.verification,result.verification);
  if(result.external.receipt.visualReview.profiles[0].findings==='unique finding')assert.deepEqual(writer.evidence[0].result.external.receipt.visualReview,result.external.receipt.visualReview);
 }
});
test('assessment resolves the exact saved review only on overflow and preserves all release bindings',async()=>{
 const {p,run}=fixture(),before=structuredClone(run);
 const stored=assess(p,[],run.outcome);
 assert.ok(stored.visualReviewRef&&jsonbTextSize(stored)<=29000);
 const expanded=await restore(stored,projectId,async id=>{assert.equal(id,projectId);return [run];});
 assert.ok(bytes(expanded)+6500<=48000);
 assert.deepEqual(expanded.finalIntegratedEvidence.verification.visualReview,run.outcome.verification.visualReview);
 assert.deepEqual(expanded.preview,p.preview);
 assert.deepEqual(expanded.gameRules,p.spec.game.rules);
 assert.equal(expanded.visualReviewRef,undefined);
 assert.deepEqual(run,before);
 const changed=structuredClone(run);changed.outcome.verification.visualReview.profiles[0].comparison.findings+='!';
 for(const rows of [[],[run,run],[changed],[{...run,binding:{...run.binding,scopeHash:'other'}}]])
  await assert.rejects(restore(stored,projectId,async()=>rows),/missing, ambiguous or changed/);
 await assert.rejects(restore(stored,'other',async()=>assert.fail()),/not bound/);
 const small=assess({...p,preview:null},[],{...run.outcome,verification:{...run.outcome.verification,visualReview:undefined}});
 assert.equal(await restore(small,projectId,async()=>assert.fail()),small);
 assert.throws(()=>assess({...p,preview:{extra:'!'.repeat(26000)}},[],run.outcome),/exceed/);
});
