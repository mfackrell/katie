// Qualification of a known historical defect, never application acceptance or
// permission to repair it. Production verifier, candidate and thresholds stay intact.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {parseProjectContext} from '../../scripts/project-context.mjs';
import {VISUAL_PROFILES,readVisualEvidence,visualHash} from '../../scripts/project-visual-check.mjs';
import {remedyFor} from '../../scripts/project-perception.mjs';
export const historicalTask4a=Object.freeze({headSha:'1d51f2fa7f95fec1cb8c777c0525402e05f34f8e',treeSha:'26869fb977fd29b4f96652b9de3d47e0f0e0ffeb',projectId:'6d1c29f1-b31e-47a5-aabb-cbcf1326f388',contractHash:'e8b08da72779ae0d7e864ed57c5ecc76b03d1fce6ddc9e14815e9c4c3dff332e'});
export function qualifyTask4aVisualRejection({context,report,evidence,exitCode,headSha,treeSha,status,log}){
 const expected=historicalTask4a,manifest=evidence.manifest;
 assert.equal(exitCode,1,'The actual verifier must reject this candidate');assert.equal(headSha,expected.headSha);assert.equal(treeSha,expected.treeSha);assert.equal(status,'','Historical source must remain unchanged');
 assert.equal(context.projectId,expected.projectId);assert.equal(context.contractHash,expected.contractHash);
 assert.equal(report.version,1);assert.equal(report.passed,false);assert.equal(manifest.version,1);assert.equal(manifest.passed,false);assert.equal(manifest.independentReviewRequired,true);assert.equal(manifest.previousHeadSha,undefined);
 for(const key of ['headSha','projectId','contractHash']){assert.equal(report[key],expected[key]);assert.equal(manifest[key],expected[key]);}
 assert.equal(evidence.manifestHash,visualHash(JSON.stringify(manifest)));assert.equal(evidence.images.length,6);assert.equal(manifest.profiles.length,6);
 const failures=[];
 for(const [index,profile]of manifest.profiles.entries()){
  const required=VISUAL_PROFILES[index];for(const [key,value]of Object.entries(required))assert.equal(profile[key],value);
  // The reviewer's picture is the sheet that holds this capture; without a sheet it is the capture itself.
  assert.equal(profile.controlsInspected,1);assert.equal(evidence.images[index].sha256,(profile.reviewScreenshot??profile.screenshot).sha256);
  if(required.isMobile){assert.equal(profile.passed,false);assert.equal(profile.issues.length,1);const issue=profile.issues[0];assert.equal(issue.code,'control-size');assert.equal(issue.element,'#task4a-change');const size=issue.detail.match(/^Control is (\d+)×24px; 44px minimum for this viewport\.$/);assert.ok(size&&Number(size[1])>=44,'Only the known 24px mobile target defect is expected');failures.push({profile:profile.id,...issue});}
  else{assert.equal(profile.passed,true);assert.deepEqual(profile.issues,[]);}
 }
 assert.deepEqual(report.checks.map(c=>c.name),context.contract.scenarios.map(s=>s.name));assert.equal(report.checks.length,3);
 const captureDetail=('Rendered visual acceptance failed: '+failures.map(f=>f.profile+' '+f.element+': '+f.detail).join('; ')).slice(0,1900);
 // The scenario matrix also turns every phone sideways; the same single finding,
 // made in every mobile profile, is reported once for that profile set.
 assert.equal(new Set(failures.map(f=>f.detail)).size,1,'The known defect must measure the same in every mobile profile');
 // The matrix names an operated contract target by its approved selector.
 const matrixDetail=name=>'Rendered visual acceptance failed: all mobile profiles: '+name+': '+failures[0].detail+' '+remedyFor(failures[0].code);
 for(const [index,check]of report.checks.entries()){
  assert.equal(check.passed,false);
  const operated=context.contract.scenarios[index].steps.filter(step=>step.action==='click'||step.action==='fill').map(step=>step.selector);
  const allowed=index===0?[captureDetail]:[failures[0].element,...operated].map(matrixDetail);
  assert.ok(allowed.includes(check.detail),'Unexpected browser or functional failure cannot qualify: '+String(check.detail).slice(0,300));
 }
 const totals=log.match(/Node totals for successful files: (\{[^\n]+\}); 0 failed files\/suites\./)?.[1];assert.ok(totals,'Historical technical suite must actually pass');const count=JSON.parse(totals);assert.ok(count.tests>0&&count.passed===count.tests);for(const key of ['failed','cancelled','skipped','todo'])assert.equal(count[key],0);
 assert.match(log,/Vitest: \d+ files, \d+ passed, 0 failed\/skipped\/todo\./);assert.match(log,/Smoke check passed with status 200 at http:\/\/127\.0\.0\.1:3100\/\./);assert.ok(log.trim().endsWith('Approved integrated browser acceptance failed'),'Unexpected verifier exit cannot qualify');
 return{version:1,qualification:'historical-candidate-visual-rejection',qualified:true,candidateAccepted:false,...expected,technicalChecks:'passed',visualAcceptance:'failed',manifestHash:evidence.manifestHash,failures};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{const args=process.argv.slice(2);assert.equal(args.length,8);assert.deepEqual(args.filter((_,i)=>i%2===0),['--request','--report','--log','--exit']);
  const context=parseProjectContext(readFileSync(args[1],'utf8'));assert.ok(context);const report=JSON.parse(readFileSync(args[3],'utf8')),log=readFileSync(args[5],'utf8');
  const evidence=readVisualEvidence(join(dirname(args[3]),'project-visual-'+historicalTask4a.headSha),historicalTask4a);
  const git=(...a)=>execFileSync('git',a,{encoding:'utf8',stdio:'pipe'}).trim();
  const result=qualifyTask4aVisualRejection({context,report,evidence,log,exitCode:Number(args[7]),headSha:git('rev-parse','HEAD'),treeSha:git('rev-parse','HEAD^{tree}'),status:git('status','--porcelain')});
  writeFileSync(join(dirname(args[3]),'task4a-visual-rejection.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
 }catch(error){console.error('Historical visual-rejection qualification failed: '+String(error.message).slice(0,1000));process.exitCode=1;}
}
