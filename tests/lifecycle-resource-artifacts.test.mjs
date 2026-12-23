import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,readdirSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import sharp from 'sharp';
import chromium from '@sparticuz/chromium';
import {runVisualChecks,composeReviewSheets} from '../scripts/project-browser-engine.mjs';
import {VISUAL_PROFILES,visualManifest,saveVisualEvidence,readVisualEvidence,visualHash} from '../scripts/project-visual-check.mjs';
import {compactNativeEvidence} from '../scripts/benchmark/native-development-lifecycle.mjs';
import {stageNativeVisualRecovery,restoreNativeVisualEvidence} from '../scripts/benchmark/native-visual-recovery.mjs';
import {archiveNativeVisualEvidence,readRecoveryArtifact,installRecoveryGithubFixture} from './helpers/native-recovery-artifacts.mjs';
import {githubTransport} from './helpers/lifecycle-qualification-adapters.mjs';

test('resource-shortage recovery restores actual failed screenshot bytes after the old runtime is deleted',{timeout:90000},async t=>{
 const root=mkdtempSync(join(tmpdir(),'resource-visual-artifacts-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const runtime=join(root,'old-runtime'),next=join(root,'new-runtime'),bin=join(root,'bin');for(const dir of [runtime,next,bin])mkdirSync(dir);
 const html='<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:24px;background:white;color:black;font:16px sans-serif}button{width:12px;height:12px;background:white;color:black;border:1px solid black;padding:0}</style></head><body><h1>Repair pending</h1><button aria-label="Continue">x</button></body></html>';
 const server=createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end(html);});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 let captures;try{captures=await runVisualChecks({path:'/',scenarios:[{name:'Visible candidate',steps:[{action:'expectVisible',selector:'h1'}]}]},'http://127.0.0.1:'+server.address().port,{timeout:60000});}finally{await new Promise(resolve=>server.close(resolve));}
 assert.deepEqual(captures.map(p=>p.id),VISUAL_PROFILES.map(p=>p.id));
 for(const p of captures){assert.equal(p.passed,false);assert.ok(p.issues.some(i=>i.code==='control-size'));assert.ok(Buffer.isBuffer(p.image)&&p.image.length>1000);assert.equal(p.image.readUInt16BE(0),0xffd8);}
 // As the verifier writes it: with the sheet that the reviewer gets of each profile, and the pictures the sheet is made of.
 const turned=await Promise.all(captures.slice(0,4).map(async p=>({profile:p.id+'-landscape',opening:await sharp(p.image).rotate(90).jpeg().toBuffer(),ends:[]})));
 const {sheets}=await composeReviewSheets(await chromium.executablePath(),[...captures.map(p=>({profile:p.id,opening:null,ends:[{scenario:0,name:'Visible candidate',image:p.image}]})),...turned],captures);
 assert.deepEqual(sheets.map(sheet=>sheet?.panels.length),[2,2,2,2,1,1]);captures.forEach((p,i)=>{p.sheet=sheets[i];});
 const head='a'.repeat(40),projectId='11111111-1111-4111-8111-111111111111',contractHash='c'.repeat(64),identity={headSha:head,projectId,contractHash};
 const directory=join(runtime,'native-visual-'+head+'-ABC123');saveVisualEvidence(directory,visualManifest(identity,captures),captures);
 const evidence=readVisualEvidence(directory,identity),expected=Object.fromEntries(readdirSync(directory).map(name=>[name,visualHash(readFileSync(join(directory,name)))]));
 const verification={head,passed:false,detail:'Actual rendered controls are too small; repair remains pending.',visualEvidence:{headSha:head,manifestHash:evidence.manifestHash,passed:false,profiles:evidence.manifest.profiles.map(p=>({id:p.id,passed:p.passed,issues:p.issues,screenshot:p.screenshot}))}};
 const run={id:131,run_attempt:1,status:'completed',conclusion:'failure',event:'issues',path:'.github/workflows/autonomous-development.yml',head_branch:'main',head_sha:'d'.repeat(40),repository:{full_name:'mfackrell/katie'},head_repository:{full_name:'mfackrell/katie'}};
 const record={runId:'131',runAttempt:'1',completedCheckpointSha:head,projectId,approvedScope:{contractHash},phase:'repair',lastCompleted:{verification:compactNativeEvidence(verification,'detail'),adaptiveRepair:{version:2,candidateHead:head,nextAction:'repair',iteration:0}}};
 stageNativeVisualRecovery({record,verification,temporaryRoot:runtime});
 const extra=join(runtime,'native-recovery-visual-evidence','native-visual-'+head+'-ABC123','other.jpg');writeFileSync(extra,'x');await assert.rejects(()=>archiveNativeVisualEvidence(runtime,root,run),/exact checkpoint image set/);rmSync(extra);
 const visualArtifact=await archiveNativeVisualEvidence(runtime,root,run),diagnostics=Buffer.from('Separate retained diagnostic transport fixture');
 const diagnosticArtifact={id:1,name:'native-execution-diagnostics',expired:false,size_in_bytes:diagnostics.length,workflow_run:{id:run.id,head_sha:run.head_sha}};
 assert.notEqual(visualArtifact.id,diagnosticArtifact.id);assert.equal(visualArtifact.name,'native-recovery-visual-evidence');
 writeFileSync(join(root,'artifact.zip'),diagnostics);writeFileSync(join(root,'workflow.json'),JSON.stringify(run));writeFileSync(join(root,'artifacts.json'),JSON.stringify({total_count:2,artifacts:[diagnosticArtifact,visualArtifact]}));
 installRecoveryGithubFixture(bin,root);rmSync(runtime,{recursive:true});assert.equal(existsSync(runtime),false);
 const requests=[],github=async(path,binary=false)=>{requests.push(path);const bytes=execFileSync(join(bin,'gh'),['api',path],{stdio:['ignore','pipe','pipe']});return binary?bytes:JSON.parse(bytes.toString('utf8'));};
 const restored=await restoreNativeVisualEvidence({github,repository:'mfackrell/katie',run,record,verification,temporaryRoot:next});
 assert.deepEqual(requests,['/repos/mfackrell/katie/actions/runs/131/artifacts?per_page=100','/repos/mfackrell/katie/actions/artifacts/'+visualArtifact.id+'/zip']);
 assert.deepEqual(restored.evidence.manifest,evidence.manifest);assert.equal(restored.evidence.manifest.passed,false);
 assert.deepEqual(Object.fromEntries(readdirSync(restored.directory).map(name=>[name,visualHash(readFileSync(join(restored.directory,name)))])),expected);
 assert.deepEqual(readRecoveryArtifact(root,'/repos/mfackrell/katie/actions/artifacts/1/zip',true),diagnostics);
 assert.throws(()=>readRecoveryArtifact(root,'/repos/mfackrell/katie/actions/artifacts/999/zip',true),/Unknown/);
 await assert.rejects(()=>restoreNativeVisualEvidence({github:()=>assert.fail('Changed candidate must not fetch artifacts'),repository:'mfackrell/katie',run,record,verification:{...verification,head:'b'.repeat(40)},temporaryRoot:next}),/NATIVE_VISUAL_RECOVERY_DENIED/);
});

test('resource lifecycle archives the real staged subset before destroying the failed runner',()=>{
 const source=readFileSync('tests/helpers/qualify-resource-lifecycle.mjs','utf8');
 const archive=source.indexOf('await archiveNativeVisualEvidence(first.runtime,root,workflow)'),remove=source.indexOf('rmSync(first.runtime');
 assert.ok(archive>=0&&remove>archive,'Archive existing screenshots before deleting the original runtime');
 assert.match(source,/import\s*\{[^}]*archiveNativeVisualEvidence[^}]*\}\s*from ['"]\.\/native-recovery-artifacts\.mjs['"]/);
 assert.match(source.slice(archive,remove),/total_count:2,artifacts:\[\{[\s\S]*?\},visualArtifact\]/);
 assert.match(readFileSync('tests/helpers/qualify-lifecycle-continuation.mjs','utf8'),/installRecoveryGithubFixture\(bin,root\)/);
});

// Both the existing dispatcher adapter and the actual host gh executable must
// see exactly the same earlier WIP and latest rejected-run bytes.
test('retained owner continuation fixture exposes both immutable runs and exact latest job logs through both existing transports',async t=>{
 const root=mkdtempSync(join(tmpdir(),'retained-owner-transport-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const history=join(root,'retained-runs','131'),bin=join(root,'bin');mkdirSync(history,{recursive:true});mkdirSync(bin);
 const prefix='/repos/mfackrell/katie/actions/';
 const save=(dir,id,artifactId,body)=>{
  const workflow={id,head_sha:String(id%10).repeat(40)};
  writeFileSync(join(dir,'workflow.json'),JSON.stringify(workflow));writeFileSync(join(dir,'artifact.zip'),body);
  writeFileSync(join(dir,'artifacts.json'),JSON.stringify({total_count:1,artifacts:[{id:artifactId,name:'native-execution-diagnostics',size_in_bytes:body.length,workflow_run:{id,head_sha:workflow.head_sha}}]}));
 };
 const earlier=Buffer.from('earlier immutable checkpoint bytes'),latest=Buffer.from('latest rejected checkpoint bytes'),logs=Buffer.from('NATIVE_GATEWAY_DENIAL_CODE NATIVE_WIP_CHECKPOINT_DENIED\n');
 save(history,131,301,earlier);save(root,132,302,latest);
 const jobs={total_count:1,jobs:[{id:403,run_id:132,name:'build',conclusion:'failure'}]};
 writeFileSync(join(root,'jobs.json'),JSON.stringify(jobs));writeFileSync(join(root,'job-403.log'),logs);
 installRecoveryGithubFixture(bin,root);
 const Github=githubTransport({fixture:{root},release:'a'.repeat(40),trace:[],issue:{}}),github=new Github();
 for(const [path,expected] of [['runs/131',{id:131,head_sha:'1'.repeat(40)}],['runs/132',{id:132,head_sha:'2'.repeat(40)}],['artifacts/301/zip',earlier],['artifacts/302/zip',latest],['runs/132/jobs?filter=all&per_page=100',jobs],['jobs/403/logs',logs]]){
  const bytes=execFileSync(join(bin,'gh'),['api',prefix+path],{stdio:['ignore','pipe','pipe']});
  assert.deepEqual(Buffer.isBuffer(expected)?bytes:JSON.parse(bytes.toString('utf8')),expected);
  assert.deepEqual((await github.request('GET '+prefix+path)).data,expected);
 }
 assert.throws(()=>readRecoveryArtifact(root,prefix+'jobs/404/logs',true),/Unknown/);
 save(root,132,301,latest);
 assert.throws(()=>readRecoveryArtifact(root,prefix+'artifacts/301/zip',true),/ambiguous/);
});

test('qualification compare transport derives package ancestry and complete delta from real Git',async t=>{
 const root=mkdtempSync(join(tmpdir(),'resource-compare-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const remote=join(root,'.git');
 const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
 git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
 writeFileSync(join(root,'base.txt'),'base\n');git('add','.');git('commit','-qm','baseline');
 const baseline=git('rev-parse','HEAD');
 writeFileSync(join(root,'implementation.txt'),'candidate\n');git('add','.');git('commit','-qm','candidate');
 const reviewedHeadSha=git('rev-parse','HEAD');
 const fixture={root,remote,baseline,completion:{reviewedHeadSha}};
 const Github=githubTransport({fixture,release:'a'.repeat(40),trace:[],issue:{}}),github=new Github();
 const compare=async()=> (await github.repos.compareCommitsWithBasehead({owner:'mfackrell',repo:'katie',basehead:fixture.baseline+'...'+fixture.completion.reviewedHeadSha})).data;
 const ahead=await compare();assert.equal(ahead.status,'ahead');assert.equal(ahead.merge_base_commit.sha,baseline);
 assert.equal(ahead.ahead_by,1);assert.equal(ahead.behind_by,0);assert.deepEqual(ahead.files.map(f=>[f.filename,f.status]),[['implementation.txt','added']]);
 git('checkout','-q','--detach',baseline);
 writeFileSync(join(root,'unrelated.txt'),'divergent\n');git('add','.');git('commit','-qm','divergent');
 fixture.baseline=git('rev-parse','HEAD');
 const divergent=await compare();assert.equal(divergent.status,'diverged');assert.equal(divergent.merge_base_commit.sha,baseline);
 assert.equal(divergent.ahead_by,1);assert.equal(divergent.behind_by,1);assert.deepEqual(divergent.files.map(f=>f.filename),['implementation.txt']);
});
