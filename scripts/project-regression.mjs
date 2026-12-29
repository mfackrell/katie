import {spawn,execFileSync} from 'node:child_process';
import {lstatSync,mkdirSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {availableParallelism,tmpdir,totalmem} from 'node:os';
import {join,resolve} from 'node:path';
import {sandboxFault} from './project-sandbox.mjs';

// The repository's regression suite inside the trusted verifier.
//
// One after another its files take longer than one verification may: the suite grows with every release, and a stage that
// runs out of time decides nothing, so that no candidate could pass any more. Here every file runs in a sandbox of its own
// (its own network, processes and /tmp), as many beside each other as the machine carries.
//
// Which files run is what the candidate's commit holds, never what a table knows. Every run has a clean copy of the commit:
// what another run has left there, or a test or a runner that another run has changed, would answer in its place. A file that
// fails beside others is run again alone, and only that counts: this is the condition in which the suite ran before.
//
// A test that fails on the commit the project started from as well says nothing about the project's changes. Such a failure
// belongs to the sandbox or to the repository, no repair of the candidate can end it, and it would stop every project: it is
// reported as a finding of the platform. The repository's own complete checks have to pass before anything is released.
export const REGRESSION=Object.freeze({
 // One sandbox of a database suite or a browser stays well below this.
 laneMemoryBytes:3*1024**3,
 // The runner's own time limit of one file is measured on a machine that does nothing else.
 patience:3,
 // A task that does not end within this time has failed, whatever has become of its runner. Every limit of the runner is
 // shorter, and so is what all files together need that share one task.
 taskMs:900_000,
 // Once something has failed, so much time is kept free that at least one failure is repeated and compared to its end: files
 // that hang would otherwise use up the time of the stage, and there would never be an answer.
 answerMs:2_700_000,
 // So many files are repeated alone in any case. Beyond them one confirmed failure is enough for the verdict.
 repeats:12,
 outputBytes:400_000,failuresPerFile:4,failureLength:560,
});
// The tracked files that a check may not leave changed. The tests of the repository draw their pictures into test-artifacts on
// every run, and some of these are committed: they differ from machine to machine, and nothing that is checked reads them.
export const OWN_FILES=Object.freeze([':(top,exclude)test-artifacts']);
export function laneCount({processors=availableParallelism(),memory=totalmem(),env=process.env}={}){
 if(env.KATIE_VERIFIER_LANES===undefined)return Math.max(1,Math.min(processors,Math.floor(memory/REGRESSION.laneMemoryBytes)));
 const lanes=Number(env.KATIE_VERIFIER_LANES);
 if(!Number.isInteger(lanes)||lanes<1||lanes>64)throw Error('KATIE_VERIFIER_LANES must be an integer between 1 and 64');
 return lanes;
}

// The commands of the repository gate, with 'test' for the suite; null for a gate that this module does not know.
export function gateSteps(manifest){
 const scripts=manifest?.scripts??{},gate=scripts['ci:gate'];
 if(scripts.test!=='node scripts/run-tests.mjs'||scripts.pretest||scripts.posttest||typeof gate!=='string')return null;
 const steps=gate.split(' && ').map(step=>step==='npm test'?'test':step.match(/^npm run ([\w:-]+)$/)?.[1]);
 return steps.every(Boolean)&&steps.filter(step=>step==='test').length===1?steps:null;
}

const isSpec=file=>/\.spec\.(ts|tsx|mjs)$/.test(file);
// What the repository's runner prepares for several files at once (one compilation, one run of vitest) stays together. Every
// other file is a task of its own. The classification is that of scripts/run-tests.mjs; whatever is unclear goes to it.
export function regressionTasks(files,read,weights={}){
 const together=[],alone=[],specs=[];
 for(const file of files){
  if(isSpec(file)){specs.push(file);continue;}
  const source=file.endsWith('.mjs')?read(file):'';
  (/from\s+["']node:test["']/.test(source)&&!/from\s+["']vitest["']|test-dist/.test(source)?alone:together).push(file);
 }
 const known=Object.values(weights).filter(ms=>Number.isFinite(ms)&&ms>0).sort((a,b)=>a-b);
 const usual=known[Math.floor(known.length*0.75)]??1000,slow=known[Math.floor(known.length*0.95)]??60_000;
 const weight=file=>Number.isFinite(weights[file])&&weights[file]>0?weights[file]:/postgres|browser|integration|native/.test(file)?slow:usual;
 // The longest first, so that none of them is left over at the end.
 const tasks=alone.map(file=>({name:file,files:[file],weight:weight(file)}));
 tasks.push(...specs.map(file=>({name:file,files:[file],spec:true,weight:weight(file)})));
 if(together.length)tasks.push({name:'compiled and vitest files',files:together,shared:true,weight:together.reduce((sum,file)=>sum+weight(file),0)});
 return tasks.sort((a,b)=>b.weight-a.weight||(a.name<b.name?-1:1));
}

// The test files that a change concerns: the changed ones, and those that name a changed file (an import, a path that they read).
// The last two parts of a path identify a file here, because tests import it from different places. This only chooses what is
// run after each step of development: every file of the suite runs before the work is complete.
export function relatedTests(sources,changed){
 const names=changed.map(path=>path.replace(/\.[cm]?[jt]sx?$/,'').replace(/\/index$/,'').split('/').slice(-2).join('/')).filter(name=>name.includes('/'));
 return [...sources.keys()].filter(file=>changed.includes(file)||names.some(name=>sources.get(file).includes(name)));
}

const ENDLESS=`It did not end within ${REGRESSION.taskMs/60_000} min and was stopped.`;
// What a failing file said: the failed test, its error and the place in the file. What differs from run to run is left out,
// because the same failure must read the same, and so are the frames of Node itself.
export function failuresOf(task,result,perFileLimit=REGRESSION.failuresPerFile){
 const text=String(result.output??'').replace(/\u001b\[[0-9;]*m/g,'').replace(/\/tmp\/[\w.-]+/g,'/tmp/…').replace(/\b\d+(\.\d+)?\s?ms\b/g,'… ms').replace(/"duration_ms":[\d.]+,?/g,'');
 const clip=value=>{const kept=value.trim().replace(/\n\s*\n/g,'\n');return kept.length>REGRESSION.failureLength?kept.slice(0,REGRESSION.failureLength-1)+'…':kept;};
 const told=block=>{
  const [title,...lines]=block.split('\n'),cause=lines.findIndex(line=>/^\s*cause: /.test(line));
  const error=(cause<0?lines:lines.slice(cause)).join('\n').replace(/^\s*cause: /,'').replace(/(?:file:\/\/)?\/app\//g,'');
  return clip('test "'+title.slice(5)+'": '+error.split(/\n\s+at (?:[^\n]*\()?node:/)[0]);
 };
 // The runner cuts the summary of vitest at 16,000 characters; then its beginning is all there is.
 const vitest=part=>{
  let errors;try{({errors}=JSON.parse(part.split('\n')[0].replace('Vitest failure summary: ','')));}catch{/* cut */}
  if(!errors?.length)return [{file:task.name,message:clip(part)}];
  return errors.flatMap(({file,errors:said,failures})=>failures?.length?failures.map(({title,message})=>({file,message:clip('test "'+title+'": '+String(message?.[0]??'').split(/\n\s+at [^\n]*\/node_modules\//)[0].replaceAll('/app/',''))})):[{file,message:clip(String(said).replaceAll('/app/',''))}]);
 };
 const failures=[];let file=task.name;
 // Several files in one task are announced by the repository's runner, one line each, before they say anything.
 for(const part of text.split(/^(?=\[\d+\/\d+\] \S|FAIL |Vitest failure summary:|[{]"tests":)/m)){
  const announced=task.shared&&part.match(/^\[\d+\/\d+\] (\S+)/)?.[1];
  if(announced)file=announced;
  if(part.startsWith('FAIL '))failures.push({file,message:told(part)});
  else if(part.startsWith('Vitest failure summary:'))failures.push(...vitest(part));
  // A file that was stopped, or whose tests did not all run, names none that failed.
  const ended=task.shared&&part.match(/^Error: ((?:Test process failed|Incomplete or failed test execution): .*)|^Missing emitted test: .*/m);
  const skipped=task.shared&&part.match(/^Error: (Vitest did not execute every selected file and test successfully)$/m);
  if(skipped)failures.push({file:task.name,message:skipped[1]+'. A skipped test, or one that is still to do, does not count as passed.'});
  if(ended&&!failures.some(failure=>failure.file===file))failures.push({file,message:clip(/ETIMEDOUT/.test(part)?'The file did not end within its time and was stopped.':ended[1]??ended[0])});
 }
 // A file that was killed, or that ended before its report, names no test: its last words are all there is.
 const last=text.trim().slice(-REGRESSION.failureLength);
 if(result.timedOut)failures.push({file:task.name,message:clip(ENDLESS+(last?' Its last output: '+last:''))});
 else if(!failures.length)failures.push({file:task.name,message:clip(last)||'The file ended with '+(result.status??result.signal??'no status')+' and said nothing.'});
 const perFile=new Map();
 return failures.filter((failure,index)=>{
  if(failures.findIndex(other=>other.file===failure.file&&other.message===failure.message)!==index)return false;
  perFile.set(failure.file,(perFile.get(failure.file)??0)+1);return perFile.get(failure.file)<=perFileLimit;
 });
}

// Two failures are the same one when they name the same test. A file that ended without naming one has to say the same words.
const failureKey=({file,message})=>file+'\n'+(message.startsWith(ENDLESS)?ENDLESS:/^test "[^]*?": /.exec(message)?.[0]??message);
const listed=names=>names.slice(0,12).join(', ')+(names.length>12?' and '+(names.length-12)+' more':'');
const count=tasks=>tasks.reduce((sum,task)=>sum+task.files.length,0);

// `run(task,{patience,limitMs})` resolves to {status,signal,timedOut,toolchain,output,seconds}. `runBefore` does the same over
// the commit the project started from, and resolves to null when that commit does not have the task.
export async function runRegression({tasks,lanes,limitMs,run,runBefore=async()=>null,log=()=>{},now=Date.now}){
 const started=now(),left=()=>limitMs-(now()-started),seconds=()=>Math.round((now()-started)/1000);
 const files=count(tasks),beside=Math.min(lanes,tasks.length),expired=`The verifier's ${Math.round(limitMs/60_000)} min limit for this stage expired`;
 let next=0,done=0;
 // One run of a task. `late` and `fault` say why it gives no answer about its files.
 const attempt=async(start,task,patience)=>{
  const rest=Math.min(REGRESSION.taskMs,left());
  if(rest<1000)return {late:`${expired} after ${done} of ${tasks.length} tasks.`};
  try{
   const result=await start(task,{patience,limitMs:rest});
   if(result?.toolchain)throw Error(result.toolchain);
   return result?.timedOut&&rest<REGRESSION.taskMs?{late:`${expired} during ${task.name}.`}:{result};
  }catch(error){return {fault:'Sandbox or toolchain failure: '+error.message};}
 };
 const failures=[],earlier=[],unconfirmed=[],recovered=[];let undecided='';
 // One round is enough, unless its end came from the time that is kept free and none of its failures was one.
 do{
  const failed=[];
  await Promise.all(Array.from({length:beside},async()=>{
   while(next<tasks.length&&!undecided&&!(failed.length&&left()<REGRESSION.answerMs)){
    const task=tasks[next++],{late,fault,result}=await attempt(run,task,REGRESSION.patience);
    if(late){undecided||=late;break;}
    log(`[${++done}/${tasks.length}] ${task.name}${task.shared?' ('+task.files.length+')':''} ${fault??`${result.status===0?'passed':'failed beside others'} in ${result.seconds.toFixed(1)} s`}`);
    // Another file can have taken the disk or the memory from this one, so that a fault is looked at again as well.
    if(fault||result.status!==0)failed.push({task,seconds:result?.seconds??0});
   }
  }));
  // Alone, and the quickest answer first. A file without an answer does not keep the others from theirs.
  failed.sort((a,b)=>a.seconds-b.seconds||(a.task.name<b.task.name?-1:1));
  for(const [index,{task}] of failed.entries()){
   if(index>=REGRESSION.repeats&&failures.length){unconfirmed.push(task.name);continue;}
   const {late,fault,result}=await attempt(run,task,1);
   if(late||fault){undecided||=late??fault;continue;}
   log(`\n[alone] ${task.name} ${result.status===0?'passed':'FAILED'} in ${result.seconds.toFixed(1)} s`);
   if(result.status===0){recovered.push(task.name);continue;}
   log(String(result.output??'').slice(-20_000));
   const {late:over,fault:broken,result:before}=await attempt(runBefore,task,1);
   if(over||broken){undecided||=over??broken;continue;}
   if(before)log(`[before] ${task.name} ${before.status===0?'passed':'FAILED'} on the commit the project started from in ${before.seconds.toFixed(1)} s`);
   const known=new Set(before&&before.status!==0?failuresOf(task,before,Infinity).map(failureKey):[]);
   for(const failure of failuresOf(task,result,Infinity))(known.has(failureKey(failure))?earlier:failures).push(failure);
  }
 }while(next<tasks.length&&!failures.length&&!undecided);
 // The answer does not depend on which of them was faster.
 for(const list of [failures,earlier])list.sort((a,b)=>a.file<b.file?-1:a.file>b.file?1:0);
 const names=list=>[...new Set(list.map(failure=>failure.file))];
 const platformFindings=earlier.map(({file,message})=>({code:'fails-before-this-project',element:file,
  detail:'This test fails in the same way on the commit the project started from. It counts only if the approved contract asks for this very test. '+message}));
 // A confirmed failure is a verdict about the candidate, also when the time ended before every other file was looked at.
 if(failures.length){
  const perFile=new Map(),kept=failures.filter(({file})=>{perFile.set(file,(perFile.get(file)??0)+1);return perFile.get(file)<=REGRESSION.failuresPerFile;});
  return {status:'failed',seconds:seconds(),files,failures:kept,platformFindings,
   detail:`${names(failures).length} of ${files} test files failed, each of them also when it ran alone: ${listed(names(failures))}.`+
    (unconfirmed.length?` ${unconfirmed.length} more failed beside others and were not repeated: ${listed(unconfirmed.sort())}.`:'')+
    (next<tasks.length?` ${count(tasks.slice(next))} more did not run any more.`:'')};
 }
 if(undecided)return {status:'inconclusive',seconds:seconds(),files,failures:[],platformFindings,detail:undecided};
 return {status:'passed',seconds:seconds(),files,failures:[],platformFindings,
  detail:(earlier.length?`No test of ${files} files fails because of this candidate, ${beside} files at a time. ${names(earlier).length} of the files fail in the same way on the commit the project started from: ${listed(names(earlier))}.`:
   `All ${files} test files passed, ${beside} at a time.`)+(recovered.length?` ${recovered.length} of them only alone: ${listed(recovered.sort())}.`:'')};
}

// Runs one command in a sandbox without repeating its output; the end of the output is kept.
export function runCaptured(args,limitMs,bytes=REGRESSION.outputBytes){
 return new Promise(done=>{
  const started=Date.now();let output='',timedOut=false;
  const child=spawn('bwrap',args,{stdio:['ignore','pipe','pipe']});
  const keep=chunk=>{output=(output+chunk.toString()).slice(-bytes);},end=value=>{clearTimeout(timer);done({timedOut,output,seconds:(Date.now()-started)/1000,...value});};
  child.stdout.on('data',keep);child.stderr.on('data',keep);
  const timer=setTimeout(()=>{timedOut=true;child.kill('SIGKILL');},limitMs);
  child.once('error',error=>end({status:null,toolchain:String(error.message)}));
  child.once('close',(status,signal)=>end({status,signal,toolchain:sandboxFault(status,output)}));
 });
}

const RUNNER="await import('/app/scripts/run-tests.mjs')";
const PROBE=`const m=${RUNNER};if(!['inventory','runFiles','runNodeFile','nodeFileTimeout'].every(name=>typeof m[name]==='function'))process.exit(9);console.log(JSON.stringify(m.inventory()));`;
const ONE=`const {runNodeFile,nodeFileTimeout}=${RUNNER};const [file,patience]=process.argv.slice(1),timeout=nodeFileTimeout(file)*Number(patience);
try{runNodeFile(file,'/tmp/katie-test-report.json',{timeout});}
catch(error){console.error(error.cause?.code==='ETIMEDOUT'?'The file did not end within '+timeout/1000+' s and was stopped.':String(error.message));process.exit(1);}`;
const SHARED=`const {runFiles}=${RUNNER};runFiles(process.argv.slice(1));`;
// The repository's runner knows the files named *.test.*. A project may have named its own ones *.spec.* instead: nothing ran them,
// and a test that nobody runs proves nothing. The verifier runs them itself, with the import alias of the application.
const SPEC=`const {startVitest}=await import('/app/node_modules/vitest/dist/node.js');const files=process.argv.slice(1);
const run=await startVitest('test',files,{watch:false,allowOnly:false,include:files,reporters:['default']},{resolve:{alias:{'@':'/app'}}});
const seen=run?.state.getFiles()??[],title=t=>t.suite&&t.suite.name?title(t.suite)+' '+t.name:t.name,all=t=>t.tasks?t.tasks.flatMap(all):[t];
const errors=files.map(file=>{const own=seen.find(f=>f.name===file),tests=own?all(own):[],bad=tests.filter(t=>t.result?.state!=='pass');
 return {file,errors:own?.result?.errors?.[0]?.message??(tests.length?'':'The file holds no test that ran.'),failures:bad.map(t=>({title:title(t),message:[t.result?.errors?.[0]?.stack??t.result?.errors?.[0]?.message??'The test did not run.']}))};}).filter(f=>f.errors||f.failures.length);
await run?.close();if(errors.length||!files.length){console.log('Vitest failure summary: '+JSON.stringify({errors}).slice(0,16000));process.exit(1);}process.exit(0);`;
const script=(code,...args)=>[process.execPath,'--input-type=module','-e',code,...args];

// The suite of the commit in `root`, ready to run; null when its gate or its runner is not the known one (a historical
// tree), so that the caller runs the gate of that tree as a whole. `base` is the commit the project started from.
// `sandbox(tree,artifacts)` gives the arguments of one sandbox over a copy of a commit and a folder for the artifacts of its
// tests, which `collect` receives when they are those of the candidate.
// `changed` limits the suite to the files that concern these paths, and to these paths themselves.
export async function prepareRegression({root,base,changed=null,sandbox,collect=()=>{},temp=process.env.RUNNER_TEMP??tmpdir(),lanes=laneCount(),run=runCaptured,log=console.log}){
 let steps;try{steps=gateSteps(JSON.parse(readFileSync(resolve(root,'package.json'),'utf8')));}catch{return null;}
 if(!steps)return null;
 const directory=mkdtempSync(join(temp,'project-regression-'));let copies=0;
 const remove=path=>{try{rmSync(path,{recursive:true,force:true});}catch{/* what a test has locked there is of no use to anybody */}};
 const git=(tree,...args)=>execFileSync('git',['-c','core.fsmonitor=false','-c','core.hooksPath=/dev/null','--work-tree='+tree,...args],{cwd:root,encoding:'utf8',
  timeout:120_000,maxBuffer:64*1024*1024,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_INDEX_FILE:tree+'.index',GIT_OPTIONAL_LOCKS:'0'}});
 // `use` works with a clean copy of the commit that nobody has used and nobody will use again.
 const over=async(commit,use)=>{
  const tree=join(directory,'copy-'+ ++copies),artifacts=tree+'.artifacts';
  try{
   mkdirSync(tree);mkdirSync(artifacts);git(tree,'read-tree','--reset','-u',commit);
   return await use(tree,artifacts);
  }finally{for(const path of [tree,artifacts,tree+'.index'])remove(path);}
 };
 // The test files of a commit and their text; null when the runner of its tree does not know the same ones. It is asked inside the
 // sandbox. A link among them is not followed here: it has no text, and the runner in its sandbox says what it is.
 const inventory=commit=>over(commit,async(tree,artifacts)=>{
  const tracked=git(tree,'ls-files','-z','--','tests','packages').split('\0'),files=tracked.filter(file=>/\.test\.(ts|mjs)$/.test(file)).sort(),specs=tracked.filter(isSpec).sort();
  const probe=await run([...sandbox(tree,artifacts),...script(PROBE)],60_000,4*1024*1024);
  if(probe.toolchain||probe.timedOut)throw Error(probe.toolchain??'the runner of the tests did not answer within a minute');
  let known=null;try{known=JSON.parse(probe.output.trim().split('\n').at(-1));}catch{/* another runner */}
  return probe.status===0&&files.length&&Array.isArray(known)&&JSON.stringify([...known].sort())===JSON.stringify(files)?
   new Map([...files,...specs].map(file=>[file,lstatSync(join(tree,file)).isFile()?readFileSync(join(tree,file),'utf8'):''])):null;
 });
 const perform=(commit,task,files,{patience,limitMs})=>over(commit,async(tree,artifacts)=>{
  const result=await run([...sandbox(tree,artifacts),...(task.spec?script(SPEC,...files):task.shared?script(SHARED,...files):script(ONE,task.name,String(patience)))],limitMs);
  if(commit==='HEAD')collect(artifacts);
  if(result.status!==0)return result;
  try{git(tree,'diff','--no-ext-diff','--exit-code','--name-only',commit,'--',...OWN_FILES);return result;}
  catch(error){
   // Only this status is the answer "something differs"; any other one is a fault of git, which says nothing about the candidate.
   if(error.status!==1)throw error;
   return {...result,status:1,output:'Its tests passed, but they changed tracked files of the repository: '+listed(String(error.stdout??'').trim().split('\n'))+'.'};
  }
 });
 try{
  const sources=await inventory('HEAD');
  if(!sources){remove(directory);return null;}
  let weights={};try{weights=JSON.parse(readFileSync(resolve(root,'scripts/ci/timings.json'),'utf8'));}catch{/* they only decide the order */}
  const selected=changed?relatedTests(sources,changed):[...sources.keys()];
  const tasks=regressionTasks(selected,file=>sources.get(file),weights);
  let earlier;
  return {steps,dispose:()=>remove(directory),async suite(limitMs){
   if(!tasks.length)return {status:'passed',detail:`None of the ${sources.size} test files concerns this change.`,failures:[],platformFindings:[]};
   log(`Regression suite: ${selected.length} of ${sources.size} files as ${tasks.length} tasks, ${Math.min(lanes,tasks.length)} at a time.`);
   return runRegression({tasks,lanes,limitMs,log,run:(task,options)=>perform('HEAD',task,task.files,options),
    async runBefore(task,options){
     if(base&&earlier===undefined)earlier=await inventory(base);
     const files=task.files.filter(file=>earlier?.has(file));
     return files.length?perform(base,task,files,options):null;
    }});
  }};
 }catch(error){
  // Without a copy or an answer nothing is known about the candidate: the suite has no result, and every other stage still runs.
  remove(directory);return {steps,dispose:()=>{},suite:async()=>{throw Error('The regression suite could not be prepared: '+error.message);}};
 }
}
