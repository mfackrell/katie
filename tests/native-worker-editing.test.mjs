// A worker must be able to edit files however it tries to, and a writing turn that
// changed nothing gets a follow-up in the same session before the run is judged. What a worker of a
// delivery plan gets beyond that is in native-worker-room.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,existsSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,relative} from 'node:path';
import {execFileSync} from 'node:child_process';
import vm from 'node:vm';
import {executeSharedNativePhase,nativeSdkEnvironment,NATIVE_UNCHANGED_FOLLOW_UP} from '../scripts/benchmark/shared-native-phase.mjs';
import {worktreeMatchesHead,worktreeState} from '../scripts/benchmark/native-execution-evidence.mjs';

const inside=(parent,child)=>{const path=relative(parent,child);return path===''||(!path.startsWith('..')&&!path.startsWith('/'));};
const scratchRoot=mkdtempSync(join(tmpdir(),'native-worker-editing-'));
test.after(()=>rmSync(scratchRoot,{recursive:true,force:true}));
const base=()=>{const home=join(mkdtempSync(join(scratchRoot,'case-')),'home');return {arm:'full',phase:'repair',gateway:'http://127.0.0.1:43181/v1',bearer:'synthetic-session-secret',model:'synthetic-model',home,state:home+'/.codex',root:'/work',prompt:'Synthetic qualification only'};};
// Scripted SDK: one thread, every turn completes with the given message unless a script says otherwise.
const scripted=(turns=[])=>{
 const seen={options:null,threads:0,inputs:[]};
 class Codex{
  constructor(options){seen.options=options;}
  startThread(){seen.threads++;return {id:'thread-1',runStreamed:async input=>{
   const script=turns[seen.inputs.length]??{};seen.inputs.push(input);script.act?.();
   return {events:(async function*(){
    yield {type:'item.completed',item:{type:'agent_message',text:script.message??'turn '+seen.inputs.length}};
    if(script.fail)yield {type:'turn.failed',error:{message:'synthetic failure'}};
    else if(!script.incomplete)yield {type:'turn.completed'};
   })()};
  }};}
 }
 return {Codex,seen};
};

test('the SDK temporary directory never holds its state directory, so its helper commands reach the PATH',()=>{
 for(const home of ['/tmp/native-home','/tmp/agent','/var/run/worker/home','/tmp/a/b/c']){
  const state=home+'/.codex',env=nativeSdkEnvironment({home,state,bearer:'bearer',path:'/usr/bin:/bin'});
  assert.deepEqual({...env,TMPDIR:undefined},{PATH:'/usr/bin:/bin',HOME:home,CODEX_HOME:state,CODEX_SQLITE_HOME:state,CODEX_API_KEY:'bearer',TMPDIR:undefined});
  assert.ok(env.TMPDIR.startsWith('/'));
  // The pinned SDK refuses to create `apply_patch` when the state directory is inside the temporary directory.
  assert.equal(inside(env.TMPDIR,state),false,'state directory inside the temporary directory: '+env.TMPDIR);
  assert.equal(inside(env.TMPDIR,home),false);
  // It stays beside the home: nothing else has to be mounted or made writable for it.
  assert.equal(join(env.TMPDIR,'..'),join(home,'..'));
 }
 for(const invalid of [{home:'/',state:'/.codex',bearer:'b'},{home:'relative',state:'relative/.codex',bearer:'b'},{home:'/tmp/h',state:'/tmp/other/.codex',bearer:'b'},{home:'/tmp/h',state:'/tmp/h/.codex',bearer:''}])
  assert.throws(()=>nativeSdkEnvironment(invalid),/SHARED_NATIVE_SESSION_INVALID/);
});

test('every phase starts the SDK with that environment and an existing temporary directory',async()=>{
 for(const phase of ['implementation','repair','review','final-review']){
  const args={...base(),phase},{Codex,seen}=scripted([{message:phase.includes('review')?'PASS synthetic':'done'}]);
  // Review phases need the attested outer boundary only inside the real container.
  const before=process.env.KATIE_OUTER_SANDBOX_CONFIRMED;delete process.env.KATIE_OUTER_SANDBOX_CONFIRMED;
  try{await executeSharedNativePhase({...args,Codex});}finally{if(before!==undefined)process.env.KATIE_OUTER_SANDBOX_CONFIRMED=before;}
  assert.deepEqual(seen.options.env,nativeSdkEnvironment({home:args.home,state:args.state,bearer:args.bearer,path:process.env.PATH||''}));
  assert.equal(existsSync(seen.options.env.TMPDIR),true);
  assert.equal(seen.inputs.length,1);
 }
});

test('a writing turn that changed nothing is followed up once, in the same session',async()=>{
 const args=base(),{Codex,seen}=scripted([{message:'I am blocked: an editing tool is missing.'},{message:'Edited the files.'}]);
 const events=[];let asked=0;
 const result=await executeSharedNativePhase({...args,Codex,onEvent:event=>events.push(event.type),unchanged:async()=>{asked++;return true;}});
 assert.equal(seen.threads,1);
 assert.deepEqual(seen.inputs,[args.prompt,NATIVE_UNCHANGED_FOLLOW_UP]);
 assert.equal(asked,1,'the work tree is examined once: a second fruitless turn is left to the lifecycle');
 assert.equal(result.followedUp,true);assert.equal(result.completed,true);
 assert.equal(result.reviewMessage,'Edited the files.');
 assert.deepEqual(events,['item.completed','turn.completed','item.completed','turn.completed']);
});

test('a turn that changed the work tree, or a phase without the check, runs exactly one turn',async()=>{
 for(const unchanged of [async()=>false,()=>false,null,undefined,()=>'yes']){
  const args=base(),{Codex,seen}=scripted();
  const result=await executeSharedNativePhase({...args,Codex,...(unchanged===undefined?{}:{unchanged})});
  assert.deepEqual(seen.inputs,[args.prompt]);assert.equal(result.followedUp,false);assert.equal(result.completed,true);
 }
});

test('a failed or incomplete follow-up fails the phase like any other turn; reviews never get one',async()=>{
 const failing=scripted([{}, {fail:true}]);
 await assert.rejects(executeSharedNativePhase({...base(),Codex:failing.Codex,unchanged:()=>true}),/NATIVE_TURN_FAILED: synthetic failure/);
 const incomplete=scripted([{}, {incomplete:true}]);
 await assert.rejects(executeSharedNativePhase({...base(),Codex:incomplete.Codex,unchanged:()=>true}),/NATIVE_TURN_INCOMPLETE/);
 const first=scripted([{incomplete:true}]);let asked=false;
 await assert.rejects(executeSharedNativePhase({...base(),Codex:first.Codex,unchanged:()=>{asked=true;return true;}}),/NATIVE_TURN_INCOMPLETE/);
 assert.equal(asked,false);
 for(const phase of ['review','final-review']){
  const review=scripted();
  await assert.rejects(executeSharedNativePhase({...base(),phase,Codex:review.Codex,unchanged:()=>true}),/SHARED_NATIVE_SESSION_INVALID/);
  assert.equal(review.seen.threads,0);
 }
 const misuse=scripted();
 await assert.rejects(executeSharedNativePhase({...base(),Codex:misuse.Codex,unchanged:'yes'}),/SHARED_NATIVE_SESSION_INVALID/);
});

test('the follow-up is general: no project, tool vendor or amount is named',()=>{
 assert.match(NATIVE_UNCHANGED_FOLLOW_UP,/without changing any file in your write scope/);
 assert.match(NATIVE_UNCHANGED_FOLLOW_UP,/write the file with another shell command/);
 assert.match(NATIVE_UNCHANGED_FOLLOW_UP,/Nobody can answer questions, enable tools or widen your scope/);
 assert.doesNotMatch(NATIVE_UNCHANGED_FOLLOW_UP,/tic|milestone|issue|\d/i);
});

test('nothing to commit is reported only for a work tree identical to its committed head',()=>{
 const repo=mkdtempSync(join(scratchRoot,'repo-'));
 const git=(...args)=>execFileSync('git',['-C',repo,'-c','user.name=Synthetic','-c','user.email=synthetic@example.invalid',...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']});
 git('init','-q');writeFileSync(join(repo,'tracked.txt'),'one\n');git('add','-A');git('commit','-qm','baseline');
 assert.equal(worktreeMatchesHead(repo),true);
 assert.equal(worktreeMatchesHead(repo),true,'reading twice changes nothing');
 writeFileSync(join(repo,'tracked.txt'),'two\n');
 assert.equal(worktreeMatchesHead(repo),false,'a tracked edit is work to commit');
 writeFileSync(join(repo,'tracked.txt'),'one\n');
 assert.equal(worktreeMatchesHead(repo),true,'an edit that was undone leaves nothing to commit');
 writeFileSync(join(repo,'new.txt'),'first\n');
 assert.equal(worktreeMatchesHead(repo),false,'an untracked file is work to commit');
 git('add','-A');
 assert.equal(worktreeMatchesHead(repo),false,'a staged file is work to commit');
 // Restored work in progress: the turn may add nothing, the tree still holds work.
 assert.equal(worktreeMatchesHead(repo),false);
 git('commit','-qm','candidate');
 assert.equal(worktreeMatchesHead(repo),true);
 assert.equal(readFileSync(join(repo,'new.txt'),'utf8'),'first\n');
 const plain=mkdtempSync(join(scratchRoot,'plain-'));
 assert.equal(worktreeMatchesHead(plain),false,'unknown is never reported as unchanged');
});

test('in a tree that holds restored work, only a further change counts as a change',()=>{
 const repo=mkdtempSync(join(scratchRoot,'restored-'));
 const git=(...args)=>execFileSync('git',['-C',repo,'-c','user.name=Synthetic','-c','user.email=synthetic@example.invalid',...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']});
 git('init','-q');writeFileSync(join(repo,'tracked.txt'),'one\n');writeFileSync(join(repo,'.gitignore'),'*.log\n');git('add','-A');git('commit','-qm','baseline');
 writeFileSync(join(repo,'tracked.txt'),'two\n');writeFileSync(join(repo,'half.txt'),'half');
 const restored=worktreeState(repo);assert.match(restored,/^[a-f0-9]{64}$/);
 writeFileSync(join(repo,'build.log'),'x');assert.equal(worktreeState(repo),restored,'ignored output is no work');
 for(const [file,text,before] of [['half.txt','half, and the rest','half'],['tracked.txt','three\n','two\n']]){
  writeFileSync(join(repo,file),text);assert.notEqual(worktreeState(repo),restored,file);writeFileSync(join(repo,file),before);assert.equal(worktreeState(repo),restored);
 }
 writeFileSync(join(repo,'new.txt'),'');assert.notEqual(worktreeState(repo),restored,'a new file');rmSync(join(repo,'new.txt'));
 rmSync(join(repo,'half.txt'));assert.notEqual(worktreeState(repo),restored,'a deleted file');
 assert.equal(worktreeState(mkdtempSync(join(scratchRoot,'plain-'))),null,'unknown is never reported as unchanged');
});

const read=file=>readFileSync(file,'utf8');
test('a turn that changed only files outside the approved paths is followed up, because the host puts those back',async()=>{
 const child=read('scripts/benchmark/native-development-child.mjs'),start=child.indexOf('const followUp='),measure=child.slice(start,child.indexOf('const {reviewMessage}=',start));
 for(const [name,unfinished,told] of [['a clean checkout',false,true],['a tree with restored work',true,true],['outside and inside',false,false]]){
  const root=mkdtempSync(join(scratchRoot,'scope-')),write=(file,text)=>{mkdirSync(join(root,file,'..'),{recursive:true});writeFileSync(join(root,file),text);};
  const git=(...args)=>execFileSync('git',['-C',root,'-c','user.name=Synthetic','-c','user.email=synthetic@example.invalid',...args],{stdio:['ignore','pipe','pipe']});
  git('init','-q');write('app/[id]/page.tsx','one\n');write('next-env.d.ts','one\n');git('add','-A');git('commit','-qm','baseline');
  if(unfinished)write('app/[id]/half.ts','half');
  // The child's own lines, with the paths that the host hands over. A path may hold characters that Git reads as a pattern.
  const unchanged=vm.runInNewContext(measure+'unchanged',{reviewing:false,root,worktreeMatchesHead,worktreeState,process:{env:{KATIE_NATIVE_UNCHANGED_FOLLOW_UP:'1',KATIE_NATIVE_WRITE_SCOPE:JSON.stringify(['app/[id]/','lib/new/engine.ts'])}}});
  const {Codex,seen}=scripted([{act:()=>{write('next-env.d.ts','rewritten by a build\n');write('test-results/run.txt','x');if(!told)write('lib/new/engine.ts','export {};');},message:'I checked everything. Next I would write the engine.'},{act:()=>write('app/[id]/page.tsx','two\n')}]);
  const args=base(),result=await executeSharedNativePhase({...args,Codex,unchanged});
  assert.deepEqual([seen.inputs,result.followedUp],[told?[args.prompt,NATIVE_UNCHANGED_FOLLOW_UP]:[args.prompt],told],name);
 }
});
test('workers are told how to edit; reviewers are not; the host switches the follow-up on for writing phases under a plan',()=>{
 const child=read('scripts/benchmark/native-development-child.mjs');
 const start=child.indexOf('const prompts='),end=child.indexOf('const {reviewMessage}=',start);
 assert.ok(start>=0&&end>start);
 const prompt=phase=>vm.runInNewContext(child.slice(start,end)+'anchored',{phase,baseline:'a'.repeat(40),process:{env:{KATIE_NATIVE_VISUAL_REVIEW:'0'}},worker:null});
 for(const phase of ['implementation','repair']){
  const text=prompt(phase);
  assert.match(text,/EDITING FILES: change files with the `apply_patch` shell command \(the patch on standard input/);
  assert.match(text,/or with any other shell command that writes the file/);
  assert.match(text,/A missing or failing editing tool is never a reason to stop/);
 }
 for(const phase of ['review','final-review'])assert.doesNotMatch(prompt(phase),/EDITING FILES/);
 // The child examines the work tree only when the host asked for it, and never for a review.
 assert.match(child,/const followUp=!reviewing&&process\.env\.KATIE_NATIVE_UNCHANGED_FOLLOW_UP==='1';/);
 assert.match(child,/const restored=followUp&&!worktreeMatchesHead\(root,writeScope\)\?worktreeState\(root,writeScope\):null;/);
 assert.match(child,/const unchanged=followUp\?\(\)=>restored\?worktreeState\(root,writeScope\)===restored:worktreeMatchesHead\(root,writeScope\):null;/);
 assert.match(child,/prompt:anchored\+nativePromptRequest\(readFileSync\('\/trusted\/AGENT_REQUEST\.md','utf8'\),worker\),reviewImages,unchanged,worker:/);
 const host=read('scripts/benchmark/native-development-host.mjs');
 // Only where a delivery plan caps the phase: never under the earlier forecast rules, never for a review. With it go the
 // approved paths, the only ones whose changes the host keeps.
 assert.match(host,/\.\.\.\(planGated&&!forecastRules&&!reviewing\?\['--setenv','KATIE_NATIVE_UNCHANGED_FOLLOW_UP','1','--setenv','KATIE_NATIVE_WRITE_SCOPE',JSON\.stringify\(wipContext\.allowedPaths\)\]:\[\]\)/);
 // The real SDK qualification writes one authorized file with the SDK's own patch command inside the real container.
 const probe=read('scripts/benchmark/native-development-child-contained-probe.mjs');
 assert.match(probe,/apply_patch <<'PATCH'/);
 assert.match(probe,/\*\*\* Add File: '\+testProbePath\+'/);
 assert.match(read('.github/workflows/benchmark-gateway-qualification.yml'),/KATIE_NATIVE_PROBE_SOURCE_WRITE: '1'/);
});
