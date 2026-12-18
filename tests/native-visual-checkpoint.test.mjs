import test from 'node:test';
import vm from 'node:vm';
import {sanitizeEvidence} from '../scripts/benchmark/native-execution-evidence.mjs';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import sharp from 'sharp';
import {VISUAL_PROFILES,visualManifest,saveVisualEvidence,createVisualComparison,bindVisualReview} from '../scripts/project-visual-check.mjs';
import {executeNativeDevelopmentLifecycle,compactNativeLifecycle} from '../scripts/benchmark/native-development-lifecycle.mjs';
import {createNativeWipCheckpointer} from '../scripts/benchmark/native-wip-checkpoint.mjs';
import {recoveryCompletedEvidence,prepareRecovery,recoveryRefs,loadRecoveryDiagnostics} from '../scripts/benchmark/native-wip-recovery.mjs';
import {projectMarker,contractHash} from '../scripts/project-context.mjs';

const prose=('Observed candidate rendering and actionable review findings. ').repeat(240).slice(0,12000);
function archive(value){
 const name=Buffer.from('native-metered-review.json.diagnostics.json'),body=Buffer.from(JSON.stringify(value));
 const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt32LE(body.length,18);local.writeUInt32LE(body.length,22);local.writeUInt16LE(name.length,26);
 const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50);central.writeUInt32LE(body.length,20);central.writeUInt32LE(body.length,24);central.writeUInt16LE(name.length,28);
 const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);end.writeUInt32LE(central.length+name.length,12);end.writeUInt32LE(local.length+name.length+body.length,16);
 return Buffer.concat([local,name,body,central,name,end]);
}
async function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'native-visual-checkpoint-')),remote=join(root,'remote.git');let workspace=join(root,'runner1');mkdirSync(workspace);
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const command=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
 const git=(...args)=>command(workspace,...args);
 command(root,'init','--bare','-q',remote);git('init','-q');git('config','user.name','Synthetic boundary');git('config','user.email','synthetic@example.invalid');
 writeFileSync(join(workspace,'README.md'),'frozen baseline');git('add','.');git('commit','-qm','baseline');const baseline=git('rev-parse','HEAD');
 git('remote','add','origin',remote);git('push','origin','HEAD:refs/heads/baseline');
 mkdirSync(join(workspace,'app/pilot'),{recursive:true});writeFileSync(join(workspace,'app/pilot/page.tsx'),'export default function Page(){return <p>Ready</p>}');git('add','.');git('commit','-qm','candidate');const head=git('rev-parse','HEAD');
 const contract={path:'/pilot',scenarios:[{name:'Ready',steps:[{action:'expectText',selector:'p',value:'Ready'}]}]};
 const context={version:1,projectId:'11111111-1111-4111-8111-111111111111',baseSha:baseline,baselineSha:baseline,allowedPaths:['app/pilot/'],contract,contractHash:contractHash(contract)};
 const requestFile=join(root,'request');writeFileSync(requestFile,projectMarker(context));
 const identity={taskId:'22222222-2222-4222-8222-222222222222',projectId:context.projectId,trialId:'synthetic-trial',approvalId:'synthetic-approval',grantId:'synthetic-grant',executionEpoch:1,runId:'123',runAttempt:'1',approvedScopeHash:'synthetic-scope'};
 const captures=await Promise.all(VISUAL_PROFILES.map(async p=>({...p,passed:true,issues:[],image:await sharp({create:{width:p.width,height:p.height,channels:3,background:'#234567'}}).jpeg().toBuffer()})));
 const prior=join(root,'prior'),current=join(root,'current');
 for(const [directory,headSha]of [[prior,baseline],[current,head]])saveVisualEvidence(directory,visualManifest({projectId:context.projectId,contractHash:context.contractHash,headSha},captures),captures);
 const visual=await createVisualComparison(current,prior);
 const decision={verdict:'pass',visualReview:{headSha:head,profiles:VISUAL_PROFILES.map(p=>({id:p.id,passed:true,findings:'f'.repeat(1200),comparison:{findings:'c'.repeat(1200),regression:false}}))}};
 // The reviewer is explicitly synthetic; the JPEGs, hashes, binding and storage
 // use the production capture/receipt boundaries. No provider is contacted.
 const proof=bindVisualReview(visual,decision,new Set(visual.images.map(p=>p.sha256)));
 const verification={head,passed:true,detail:prose,visualEvidence:{headSha:head,manifestHash:visual.manifestHash,passed:true,profiles:visual.manifest.profiles.map(p=>({id:p.id,passed:p.passed,issues:p.issues,screenshot:p.screenshot}))}};
 const options=runId=>({workspace,tempRoot:root,toolsRoot:resolve('scripts'),requestFile,context,identity:{...identity,runId},expectedHead:()=>head});
 const fresh=run=>{rmSync(workspace,{recursive:true,force:true});workspace=join(root,'runner'+run);command(root,'clone','-q','--branch','baseline',remote,workspace);};
 const prepare=(record,completedEvidence)=>prepareRecovery({...options('unused'),record,completedEvidence,refs:recoveryRefs(workspace,identity.taskId)}).restore();
 return {root,git,head,context,identity,proof,verification,options,fresh,prepare,visual,decision};
}

test('six-image proof remains exact through bounded Git checkpoints, runner deletion, completion and two-hop recovery',async t=>{
 const f=await fixture(t);let last={checkpointSha:f.head,modelCall:{requestKey:'settled-request',operationId:'settled-operation',actualTokens:123,settlement:'settled'}},full,record;
 const phases=[],writer=createNativeWipCheckpointer(f.options('123'));
 const lifecycle=await executeNativeDevelopmentLifecycle({commitCandidate:()=>f.head,verifyCandidate:async()=>f.verification,
  runPhase:async phase=>{phases.push(phase);return {phase,reviewedHeadSha:f.head,verdict:'pass',findings:prose,visualEvidence:f.proof};},
  onCompleted:(evidence,complete)=>{last={...last,...evidence};full=complete;record=writer.save({phase:'final-review',boundary:true,reviewFindings:prose,lastCompleted:last});}
 });
 assert.deepEqual(phases,['implementation','review','final-review']);
 assert.ok(Buffer.byteLength(JSON.stringify(full))>40000,'Allowed full six-profile evidence exceeds old inline checkpoint capacity');
 assert.equal(last.review.visualEvidence,undefined);assert.match(last.review.visualEvidenceDigest,/^[a-f0-9]{64}$/);
 full={...full,lifecycle};last={...last,lifecycle:compactNativeLifecycle(lifecycle)};
 record=writer.save({phase:'do_completion',boundary:true,reviewFindings:prose,lastCompleted:last});
 assert.ok(Buffer.byteLength(f.git('show','-s','--format=%B',record.checkpointSha))<24000);
 const firstRecord=structuredClone(record),settled=structuredClone(last.modelCall);
 for(let run=124;run<=125;run++){
  const diagnostics={taskId:f.identity.taskId,runId:record.runId,completed:false,wipCheckpoint:record,lifecycleEvidence:full,snapshots:[{label:'final',head:f.head}]};
  const workflow={id:Number(record.runId),status:'completed',conclusion:'failure',event:'workflow_dispatch',path:'.github/workflows/autonomous-development.yml',head_branch:'main',repository:{full_name:'mfackrell/katie'},head_repository:{full_name:'mfackrell/katie'},head_sha:'a'.repeat(40),run_attempt:1};
  const github=async(path,binary)=>binary?archive(diagnostics):path.endsWith('/'+record.runId)?workflow:{total_count:1,artifacts:[{id:789,name:'native-execution-diagnostics',expired:false,size_in_bytes:archive(diagnostics).length,workflow_run:{id:Number(record.runId),head_sha:workflow.head_sha}}]};
  const loaded=await loadRecoveryDiagnostics({task:{id:f.identity.taskId,external:{issueNumber:1,receipt:{run_id:Number(record.runId),issue_number:1,repository:'mfackrell/katie',outcome:'BLOCKED'}}},repository:'mfackrell/katie',github});
  const completed=recoveryCompletedEvidence(loaded.record,loaded.diagnostics);
  assert.deepEqual(completed.lifecycle,lifecycle);assert.deepEqual(completed.initialReview.visualEvidence,f.proof);assert.deepEqual(completed.modelCall,settled);
  for(const mutate of [d=>delete d.lifecycleEvidence.initialReview.visualEvidence,d=>d.lifecycleEvidence.review.visualEvidence.headSha='d'.repeat(40),d=>d.lifecycleEvidence.review.visualEvidence.profiles[0].findings+='changed',d=>delete d.lifecycleEvidence.lifecycle,d=>d.lifecycleEvidence.lifecycle.finalReview.visualEvidence.profiles[0].reviewImageSha256='e'.repeat(64),d=>d.lifecycleEvidence.lifecycle.candidateHead='f'.repeat(40)]){
   const changed=structuredClone(diagnostics);mutate(changed);assert.throws(()=>recoveryCompletedEvidence(record,changed),/RECOVERY_DENIED/);
  }
  f.fresh(run);const recovery=f.prepare(record,completed);
  assert.equal(f.git('rev-parse','HEAD'),f.head);assert.deepEqual(recovery.checkpointEvidence,record.lastCompleted);
  const result=await executeNativeDevelopmentLifecycle({recovery,runPhase:()=>assert.fail('Consumed successful review must not run again'),verifyCandidate:()=>assert.fail('Do not replace consumed screenshots'),commitCandidate:()=>assert.fail('Source must remain unchanged')});
  assert.deepEqual(result,lifecycle);
  // A second capacity pause before any new lifecycle publish carries forward
  // the authenticated full diagnostics and immutable compact checkpoint.
  full=loaded.diagnostics.lifecycleEvidence;last=recovery.checkpointEvidence;
  record=createNativeWipCheckpointer(f.options(String(run))).save({phase:'do_completion',boundary:true,lastCompleted:last});
 }
 assert.equal(f.git('ls-remote','--refs','origin',firstRecord.ref).split(/\s/)[0],firstRecord.checkpointSha);
 assert.deepEqual(last.modelCall,settled);
});

test('checkpoint overflow reports only numeric size and unchanged limit before publishing',async t=>{
 const f=await fixture(t),writer=createNativeWipCheckpointer(f.options('123'));
 assert.throws(()=>writer.save({phase:'review',boundary:true,lastCompleted:{checkpointSha:f.head,oversized:'x'.repeat(25000)}}),error=>{
  assert.equal(error.code,'NATIVE_WIP_METADATA_LIMIT');assert.ok(error.bytes>25000);assert.equal(error.limit,24000);assert.doesNotMatch(error.message,/xxxx/);return true;
 });
 assert.equal(f.git('ls-remote','--tags','origin'),'');
});


test('maximum visual findings survive the real host decision boundary and recovery without exceeding prose bounds',async t=>{
 const f=await fixture(t),decision=structuredClone(f.decision);decision.findings=prose;
 for(const p of decision.visualReview.profiles){p.passed=false;p.findings='f'.repeat(1190)+'FINAL_TAIL';p.comparison={findings:'c'.repeat(1189)+'REPAIR_TAIL',regression:true};}
 const source=readFileSync('scripts/benchmark/native-development-host.mjs','utf8');
 const block=source.slice(source.indexOf('  decision.findings=sanitizeEvidence('),source.indexOf("  if(git('rev-parse','HEAD')!==reviewedHeadSha"));
 const context={decision,sanitizeEvidence,diagnosticSecrets:[],visualPhase:{evidence:f.visual,acceptedHashes:new Set(f.visual.images.map(p=>p.sha256))},bindVisualReview,phaseEvidence:{},saveDiagnostics:()=>{}};
 const escaped=structuredClone(decision);escaped.findings=('review \\ controls \t ').repeat(900).slice(0,12000);
 const wire='NATIVE_REVIEW_RESULT='+JSON.stringify(escaped)+'\n';assert.ok(wire.length>20000);
 let receive;const transport={output:'',pending:'',child:{stdout:{on:(_event,fn)=>{receive=fn;}}},phaseEvidence:{events:[],dropped:0},saveDiagnostics:()=>{},sanitizeEvidence,diagnosticSecrets:[]};
 const handler=source.slice(source.indexOf("  child.stdout.on('data'"),source.indexOf("  child.stderr.on('data'"));
 vm.runInNewContext(handler,transport);for(let at=0;at<wire.length;at+=1024)receive(Buffer.from(wire.slice(at,at+1024)));
 assert.deepEqual(JSON.parse(transport.output.split('\n').find(line=>line.startsWith('NATIVE_REVIEW_RESULT=')).slice('NATIVE_REVIEW_RESULT='.length)),escaped,'The real bounded transport retains every valid visual field');
 const parse=source.slice(source.indexOf("  const marker=output.split"),source.indexOf('  decision.findings=sanitizeEvidence('));
 for(const invalid of ['NATIVE_REVIEW_RESULT={malformed}\n','NATIVE_REVIEW_RESULT='+JSON.stringify({...escaped,findings:'x'.repeat(200000)})+'\n']){
  transport.output='';transport.pending='';for(let at=0;at<invalid.length;at+=1024)receive(Buffer.from(invalid.slice(at,at+1024)));
  assert.throws(()=>vm.runInNewContext(parse,{output:transport.output,phase:'review',denied:reason=>{throw Error(reason);}}),/missing independent|invalid independent/);
 }

 vm.runInNewContext(block,context);assert.equal(decision.verdict,'changes_requested');assert.equal(decision.findings.length,12000);assert.equal(decision.visualEvidence.profiles[5].comparison.findings.endsWith('REPAIR_TAIL'),true);
 let saved,full;
 await assert.rejects(executeNativeDevelopmentLifecycle({commitCandidate:()=>f.head,verifyCandidate:async()=>f.verification,
  runPhase:async phase=>{if(phase==='repair')throw Error('capacity pause');return {...decision,phase,reviewedHeadSha:f.head};},onCompleted:(evidence,complete)=>{saved=evidence;full=complete;}
 }),/capacity pause/);
 const record={completedCheckpointSha:f.head,phase:'repair',lastCompleted:saved};
 const hydrated=recoveryCompletedEvidence(record,{lifecycleEvidence:full});assert.deepEqual(hydrated.review.visualEvidence,decision.visualEvidence);
 await assert.rejects(executeNativeDevelopmentLifecycle({recovery:{phase:'repair',completedCheckpointSha:f.head,lastCompleted:hydrated},candidateIdentity:()=>f.head,verifyCandidate:async()=>f.verification,// Changed deliberately: a resumed candidate is verified again first.
  runPhase:async(phase,findings)=>{assert.equal(phase,'repair');assert.match(findings,/FINAL_TAIL/);assert.match(findings,/REPAIR_TAIL/);throw Error('verified full repair instructions');}
 }),/verified full repair instructions/);
});

test('unchanged visual defects across changed candidate identities retain the existing stagnation stop',async()=>{
 let revision=0,repairs=0;const iterations=[];
 const head=()=>revision.toString(16).padStart(40,'0');
 await assert.rejects(executeNativeDevelopmentLifecycle({onIteration:e=>iterations.push(e),commitCandidate:()=>head(),candidateIdentity:()=>head(),verifyCandidate:async()=>({passed:true,detail:'same deterministic checks'}),
  runPhase:async phase=>{if(phase==='implementation')return;if(phase==='repair'){repairs++;revision++;return;}
   return {phase,reviewedHeadSha:head(),verdict:'changes_requested',findings:'same source review',visualEvidence:{headSha:head(),manifestHash:String(revision),passed:false,profiles:VISUAL_PROFILES.map(p=>({id:p.id,screenshotSha256:String(revision),passed:false,findings:'same invisible control',comparison:{findings:'same defect persists',regression:true}}))}};}
 }),/NO_PROGRESS/);
 assert.equal(repairs,3,'Candidate/manifest/image hashes do not disguise stagnant actionable findings');
 for(const p of VISUAL_PROFILES)assert.ok(iterations.at(-1).outstandingFindings.some(f=>f.startsWith('Visual '+p.id+':')),p.id+' remains in unresolved findings');
});


test('32 actionable findings fit unchanged Git bounds and full instructions survive fresh repair recovery',async t=>{
 const f=await fixture(t),findings=Array.from({length:32},(_,i)=>'Finding '+i+': '+('specific visible correction ').repeat(10)).join('\n').slice(0,12000);
 let saved,full;const failedProof={...f.proof,passed:false,profiles:f.proof.profiles.map(p=>({...p,passed:false}))};
 await assert.rejects(executeNativeDevelopmentLifecycle({commitCandidate:()=>f.head,candidateIdentity:head=>f.git('rev-parse',head+'^{tree}'),verifyCandidate:async()=>f.verification,runPhase:async phase=>{
  if(phase==='repair')throw Error('capacity pause');return{phase,reviewedHeadSha:f.head,verdict:'changes_requested',findings,visualEvidence:failedProof};
 },onCompleted:(e,complete)=>{saved={checkpointSha:f.head,...e};full=complete;}}),/capacity pause/);
 assert.equal(saved.adaptiveRepair.pendingRepair.priorFindings.length,32);
 assert.ok(Buffer.byteLength(JSON.stringify({lastCompleted:saved,reviewFindings:prose}))>24000,'The old redundant12KB phase copy alone can overflow an otherwise valid checkpoint');
 const record=createNativeWipCheckpointer(f.options('123')).save({phase:'repair',boundary:true,lastCompleted:saved,reviewFindings:prose});
 assert.ok(record.reviewFindings.length<=1600);assert.ok(Buffer.byteLength(f.git('show','-s','--format=%B',record.checkpointSha))<24000);
 const completed=recoveryCompletedEvidence(record,{lifecycleEvidence:full});f.fresh(124);const recovery=f.prepare(record,completed);
 await assert.rejects(executeNativeDevelopmentLifecycle({recovery,candidateIdentity:()=>f.git('rev-parse','HEAD^{tree}'),verifyCandidate:async()=>f.verification,runPhase:async(phase,instructions)=>{
  assert.equal(phase,'repair');for(let i=0;i<32;i++)assert.ok(instructions.includes('Finding '+i+':'));
  for(const p of VISUAL_PROFILES)assert.ok(instructions.includes('Visual '+p.id+':'));
  assert.ok(instructions.includes(f.verification.detail));throw Error('full authenticated instructions delivered');
 }}),/full authenticated instructions delivered/);
});

test('changing observations of passing screenshots cannot reset stagnant source defects',async()=>{
 let revision=0,repairs=0;const head=()=>revision.toString(16).padStart(40,'0');
 await assert.rejects(executeNativeDevelopmentLifecycle({commitCandidate:()=>head(),candidateIdentity:()=>head(),verifyCandidate:async()=>({passed:true,detail:'same checks'}),
  runPhase:async phase=>{if(phase==='implementation')return;if(phase==='repair'){repairs++;revision++;return;}
   return {phase,reviewedHeadSha:head(),verdict:'changes_requested',findings:'same unresolved source defect',visualEvidence:{passed:false,profiles:VISUAL_PROFILES.map(p=>({id:p.id,passed:true,findings:'Visual pass observation '+revision,comparison:{findings:'Still passes '+revision,regression:false}}))}};}
 }),/NO_PROGRESS/);
 assert.equal(repairs,3);
});
