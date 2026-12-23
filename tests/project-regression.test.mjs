import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {REGRESSION,failuresOf,gateSteps,laneCount,prepareRegression,regressionTasks,runCaptured,runRegression} from '../scripts/project-regression.mjs';
import {VERIFIER_LIMITS,runSandboxed} from '../scripts/project-ci.mjs';
import {inventory} from '../scripts/run-tests.mjs';

// The suite of a candidate, several files at a time. Nothing here needs a sandbox; tests/project-verifier-environment.test.mjs
// runs a real one.
const manifest=JSON.parse(readFileSync('package.json','utf8'));
const task=(name,weight=1)=>({name,files:[name],weight});
const passed={status:0,seconds:1,output:''};
const failing=(title,error='AssertionError [ERR_ASSERTION]: 1 !== 2')=>({status:1,seconds:2,output:`FAIL ${title}\nError: ${error}\n    at async Test.run (node:internal/test_runner/test:797:7) {\n  code: 'ERR_TEST_FAILURE',\n  cause: ${error}\n      at TestContext.<anonymous> (file:///app/tests/a.test.mjs:4:2)\n      at Test.runInAsyncScope (node:async_hooks:206:9) {\n    generatedMessage: true\n  }\n}\n{"tests":3,"passed":2,"failed":1}\n`});

test('the machine decides how many files run beside each other; a setting can say it',()=>{
 const gigabytes=1024**3;
 assert.equal(laneCount({processors:4,memory:16*gigabytes,env:{}}),4);
 assert.equal(laneCount({processors:16,memory:16*gigabytes,env:{}}),5);
 assert.equal(laneCount({processors:2,memory:2*gigabytes,env:{}}),1);
 assert.equal(laneCount({processors:4,memory:16*gigabytes,env:{KATIE_VERIFIER_LANES:'6'}}),6);
 for(const bad of ['0','65','2.5','many',''])assert.throws(()=>laneCount({env:{KATIE_VERIFIER_LANES:bad}}),/KATIE_VERIFIER_LANES must be an integer between 1 and 64/);
});

test('the gate of this repository is known step by step; another gate is left as it is',()=>{
 assert.deepEqual(gateSteps(manifest),['typecheck','test','check:url','build','smoke']);
 const other=scripts=>gateSteps({scripts:{...manifest.scripts,...scripts}});
 for(const scripts of [{test:'vitest run'},{pretest:'node prepare.mjs'},{posttest:'node after.mjs'},{'ci:gate':undefined},{'ci:gate':'npm run typecheck && npm run build'},
  {'ci:gate':'npm test && npm test'},{'ci:gate':'npm test || true && npm run build'},{'ci:gate':'npm test; npm run build'}])assert.equal(other(scripts),null,JSON.stringify(scripts));
 assert.equal(gateSteps(null),null);assert.equal(gateSteps({}),null);
});

test('every file of this repository runs exactly once, and what the runner prepares for several files stays together',()=>{
 const files=inventory(),tasks=regressionTasks(files,file=>readFileSync(file,'utf8'));
 assert.deepEqual(tasks.flatMap(({files:some})=>some).sort(),[...files].sort());
 const shared=tasks.filter(entry=>entry.shared);assert.equal(shared.length,1);
 for(const file of files){
  const source=readFileSync(file,'utf8'),prepared=file.endsWith('.ts')||/from\s+["']vitest["']/.test(source)||/\/(routing-preferences|standalone-accounting)-postgres\.test\.mjs$/.test(file);
  if(prepared)assert.ok(shared[0].files.includes(file),file+' needs the compiled application or vitest');
  else if(!shared[0].files.includes(file))assert.match(source,/from\s+["']node:test["']/,file);
 }
 assert.ok(shared[0].files.length<files.length/3,'most files are tasks of their own');
});

test('the longest tasks start first; a file nobody has measured counts by its kind',()=>{
 const source=new Map([['tests/a.test.mjs','node'],['tests/b.test.mjs','node'],['tests/new-postgres.test.mjs','node'],['tests/c.test.ts','node'],['tests/d.test.mjs','vitest'],['tests/new.test.mjs','node']]);
 const read=file=>`import {test} from '${source.get(file)==='vitest'?'vitest':'node:test'}';`;
 const tasks=regressionTasks([...source.keys()],read,{'tests/a.test.mjs':400,'tests/b.test.mjs':9000,'tests/c.test.ts':200,'tests/d.test.mjs':300,'tests/gone.test.mjs':5000});
 assert.deepEqual(tasks.map(({name,weight})=>[name,weight]),[['tests/b.test.mjs',9000],['tests/new-postgres.test.mjs',9000],['tests/new.test.mjs',5000],['compiled and vitest files',500],['tests/a.test.mjs',400]]);
 assert.deepEqual(tasks[3].files,['tests/c.test.ts','tests/d.test.mjs']);
});

test('a failing file names its test, the error and the place, and reads the same every time',()=>{
 const [failure,...rest]=failuresOf(task('tests/a.test.mjs'),failing('the board has nine squares'));
 assert.deepEqual(rest,[]);assert.equal(failure.file,'tests/a.test.mjs');
 assert.match(failure.message,/^test "the board has nine squares": AssertionError \[ERR_ASSERTION\]: 1 !== 2\n\s+at TestContext\.<anonymous> \(tests\/a\.test\.mjs:4:2\)/);
 assert.doesNotMatch(failure.message,/node:|\/app\//);
 const timed=(folder,ms)=>failuresOf(task('tests/a.test.mjs'),failing('slow','Error: '+folder+'/x took '+ms+' ms'))[0].message;
 assert.equal(timed('/tmp/run-aX91','1203.4'),timed('/tmp/run-bQ07','88'));
 // Four tests of one file are enough to know what is wrong with it, each of them inside the bound of its readers.
 const many=failuresOf(task('tests/a.test.mjs'),{status:1,output:Array.from({length:9},(_,i)=>failing('test '+i,'Error: '+'x'.repeat(2000)).output).join('')});
 assert.equal(many.length,REGRESSION.failuresPerFile);for(const {message} of many)assert.ok(message.length<=REGRESSION.failureLength);
 // A file that is stopped names no test: its last words are what there is, or how it ended.
 assert.deepEqual(failuresOf(task('tests/a.test.mjs'),{status:1,output:'starting\nTest process failed: tests/a.test.mjs (exit=null, signal=SIGKILL)'}),[{file:'tests/a.test.mjs',message:'starting\nTest process failed: tests/a.test.mjs (exit=null, signal=SIGKILL)'}]);
 assert.deepEqual(failuresOf(task('tests/a.test.mjs'),{status:null,signal:'SIGKILL',output:''}),[{file:'tests/a.test.mjs',message:'The file ended with SIGKILL and said nothing.'}]);
 // Files that run together are told apart by the lines in which the runner announces them.
 const together={name:'compiled and vitest files',shared:true,files:['tests/b.test.ts','tests/c.test.ts','tests/d.test.mjs'],weight:1};
 const stopped=why=>`Error: Test process failed: .test-dist/tests/x.test.js (${why})\n    at runNodeFile (file:///app/scripts/run-tests.mjs:68:11)`;
 const summary={total:4,errors:[{file:'tests/v.test.ts',status:'failed',errors:'',failures:[{title:'v a',message:['AssertionError: expected 1 to be 2\n    at /app/tests/v.test.ts:2:29\n    at file:///app/node_modules/@vitest/runner/dist/index.js:146:14']},{title:'v b',message:['Error: no']}]},{file:'tests/w.test.ts',status:'failed',errors:'No test suite found in file /app/tests/w.test.ts',failures:[]}]};
 const output=`\n[1/5] tests/b.test.ts\n${failing('first').output}${stopped('exit=1, signal=null')}\n[2/5] tests/c.test.ts\n${failing('second').output}
[3/5] tests/hangs.test.ts\nmove 1\n${stopped('exit=null, signal=SIGKILL')} {\n  [cause]: Error: spawnSync /usr/bin/node ETIMEDOUT\n\n[4/5] tests/fine.test.ts\n{"tests":1,"failed":0}
[5/5] tests/skips.test.ts\n{"tests":2,"skipped":1}\nError: Incomplete or failed test execution: {"skipped":1,"duration_ms":24.235518,"completed":2}\n    at assertComplete\nVitest failure summary: ${JSON.stringify(summary)}\nError: Vitest failed: status=1\n`;
 assert.deepEqual(failuresOf(together,{status:1,output}).map(({file,message})=>[file,message.split('\n      at ')[0]]),[['tests/b.test.ts','test "first": AssertionError [ERR_ASSERTION]: 1 !== 2'],['tests/c.test.ts','test "second": AssertionError [ERR_ASSERTION]: 1 !== 2'],
  ['tests/hangs.test.ts','The file did not end within its time and was stopped.'],['tests/skips.test.ts','Incomplete or failed test execution: {"skipped":1,"completed":2}'],
  ['tests/v.test.ts','test "v a": AssertionError: expected 1 to be 2\n    at tests/v.test.ts:2:29'],['tests/v.test.ts','test "v b": Error: no'],['tests/w.test.ts','No test suite found in file tests/w.test.ts']]);
 assert.deepEqual(failuresOf(together,{status:1,output:'[2/2] tests/fine.test.ts\n{"tests":1,"failed":0}\nError: Vitest did not execute every selected file and test successfully\n    at runVitest\nError: Test execution failed in 1 files/suites\n    at run\n'}),[{file:'compiled and vitest files',message:'Vitest did not execute every selected file and test successfully. A skipped test, or one that is still to do, does not count as passed.'}]);
 assert.deepEqual(failuresOf(together,{status:1,output:'Vitest failure summary: {"total":2,"failed":0,"errors":[]}\nError: Vitest failed: status=1\n'}),[{file:'compiled and vitest files',message:'Vitest failure summary: {"total":2,"failed":0,"errors":[]}\nError: Vitest failed: status=1'}]);
 assert.deepEqual(failuresOf(together,{status:1,output:'Vitest failure summary: {"total":2,"errors":[{"file":"tests/v.te\n'}),[{file:'compiled and vitest files',message:'Vitest failure summary: {"total":2,"errors":[{"file":"tests/v.te'}]);
});

const hour=3_600_000;
test('files run beside each other, and only a failure that happens alone as well counts',async()=>{
 const tasks=[task('tests/a.test.mjs',5),task('tests/b.test.mjs',4),task('tests/c.test.mjs',3),task('tests/d.test.mjs',2),task('tests/e.test.mjs',1)];
 let now=0,most=0,running=0;const calls=[];
 const suite=answer=>runRegression({tasks,lanes:2,limitMs:hour,run:async(entry,options)=>{
  calls.push([entry.name,options.patience]);most=Math.max(most,++running);await new Promise(done=>setImmediate(done));running--;return answer(entry,options);}});
 const fine=await suite(()=>passed);
 assert.deepEqual([fine.status,fine.detail,fine.files,most],['passed','All 5 test files passed, 2 at a time.',5,2]);
 assert.deepEqual(calls,tasks.map(({name})=>[name,REGRESSION.patience]));
 // One file fails beside others only: it passes. Another one fails alone as well: that is the verdict.
 calls.length=0;
 const crowded=await suite((entry,{patience})=>entry.name==='tests/b.test.mjs'&&patience>1?failing('port in use'):passed);
 assert.deepEqual([crowded.status,crowded.detail],['passed','All 5 test files passed, 2 at a time. 1 of them only alone: tests/b.test.mjs.']);
 assert.deepEqual(calls.at(-1),['tests/b.test.mjs',1]);
 const wrong=await suite((entry,{patience})=>entry.name==='tests/d.test.mjs'||entry.name==='tests/b.test.mjs'&&patience>1?failing('the wrong square'):passed);
 assert.equal(wrong.status,'failed');assert.equal(wrong.detail,'1 of 5 test files failed, each of them also when it ran alone: tests/d.test.mjs.');
 assert.deepEqual(wrong.failures.map(({file})=>file),['tests/d.test.mjs']);
 // The time of the whole suite belongs to the verifier: when it is over and nothing has failed, nothing is known.
 const slow=async(answer,limitMs=60_000)=>{now=0;return runRegression({tasks,lanes:1,limitMs,now:()=>now,run:async(entry,options)=>answer(entry,options)});};
 const late=await slow(()=>{now+=25_000;return passed;});
 assert.deepEqual([late.status,late.detail],['inconclusive',"The verifier's 1 min limit for this stage expired after 3 of 5 tasks."]);
 const during=await slow(entry=>entry.name==='tests/c.test.mjs'?{status:null,signal:'SIGKILL',timedOut:true,seconds:1}:passed);
 assert.deepEqual([during.status,during.detail],['inconclusive',"The verifier's 1 min limit for this stage expired during tests/c.test.mjs."]);
 // What happens beside others is tried again alone: another file can have taken the disk or the memory from this one.
 const shaken=await suite((entry,{patience})=>{if(entry.name==='tests/a.test.mjs'&&patience>1)throw Error('ENOSPC: no space left on device');return passed;});
 assert.deepEqual([shaken.status,shaken.detail],['passed','All 5 test files passed, 2 at a time. 1 of them only alone: tests/a.test.mjs.']);
 for(const broken of [()=>({status:null,toolchain:'spawn bwrap ENOENT',seconds:0}),()=>{throw Error('spawn bwrap ENOENT');}]){
  const result=await slow(broken);assert.deepEqual([result.status,result.detail],['inconclusive','Sandbox or toolchain failure: spawn bwrap ENOENT']);}
 // What has failed alone is a verdict, whatever happens to the sandbox or to the time before or afterwards.
 const known=await slow((entry,{patience})=>{if(patience===1)now+=entry.name==='tests/d.test.mjs'?1000:hour;return ['tests/d.test.mjs','tests/e.test.mjs'].includes(entry.name)?failing('x'):passed;},hour);
 assert.equal(known.status,'failed');assert.match(known.detail,/tests\/d\.test\.mjs/);
 const outage=await slow(entry=>entry.name==='tests/b.test.mjs'?{status:null,toolchain:'spawn bwrap EAGAIN',seconds:0}:entry.name==='tests/a.test.mjs'?failing('x'):passed,hour);
 assert.deepEqual([outage.status,outage.detail],['failed','1 of 5 test files failed, each of them also when it ran alone: tests/a.test.mjs.']);
});

test('files that hang are a failure with a name and never use up the time of the answer',async()=>{
 // The clock of the machine: a run ends when its time has come, and as many run beside each other as there are lanes.
 const suite=async({count:length,hangs,patient=()=>true,seconds=60,limitMs=1.5*hour})=>{
  let now=0;const waiting=[];
  const sleep=ms=>new Promise(done=>waiting.push([now+ms,done]));
  const tasks=Array.from({length},(_,i)=>task('tests/f'+String(i).padStart(3,'0')+'.test.mjs'));
  const result=runRegression({tasks,lanes:4,limitMs,now:()=>now,runBefore:async()=>{await sleep(seconds*1000);return {...passed,seconds};},run:async({name},{patience,limitMs:rest})=>{
   const own=hangs(name)?patient(name)?180_000*patience:Infinity:seconds*1000,ms=Math.min(own,rest);await sleep(ms);
   return own>rest?{status:null,signal:'SIGKILL',timedOut:true,output:'waiting for the port',seconds:ms/1000}:hangs(name)?{status:1,output:'Test process failed: '+name+' (exit=null, signal=SIGKILL)',seconds:ms/1000}:{...passed,seconds:ms/1000};}});
  let over=false;result.finally(()=>{over=true;});
  while(!over){for(let i=0;i<20;i++)await new Promise(done=>setImmediate(done));if(over||!waiting.length)continue;waiting.sort((a,b)=>a[0]-b[0]);const [at,done]=waiting.shift();now=at;done();}
  return {...await result,minutes:now/60_000};
 };
 // The usual suite: nothing hangs, and it takes half an hour.
 const usual=await suite({count:120,hangs:()=>false});assert.deepEqual([usual.status,usual.minutes],['passed',30]);
 // Many files that the runner stops, and files that have stopped their runner: there is an answer in time, and it names them.
 const some=await suite({count:120,hangs:name=>/f01\d/.test(name)});
 assert.equal(some.status,'failed');assert.ok(some.minutes<90);assert.match(some.detail,/tests\/f010\.test\.mjs.* did not run any more\.$/);assert.equal(some.failures.length>=1,true);
 const mute=await suite({count:120,hangs:name=>/f00[0-3]|f03\d/.test(name),patient:()=>false});
 assert.equal(mute.status,'failed');assert.ok(mute.minutes<=90);assert.match(mute.failures[0].message,/^It did not end within 15 min and was stopped\. Its last output: waiting for the port$/);
 // The first failure was none: the rest of the suite runs after all.
 const none=await suite({count:150,hangs:()=>false,seconds:72});assert.deepEqual([none.status,none.detail],['passed','All 150 test files passed, 4 at a time.']);
});

test('a test that fails on the commit the project started from as well says nothing about its changes',async()=>{
 const tasks=[task('tests/a.test.mjs',5),task('tests/b.test.mjs',4),task('tests/c.test.mjs',3)];
 const both=(...outputs)=>({status:1,seconds:1,output:outputs.map(({output})=>output).join('')});
 const suite=async(now,before)=>{const asked=[];const result=await runRegression({tasks,lanes:2,limitMs:hour,
  run:async({name})=>now[name]??passed,runBefore:async({name},{limitMs})=>{asked.push(name);assert.ok(limitMs>0);return name in before?before[name]:passed;}});return {...result,asked};};
 // The same test, whatever its error says this time: nothing of it reaches the coder, and everybody can read why.
 const known=await suite({'tests/b.test.mjs':failing('needs a tool','Error: port 41234')},{'tests/b.test.mjs':failing('needs a tool','Error: port 40001')});
 assert.deepEqual([known.status,known.failures,known.asked],['passed',[],['tests/b.test.mjs']]);
 assert.equal(known.detail,'No test of 3 files fails because of this candidate, 2 files at a time. 1 of the files fail in the same way on the commit the project started from: tests/b.test.mjs.');
 assert.deepEqual(known.platformFindings.map(({code,element})=>[code,element]),[['fails-before-this-project','tests/b.test.mjs']]);
 assert.match(known.platformFindings[0].detail,/^This test fails in the same way on the commit the project started from\. It counts only if .*\. test "needs a tool": Error: port 41234/);
 // Another test of the same file is the candidate's, and so is every failure of a file that passed before or that is new.
 const more=await suite({'tests/b.test.mjs':both(failing('needs a tool'),failing('counts to nine')),'tests/a.test.mjs':failing('was right before'),'tests/c.test.mjs':failing('is new')},{'tests/b.test.mjs':failing('needs a tool'),'tests/c.test.mjs':null});
 assert.equal(more.status,'failed');assert.equal(more.detail,'3 of 3 test files failed, each of them also when it ran alone: tests/a.test.mjs, tests/b.test.mjs, tests/c.test.mjs.');
 assert.deepEqual(more.failures.map(({file,message})=>[file,/"(.*?)"/.exec(message)[1]]),[['tests/a.test.mjs','was right before'],['tests/b.test.mjs','counts to nine'],['tests/c.test.mjs','is new']]);
 assert.deepEqual(more.platformFindings.map(({element})=>element),['tests/b.test.mjs']);
 // A file that ends without naming a test: only the same words are the same failure.
 const mute=(output,ms)=>({status:1,seconds:1,output:output+' {"skipped":1,"duration_ms":'+ms+'}'});
 const skipped=await suite({'tests/a.test.mjs':mute('Incomplete test execution',6.87)},{'tests/a.test.mjs':mute('Incomplete test execution',12.5)});
 assert.deepEqual([skipped.status,skipped.platformFindings.length],['passed',1]);
 const crashed=await suite({'tests/a.test.mjs':mute("SyntaxError: no export named 'move'",6.87)},{'tests/a.test.mjs':mute('Incomplete test execution',12.5)});
 assert.deepEqual([crashed.status,crashed.platformFindings.length,crashed.failures.length],['failed',0,1]);
 // The earlier commit gives no answer: nothing is known about this failure. What is known already stays a verdict.
 const broken={status:null,toolchain:'spawn bwrap ENOENT',seconds:0};
 const unknown=await suite({'tests/a.test.mjs':failing('x')},{'tests/a.test.mjs':broken});
 assert.deepEqual([unknown.status,unknown.failures,unknown.detail],['inconclusive',[],'Sandbox or toolchain failure: spawn bwrap ENOENT']);
 const verdict=await suite({'tests/c.test.mjs':failing('x'),'tests/a.test.mjs':failing('y')},{'tests/a.test.mjs':broken});
 assert.deepEqual([verdict.status,verdict.failures.map(({file})=>file)],['failed',['tests/c.test.mjs']]);
 let now=0;const late=await runRegression({tasks,lanes:1,limitMs:hour,now:()=>now,run:async({name},{patience})=>{if(patience===1)now=hour-500;return name==='tests/a.test.mjs'?failing('x'):passed;},runBefore:async()=>assert.fail('no time is left')});
 assert.deepEqual([late.status,late.detail],['inconclusive',"The verifier's 60 min limit for this stage expired after 3 of 3 tasks."]);
 // A dozen repetitions are enough for a verdict, but none of these is one.
 const many=Array.from({length:30},(_,i)=>task('tests/f'+i+'.test.mjs')),all=await runRegression({tasks:many,lanes:4,limitMs:hour,run:async()=>failing('x'),runBefore:async()=>failing('x')});
 assert.deepEqual([all.status,all.platformFindings.length],['passed',30]);
});

test('when very many files fail, a dozen repetitions are enough for the verdict and the others are named',async()=>{
 const tasks=Array.from({length:30},(_,i)=>task('tests/f'+String(i).padStart(2,'0')+'.test.mjs')),alone=[];
 const result=await runRegression({tasks,lanes:4,limitMs:hour,run:async(entry,{patience})=>{if(patience===1)alone.push(entry.name);return failing('x');}});
 assert.equal(alone.length,REGRESSION.repeats);assert.equal(result.status,'failed');
 assert.match(result.detail,/^12 of 30 test files failed, each of them also when it ran alone: tests\/f00\.test\.mjs, .* 18 more failed beside others and were not repeated: tests\/f12\.test\.mjs, /);
 assert.ok(result.detail.length<1200,'the whole sentence fits the detail of a stage');
 // Nothing is concluded from failures beside others alone: they are repeated until one of them is confirmed.
 let repeated=0;const noise=await runRegression({tasks,lanes:4,limitMs:hour,run:async(entry,{patience})=>{if(patience>1)return failing('x');repeated++;return passed;}});
 assert.deepEqual([noise.status,repeated],['passed',30]);
});

function repository(t,files){
 const root=mkdtempSync(join(tmpdir(),'regression-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const tree=join(root,'candidate'),temp=join(root,'temp');mkdirSync(tree);mkdirSync(temp);
 for(const [path,text] of Object.entries(files)){mkdirSync(dirname(join(tree,path)),{recursive:true});writeFileSync(join(tree,path),text);}
 const git=(...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.com',...args],{cwd:tree,encoding:'utf8'}).trim();
 git('init','-q');git('add','-A');git('commit','-qm','candidate');
 return {tree,temp,git};
}
const unit="import test from 'node:test';\n";
test('the suite is that of the commit, every run has a clean copy of its own, and a tree with another runner keeps its own gate',async t=>{
 const {tree,temp,git}=repository(t,{'package.json':JSON.stringify({scripts:manifest.scripts}),'scripts/run-tests.mjs':'// asked inside the sandbox','tests/one.test.mjs':unit,'tests/two.test.mjs':unit,'packages/p/three.test.mjs':unit,'tests/helpers/no.mjs':'','README.md':'text'});
 writeFileSync(join(tree,'tests/not-in-the-commit.test.mjs'),unit);
 const files=['packages/p/three.test.mjs','tests/one.test.mjs','tests/two.test.mjs'],seen=[],collected=[];
 let answer=[...files].reverse(),change=()=>{};
 const run=async args=>{
  const [copy,artifacts]=args,code=args.find(arg=>arg.includes('run-tests.mjs'));
  assert.equal(readFileSync(join(copy,'README.md'),'utf8'),'text');assert.deepEqual(readdirSync(artifacts),[]);
  for(const path of ['tests/not-in-the-commit.test.mjs','.git','left-behind'])assert.equal(existsSync(join(copy,path)),false,path);
  if(code.includes('inventory()'))return {status:0,seconds:0,output:'a line before\n'+JSON.stringify(answer)+'\n'};
  // What one run leaves behind, and what it breaks, is not there for the next one.
  writeFileSync(join(copy,'left-behind'),'');rmSync(join(copy,'scripts'),{recursive:true});writeFileSync(join(artifacts,'picture.png'),args.at(-2));git('--work-tree='+copy,'checkout','-f','HEAD','--','scripts');
  seen.push(args.at(-2));change(copy,args.at(-2));return passed;
 };
 const prepare=()=>prepareRegression({root:tree,sandbox:(copy,artifacts)=>[copy,artifacts],collect:folder=>collected.push(readFileSync(join(folder,'picture.png'),'utf8')),temp,lanes:2,run,log:()=>{}});
 const regression=await prepare();
 assert.deepEqual(regression.steps,['typecheck','test','check:url','build','smoke']);
 assert.equal((await regression.suite(hour)).detail,'All 3 test files passed, 2 at a time.');assert.deepEqual(seen.sort(),files);assert.deepEqual(collected.sort(),files);
 // A test that rewrites a file of the commit has failed, also in a copy that nobody keeps.
 change=(copy,file)=>{if(file===files[1])writeFileSync(join(copy,'README.md'),'rewritten');};
 const rewritten=await regression.suite(hour);
 assert.deepEqual([rewritten.status,rewritten.failures],['failed',[{file:files[1],message:'Its tests passed, but they changed tracked files of the repository: README.md.'}]]);
 const [directory]=readdirSync(temp);assert.deepEqual(readdirSync(join(temp,directory)),[],'nothing is kept of a run');
 regression.dispose();assert.deepEqual(readdirSync(temp),[]);
 assert.equal(git('status','--porcelain'),'?? tests/not-in-the-commit.test.mjs','the checkout itself and its index are never touched');
 // A link among the tests is not followed here: it goes to the runner in its sandbox, with the files that are prepared together.
 git('switch','-qc','linked');symlinkSync('/nowhere',join(tree,'tests/link.test.mjs'));git('add','tests/link.test.mjs');git('commit','-qm','candidate');
 answer=[...files,'tests/link.test.mjs'];seen.length=0;change=()=>{};
 const linked=await prepare();assert.equal((await linked.suite(hour)).detail,'All 4 test files passed, 2 at a time.');assert.deepEqual(seen.filter(name=>files.includes(name)).sort(),files);linked.dispose();
 git('switch','-q','-');
 // The runner of the tree must know the same files; otherwise the caller runs the gate of that tree as one command.
 answer=files.slice(1);assert.equal(await prepare(),null);assert.deepEqual(readdirSync(temp),[]);
 // What the machine cannot do says nothing about the candidate, and it is no reason for the one command either.
 answer=files;
 for(const [options,why] of [[{run:async()=>({status:null,toolchain:'spawn bwrap EAGAIN',output:''})},/could not be prepared: spawn bwrap EAGAIN/],[{run:async()=>({status:null,timedOut:true,output:''})},/did not answer within a minute/],
  [{sandbox:()=>{throw Error('ENOSPC');}},/could not be prepared: ENOSPC/]]){
  const unprepared=await prepareRegression({root:tree,sandbox:(copy,artifacts)=>[copy,artifacts],temp,lanes:2,run,log:()=>{},...options});
  assert.deepEqual(unprepared.steps,regression.steps);assert.deepEqual(readdirSync(temp),[]);await assert.rejects(unprepared.suite(hour),why);unprepared.dispose();
 }
 writeFileSync(join(tree,'package.json'),JSON.stringify({scripts:{...manifest.scripts,test:'vitest run'}}));
 assert.equal(await prepare(),null);assert.deepEqual(readdirSync(temp),[]);
});

test('what failed before the project is looked for in the commit it started from',async t=>{
 const text=(name,body)=>unit+'// '+name+': '+body;
 const {tree,temp,git}=repository(t,{'package.json':JSON.stringify({scripts:manifest.scripts}),'scripts/run-tests.mjs':'// asked inside the sandbox','tests/one.test.mjs':text('one','before'),'tests/two.test.mjs':text('two','before')});
 const base=git('rev-parse','HEAD');
 writeFileSync(join(tree,'tests/one.test.mjs'),text('one','after'));writeFileSync(join(tree,'tests/new.test.mjs'),unit);git('add','-A');git('commit','-qm','candidate');
 const files=['tests/new.test.mjs','tests/one.test.mjs','tests/two.test.mjs'],calls=[],collected=[];let failingBefore=()=>true,before=files.slice(1);
 const run=async args=>{
  const [copy]=args,start=readFileSync(join(copy,files[1]),'utf8').endsWith('before'),code=args.find(arg=>arg.includes('run-tests.mjs'));
  if(code.includes('inventory()'))return {status:0,seconds:0,output:JSON.stringify(start?before:files)};
  if(start)calls.push([args.at(-2),args.at(-1)]);
  return !start||failingBefore(args.at(-2))?failing(args.at(-2)):passed;
 };
 const suite=async(options={})=>{calls.length=0;collected.length=0;const regression=await prepareRegression({root:tree,base,sandbox:copy=>[copy],collect:folder=>collected.push(folder),temp,lanes:1,run,log:()=>{},...options});try{return await regression.suite(hour);}finally{regression.dispose();}};
 const first=await suite();
 assert.equal(first.status,'failed');assert.deepEqual(first.failures.map(({file})=>file),files.slice(0,1));assert.deepEqual(first.platformFindings.map(({element})=>element),files.slice(1));
 assert.deepEqual(calls,files.slice(1).map(file=>[file,'1']),'a file that the earlier commit does not have cannot have failed there');
 assert.equal(collected.length,6,'the pictures of the earlier commit are not those of the candidate');
 failingBefore=()=>false;assert.deepEqual((await suite()).failures.map(({file})=>file),files);
 // A start that nobody knows, or one with another runner, excuses nothing.
 failingBefore=()=>true;assert.deepEqual((await suite({base:undefined})).failures.map(({file})=>file),files);
 before=files.slice(0,1);assert.deepEqual((await suite()).failures.map(({file})=>file),files);assert.deepEqual(calls,[]);
 assert.equal(git('status','--porcelain'),'');
});

test('the suite may draw its committed pictures again, and changes no other tracked file',async t=>{
 const root=mkdtempSync(join(tmpdir(),'regression-tracked-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const repo=join(root,'candidate'),files=['tests/one.test.mjs'];for(const folder of ['tests','test-artifacts/height'])mkdirSync(join(repo,folder),{recursive:true});
 writeFileSync(join(repo,'package.json'),JSON.stringify({scripts:{'ci:gate':'npm run typecheck && npm test','test':'node scripts/run-tests.mjs'}}));
 writeFileSync(join(repo,files[0]),"import test from 'node:test';\n");writeFileSync(join(repo,'test-artifacts/height/open.png'),'drawn on one machine');
 const git=(...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.com',...args],{cwd:repo,encoding:'utf8',stdio:'pipe'});
 git('init','-q');git('add','-A');git('commit','-qm','candidate');
 // The place of a real sandbox: its first argument is the copy. The test writes there what `writes` says.
 const suite=async writes=>{
  let asked=false;
  const regression=await prepareRegression({root:repo,temp:root,lanes:2,log:()=>{},sandbox:tree=>[tree],run:async([tree])=>{
   if(!asked){asked=true;return {status:0,seconds:0,output:JSON.stringify(files)};}
   writes(tree);return passed;}});
  try{return await regression.suite(hour);}finally{regression.dispose();}
 };
 const drawn=await suite(tree=>writeFileSync(join(tree,'test-artifacts/height/open.png'),'drawn on another machine'));
 assert.deepEqual([drawn.status,drawn.detail],['passed','All 1 test files passed, 1 at a time.']);
 const changed=await suite(tree=>{writeFileSync(join(tree,'test-artifacts/height/open.png'),'other');writeFileSync(join(tree,files[0]),'// nothing is left of the test');});
 assert.deepEqual([changed.status,changed.failures.map(({message})=>message)],['failed',['Its tests passed, but they changed tracked files of the repository: tests/one.test.mjs.']]);
 // The copy cannot be compared: nothing is known about the candidate, so this is no failure of it.
 const damaged=await suite(tree=>writeFileSync(tree+'.index','damaged'));
 assert.equal(damaged.status,'inconclusive');assert.match(damaged.detail,/^Sandbox or toolchain failure: .*index file/s);
});

test('a sandbox that did not start has said nothing about its program, and a program that failed has',async t=>{
 const bin=mkdtempSync(join(tmpdir(),'regression-bwrap-')),path=process.env.PATH;t.after(()=>{process.env.PATH=path;rmSync(bin,{recursive:true,force:true});});
 process.env.PATH=bin+':'+path;const ends=(text,code)=>writeFileSync(join(bin,'bwrap'),`#!/bin/sh\necho "${text}" >&2\nexit ${code}\n`,{mode:0o755});
 for(const run of [runCaptured,runSandboxed]){
  ends('bwrap: Creating new namespace failed: Resource temporarily unavailable',1);
  assert.equal((await run([],10_000)).toolchain,'bwrap: Creating new namespace failed: Resource temporarily unavailable');
  for(const [text,code] of [['not ok 1 - the board',1],['the message of a test: bwrap: is not installed',1],['bwrap: a program with this name in its text',2]]){ends(text,code);const result=await run([],10_000);assert.deepEqual([result.status,result.toolchain],[code,undefined]);}
 }
});
