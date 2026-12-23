import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import chromium from '@sparticuz/chromium';
import {parseProjectContext} from '../scripts/project-context.mjs';
import {runScenarios,runScenarioMatrixReport,runVisualChecks,composeReviewSheets} from '../scripts/project-browser-engine.mjs';
import {visualManifest,saveVisualEvidence,readVisualEvidence,visualHash} from '../scripts/project-visual-check.mjs';
import {historicalTask4a,qualifyTask4aVisualRejection} from './helpers/qualify-task4a-visual-rejection.mjs';
const context=parseProjectContext(readFileSync('tests/fixtures/task4a-verifier-request.md','utf8'));
test('known small-target rejection qualifies the verifier without accepting the app; unrelated failures and tampered evidence do not',{timeout:90000},async()=>{
 // Controlled browser transport reproduces the measured107x24 target and saved
 // interactions. This is a unit fixture, not a substitute historical receipt.
 // Hosted CI separately runs the exact unchanged Git tree and full technical suite.
 const html='<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;background:#fff;color:#111;font:16px Arial}button{box-sizing:border-box;width:107px;height:24px;color:#111;background:#eee;border:1px solid #333}</style></head><body><main id="task4a-app"><p id="task4a-state">Initial state</p><button id="task4a-change" type="button" onclick="document.getElementById(\'task4a-state\').textContent=\'Changed state\'">Change state</button></main></body></html>';
 const server=createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end(html);});await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port,root=mkdtempSync(join(tmpdir(),'historical-negative-unit-'));
 try{
  const interaction=await runScenarios(context.contract,origin,{timeout:20000});assert.ok(interaction.every(c=>c.passed),'Previously accepted interaction checks still pass');
  const {checks,frames}=await runScenarioMatrixReport(context.contract,origin,{timeout:60000,frames:true}),profiles=await runVisualChecks(context.contract,origin,{timeout:60000});assert.ok(checks.every(c=>!c.passed),'Current visual criteria must prevent acceptance');
  const identity={projectId:historicalTask4a.projectId,headSha:historicalTask4a.headSha,contractHash:historicalTask4a.contractHash},manifest=visualManifest(identity,profiles);saveVisualEvidence(root,manifest,profiles);const evidence=readVisualEvidence(root,historicalTask4a);
  const failures=profiles.flatMap(p=>p.issues.map(i=>p.id+' '+i.element+': '+i.detail));checks[0]={...checks[0],passed:false,detail:'Rendered visual acceptance failed: '+failures.join('; ')};
  const report={version:1,projectId:historicalTask4a.projectId,headSha:historicalTask4a.headSha,contractHash:historicalTask4a.contractHash,passed:false,checks};
  const log='Node totals for successful files: {"tests":2,"passed":2,"failed":0,"cancelled":0,"skipped":0,"todo":0}; 0 failed files/suites.\nVitest: 1 files, 1 passed, 0 failed/skipped/todo.\nSmoke check passed with status 200 at http://127.0.0.1:3100/.\nApproved integrated browser acceptance failed\n';
  const args={context,report,evidence,exitCode:1,headSha:historicalTask4a.headSha,treeSha:historicalTask4a.treeSha,status:'',log};
  const result=qualifyTask4aVisualRejection(args);assert.equal(result.qualified,true);assert.equal(result.candidateAccepted,false);assert.equal(result.visualAcceptance,'failed');assert.equal(result.failures.length,4);
  for(const change of [{exitCode:0},{headSha:'a'.repeat(40)},{treeSha:'a'.repeat(40)},{status:' M app/page.tsx'},{log:'Isolated project CI failed'},{report:{...report,passed:true}},{report:{...report,checks:checks.slice(1)}},{report:{...report,checks:checks.map(c=>({...c,detail:'Browser timed out'}))}}])assert.throws(()=>qualifyTask4aVisualRejection({...args,...change}));
  for(const mutate of [m=>m.passed=true,m=>m.headSha='a'.repeat(40),m=>m.profiles.pop(),m=>m.profiles[0].issues[0].code='text-contrast',m=>m.profiles[0].issues[0].element='#different',m=>m.profiles[0].issues.push({code:'invisible-control',element:'#extra',detail:'Invisible'}),m=>{m.profiles[4].passed=false;m.profiles[4].issues=[{code:'control-size'}];}]){
   const changed=structuredClone(evidence);mutate(changed.manifest);changed.manifestHash=visualHash(JSON.stringify(changed.manifest));assert.throws(()=>qualifyTask4aVisualRejection({...args,evidence:changed}));
  }
  // As the verifier writes its evidence: the reviewer's picture of a profile is a sheet, and the candidate is refused for the same defect.
  const {sheets}=await composeReviewSheets(await chromium.executablePath(),frames,profiles),composed=profiles.map((profile,i)=>({...profile,sheet:sheets[i]})),directory=join(root,'with-sheets');
  saveVisualEvidence(directory,visualManifest(identity,composed),composed);const seen=readVisualEvidence(directory,historicalTask4a);
  assert.ok(seen.images.every((image,i)=>image.sha256!==seen.manifest.profiles[i].screenshot.sha256),'every picture of the reviewer is a sheet');
  assert.deepEqual(qualifyTask4aVisualRejection({...args,evidence:seen}).failures,result.failures);
  seen.images[0]={...seen.images[0],sha256:seen.manifest.profiles[0].screenshot.sha256};assert.throws(()=>qualifyTask4aVisualRejection({...args,evidence:seen}));
  writeFileSync(join(root,manifest.profiles[0].screenshot.file),Buffer.from('substituted screenshot'));assert.throws(()=>readVisualEvidence(root,historicalTask4a),/integrity/);rmSync(join(root,'manifest.json'));assert.throws(()=>readVisualEvidence(root,historicalTask4a));
 }finally{await new Promise(r=>server.close(r));rmSync(root,{recursive:true,force:true});}
});
