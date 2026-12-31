import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {modules} from './helpers/load-project-modules.mjs';
import {gameFixture,counterCheck} from './fixtures/game-project.mjs';

// The writer of a plan computes its scenarios (lib/missions/simulation.ts): its programs run in a sealed sandbox, and the
// application runs the last one on exactly the plan that goes to the independent review.
const load=modules();
const {runSimulation,simulate,checkedPlan,simulationEvidence,SIMULATION_LIMIT}=load('@/lib/missions/simulation');
const returned=async(program,specification)=>{const run=await runSimulation(program,specification);assert.equal(run.error,undefined);return run.value;};

test('a program gets the plan and nothing else of the world it runs in',async()=>{
 process.env.SIMULATION_TEST_SECRET='must not be seen';
 try{
  const names=['process','require','module','fetch','XMLHttpRequest','WebSocket','setTimeout','setInterval','Date','performance','WebAssembly','Worker','Buffer','Deno','std','os','navigator'];
  assert.equal(await returned(JSON.stringify(names)+'.filter(n=>typeof globalThis[n]!=="undefined")'),'[]');
  assert.equal(await returned('this.constructor.constructor("return typeof process+typeof require")()'),'undefinedundefined');
  const everything=await returned('Object.getOwnPropertyNames(globalThis).join()');assert.doesNotMatch(everything,/secret|env/i);
  assert.match((await runSimulation('import("node:fs").then(()=>print("in"));1',null)).output,/^$/);
  assert.match((await runSimulation('Math.random()',null)).error,/deterministic/);
 }finally{delete process.env.SIMULATION_TEST_SECRET;}
 assert.equal(await returned('print("moves",3,{a:1});specification.name',{name:'Board'}),'Board');
 // What a program changes, in the plan or in its world, is gone with it.
 const plan={name:'Board'};await returned('specification.name="x";Array.prototype.map=null;1',plan);
 assert.equal(plan.name,'Board');assert.equal(await returned('[1].map(x=>x+1)'),'[2]');
});

test('a program that never ends, takes all memory, floods the output or is broken ends with its reason',async()=>{
 const [endless,memory,flood,syntax,long,deep]=await Promise.all([runSimulation('print("begun");for(;;);',null,undefined,1),runSimulation('const a=[];for(;;)a.push(new Array(100000).fill(1));',null),
  runSimulation('for(let i=0;i<1e5;i++)print("x".repeat(100));1',null),runSimulation('const = 1',null),runSimulation(' '.repeat(SIMULATION_LIMIT.program+1),null),runSimulation('(function f(){f()})()',null)]);
 assert.equal(endless.error,'stopped after 1 seconds');assert.equal(endless.output,'begun');
 assert.match(memory.error,/out of memory|null/i);assert.ok(flood.output.length<=SIMULATION_LIMIT.output);assert.match(syntax.error,/SyntaxError/);assert.match(long.error,/at most 10000/);assert.match(deep.error,/stack/i);
 for(const run of [endless,memory,flood,syntax,long,deep])assert.equal(run.unavailable,undefined);
 assert.deepEqual(await runSimulation('let s=0;for(let i=0;i<1000;i++)s=(s*31+i)%997;s',null),await runSimulation('let s=0;for(let i=0;i<1000;i++)s=(s*31+i)%997;s',null),'the same program gives the same answer');
});

test('one use of the tool answers with what the program printed, and keeps a program that defines a check',async()=>{
 const f=gameFixture(),plan={game:f.game};
 assert.deepEqual(await simulate(JSON.stringify({program:'print("hello");1+1'}),plan),{program:null,answer:{printed:'hello',returned:'2',definesCheck:false}});
 const used=await simulate(JSON.stringify({program:counterCheck+';check(specification)'}),plan);
 assert.equal(used.program,counterCheck+';check(specification)');assert.deepEqual(JSON.parse(used.answer.returned),[{scenario:'model',ok:true},{scenario:'browser',ok:true}]);
 assert.match((await simulate('no JSON',plan)).answer.error,/must be a script/);
});

const counter=(change=()=>{})=>{const f=gameFixture(),plan={game:f.game,finalContract:f.contract,milestones:[{contract:f.contract}],definitionOfDone:{live:[{name:'signs in',steps:[{action:'click',selector:'#in'},{action:'expectText',selector:'#user',value:'Ann'}]}]}};change(plan);return JSON.stringify(plan);};
test('exactly the plan that is handed over is checked, and what the check left out is named',async()=>{
 const {problems,record}=await checkedPlan(counterCheck,counter());
 assert.deepEqual(problems,[]);assert.deepEqual([record.checked,record.notChecked],[['model','browser'],['signs in']]);
 const evidence=simulationEvidence(record);assert.deepEqual([evidence.program,evidence.notChecked],[counterCheck,['signs in']]);assert.equal(simulationEvidence(undefined),undefined);
 assert.match(evidence.note,/clickAny the first usable selector and of it the first element in the order of the page/);
 const refused=async(pattern,program,text=counter())=>{const r=await checkedPlan(program,text);assert.match(r.problems.join('\n'),pattern);assert.equal(r.record,undefined);};
 await refused(/Simulation of model: step 1: the count is 1/,counterCheck,counter(p=>{p.game.acceptance.scenarios[0].steps[0].expectedState.count=5;}));
 await refused(/were not simulated/,undefined);
 await refused(/check of the simulation failed: ReferenceError/,'function check(){return missing}');
 await refused(/must return/,'function check(){return "fine"}');
 await refused(/leaves out these model scenarios: model/,'function check(){return []}');
 await refused(/unknown scenarios: other/,counterCheck.replace('return specification','return [{scenario:"other",ok:true}].concat(specification').replace('  return {scenario:id,ok:true};\n });','  return {scenario:id,ok:true};\n }));'));
});

test('a check that finds everything right proves nothing and is refused',async()=>{
 const yes='function check(s){return s.game.acceptance.scenarios.map(({id})=>({scenario:id,ok:true}))}';
 assert.match((await checkedPlan(yes,counter())).problems.join(),/accepts a wrong expected result, so it proves nothing about: model, browser/);
 // One that plays the model but never reads what the page shows is refused for the browser scenario only.
 const half=counterCheck.replace("step.action==='expectText'&&step.value!==String(state.count)",'false');
 const {problems}=await checkedPlan(half,counter());assert.match(problems.join(),/nothing about: browser\./);
});

test('a check may answer with 1 and 0; any other form is named with its entry',async()=>{
 const numbers=counterCheck+';const own=check;check=s=>own(s).map(r=>({...r,ok:r.ok?1:0}))';
 assert.deepEqual((await checkedPlan(numbers,counter())).record.checked,['model','browser']);
 const words='function check(s){return [{scenario:"model",ok:1},{scenario:"browser",ok:"yes"}]}';
 assert.match((await checkedPlan(words,counter())).problems.join(),/ok:true or false,problem\}\]; entry 2 is \{"scenario":"browser","ok":"yes"\}/);
});

test('any project can compute what a computation decides; without a game nothing has to be',async()=>{
 const order=total=>JSON.stringify({milestones:[],finalContract:{path:'/order',scenarios:[{name:'discount',steps:[{action:'fill',selector:'#quantity',value:'12'},{action:'expectText',selector:'#total',value:total}]}]},definitionOfDone:{live:[]}});
 const program='function check(s){return s.finalContract.scenarios.map(({name,steps})=>{const cents=Number(steps[0].value)*250,total=((steps[0].value>=10?cents*0.9:cents)/100).toFixed(2);return {scenario:name,ok:steps[1].value===total,problem:"the total is "+total}})}';
 assert.deepEqual((await checkedPlan(program,order('27.00'))).record.checked,['discount']);
 assert.deepEqual((await checkedPlan(program,order('30.00'))).problems,['Simulation of discount: the total is 27.00']);
 assert.deepEqual(await checkedPlan(undefined,order('30.00')),{problems:[]});
});

test('a sandbox that cannot start leaves the plan to its independent review',async()=>{
 const broken=async()=>({output:'',defines:false,unavailable:true,error:'no thread'});
 assert.deepEqual(await checkedPlan(counterCheck,counter(),broken),{problems:[],unavailable:'no thread'});
 // Nor did the first program of a writer run there, so none was saved.
 assert.deepEqual(await checkedPlan(undefined,counter(),broken),{problems:[],unavailable:'no thread'});
});

test('the function that runs the steps carries the sandbox',()=>{
 const config=readFileSync('next.config.ts','utf8'),route=config.slice(config.indexOf('"/api/internal/missions/run"')).split('\n')[0];
 assert.ok(route.includes('./vendor/quickjs/**'));
 // The engine is the published one, byte for byte.
 const readme=readFileSync('vendor/quickjs/README.md','utf8');
 for(const file of ['core.js','engine.js','ffi-types.js'])assert.ok(readme.includes(createHash('sha256').update(readFileSync('vendor/quickjs/'+file)).digest('hex')),file);
});
