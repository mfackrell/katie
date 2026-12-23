import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {REGRESSION,failuresOf,gateSteps,laneCount,prepareRegression,regressionTasks,runRegression} from '../scripts/project-regression.mjs';
import {VERIFIER_LIMITS} from '../scripts/project-ci.mjs';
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
 const read=file=>source.get(file)==='vitest'?"import {test} from 'vitest';":"import test from 'node:test';";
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
 const output=`\n[1/2] tests/b.test.ts\n${failing('first').output}\n[2/2] tests/c.test.ts\n${failing('second').output}\nVitest failure summary: {"total":2,"failed":1}\n`;
 assert.deepEqual(failuresOf(together,{status:1,output}).map(({file,message})=>[file,message.slice(0,22)]),[['tests/b.test.ts','test "first": Assertio'],['tests/c.test.ts','test "second": Asserti'],['compiled and vitest files','Vitest failure summary']]);
});

test('files run beside each other, and only a failure that happens alone as well counts',async()=>{
 const tasks=[task('tests/a.test.mjs',5),task('tests/b.test.mjs',4),task('tests/c.test.mjs',3),task('tests/d.test.mjs',2),task('tests/e.test.mjs',1)];
 let now=0,most=0;const calls=[],running=new Set();
 const suite=answer=>runRegression({tasks,lanes:2,limitMs:60_000,run:async(entry,options)=>{
  calls.push([entry.name,options.patience]);running.add(options.lane);most=Math.max(most,running.size);await new Promise(done=>setImmediate(done));running.delete(options.lane);return answer(entry,options);}});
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
 // The time of the whole suite belongs to the verifier: no single file can have used it up.
 const slow=async answer=>{now=0;return runRegression({tasks,lanes:1,limitMs:60_000,now:()=>now,run:async(entry,options)=>answer(entry,options)});};
 const late=await slow(()=>{now+=25_000;return passed;});
 assert.deepEqual([late.status,late.detail],['inconclusive',"The verifier's 1 min limit for this stage expired after 3 of 5 tasks."]);
 const during=await slow(entry=>entry.name==='tests/c.test.mjs'?{status:null,signal:'SIGKILL',timedOut:true,seconds:1}:passed);
 assert.deepEqual([during.status,during.detail],['inconclusive',"The verifier's 1 min limit for this stage expired during tests/c.test.mjs."]);
 const broken=await slow(()=>({status:null,toolchain:'spawn bwrap ENOENT',seconds:0}));
 assert.deepEqual([broken.status,broken.detail],['inconclusive','Sandbox or toolchain failure: spawn bwrap ENOENT']);
 // What has failed alone is a verdict, whatever happened to the time afterwards.
 const known=await slow((entry,{patience})=>{if(patience===1)now+=entry.name==='tests/e.test.mjs'?1000:59_500;return ['tests/d.test.mjs','tests/e.test.mjs'].includes(entry.name)?failing('x'):passed;});
 assert.equal(known.status,'failed');assert.match(known.detail,/tests\/e\.test\.mjs/);
});

test('when very many files fail, a dozen repetitions are enough for the verdict and the others are named',async()=>{
 const tasks=Array.from({length:30},(_,i)=>task('tests/f'+String(i).padStart(2,'0')+'.test.mjs')),alone=[];
 const result=await runRegression({tasks,lanes:4,limitMs:60_000,run:async(entry,{patience})=>{if(patience===1)alone.push(entry.name);return failing('x');}});
 assert.equal(alone.length,REGRESSION.repeats);assert.equal(result.status,'failed');
 assert.match(result.detail,/^12 of 30 test files failed, each of them also when it ran alone: tests\/f00\.test\.mjs, .* 18 more failed beside others and were not repeated: tests\/f12\.test\.mjs, /);
 assert.ok(result.detail.length<1200,'the whole sentence fits the detail of a stage');
 // Nothing is concluded from failures beside others alone: they are repeated until one of them is confirmed.
 let repeated=0;const noise=await runRegression({tasks,lanes:4,limitMs:60_000,run:async(entry,{patience})=>{if(patience>1)return failing('x');repeated++;return passed;}});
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
test('the suite is that of the commit, each lane has a copy of its own, and a tree with another runner keeps its own gate',async t=>{
 const {tree,temp,git}=repository(t,{'package.json':JSON.stringify({scripts:manifest.scripts}),'scripts/run-tests.mjs':'// asked inside the sandbox','tests/one.test.mjs':unit,'tests/two.test.mjs':unit,'packages/p/three.test.mjs':unit,'tests/helpers/no.mjs':'','README.md':'text'});
 writeFileSync(join(tree,'tests/not-in-the-commit.test.mjs'),unit);
 const files=['packages/p/three.test.mjs','tests/one.test.mjs','tests/two.test.mjs'],seen=[];
 let answer=[...files].reverse(),change=()=>{};
 const run=async args=>{
  const [lane]=args,code=args.find(arg=>arg.includes('run-tests.mjs'));
  if(code.includes('inventory()'))return {status:0,seconds:0,output:'a line before\n'+JSON.stringify(answer)+'\n'};
  seen.push(args.at(-2));change(lane);return passed;
 };
 const prepare=()=>prepareRegression({root:tree,sandbox:copy=>[copy],temp,lanes:2,run,log:()=>{}});
 const regression=await prepare();
 assert.deepEqual(regression.steps,['typecheck','test','check:url','build','smoke']);
 const [directory]=readdirSync(temp),lanes=['lane-0','lane-1'].map(lane=>join(temp,directory,lane));
 for(const lane of lanes){assert.equal(readFileSync(join(lane,'README.md'),'utf8'),'text');assert.equal(existsSync(join(lane,'tests/not-in-the-commit.test.mjs')),false);assert.equal(existsSync(join(lane,'.git')),false);}
 assert.equal((await regression.suite(60_000)).detail,'All 3 test files passed, 2 at a time.');assert.deepEqual(seen.sort(),files);
 // A test that rewrites a file of the commit has failed, also in a copy that nobody keeps.
 change=lane=>writeFileSync(join(lane,'README.md'),'rewritten');
 const rewritten=await regression.suite(60_000);
 assert.deepEqual([rewritten.status,rewritten.detail],['failed',"The candidate's checks modified tracked files: README.md."]);
 regression.dispose();assert.deepEqual(readdirSync(temp),[]);
 assert.equal(git('status','--porcelain'),'?? tests/not-in-the-commit.test.mjs','the checkout itself and its index are never touched');
 // The runner of the tree must know the same files; otherwise the caller runs the gate of that tree as one command.
 answer=files.slice(1);assert.equal(await prepare(),null);assert.deepEqual(readdirSync(temp),[]);
 writeFileSync(join(tree,'package.json'),JSON.stringify({scripts:{...manifest.scripts,test:'vitest run'}}));answer=files;
 assert.equal(await prepare(),null);assert.deepEqual(readdirSync(temp),[]);
});
