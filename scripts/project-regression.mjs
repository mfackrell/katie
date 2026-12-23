import {spawn,execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {availableParallelism,tmpdir,totalmem} from 'node:os';
import {join,resolve} from 'node:path';

// The repository's regression suite inside the trusted verifier.
//
// One after another its files take longer than one verification may: the suite grows with every release, and a stage that
// runs out of time decides nothing, so that no candidate could pass any more. Here every file runs in a sandbox of its own
// (its own network, processes and /tmp), as many beside each other as the machine carries.
//
// Which files run is what the candidate's commit holds, never what a table knows. A file that fails beside others is run
// again alone, and only that counts: this is the condition in which the suite ran before.
export const REGRESSION=Object.freeze({
 // One sandbox of a database suite or a browser stays well below this.
 laneMemoryBytes:3*1024**3,
 // The runner's own time limit of one file is measured on a machine that does nothing else.
 patience:3,
 // So many files are repeated alone in any case. Beyond them one confirmed failure is enough for the verdict.
 repeats:12,
 outputBytes:400_000,failuresPerFile:4,failures:25,failureLength:560,
});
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

// What the repository's runner prepares for several files at once (one compilation, one run of vitest) stays together. Every
// other file is a task of its own. The classification is that of scripts/run-tests.mjs; whatever is unclear goes to it.
export function regressionTasks(files,read,weights={}){
 const together=[],alone=[];
 for(const file of files){
  const source=file.endsWith('.mjs')?read(file):'';
  (/from\s+["']node:test["']/.test(source)&&!/from\s+["']vitest["']|test-dist/.test(source)?alone:together).push(file);
 }
 const known=Object.values(weights).filter(ms=>Number.isFinite(ms)&&ms>0).sort((a,b)=>a-b);
 const usual=known[Math.floor(known.length*0.75)]??1000,slow=known[Math.floor(known.length*0.95)]??60_000;
 const weight=file=>Number.isFinite(weights[file])&&weights[file]>0?weights[file]:/postgres|browser|integration|native/.test(file)?slow:usual;
 // The longest first, so that none of them is left over at the end.
 const tasks=alone.map(file=>({name:file,files:[file],weight:weight(file)}));
 if(together.length)tasks.push({name:'compiled and vitest files',files:together,shared:true,weight:together.reduce((sum,file)=>sum+weight(file),0)});
 return tasks.sort((a,b)=>b.weight-a.weight||(a.name<b.name?-1:1));
}

// What a failing file said: the failed test, its error and the place in the file. What differs from run to run is left out,
// because the same failure must read the same, and so are the frames of Node itself.
export function failuresOf(task,result){
 const text=String(result.output??'').replace(/\u001b\[[0-9;]*m/g,'').replace(/\/tmp\/[\w.-]+/g,'/tmp/…').replace(/\b\d+(\.\d+)?\s?ms\b/g,'… ms');
 const clip=value=>{const kept=value.trim().replace(/\n\s*\n/g,'\n');return kept.length>REGRESSION.failureLength?kept.slice(0,REGRESSION.failureLength-1)+'…':kept;};
 const told=block=>{
  const [title,...lines]=block.split('\n'),cause=lines.findIndex(line=>/^\s*cause: /.test(line));
  const error=(cause<0?lines:lines.slice(cause)).join('\n').replace(/^\s*cause: /,'').replaceAll('file:///app/','');
  return clip('test "'+title.slice(5)+'": '+error.split(/\n\s+at [^\n]*node:internal/)[0]);
 };
 const failures=[];let file=task.name;
 // Several files in one task are announced by the repository's runner, one line each, before they say anything.
 for(const part of text.split(/^(?=\[\d+\/\d+\] \S|FAIL |Vitest failure summary:|[{]"tests":)/m)){
  const announced=task.shared&&part.match(/^\[\d+\/\d+\] (\S+)/)?.[1];
  if(announced)file=announced;
  if(part.startsWith('FAIL '))failures.push({file,message:told(part)});
  else if(part.startsWith('Vitest failure summary:'))failures.push({file:task.name,message:clip(part)});
 }
 // A file that was killed, or that ended before its report, names no test: its last words are all there is.
 if(!failures.length)failures.push({file:task.name,message:clip(text.trim().slice(-REGRESSION.failureLength))||'The file ended with '+(result.status??result.signal??'no status')+' and said nothing.'});
 const perFile=new Map();
 return failures.filter((failure,index)=>{
  if(failures.findIndex(other=>other.file===failure.file&&other.message===failure.message)!==index)return false;
  perFile.set(failure.file,(perFile.get(failure.file)??0)+1);return perFile.get(failure.file)<=REGRESSION.failuresPerFile;
 });
}

// `run(task,{lane,patience,limitMs})` resolves to {status,signal,timedOut,toolchain,output,seconds}.
export async function runRegression({tasks,lanes,limitMs,run,log=()=>{},now=Date.now}){
 const started=now(),left=()=>limitMs-(now()-started),files=tasks.reduce((sum,task)=>sum+task.files.length,0);
 const seconds=()=>Math.round((now()-started)/1000);
 let next=0,done=0,undecided='';
 const attempt=async(task,options)=>{
  if(left()<1000){undecided||=`The verifier's ${Math.round(limitMs/60000)} min limit for this stage expired after ${done} of ${tasks.length} tasks.`;return null;}
  const result=await run(task,{...options,limitMs:left()});
  if(result.toolchain)undecided||='Sandbox or toolchain failure: '+result.toolchain;
  else if(result.timedOut)undecided||=`The verifier's ${Math.round(limitMs/60000)} min limit for this stage expired during ${task.name}.`;
  return undecided?null:result;
 };
 const failed=[];
 await Promise.all(Array.from({length:Math.min(lanes,tasks.length)},async(_,lane)=>{
  while(next<tasks.length&&!undecided){
   const task=tasks[next++],result=await attempt(task,{lane,patience:REGRESSION.patience});
   if(!result)break;
   log(`[${++done}/${tasks.length}] ${task.name}${task.shared?' ('+task.files.length+')':''} ${result.status===0?'passed':'failed beside others'} in ${result.seconds.toFixed(1)} s`);
   if(result.status!==0)failed.push(task);
  }
 }));
 // Alone, in an order that does not depend on which of them was faster.
 failed.sort((a,b)=>a.weight-b.weight||(a.name<b.name?-1:1));
 const confirmed=[],unconfirmed=[],recovered=[];
 for(const [index,task] of failed.entries()){
  if(undecided)break;
  if(index>=REGRESSION.repeats&&confirmed.length){unconfirmed.push(task);continue;}
  const result=await attempt(task,{lane:0,patience:1});
  if(!result)break;
  log(`\n[alone] ${task.name} ${result.status===0?'passed':'FAILED'} in ${result.seconds.toFixed(1)} s`);
  if(result.status===0){recovered.push(task.name);continue;}
  log(String(result.output??'').slice(-20_000));
  confirmed.push({task,result});
 }
 // A confirmed failure is a verdict about the candidate, also when the time ended before every other file was looked at.
 if(confirmed.length){
  const failures=confirmed.sort((a,b)=>a.task.name<b.task.name?-1:1).flatMap(({task,result})=>failuresOf(task,result));
  const names=[...new Set(failures.map(failure=>failure.file))];
  return {status:'failed',seconds:seconds(),files,failures:failures.slice(0,REGRESSION.failures),
   detail:`${names.length} of ${files} test files failed, each of them also when it ran alone: ${names.slice(0,12).join(', ')}${names.length>12?' and '+(names.length-12)+' more':''}.`+
    (unconfirmed.length?` ${unconfirmed.length} more failed beside others and were not repeated: ${unconfirmed.map(task=>task.name).sort().slice(0,12).join(', ')}.`:'')};
 }
 if(undecided)return {status:'inconclusive',seconds:seconds(),files,failures:[],detail:undecided};
 return {status:'passed',seconds:seconds(),files,failures:[],detail:`All ${files} test files passed, ${Math.min(lanes,tasks.length)} at a time.`+
  (recovered.length?` ${recovered.length} of them only alone: ${recovered.sort().slice(0,12).join(', ')}.`:'')};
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
  child.once('close',(status,signal)=>end({status,signal}));
 });
}

const RUNNER="await import('/app/scripts/run-tests.mjs')";
const PROBE=`const m=${RUNNER};if(!['inventory','runFiles','runNodeFile','nodeFileTimeout'].every(name=>typeof m[name]==='function'))process.exit(9);console.log(JSON.stringify(m.inventory()));`;
const ONE=`const {runNodeFile,nodeFileTimeout}=${RUNNER};const [file,patience]=process.argv.slice(1);runNodeFile(file,'/tmp/katie-test-report.json',{timeout:nodeFileTimeout(file)*Number(patience)});`;
const SHARED=`const {runFiles}=${RUNNER};runFiles(process.argv.slice(1));`;
const script=(code,...args)=>[process.execPath,'--input-type=module','-e',code,...args];

// The suite of the commit in `root`, ready to run; null when its gate or its runner is not the known one (a historical
// tree), so that the caller runs the gate of that tree as a whole. `sandbox(tree)` gives the arguments of one sandbox over a
// copy of the candidate's tree: beside each other the files must not share what they write there.
export async function prepareRegression({root,sandbox,temp=process.env.RUNNER_TEMP??tmpdir(),lanes=laneCount(),run=runCaptured,log=console.log}){
 let steps;try{steps=gateSteps(JSON.parse(readFileSync(resolve(root,'package.json'),'utf8')));}catch{return null;}
 if(!steps)return null;
 const directory=mkdtempSync(join(temp,'project-regression-')),index=join(directory,'index');
 const dispose=()=>{try{rmSync(directory,{recursive:true,force:true});}catch{/* what a test left there is of no use to anybody */}};
 const git=(...args)=>execFileSync('git',['-c','core.fsmonitor=false','-c','core.hooksPath=/dev/null',...args],{cwd:root,encoding:'utf8',
  timeout:120_000,maxBuffer:64*1024*1024,env:{...process.env,GIT_INDEX_FILE:index,GIT_OPTIONAL_LOCKS:'0'}});
 try{
  const files=git('ls-tree','-r','-z','--name-only','HEAD','--','tests','packages').split('\0').filter(file=>/\.test\.(ts|mjs)$/.test(file)).sort();
  git('read-tree','HEAD');
  const trees=Array.from({length:lanes},(_,lane)=>{const tree=join(directory,'lane-'+lane);mkdirSync(tree);git('checkout-index','--all','--quiet','--prefix='+tree+'/');return tree;});
  // The runner of the candidate's tree must know the same files. It is asked inside the sandbox.
  const probe=await run([...sandbox(trees[0]),...script(PROBE)],60_000,4*1024*1024);
  let known=null;try{known=JSON.parse(probe.output.trim().split('\n').at(-1));}catch{/* another runner */}
  if(probe.status!==0||!files.length||!Array.isArray(known)||JSON.stringify([...known].sort())!==JSON.stringify(files)){dispose();return null;}
  let weights={};try{weights=JSON.parse(readFileSync(resolve(root,'scripts/ci/timings.json'),'utf8'));}catch{/* they only decide the order */}
  const tasks=regressionTasks(files,file=>readFileSync(join(trees[0],file),'utf8'),weights);
  return {steps,dispose,async suite(limitMs){
   log(`Regression suite: ${files.length} files as ${tasks.length} tasks, ${Math.min(lanes,tasks.length)} at a time.`);
   const result=await runRegression({tasks,lanes,limitMs,log,run:(task,{lane,patience,limitMs:rest})=>
    run([...sandbox(trees[lane]),...(task.shared?script(SHARED,...task.files):script(ONE,task.name,String(patience)))],rest)});
   if(result.status!=='passed')return result;
   for(const tree of trees)try{git('--work-tree='+tree,'diff','--no-ext-diff','--exit-code','--name-only','HEAD','--');}
   catch(error){return {...result,status:'failed',detail:'The candidate\'s checks modified tracked files: '+String(error.stdout??'').trim().split('\n').slice(0,12).join(', ')+'.'};}
   return result;
  }};
 }catch(error){dispose();throw error;}
}
