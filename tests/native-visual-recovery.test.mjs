import test from 'node:test';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,cpSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,basename} from 'node:path';
import {deflateRawSync} from 'node:zlib';
import {randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import sharp from 'sharp';
import {VISUAL_PROFILES,SHEET,sheetLayout,visualManifest,saveVisualEvidence,readVisualEvidence,createVisualComparison,bindVisualReview,visualHash,assertVisualReviewAvailable} from '../scripts/project-visual-check.mjs';
import {restoreNativeVisualEvidence,stageNativeVisualRecovery} from '../scripts/benchmark/native-visual-recovery.mjs';
import {compactNativeEvidence,executeNativeDevelopmentLifecycle} from '../scripts/benchmark/native-development-lifecycle.mjs';
import {sanitizeEvidence} from '../scripts/benchmark/native-execution-evidence.mjs';

// Synthetic GitHub transport only. JPEG capture/comparison, manifest binding,
// checkpoint compaction, restoration and resumed lifecycle use real code.
function zip(entries){
 const locals=[],centrals=[];let offset=0;
 for(const entry of entries){
  const name=Buffer.from(entry.name),body=entry.bytes??Buffer.from('fixture'),method=entry.method??8;
  const packed=method===0?body:deflateRawSync(body),local=Buffer.alloc(30),central=Buffer.alloc(46);
  local.writeUInt32LE(0x04034b50);local.writeUInt16LE(entry.flags??0,6);local.writeUInt16LE(method,8);
  local.writeUInt32LE(packed.length,18);local.writeUInt32LE(entry.unpacked??body.length,22);local.writeUInt16LE(name.length,26);
  central.writeUInt32LE(0x02014b50);central.writeUInt16LE(0x0314,4);central.writeUInt16LE(entry.flags??0,8);central.writeUInt16LE(method,10);
  central.writeUInt32LE(packed.length,20);central.writeUInt32LE(entry.unpacked??body.length,24);central.writeUInt16LE(name.length,28);
  central.writeUInt32LE(((entry.mode??0o100600)*65536)>>>0,38);central.writeUInt32LE(offset,42);
  locals.push(local,name,packed);centrals.push(central,name);offset+=local.length+name.length+packed.length;
 }
 const central=Buffer.concat(centrals),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(central.length,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...locals,central,end]);
}
// What a review sheet of the capture `p` is made of, as the browser check hands it over. Bytes after the end of a JPEG do not
// change the picture: `padding` makes every picture as large as the evidence allows.
const jpeg=async(width,height,background,padding=0)=>{const image=await sharp({create:{width,height,channels:3,background}}).jpeg().toBuffer();return padding?Buffer.concat([image,randomBytes(padding-image.length)]):image;};
async function sheet(p,padded,name){
 const {width,height}=p,turned={width:height,height:width},panels=[{label:`last screen of "${name}"`,width,height},...(p.isMobile?[{label:'landscape, as opened',...turned},{label:`landscape, last screen of "${name}"`,...turned}]:[])];
 for(const [i,panel] of panels.entries())panel.image=await jpeg(panel.width,panel.height,['#664422','#226644','#442266'][i],padded&&SHEET.maxPanelBytes);
 const layout=sheetLayout(p,[{width,height},...panels]);return{image:await jpeg(layout.width,layout.height,'#ffffff',padded&&SHEET.maxBytes),panels};
}
async function fixture(t,{comparison=false,action='review',passed=true,sheets=false,padded=false,name='Place a mark',issues=[{code:'control-size',element:'#button',detail:'Small target'}]}={}){
 const root=mkdtempSync(join(tmpdir(),'native-visual-recovery-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const head='a'.repeat(40),prior='b'.repeat(40),projectId='11111111-1111-4111-8111-111111111111',contractHash='c'.repeat(64);
 const identity={headSha:head,projectId,contractHash};
 const captures=await Promise.all(VISUAL_PROFILES.map(async p=>({...p,passed,issues:passed?[]:issues,image:await jpeg(p.width,p.height,'#224466',padded&&250_000),...(sheets?{sheet:await sheet(p,padded,name)}:{})})));
 const current=join(root,'source');saveVisualEvidence(current,visualManifest(identity,captures),captures);
 let evidence=readVisualEvidence(current,identity);
 if(comparison){const previous=join(root,'previous');saveVisualEvidence(previous,visualManifest({...identity,headSha:prior},captures),captures);evidence=await createVisualComparison(current,previous);}
 const verification={head,passed,detail:'Existing deterministic verification',visualEvidence:{headSha:head,manifestHash:evidence.manifestHash,passed,profiles:evidence.manifest.profiles.map(p=>({id:p.id,passed:p.passed,issues:p.issues,screenshot:p.screenshot}))}};
 const run={id:123,run_attempt:2,status:'completed',conclusion:'failure',event:'workflow_dispatch',path:'.github/workflows/autonomous-development.yml',head_branch:'main',repository:{full_name:'mfackrell/katie'},head_repository:{full_name:'mfackrell/katie'},head_sha:'d'.repeat(40)};
 const record={runId:'123',runAttempt:'2',completedCheckpointSha:head,projectId,approvedScope:{contractHash},phase:action,lastCompleted:{verification:compactNativeEvidence(verification,'detail'),adaptiveRepair:{version:2,candidateHead:head,nextAction:action,iteration:0}}};
 const prefix='native-visual-'+head+'-ABC123/',files=readdirSync(current).map(file=>({name:prefix+file,bytes:readFileSync(join(current,file))}));
 // The uploaded artifact may contain unrelated screenshots and other captures.
 files.push({name:'project-test-diagnostics-ABC123/standalone-rail/test.png',bytes:Buffer.from('unrelated diagnostic')});
 const artifact={id:456,name:'native-verification-screenshots',expired:false,size_in_bytes:zip(files).length,expires_at:'2099-01-01T00:00:00Z',workflow_run:{id:123,head_sha:run.head_sha}};
 let archive=zip(files),list={total_count:1,artifacts:[artifact]};const requests=[];
 const github=async(path,binary)=>{requests.push({path,binary});if(path==='/repos/mfackrell/katie/actions/runs/'+run.id+'/artifacts?per_page=100'&&!binary)return list;if(path==='/repos/mfackrell/katie/actions/artifacts/456/zip'&&binary)return archive;assert.fail('Unexpected endpoint '+path);};
 const options={github,repository:'mfackrell/katie',run,record,verification,temporaryRoot:root};
 return{root,head,prior,prefix,files,evidence,verification,run,record,artifact,requests,options,restore:()=>restoreNativeVisualEvidence(options),setArchive:value=>{archive=value;},setList:value=>{list=value;}};
}

test('fresh review restores the exact six images and only runs its unconsumed review phases',async t=>{
 const f=await fixture(t),restored=await f.restore();
 assert.match(basename(restored.directory),new RegExp('^native-visual-'+f.head+'-[A-Za-z0-9]{6}$'));
 assert.deepEqual(restored.evidence.manifest,f.evidence.manifest);assert.equal(readdirSync(restored.directory).length,7);
 for(const [i,image]of restored.evidence.images.entries())assert.deepEqual(readFileSync(image.path),readFileSync(f.evidence.images[i].path));
 const phases=[];
 const result=await executeNativeDevelopmentLifecycle({recovery:{phase:'review',completedCheckpointSha:f.head,lastCompleted:{...f.record.lastCompleted,verification:f.verification}},
  runPhase:async phase=>{assertVisualReviewAvailable(phase,f.verification,restored);phases.push(phase);return{reviewedHeadSha:f.head,verdict:'pass',findings:'Synthetic independent review',visualEvidence:bindVisualReview(restored.evidence,{verdict:'pass',visualReview:{headSha:f.head,profiles:VISUAL_PROFILES.map(p=>({id:p.id,passed:true,findings:'Visible',comparison:null}))}},new Set(restored.evidence.images.map(i=>i.sha256)))};},
  // Changed deliberately: a resumed candidate is verified again (no model call) before its reviews.
  verifyCandidate:async head=>({head,passed:true}),commitCandidate:()=>assert.fail('Do not rewrite source')});
 assert.deepEqual(phases,['review','final-review']);assert.equal(result.candidateHead,f.head);
 assert.equal(f.requests.length,2);
});

test('final review preserves eighteen comparison files across two runner artifacts without replaying initial review',async t=>{
 const f=await fixture(t,{comparison:true,action:'final-review'});let restored=await f.restore();
 assert.equal(readdirSync(restored.directory).length,19);assert.equal(restored.evidence.manifest.previousHeadSha,f.prior);
 const decision={reviewedHeadSha:f.head,verdict:'pass',findings:'Saved initial review'},phases=[];
 const result=await executeNativeDevelopmentLifecycle({recovery:{phase:'final-review',completedCheckpointSha:f.head,lastCompleted:{...f.record.lastCompleted,verification:f.verification,review:decision}},runPhase:async phase=>{phases.push(phase);assert.equal(restored.evidence.images.length,6);return decision;},verifyCandidate:async head=>({head,passed:true}),commitCandidate:()=>assert.fail('No source rewrite')});
 assert.deepEqual(phases,['final-review']);assert.equal(result.review,decision);
 const captured=readdirSync(restored.directory).map(file=>({name:basename(restored.directory)+'/'+file,bytes:readFileSync(join(restored.directory,file))}));
 rmSync(restored.directory,{recursive:true});f.run.id=124;f.record.runId='124';f.artifact.workflow_run.id=124;f.setArchive(zip(captured));
 restored=await f.restore();assert.equal(restored.evidence.manifestHash,f.evidence.manifestHash);
 assert.equal(readdirSync(restored.directory).length,19);
 for(const [i,image]of restored.evidence.images.entries())assert.equal(image.sha256,f.evidence.images[i].sha256);
});

test('failed visual verification remains failed when restored for the existing repair',async t=>{
 const f=await fixture(t,{action:'repair',passed:false}),restored=await f.restore();
 assert.equal(restored.evidence.manifest.passed,false);assert.deepEqual(restored.evidence.manifest.profiles[0].issues,f.verification.visualEvidence.profiles[0].issues);
});

test('pending repaired verification restores only the authenticated prior review images for new comparison',async t=>{
 const f=await fixture(t,{comparison:true}),next='e'.repeat(40);
 const proof=bindVisualReview(f.evidence,{verdict:'changes_requested',visualReview:{headSha:f.head,profiles:VISUAL_PROFILES.map(p=>({id:p.id,passed:false,findings:'Needs repair',comparison:{findings:'Prior comparison',regression:true}}))}},new Set(f.evidence.images.map(i=>i.sha256)));
 const previousReview={reviewedHeadSha:f.head,verdict:'changes_requested',findings:'Repair findings',visualEvidence:proof};
 f.record.completedCheckpointSha=next;f.record.lastCompleted.adaptiveRepair.nextAction='verification';f.record.lastCompleted.adaptiveRepair.candidateHead=next;
 f.options.verification={head:next,passed:false,pending:true,detail:'Pending repaired verification'};f.record.lastCompleted.verification=compactNativeEvidence(f.options.verification,'detail');
 f.record.lastCompleted.review=compactNativeEvidence(previousReview,'findings');f.options.previousReview=previousReview;
 const restored=await f.restore();assert.equal(restored.evidence.manifest.headSha,f.head);assert.notEqual(restored.evidence.manifest.headSha,next);
 const staged=stageNativeVisualRecovery(f.options);assert.equal(staged.evidence.manifest.headSha,f.head);assert.equal(staged.evidence.manifestHash,proof.manifestHash);
 const fresh=join(f.root,'fresh');const captures=await Promise.all(VISUAL_PROFILES.map(async p=>({...p,passed:true,issues:[],image:await sharp({create:{width:p.width,height:p.height,channels:3,background:'#336633'}}).jpeg().toBuffer()})));
 saveVisualEvidence(fresh,visualManifest({projectId:f.record.projectId,contractHash:f.record.approvedScope.contractHash,headSha:next},captures),captures);
 const comparison=await createVisualComparison(fresh,restored.directory);assert.equal(comparison.manifest.headSha,next);assert.equal(comparison.manifest.previousHeadSha,f.head);
 for(const [i,p]of comparison.manifest.profiles.entries())assert.equal(p.previousScreenshot.sha256,f.evidence.manifest.profiles[i].screenshot.sha256);
 for(const change of [()=>{f.options.previousReview.reviewedHeadSha=next;},()=>{f.options.previousReview.visualEvidence.headSha=next;},()=>{f.options.previousReview.visualEvidence.profiles[0].reviewImageSha256='0'.repeat(64);},()=>{f.record.lastCompleted.adaptiveRepair.nextAction='final-review';}]){
  const snapshot=structuredClone(f.options.previousReview),record=structuredClone(f.record);change();await assert.rejects(f.restore,/NATIVE_VISUAL_RECOVERY_DENIED/);f.options.previousReview=snapshot;Object.assign(f.record,record);
 }
});

test('wrong run, candidate, scope, saved digest or already-completed phase fails before artifact access',async t=>{
 const f=await fixture(t);
 const changes=[o=>o.repository='other/repo',o=>o.run.id=999,o=>o.run.run_attempt=1,o=>o.run.conclusion='success',o=>o.run.head_branch='foreign',o=>o.run.path='foreign.yml',o=>o.run.repository.full_name='other/repo',o=>o.verification.head='b'.repeat(40),o=>o.record.completedCheckpointSha='b'.repeat(40),o=>o.verification.visualEvidence.headSha='b'.repeat(40),o=>o.verification.visualEvidence.manifestHash='0'.repeat(64),o=>o.record.lastCompleted.verification.visualEvidenceDigest='0'.repeat(64),o=>o.record.lastCompleted.adaptiveRepair.nextAction='complete',o=>o.verification.pending=true,o=>delete o.verification.visualEvidence];
 for(const change of changes){const options={...f.options,run:structuredClone(f.run),record:structuredClone(f.record),verification:structuredClone(f.verification),github:()=>assert.fail('Invalid proof must not fetch')};change(options);await assert.rejects(()=>restoreNativeVisualEvidence(options),/NATIVE_VISUAL_RECOVERY_DENIED/);}
});

test('missing, ambiguous, expired, foreign and over-limit artifacts cannot restore captures',async t=>{
 const f=await fixture(t);
 const lists=[{total_count:0,artifacts:[]},{total_count:2,artifacts:[f.artifact,f.artifact]},{total_count:101,artifacts:[f.artifact]},
  ...[a=>a.expired=true,a=>a.expires_at='2000-01-01',a=>a.size_in_bytes=8*1024*1024+1,a=>a.workflow_run.id=999,a=>a.workflow_run.head_sha='e'.repeat(40),a=>a.id=-1].map(change=>{const a=structuredClone(f.artifact);change(a);return{total_count:1,artifacts:[a]};})];
 for(const list of lists){f.setList(list);await assert.rejects(f.restore,/NATIVE_VISUAL_RECOVERY_DENIED/);}
});

test('bounded recovery subset is preferred to arbitrarily larger history and never silently falls back',async t=>{
 const f=await fixture(t),subset={...f.artifact,name:'native-recovery-visual-evidence'},history={...f.artifact,id:789,size_in_bytes:90*1024*1024};
 f.setList({total_count:2,artifacts:[history,subset]});assert.equal((await f.restore()).evidence.manifestHash,f.evidence.manifestHash);
 subset.expired=true;await assert.rejects(f.restore,/NATIVE_VISUAL_RECOVERY_DENIED/);
 subset.expired=false;f.setList({total_count:3,artifacts:[history,subset,subset]});await assert.rejects(f.restore,/NATIVE_VISUAL_RECOVERY_DENIED/);
});

test('publication stages only the durable checkpoint images, preserves large history and rejects stale head swaps',async t=>{
 const f=await fixture(t,{comparison:true,action:'final-review'}),restored=await f.restore();
 const unrelated=join(f.root,'native-visual-'+'f'.repeat(40)+'-OLD123');mkdirSync(unrelated);writeFileSync(join(unrelated,'large-history.jpg'),Buffer.alloc(9*1024*1024,1));
 const staged=stageNativeVisualRecovery(f.options),files=readdirSync(staged.directory).map(file=>({name:basename(staged.directory)+'/'+file,bytes:readFileSync(join(staged.directory,file))}));
 assert.equal(files.length,19);assert.ok(zip(files).length<8*1024*1024);assert.equal(readFileSync(join(unrelated,'large-history.jpg')).length,9*1024*1024);
 assert.deepEqual(staged.evidence.manifest,restored.evidence.manifest);
 const nextRoot=join(f.root,'runner2');mkdirSync(nextRoot);f.options.temporaryRoot=nextRoot;f.artifact.name='native-recovery-visual-evidence';f.setArchive(zip(files));
 const next=await f.restore();assert.deepEqual(next.evidence.manifest,staged.evidence.manifest);
 assert.equal(stageNativeVisualRecovery(f.options).evidence.manifestHash,f.evidence.manifestHash,'Restored bytes can publish a subsequent bounded subset');
 f.options.verification.visualEvidence.manifestHash='f'.repeat(64);
 assert.throws(()=>stageNativeVisualRecovery(f.options),/NATIVE_VISUAL_RECOVERY_DENIED/);
 assert.equal(readdirSync(nextRoot).includes('native-recovery-visual-evidence'),false,'Stale subset is removed on proof mismatch');
 f.options.verification.visualEvidence.manifestHash=f.evidence.manifestHash;
 const altered=JSON.parse(readFileSync(join(next.directory,'manifest.json'),'utf8'));altered.headSha='f'.repeat(40);writeFileSync(join(next.directory,'manifest.json'),JSON.stringify(altered));
 assert.throws(()=>stageNativeVisualRecovery(f.options),/NATIVE_VISUAL_RECOVERY_DENIED/);
});

test('staging rejects duplicate matching directories and changed local image bytes',async t=>{
 const f=await fixture(t),restored=await f.restore(),duplicate=join(f.root,'native-visual-'+f.head+'-DUP123');
 cpSync(restored.directory,duplicate,{recursive:true});assert.throws(()=>stageNativeVisualRecovery(f.options),/ambiguous/);rmSync(duplicate,{recursive:true});
 const image=restored.evidence.images[0],body=readFileSync(image.path);body[100]^=1;writeFileSync(image.path,body);
 assert.throws(()=>stageNativeVisualRecovery(f.options),/NATIVE_VISUAL_RECOVERY_DENIED/);
 assert.equal(readdirSync(f.root).includes('native-recovery-visual-evidence'),false);
});

test('actual relocated native-host module restores using its trusted project-tools sibling',async t=>{
 const f=await fixture(t),native=join(f.root,'native-host'),tools=join(f.root,'project-tools');mkdirSync(native);mkdirSync(tools);
 cpSync('scripts/benchmark/native-visual-recovery.mjs',join(native,'native-visual-recovery.mjs'));for(const tool of ['project-visual-check.mjs','project-perception.mjs'])cpSync('scripts/'+tool,join(tools,tool));
 const input=join(f.root,'input.json'),archive=join(f.root,'screenshots.zip');writeFileSync(archive,zip(f.files));writeFileSync(input,JSON.stringify({options:f.options,artifact:f.artifact}));
 const program=`import {readFileSync} from 'node:fs';import {restoreNativeVisualEvidence} from ${JSON.stringify(pathToFileURL(join(native,'native-visual-recovery.mjs')).href)};const {options,artifact}=JSON.parse(readFileSync(process.argv[1]));options.github=async(path,binary)=>binary?readFileSync(process.argv[2]):{total_count:1,artifacts:[artifact]};const result=await restoreNativeVisualEvidence(options);process.stdout.write(JSON.stringify({hash:result.evidence.manifestHash,images:result.evidence.images.length}));`;
 const result=JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',program,input,archive],{encoding:'utf8',timeout:10000}));
 assert.deepEqual(result,{hash:f.evidence.manifestHash,images:6});
 const workflow=readFileSync('.github/workflows/autonomous-development.yml','utf8');assert.match(workflow,/cp scripts\/benchmark\/\{[^\n]*native-visual-recovery[^\n]*\}\.mjs "\$RUNNER_TEMP\/native-host\/"/);
});

test('actual host startup restores before grant boundary and blocks missing pixels without replaying consumed review',async t=>{
 const f=await fixture(t),source=readFileSync('scripts/benchmark/native-development-host.mjs','utf8');
 const start=source.indexOf('const visualAction='),end=source.indexOf('const verificationFirstCapability=',start),block=source.slice(start,end);
 assert.ok(start>0&&end>start&&end<source.indexOf('const grantToken='));
 const context={recovery:{phase:'review',lastCompleted:{...f.record.lastCompleted,verification:f.verification}},priorVisualRecovery:f.options,
  process:{env:{RUNNER_TEMP:f.root}},restoreNativeVisualEvidence,denied:message=>{throw Error(message);},grantBoundary:0,
  ordinary:true,task4a:false,approval:{developer_authority:{version:'ordinary-developer-v1'}},sanitizeEvidence,console:{log:line=>lines.push(line)}},lines=[];
 const run=()=>vm.runInNewContext('(async()=>{'+block+'grantBoundary++;return restoredVisualEvidence;})()',context);
 const restored=await run();assert.equal(restored.evidence.manifestHash,f.evidence.manifestHash);assert.equal(context.grantBoundary,1);
 f.setList({total_count:0,artifacts:[]});context.grantBoundary=0;
 await assert.rejects(run,/NATIVE_VISUAL_RECOVERY_DENIED/);assert.equal(context.grantBoundary,0);
 // Only a run of a delivery plan verifies the restored candidate again before anything paid. It goes on without the
 // pictures of a host that was killed before it uploaded them, or of an artifact that expired, and says so.
 const plan={developer_authority:{delivery:{ordinal:1}}};
 for(const refused of [{ordinary:false},{task4a:true},{approval:{developer_authority:{delivery:null}}}]){
  Object.assign(context,{ordinary:true,task4a:false,approval:plan},refused);await assert.rejects(run,/NATIVE_VISUAL_RECOVERY_DENIED/);
 }
 assert.deepEqual([context.grantBoundary,lines],[0,[]]);
 for(const phase of ['review','final-review','repair']){
  Object.assign(context,{ordinary:true,task4a:false,approval:plan,grantBoundary:0});context.recovery.lastCompleted.adaptiveRepair={version:2,nextAction:phase};
  assert.equal(await run(),null,phase);assert.equal(context.grantBoundary,1);assert.match(lines.pop(),/^NATIVE_SCREENSHOTS_NOT_RESTORED=\{"reason":"NATIVE_VISUAL_RECOVERY_DENIED/);
 }
 context.grantBoundary=0;
 context.recovery.lastCompleted.adaptiveRepair={version:2,nextAction:'complete'};
 context.priorVisualRecovery={...f.options,github:()=>assert.fail('Completed review must not download screenshots')};
 assert.equal(await run(),null);assert.equal(context.grantBoundary,1);
});

test('actual host finalizer stages saved checkpoint evidence despite a newer unfinished capture',async t=>{
 const f=await fixture(t),restored=await f.restore(),source=readFileSync('scripts/benchmark/native-development-host.mjs','utf8');
 const newer=join(f.root,'native-visual-'+'f'.repeat(40)+'-NEW123');mkdirSync(newer);writeFileSync(join(newer,'partial.jpg'),'incomplete capture');
 const start=source.indexOf(" rmSync(join(process.env.RUNNER_TEMP,'native-recovery-visual-evidence')"),end=source.indexOf(" snapshot('final');",start),block=source.slice(start,end);assert.ok(start>0&&end>start);
 const diagnostics={wipCheckpoint:f.record,lifecycleEvidence:{verification:f.verification}},context={diagnostics,process:{env:{RUNNER_TEMP:f.root}},rmSync,join,stageNativeVisualRecovery,sanitizeEvidence:message=>message.slice(0,240),diagnosticSecrets:[]};
 vm.runInNewContext(block,context);assert.equal(diagnostics.visualRecoveryFailure,undefined);assert.equal(diagnostics.visualRecoveryArtifact.manifestHash,f.evidence.manifestHash);
 const staged=join(f.root,'native-recovery-visual-evidence',basename(restored.directory));assert.deepEqual(readFileSync(join(staged,'manifest.json')),readFileSync(join(restored.directory,'manifest.json')));
 diagnostics.lifecycleEvidence.verification={...f.verification,head:'f'.repeat(40)};vm.runInNewContext(block,context);
 assert.match(diagnostics.visualRecoveryFailure,/saved candidate identity required/);assert.equal(readdirSync(f.root).includes('native-recovery-visual-evidence'),false);
});

test('interrupted no-op repair resumes pending verification without fetching or reusing a prior review',async t=>{
 const f=await fixture(t),source=readFileSync('scripts/benchmark/native-development-host.mjs','utf8');
 const verification={head:f.head,passed:false,pending:true,detail:'Candidate verification pending'},review={reviewedHeadSha:f.head,verdict:'changes_requested',findings:'Outstanding defect',visualEvidence:{headSha:f.head,manifestHash:f.evidence.manifestHash}};
 const last={verification,review,repairPerformed:true,adaptiveRepair:{version:2,candidateHead:f.head,nextAction:'verification',iteration:1}};
 const recovery={phase:'review',completedCheckpointSha:f.head,lastCompleted:last},context={recovery,priorVisualRecovery:{...f.options,github:()=>assert.fail('No different-head comparison exists')},
  process:{env:{RUNNER_TEMP:f.root}},restoreNativeVisualEvidence,denied:message=>{throw Error(message);}};
 const start=source.indexOf('const visualAction='),end=source.indexOf('const verificationFirstCapability=',start);
 assert.equal(await vm.runInNewContext('(async()=>{'+source.slice(start,end)+'return restoredVisualEvidence;})()',context),null);
 // A failed interrupted verifier can have recorded current-head pixels while
 // remaining pending. They cannot substitute for the required verifier rerun.
 verification.visualEvidence=f.verification.visualEvidence;
 assert.equal(await vm.runInNewContext('(async()=>{'+source.slice(start,end)+'return restoredVisualEvidence;})()',context),null);
 let verifications=0;
 await assert.rejects(executeNativeDevelopmentLifecycle({recovery,verifyCandidate:async head=>{assert.equal(head,f.head);verifications++;throw Error('Existing verifier resumed');},runPhase:()=>assert.fail('Old review cannot complete pending verification'),commitCandidate:()=>assert.fail('No source rewrite')}),/Existing verifier resumed/);
 assert.equal(verifications,1);
 const record={...f.record,lastCompleted:{...last,verification:compactNativeEvidence(verification,'detail'),review:compactNativeEvidence(review,'findings')}};
 const diagnostics={wipCheckpoint:record,lifecycleEvidence:{verification,review}},from=source.indexOf(" rmSync(join(process.env.RUNNER_TEMP,'native-recovery-visual-evidence')"),to=source.indexOf(" snapshot('final');",from);
 vm.runInNewContext(source.slice(from,to),{diagnostics,process:{env:{RUNNER_TEMP:f.root}},rmSync,join,stageNativeVisualRecovery:()=>assert.fail('Same-head no-op needs no comparison subset'),sanitizeEvidence:message=>message,diagnosticSecrets:[]});
 assert.equal(diagnostics.visualRecoveryArtifact,undefined);assert.equal(diagnostics.visualRecoveryFailure,undefined);
});

test('bounded ZIP rejects missing or ambiguous manifests, traversal, symlinks, encryption, bombs and changed bytes',async t=>{
 const f=await fixture(t,{comparison:true});
 const mutate=fn=>{const files=f.files.map(e=>({...e,bytes:Buffer.from(e.bytes)}));fn(files);return zip(files);};
 const manifestName=f.prefix+'manifest.json',jpeg=f.prefix+VISUAL_PROFILES[0].id+'.jpg';
 const archives=[Buffer.alloc(8*1024*1024+1),Buffer.from('invalid'),
  mutate(files=>files.splice(files.findIndex(e=>e.name===manifestName),1)),
  mutate(files=>files.push(...files.filter(e=>e.name.startsWith(f.prefix)).map(e=>({...e,name:e.name.replace('ABC123','DEF456')})))),
  mutate(files=>files.push({...files[0]})),mutate(files=>files.push({name:'../outside.jpg',bytes:Buffer.from('x')})),
  mutate(files=>files.find(e=>e.name===jpeg).mode=0o120777),mutate(files=>files.find(e=>e.name===manifestName).mode=0o120777),
  mutate(files=>files.find(e=>e.name===jpeg).flags=1),mutate(files=>files.find(e=>e.name===jpeg).method=99),
  mutate(files=>files.find(e=>e.name===jpeg).unpacked=250001),
  mutate(files=>{const e=files.find(e=>e.name===jpeg);e.bytes=Buffer.alloc(250001);e.unpacked=1;}),
  mutate(files=>{files.find(e=>e.name===jpeg).bytes[100]^=1;}),
  mutate(files=>{files.find(e=>e.name===f.prefix+'previous-'+VISUAL_PROFILES[0].id+'.jpg').bytes[100]^=1;}),
  mutate(files=>{files.find(e=>e.name===f.prefix+'review-'+VISUAL_PROFILES[0].id+'.jpg').bytes[100]^=1;}),
  mutate(files=>files.splice(files.findIndex(e=>e.name===jpeg),1)),
  mutate(files=>files.push({name:f.prefix+'unexpected.jpg',bytes:Buffer.from('x')})),
  mutate(files=>{const entry=files.find(e=>e.name===manifestName),m=JSON.parse(entry.bytes);m.projectId='foreign';entry.bytes=Buffer.from(JSON.stringify(m));}),
  mutate(files=>{const entry=files.find(e=>e.name===manifestName),m=JSON.parse(entry.bytes);m.profiles[0].width=1;entry.bytes=Buffer.from(JSON.stringify(m));})];
 for(const archive of archives){f.setArchive(archive);await assert.rejects(f.restore,/NATIVE_VISUAL_RECOVERY_DENIED/);assert.equal(readdirSync(f.root).filter(n=>n.startsWith('native-visual-')).length,0,'Failure must leave no trusted capture directory');}
 // Even a self-consistent replacement image+manifest cannot replace saved proof.
 const files=f.files.map(e=>({...e,bytes:Buffer.from(e.bytes)})),image=files.find(e=>e.name===jpeg);image.bytes[100]^=1;
 const entry=files.find(e=>e.name===manifestName),manifest=JSON.parse(entry.bytes);manifest.profiles[0].screenshot.sha256=visualHash(image.bytes);entry.bytes=Buffer.from(JSON.stringify(manifest));
 f.setArchive(zip(files));await assert.rejects(f.restore,/NATIVE_VISUAL_RECOVERY_DENIED/);
});

test('review sheets and their panels are recovered with the review they belong to, a first one and a later one',async t=>{
 for(const [comparison,action,panels] of [[false,'review',14],[true,'final-review',12]]){
  const f=await fixture(t,{sheets:true,comparison,action}),restored=await f.restore();
  // One manifest, six captures, six sheets, their panels and, on a later review, the six prior captures.
  assert.equal(readdirSync(restored.directory).length,1+6+6+(comparison?6:0)+panels);
  assert.deepEqual(restored.evidence.manifest,f.evidence.manifest);
  assert.deepEqual(restored.evidence.images.map(image=>[basename(image.path),image.sha256]),VISUAL_PROFILES.map((p,i)=>['review-'+p.id+'.jpg',f.evidence.images[i].sha256]));
  for(const profile of restored.evidence.manifest.profiles)for(const panel of profile.panels??[])assert.equal(visualHash(readFileSync(join(restored.directory,panel.file))),panel.sha256);
  const staged=stageNativeVisualRecovery(f.options);assert.equal(staged.evidence.manifestHash,f.evidence.manifestHash);assert.equal(readdirSync(staged.directory).length,readdirSync(restored.directory).length);
 }
});

test('a panel that is missing, altered, added or renamed denies the recovery',async t=>{
 const f=await fixture(t,{sheets:true}),phone=VISUAL_PROFILES[0].id,panel=f.prefix+'panel-'+phone+'-2.jpg',manifestName=f.prefix+'manifest.json';
 const files=()=>f.files.map(entry=>({...entry,bytes:Buffer.from(entry.bytes)})),find=(list,name)=>list.find(entry=>entry.name===name);
 assert.ok(find(f.files,panel));
 for(const change of [
  list=>list.splice(list.findIndex(entry=>entry.name===panel),1),
  list=>{find(list,panel).bytes[100]^=1;},
  list=>list.push({name:f.prefix+'panel-'+phone+'-4.jpg',bytes:Buffer.from(find(list,panel).bytes)}),
  list=>{find(list,panel).name=f.prefix+'panel-'+phone+'-9.jpg';},
  // A manifest that names other files is not the one the saved proof was made of, whatever it agrees with.
  list=>{const entry=find(list,manifestName),m=JSON.parse(entry.bytes);m.profiles[0].panels[1].file='panel-'+phone+'-9.jpg';entry.bytes=Buffer.from(JSON.stringify(m));find(list,panel).name=f.prefix+'panel-'+phone+'-9.jpg';},
  list=>{const entry=find(list,manifestName),m=JSON.parse(entry.bytes);m.profiles[0].panels[0].file='../panel.jpg';entry.bytes=Buffer.from(JSON.stringify(m));},
  list=>{const entry=find(list,manifestName),m=JSON.parse(entry.bytes);m.profiles[0].panels='all';entry.bytes=Buffer.from(JSON.stringify(m));},
  list=>{const entry=find(list,manifestName),m=JSON.parse(entry.bytes);delete m.profiles[0].panels;entry.bytes=Buffer.from(JSON.stringify(m));for(const n of [1,2,3])list.splice(list.findIndex(e=>e.name===f.prefix+'panel-'+phone+'-'+n+'.jpg'),1);}
 ]){
  const list=files();change(list);f.setArchive(zip(list));await assert.rejects(f.restore,/NATIVE_VISUAL_RECOVERY_DENIED/,String(change));
  assert.equal(readdirSync(f.root).filter(name=>name.startsWith('native-visual-')).length,0);
 }
 f.setArchive(zip(files()));assert.equal((await f.restore()).evidence.manifestHash,f.evidence.manifestHash);
});

test('the largest evidence a candidate can have fits one recovery archive, on a first and on a later review',async t=>{
 const limit=8*1024*1024;
 const first=await fixture(t,{sheets:true,padded:true});assert.ok(zip(first.files).length<=limit,String(zip(first.files).length));
 assert.equal((await first.restore()).evidence.manifestHash,first.evidence.manifestHash);
 // The sheets of a later review are composed anew: here from plain colours, so what they may take is added.
 const later=await fixture(t,{sheets:true,padded:true,comparison:true,action:'final-review'}),composed=later.evidence.images.reduce((sum,image)=>sum+image.bytes,0);
 assert.ok(zip(later.files).length-composed+4*SHEET.maxBytes+2*250_000<=limit,String(zip(later.files).length));
 // The findings of its captures may be as many and as long as without sheets, and the name of a scenario as long as a label takes.
 const issues=Array.from({length:32},(_,i)=>({code:'control-size',element:'button Square '+i,detail:'x'.repeat(200)}));
 const full=await fixture(t,{sheets:true,passed:false,action:'repair',issues,name:'🏁'.repeat(120)}),size=full.files.find(file=>file.name.endsWith('/manifest.json')).bytes.length;
 assert.ok(size>64*1024,String(size));assert.equal((await full.restore()).evidence.manifestHash,full.evidence.manifestHash);
});
