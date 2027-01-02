import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {Worker} from 'node:worker_threads';
import {canonical} from '@/lib/projects/contract';
import {parseJSON} from './types';

// The writer of a plan runs small programs of its own, to find scenarios that the rules allow and to check the ones it
// proposes. A program runs in QuickJS, compiled to WebAssembly, inside a thread without an environment. It gets the plan as
// data and gives back text: no host function, module, file, network, clock or randomness exists in there. What a program
// finds says only what follows from the rules its writer put into it. Whether those are the right rules is for the
// independent review, which reads the program; the plan never carries it, so the later implementation neither sees it nor
// is measured by it.
type Row=Record<string,unknown>;
const isRow=(value:unknown):value is Row=>value!==null&&typeof value==='object'&&!Array.isArray(value);
export const SIMULATION_LIMIT={program:10_000,output:6_000,seconds:20,memory:96*1024*1024,runs:4} as const;

export type SimulationRun={output:string;value?:string;error?:string;defines:boolean;unavailable?:true};
const SANDBOX=`
const {parentPort,workerData:job}=require('node:worker_threads');
(async()=>{
 const load=(name,need=require)=>{const module={exports:{}};new Function('module','exports','require',require('node:fs').readFileSync(job.engine+'/'+name,'utf8'))(module,module.exports,need);return module.exports;};
 const {newQuickJSWASMModuleFromVariant}=load('core.js',()=>load('ffi-types.js')),variant=load('engine.js');
 const engine=await newQuickJSWASMModuleFromVariant(variant.default??variant),runtime=engine.newRuntime();
 runtime.setMemoryLimit(job.memory);runtime.setMaxStackSize(512*1024);
 const context=runtime.newContext(),answer={output:'',defines:false};
 const evaluate=(code,name)=>{
  const result=context.evalCode(code,name);
  if(result.error){const e=context.dump(result.error);result.error.dispose();throw Error(e&&typeof e==='object'?String(e.name)+': '+String(e.message)+(e.stack?' at '+String(e.stack).trim().split('\\n')[0].trim():''):String(e));}
  const value=context.dump(result.value);result.value.dispose();return value;
 };
 evaluate('{const lines=[];let size=0;const text=v=>typeof v==="string"?v:v===undefined?"undefined":JSON.stringify(v);'
  +'globalThis.print=(...v)=>{if(size<'+job.output+'){const line=v.map(text).join(" ").slice(0,'+job.output+');size+=line.length+1;lines.push(line);}};globalThis.console={log:print};'
  +'Object.defineProperty(globalThis,"__printed",{value:()=>lines.join("\\\\n")});Object.defineProperty(globalThis,"__text",{value:text});'
  +'delete globalThis.Date;delete globalThis.performance;Math.random=()=>{throw Error("A simulation is deterministic: write a seeded generator")};}'
  +'globalThis.specification=JSON.parse('+JSON.stringify(JSON.stringify(job.specification))+');','setup');
 const end=Date.now()+job.seconds*1000;runtime.setInterruptHandler(()=>Date.now()>end);
 try{
  const value=evaluate(job.call?job.program+'\\n;__text('+job.call+')':'__text((0,eval)('+JSON.stringify(job.program)+'))','program');
  if(value!=='undefined')answer.value=String(value);
 }catch(error){answer.error=Date.now()>end?'stopped after '+job.seconds+' seconds':error.message;}
 runtime.setInterruptHandler(()=>false);
 try{answer.output=String(evaluate('__printed()','output'));answer.defines=evaluate('typeof check==="function"','output')===true;}catch{/* No memory was left for it. */}
 parentPort.postMessage(answer);
})().catch(error=>parentPort.postMessage({output:'',defines:false,error:String(error&&error.message),unavailable:true}));
`;
/** One run in a sandbox of its own. It always answers: with what the program printed and returned, or with why it ended. */
export function runSimulation(program:string,specification:unknown,call?:string,seconds:number=SIMULATION_LIMIT.seconds):Promise<SimulationRun>{
 if(program.length>SIMULATION_LIMIT.program)return Promise.resolve({output:'',defines:false,error:`the program has ${program.length} characters; at most ${SIMULATION_LIMIT.program}`});
 return new Promise(resolve=>{
  let worker:Worker|undefined;
  const finish=(run:SimulationRun)=>{clearTimeout(timer);void worker?.terminate();resolve(run);};
  // The engine ends a program by itself. This ends the thread should it not.
  const timer=setTimeout(()=>finish({output:'',defines:false,error:'stopped after '+seconds+' seconds'}),(seconds+10)*1000);
  const broken=(error:unknown)=>finish({output:'',defines:false,unavailable:true,error:error instanceof Error?error.message:'the sandbox ended'});
  try{
   worker=new Worker(SANDBOX,{eval:true,env:{},execArgv:[],workerData:{engine:join(process.cwd(),'vendor/quickjs'),program,specification:specification??null,call,memory:SIMULATION_LIMIT.memory,seconds,output:SIMULATION_LIMIT.output},resourceLimits:{maxOldGenerationSizeMb:192}});
   worker.once('message',(run:SimulationRun)=>finish({...run,output:run.output.slice(0,SIMULATION_LIMIT.output)}));
   worker.once('error',broken);worker.once('exit',()=>broken(null));
  }catch(error){broken(error);}
 });
}

export const SIMULATION_TOOL={type:'function',name:'run_simulation',strict:true,
 description:'Run a deterministic JavaScript program in an isolated sandbox and get what it prints and returns.',
 parameters:{type:'object',properties:{program:{type:'string',description:`A complete ES2020 script of at most ${SIMULATION_LIMIT.program} characters.`}},required:['program'],additionalProperties:false}} as const;
/** The answer to one use of the tool. */
export async function simulate(args:string,specification:unknown){
 let program:unknown;try{program=(JSON.parse(args) as Row).program;}catch{/* Answered below. */}
 if(typeof program!=='string'||!program.trim())return {program:null,answer:{error:'program must be a script'}};
 const run=await runSimulation(program,specification);
 if(run.unavailable)console.error('[Missions] The simulation sandbox is unavailable',{error:run.error});
 return {program:run.defines?program:null,answer:{...(run.output?{printed:run.output}:{}),...(run.value!==undefined?{returned:run.value.slice(0,SIMULATION_LIMIT.output)}:{}),...(run.error?{error:run.error}:{}),definesCheck:run.defines}};
}

type Step=Row&{action?:unknown};
type Scenario={name:string;steps:Step[]};
/** Every scenario of a plan under the name that a check uses for it. A registered browser scenario and its copies are one. */
function scenariosOf(plan:Row):{scenarios:Scenario[];models:string[]}{
 const rows=(value:unknown)=>(Array.isArray(value)?value:[]).filter(isRow);
 const registered=rows((((plan.game as Row|undefined)?.acceptance) as Row|undefined)?.scenarios),contracts=[plan.finalContract,...rows(plan.milestones).map(m=>m.contract)].filter(isRow);
 const all=[...registered.map(s=>({name:String(s.id),steps:rows(s.steps)})),...[...contracts.flatMap(c=>rows(c.scenarios)),...rows((plan.definitionOfDone as Row|undefined)?.live)].map(s=>({name:String(s.name),steps:rows(s.steps)}))];
 return {scenarios:all,models:registered.filter(s=>s.kind==='model').map(s=>String(s.id))};
}
/** A value that is certainly another one, in the smallest place. */
function other(value:unknown):unknown{
 if(typeof value==='number')return value+1;if(typeof value==='boolean')return !value;if(typeof value==='string')return value+'~';
 if(Array.isArray(value))return value.length?[other(value[0]),...value.slice(1)]:['~'];
 if(isRow(value)){const key=Object.keys(value)[0];return key===undefined?{'~':1}:{...value,[key]:other(value[key])};}
 return '~';
}
/** Changes the last result that a scenario expects, so that the scenario is wrong now. False: it states no result that can be. */
function spoil(steps:Step[]):boolean{
 for(const step of [...steps].reverse()){
  if('expectedState' in step){step.expectedState=other(step.expectedState);return true;}
  if(step.action==='expectText'){step.value=String(step.value)+'~';return true;}
  if(['expectMatch','expectApi','expectResponse'].includes(String(step.action))){step.pattern='~never~';return true;}
  if(step.action==='repeat'&&isRow(step.until)){step.until={...step.until,pattern:'~never~'};return true;}
 }
 return false;
}
export type SimulationRecord={program:string;planHash:string;checked:string[];notChecked:string[]};
type Verdicts=Array<{scenario:string;ok:boolean;problem?:string}>;
function verdicts(run:SimulationRun):Verdicts{
 if(run.error)throw Error(run.error);
 let value:unknown;try{value=JSON.parse(run.value??'');}catch{throw Error('check(specification) must return a list');}
 if(!Array.isArray(value))throw Error('check(specification) must return a list of {scenario,ok,problem}');
 return value.map((v,index)=>{
  const ok=!isRow(v)?undefined:v.ok===1?true:v.ok===0?false:v.ok;
  if(!isRow(v)||typeof v.scenario!=='string'||typeof ok!=='boolean')throw Error(`check(specification) must return [{scenario:its id or name,ok:true or false,problem}]; entry ${index+1} is ${String(JSON.stringify(v)).slice(0,200)}`);
  return {scenario:v.scenario,ok,...(typeof v.problem==='string'?{problem:v.problem}:{})};
 });
}
/**
 * Runs the writer's check on exactly the plan it hands over. The problems go back to the writer; a plan without any goes to
 * its independent review with the program and the list of what it did not check. A check that also accepts scenarios whose
 * expected results the application has made wrong proves nothing and is refused.
 */
export async function checkedPlan(program:string|null|undefined,text:string,run=runSimulation):Promise<{problems:string[];record?:SimulationRecord;unavailable?:string}>{
 const plan=parseJSON(text) as Row,{scenarios,models}=scenariosOf(plan),names=[...new Set(scenarios.map(s=>s.name))];
 if(!program){
  if(!models.length)return {problems:[]};
  // Its writer could not define a check where no program runs at all.
  const probe=await run('1',null);
  return probe.unavailable?{problems:[],unavailable:probe.error}:{problems:['Its scenarios were not simulated. Use run_simulation with a program that defines check(specification)']};
 }
 const first=await run(program,plan,'check(specification)');
 if(first.unavailable)return {problems:[],unavailable:first.error};
 let results:Verdicts;try{results=verdicts(first);}catch(error){return {problems:['The check of the simulation failed: '+(error as Error).message]};}
 const checked=[...new Set(results.map(r=>r.scenario))],problems:string[]=[];
 const unknown=checked.filter(name=>!names.includes(name));
 if(unknown.length)problems.push('The simulation reports unknown scenarios: '+unknown.slice(0,8).join(', '));
 for(const r of results.filter(r=>!r.ok).slice(0,12))problems.push(`Simulation of ${r.scenario}: ${String(r.problem??'it does not follow the rules').slice(0,400)}`);
 const missing=models.filter(name=>!checked.includes(name));
 if(missing.length)problems.push('The simulation leaves out these model scenarios: '+missing.join(', '));
 if(problems.length)return {problems};
 const wrong=structuredClone(plan),spoiled=new Set<string>();
 for(const s of scenariosOf(wrong).scenarios)if(checked.includes(s.name)&&spoil(s.steps))spoiled.add(s.name);
 if(spoiled.size){
  const second=await run(program,wrong,'check(specification)');
  if(second.unavailable)return {problems:[],unavailable:second.error};
  let blind:string[]=[];
  // A check that ends with an error over a wrong result has noticed it.
  try{const again=verdicts(second);blind=[...spoiled].filter(name=>!again.some(r=>r.scenario===name&&!r.ok));}catch{/* Noticed. */}
  if(blind.length)return {problems:['The check accepts a wrong expected result, so it proves nothing about: '+blind.join(', ')+'. Compare every expected state, text and pattern with the simulated one, or leave out a scenario that cannot be simulated']};
 }
 return {problems:[],record:{program,planHash:createHash('sha256').update(canonical(plan)).digest('hex'),checked,notChecked:names.filter(name=>!checked.includes(name))}};
}
/** What the independent review gets of it. */
export const simulationEvidence=(record:unknown)=>isRow(record)&&typeof record.program==='string'?{program:record.program,checked:record.checked,notChecked:record.notChecked,
 note:'The application ran this program on exactly this specification, and it found every scenario in "checked" possible and its expected results right under the rules in the program. The writer of the specification wrote the program: it is a claim about the rules, not evidence for them. Compare its rules with the sources and the requirements yourself, and look for a rule that is missing, wrong or made to fit a scenario. Scenarios in "notChecked" were not run by anything. The browser checks are deterministic too: click uses its one element, and clickAny the first usable selector and of it the first element in the order of the page. A game that both sides play by such clicks has one course, not many: where the program played that course to its end under the right rules and in the order the specification gives the page, the end is reached within the written steps. Then judge the rules and the order, not whether another course could last longer.'}:undefined;

export const SIMULATION_RULE=`
SIMULATION: whatever in this specification a computation can decide is computed, not imagined: moves and states of a game, calculations, orderings, state machines, limits. The tool run_simulation runs your own deterministic JavaScript program in a sealed sandbox. print(...) shows text, and the global "specification" is the saved version, or null. There is no clock, randomness, file, network or module. Use it to work out the rules, to search for short scenarios that are possible from their real starting point, and to find the exact states and texts they expect.
Runs are few and each one repeats this whole conversation: search for all scenarios in one program, and check all of them in the next.
Before you answer, run a program that defines function check(specification) and call it with your proposed scenarios. It takes the complete specification with game.acceptance.scenarios, finalContract.scenarios and definitionOfDone.live, plays each scenario that a computation can decide step by step from its starting point, refuses every step that the rules do not allow, compares every expected state, text and pattern, and returns [{scenario:its id or name,ok:true|false,problem:"step 7: ..."}]. The application runs the last such program on exactly the specification you return, and again with expected results it has made wrong, which it must notice. All scenarios of kind model are checked; leave out one that nothing can compute, such as a sign-in or the answer of a real model.
Write the rules in the program from the sources and requirements, never from the expected results of a scenario and never from existing or planned application code. The program is not part of the specification, and no requirement mentions it. An independent reviewer reads it. savedSimulation is your last program; it stays in use until you run another one that defines check.`;
