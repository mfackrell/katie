import {spawnSync} from 'node:child_process';
import {readFileSync,realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {sandboxArgs} from './project-sandbox.mjs';
import {firstDifference,positionState,runGameModelAcceptance} from './project-game-rules.mjs';
// Plays a version 2 game by its own interface and judges the engine and the computer player. Candidate code runs in one
// sandboxed process, which only reports what it saw; the verdicts are made here, outside of it. The programs below are
// functions so that they are read and checked as code, but they run as text in other places: none may use a name of this file.

// Bounds of the platform, not of one game. A limit in wall time would report a working engine as hung on a loaded
// machine, so calls and samples are bounded by the processor time they used; wall time only ends a process that the
// machine does not serve, and that says nothing about the candidate.
export const PROBE_LIMITS=Object.freeze({
 gameMs:420_000,        // wall time of the whole process; the default of KATIE_VERIFIER_GAME_MS (scripts/project-ci.mjs)
 engineCallMs:10_000,   // processor time of one engine call, far above any rule of a board game
 opponentCallMs:20_000, // and of one decision, four times the longest move a plan may declare
 callWallMs:120_000,    // wall time of one call that did not get its processor time
 playoutMs:30_000,positionMs:45_000,gamesMs:180_000, // processor time of the three samples; together they leave the wall limit room
 initialPlayouts:24,positionPlayouts:6,playoutActions:300, // random games from the initial state and from each position
 strangers:12,          // moves of other states tried in one state
 positions:120,         // states in which the computer player is asked
 replies:20_000,        // answers tried when looking two actions deep in one of them
 gameActions:400,       // a game without an end is cut here and is not won
 memoryMb:1024,         // of the thread that runs candidate code; a phone gives a page less
 tickMs:100,repeat:false});
const FINDINGS=3;       // of one code and level: enough to see the pattern, few enough to leave room for the others
const SHOWN_CHARS=20_000; // of a state or an action in a finding: whole for a board game, bounded for a runaway value

// Two processors may be two threads of one core. While other processes run, the same work then takes up to twice the
// processor time (1.77 times on a runner of GitHub), so what they ran meanwhile takes up to half of a measured time off.
// A busy machine thus never makes a computer player too slow. On a machine that does nothing else, as the verifier's
// during these checks, every millisecond counts.
export const ownTime=(used,others)=>used-Math.min(used,Math.max(0,others))/2;

// ---- Inside a candidate's context, before its code. It speaks only text with the outside: an object of another realm
// would lead candidate code out of its context.
function candidateContext(chance) {
 'use strict';
 const {parse,stringify}=JSON,{apply,construct,getPrototypeOf,ownKeys}=Reflect,{defineProperty,keys,prototype:plain}=Object,{isArray}=Array,{imul}=Math,text=String,compile=Function,Fault=Error;
 const Kinds={Map,Set,RegExp,ArrayBuffer,DataView,Array};
 // Candidate code may catch the error of a closed clock and go on differently, so every access is also kept here.
 let used='',outside='',seed=0,functions={},exported={};
 const refuse=name=>{used||=name;throw new Fault(name+' is not available to a game module under verification');};
 const place=(target,name,value)=>defineProperty(target,name,{value,writable:true,configurable:true,enumerable:false});
 place(Math,'random',chance?function random(){seed=seed+0x6D2B79F5|0;let t=imul(seed^seed>>>15,1|seed);t=t+imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;}:function random(){return refuse('Math.random');});
 // Only reading the time is closed: a date made from a value, or a test for one in a general copy, tells no time.
 const Real=Date,Clock=function Date(...values){if(!new.target)refuse('Date()');if(!values.length)refuse('new Date()');return construct(Real,values,new.target);};
 Clock.prototype=Real.prototype;place(Real.prototype,'constructor',Clock);
 for(const name of ['parse','UTC'])place(Clock,name,Real[name]);
 place(Clock,'now',function now(){return refuse('Date.now');});place(globalThis,'Date',Clock);
 place(Intl,'DateTimeFormat',function DateTimeFormat(){return refuse('Intl.DateTimeFormat');});
 const close=(target,label,names)=>{for(const name of names)defineProperty(target,name,{configurable:true,get:()=>name==='timeOrigin'||name==='timing'?refuse(label+name):()=>refuse(label+name)});return target;};
 place(globalThis,'performance',close({},'performance.',['now','mark','measure','toJSON','timeOrigin','timing']));
 if(typeof Temporal==='object')close(Temporal.Now,'Temporal.Now.',ownKeys(Temporal.Now).filter(name=>typeof name==='string'));
 // What can wait without using processor time would escape the limit of a call.
 for(const name of ['Atomics','SharedArrayBuffer','WebAssembly'])delete globalThis[name];
 // Browsers and Node have structuredClone and engines copy their state with it; a bare context has not.
 place(globalThis,'structuredClone',function structuredClone(value){
  const seen=new Kinds.Map(),copy=x=>{
   if(typeof x==='function'||typeof x==='symbol')throw new Fault('a '+typeof x+' could not be cloned');
   if(x===null||typeof x!=='object')return x;
   if(seen.has(x))return seen.get(x);
   const keep=y=>{seen.set(x,y);return y;};
   if(isArray(x)){const y=keep(new Kinds.Array(x.length));for(const key of keys(x))y[key]=copy(x[key]);return y;}
   if(x instanceof Real)return keep(construct(Real,[+x]));
   if(x instanceof Kinds.RegExp)return keep(new Kinds.RegExp(x.source,x.flags));
   if(x instanceof Kinds.Map){const y=keep(new Kinds.Map());for(const [key,item] of x)y.set(copy(key),copy(item));return y;}
   if(x instanceof Kinds.Set){const y=keep(new Kinds.Set());for(const item of x)y.add(copy(item));return y;}
   if(x instanceof Kinds.ArrayBuffer)return keep(x.slice(0));
   if(Kinds.ArrayBuffer.isView(x))return keep(new x.constructor(copy(x.buffer),x.byteOffset,x instanceof Kinds.DataView?x.byteLength:x.length));
   const y=keep({});for(const key of keys(x))y[key]=copy(x[key]);return y;};
  return copy(value);});
 // The first place at which a value is not plain JSON: the rest of its path and what stands there.
 const odd=x=>{
  if(x===null||typeof x==='string'||typeof x==='boolean')return '';
  if(typeof x==='number')return x-x===0?'':' is '+x;
  if(typeof x!=='object')return x===undefined?' is undefined':' is a '+typeof x;
  if(isArray(x)){for(let i=0;i<x.length;i++){const found=odd(x[i]);if(found)return '['+i+']'+found;}return '';}
  const kind=getPrototypeOf(x);if(kind!==null&&kind!==plain)return ' is an instance of '+text(kind.constructor?.name||'another class');
  for(const key of keys(x)){const found=odd(x[key]);if(found)return '.'+key+found;}
  return '';};
 const say=error=>{try{return (error!==null&&typeof error==='object'&&'message' in error?text(error.name||'Error')+': '+text(error.message):'threw '+text(error)).slice(0,300)+'';}catch{return 'threw a value that cannot be shown';}};
 // One call. The answer has three lines: facts about the call, its value as JSON, and an argument that it changed.
 return (name,first,second,start)=>{
  used='';outside='';seed=start|0;let value,error='',wrong='',json='',changed='',after='';
  try{
   if(name==='load'){
    // An import is answered only with the module loaded before this one, under the names the caller has resolved to it.
    const names=parse(second),earlier=exported;exported={};functions={};
    apply(compile,undefined,['exports','require',first+'\n'])(exported,spec=>{
     for(let i=0;i<names.length;i++)if(names[i]===spec)return earlier;
     outside+=(outside?', ':'')+text(spec);throw new Fault('import of '+text(spec)+' is not available to a game module under verification');});
    value=[];for(const key of ['transition','legalActions','status','chooseAction'])if(typeof exported[key]==='function'){functions[key]=exported[key];value[value.length]=key;}
   }else{
    const args=second===''?[parse(first)]:[parse(first),parse(second)],sent=[first,second];
    value=apply(functions[name],undefined,args);
    for(let i=0;i<args.length&&!changed;i++){let now;try{now=stringify(args[i]);}catch{now='null';}if(now!==sent[i]){changed=i?'action':'state';after=now??'null';}}
   }
  }catch(thrown){error=say(thrown);}
  if(!error)try{json=stringify(value)??'';wrong=odd(value);}catch(thrown){json='';wrong=' cannot be written as JSON: '+say(thrown);}
  return '{"error":'+stringify(error)+',"used":'+stringify(used)+',"outside":'+stringify(outside)+',"odd":'+stringify(wrong)+',"changed":"'+changed+'"}\n'+json+'\n'+after;};
}

// ---- The thread that runs candidate code. It reports facts as JSON text and ends without waiting for anything, so that
// what a candidate left behind (a promise, a callback) never runs.
function workerProgram(ownTime) {
 'use strict';
 const {workerData,parentPort}=require('node:worker_threads'),vm=require('node:vm');
 const {plan,limits,context,engine,opponent,shared}=workerData;
 const post=fact=>parentPort.postMessage(JSON.stringify(fact));
 const usage=typeof process.threadCpuUsage==='function'?process.threadCpuUsage:process.cpuUsage,cpu=()=>{const {user,system}=usage();return (user+system)/1000;};
 // The times that a verdict hangs on: `watch` starts one, and what it returns reads it.
 const os=require('node:os'),others=()=>{const {user,system}=process.cpuUsage();return os.cpus().reduce((sum,{times})=>sum+times.user+times.nice+times.sys+times.irq,-(user+system)/1000);};
 const watch=()=>{const from=cpu(),ran=others();return ()=>ownTime(cpu()-from,others()-ran);};
 // Every random choice comes from a generator started with the names of what it is for, never from the state of another
 // one: a call repeated for its time, or a sample cut by its allowance, then changes no later choice.
 const hash=words=>{let h=2166136261;for(const c of words.join('|'))h=Math.imul(h^c.codePointAt(0),16777619);return h|0;};
 const generator=(...words)=>{let seed=hash(words);return ()=>{seed=seed+0x6D2B79F5|0;let t=Math.imul(seed^seed>>>15,1|seed);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;};};
 const one=(list,random)=>list[Math.floor(random()*list.length)];
 // States and actions are compared as values: the order in which a candidate writes its keys means nothing.
 const canon=x=>Array.isArray(x)?'['+x.map(canon).join(',')+']':x&&typeof x==='object'?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canon(x[k])).join(',')+'}':JSON.stringify(x);
 const names=new Map(),canonical=text=>{let known=names.get(text);if(known===undefined){known=canon(JSON.parse(text));if(names.size>50000)names.clear();names.set(text,known);}return known;};
 const same=(a,b)=>a===b||canon(JSON.parse(a))===canon(JSON.parse(b));

 // ---- calls into candidate code
 const head=new Int32Array(shared,0,3),label=Buffer.from(shared,16),KIND={load:1,transition:2,legalActions:3,status:4,open:5,chooseAction:6};
 let at={},where='{}';const place=next=>{at=next;where=JSON.stringify(next);};
 const call=(box,name,first,second='',seed=0)=>{
  const loading=name==='load'||name==='open';
  Atomics.store(head,2,label.write(where+'\n'+(loading?'':second+'\n'+first)));Atomics.store(head,1,KIND[name]);Atomics.add(head,0,1);
  const text=box(loading?'load':name,first,second,seed);
  Atomics.store(head,1,0);
  const a=text.indexOf('\n'),b=text.indexOf('\n',a+1),answer=JSON.parse(text.slice(0,a));answer.value=text.slice(a+1,b);answer.after=text.slice(b+1);return answer;};
 // An ordinary global object where the runtime offers one: in a contextified object every use of a global such as Math is
 // many times slower than in a browser, and the measured time of a move would be the verifier's and not the candidate's.
 const open=chance=>vm.runInContext(context,vm.createContext(vm.constants?.DONT_CONTEXTIFY??Object.create(null),{codeGeneration:{strings:true,wasm:false}}))(chance);
 const E=open(false);

 // ---- what the engine must hold; the first few of each kind are reported with the state they were seen in
 const totals={},told=new Set();
 const broken=(code,fact)=>{const key=hash([code,fact.state??'',fact.action??'',fact.rule??'']);if(told.has(key))return;told.add(key);
  totals[code]=(totals[code]??0)+1;if(totals[code]<=limits.findings)post({broken:{code,...at,...fact}});};
 const ask=(name,state,action='')=>{
  const answer=call(E,name,state,action),seen={call:name,state,...(action?{action}:{})};
  if(answer.used)broken('engine-uses-chance-or-clock',{...seen,used:answer.used});
  if(answer.changed)broken('input-mutated',{...seen,changed:answer.changed,expected:answer.changed==='state'?state:action,actual:answer.after});
  if(answer.error&&!answer.used)broken('engine-threw',{...seen,error:answer.error});
  return answer.error?null:answer;};
 const status=state=>{
  const answer=ask('status',state);if(!answer)return null;
  const s=answer.value?JSON.parse(answer.value):null;
  if(s===null||typeof s!=='object'||typeof s.over!=='boolean'||!('toMove' in s)||!('winner' in s)){broken('status-inconsistent',{state,rule:'shape',returned:answer.value.slice(0,200)||'nothing'});return null;}
  return {over:s.over,toMove:canon(s.toMove),winner:canon(s.winner),raw:answer.value};};
 const NONE='null';
 const legal=state=>{
  const answer=ask('legalActions',state);if(!answer)return null;
  const list=answer.value?JSON.parse(answer.value):null,odd=answer.odd&&!/\w is undefined$/.test(answer.odd)?answer.odd:'';
  if(!Array.isArray(list)||odd||list.includes(null)){broken('engine-interface',{state,rule:'list',returned:!Array.isArray(list)?answer.value.slice(0,200)||'nothing':odd?'$'+odd:'a list with null in it'});return null;}
  const actions=list.map(action=>JSON.stringify(action));actions.raw=answer.value;return actions;};
 const step=(state,action)=>{
  const answer=ask('transition',state,action);if(!answer)return null;
  if(answer.odd)broken('unserializable-state',{state,action,odd:answer.odd});
  return answer.value||null;};
 // The rules that tie status and legalActions together, in every state the run comes to.
 const consistent=(state,now,count)=>{
  const wrong=rule=>broken('status-inconsistent',{state,rule,returned:now.raw});
  if(now.over&&count)wrong('over-with-actions');if(!now.over&&!count)wrong('actions-missing');
  if(now.over&&now.toMove!==NONE)wrong('over-to-move');if(!now.over&&now.toMove===NONE)wrong('no-side-to-move');
  if(!now.over&&now.winner!==NONE)wrong('winner-too-early');};

 // ---- loading and the registered scenarios
 place({scenario:'loading'});
 const engineLoad=engine.missing?{missing:true}:call(E,'load',engine.code,'[]');
 post({engine:{missing:!!engineLoad.missing,error:engineLoad.error,used:engineLoad.used,outside:engineLoad.outside,exports:JSON.parse(engineLoad.value||'[]')}});
 const has=new Set(JSON.parse(engineLoad.value||'[]')),plays=['transition','legalActions','status'].every(name=>has.has(name));
 if(has.has('transition'))for(const scenario of plan.scenarios){
  let state=scenario.start;
  for(const [index,action] of scenario.steps.entries()){
   place({scenario:scenario.id,step:index});
   const answer=call(E,'transition',state,action);
   post({replay:{scenario:scenario.id,step:index,state,action,next:answer.value,error:answer.error,used:answer.used,changed:answer.changed}});
   if(answer.error||!answer.value)break;
   state=answer.value;
  }
 }
 // The computer player has its own copy of the engine, so nothing it does to that copy reaches the one that judges it.
 let O=null;
 if(opponent){
  place({scenario:'loading'});let load={missing:true};
  if(!opponent.missing&&!engineLoad.missing&&!engineLoad.error){O=open(true);call(O,'load',engine.code,'[]');load=call(O,'open',opponent.code,JSON.stringify(opponent.names));}
  if(opponent.missing||O)post({opponent:{missing:!!opponent.missing,error:load.error,used:load.used,outside:load.outside,exports:JSON.parse(load.value||'[]')}});
  if(!JSON.parse(load.value||'[]').includes('chooseAction')||load.outside)O=null;
 }

 // ---- random games by the engine's own rules
 const tally={planned:0,played:0,ended:0,steps:0,cut:false};
 const moves=[],known=new Set(),seats=new Set(),winners=new Map(),visited=new Set(),ends=[];let regular=[],every=1,count=0;
 const again=(name,state,action,first)=>{const answer=call(E,name,state,action);
  if(answer.error||!answer.value||!same(answer.value,first))broken('not-deterministic',{call:name,state,...(action?{action}:{}),expected:first,actual:answer.error||answer.value||'nothing'});};
 const playout=(start,number,until)=>{
  const random=generator(plan.gameId,'playout',start.name,number),trace=[];let state=start.state,earlier=[],played='';
  for(let n=0;;n++){
   place({scenario:start.name+', playout '+number,step:n,...(n===0&&start.position?{position:start.position}:{})});
   // Also inside a game: a slow engine would otherwise go far beyond its allowance before the next one starts.
   if(cpu()>=until){tally.cut=true;return trace;}
   const now=status(state),list=now&&legal(state);if(!list)return trace;
   const keys=list.map(canonical),listed=new Set(keys);
   if(listed.size<keys.length)for(const [i,key] of keys.entries())if(keys.indexOf(key)<i)broken('duplicate-legal-action',{state,action:list[i]});
   consistent(state,now,list.length);
   const over=now.over||!list.length;
   // A move that is legal elsewhere must change nothing here: first the last one again and those of the state before.
   // Where nothing is listed although the game goes on, nobody can tell what is legal.
   const strange=new Map(),offer=action=>{const key=canonical(action);if(strange.size<limits.strangers&&!listed.has(key))strange.set(key,action);};
   if(played)offer(played);for(const action of earlier.slice(0,limits.strangers/2))offer(action);
   for(let i=0;moves.length&&i<limits.strangers*4;i++)offer(one(moves,random));
   if(!now.over&&!list.length)strange.clear();
   for(const action of strange.values()){
    const next=step(state,action);if(next===null||same(next,state))continue;
    // A listed move written with other details is still that move.
    if(over)broken('terminal-state-changed',{state,action,expected:state,actual:next});
    else if(!list.some(other=>{const value=call(E,'transition',state,other).value;return value&&same(value,next);}))broken('unlisted-action-accepted',{state,action,expected:state,actual:next});
   }
   again('status',state,'',now.raw);again('legalActions',state,'',list.raw);
   if(over){tally.ended++;if(n&&now.winner!==NONE&&!winners.has(now.winner))winners.set(now.winner,{at,state,raw:now.raw});trace.ended=true;return trace;}
   if(now.toMove!==NONE)seats.add(now.toMove);trace.push({at,state});
   if(n>=limits.playoutActions)return trace;
   played=one(list,random);const next=step(state,played);if(next===null)return trace;
   again('transition',state,played,next);
   if(same(next,state)){broken('legal-action-changed-nothing',{state,action:played});return trace;}
   for(const [i,key] of keys.entries())if(!known.has(key)&&moves.length<5000){known.add(key);moves.push(list[i]);}
   earlier=list;state=next;tally.steps++;
  }
 };
 if(plays){
  const until=cpu()+limits.playoutMs,rounds=start=>start.position?limits.positionPlayouts:limits.initialPlayouts;
  tally.planned=plan.starts.reduce((sum,start)=>sum+rounds(start),0);
  for(let round=1;round<=Math.max(limits.initialPlayouts,limits.positionPlayouts)&&!tally.cut;round++)for(const start of plan.starts){
   if(round>rounds(start))continue;
   if(cpu()>=until){tally.cut=true;break;}
   const trace=playout(start,round,until);if(!tally.cut)tally.played++;
   // The states for the computer player: the last two before an end, where a win or a loss in one move is found, and of
   // all others every k-th.
   for(const [i,item] of trace.entries()){
    if(trace.ended&&i>=trace.length-2){if(ends.length<limits.positions/2&&!ends.some(other=>other.state===item.state))ends.push(item);continue;}
    const key=hash([item.state]);if(visited.has(key))continue;visited.add(key);
    if(count++%every===0){regular.push(item);if(regular.length>2*limits.positions){every*=2;regular=regular.filter((_,index)=>index%2===0);}}
   }
  }
  // Sides were seen to move and a game was won in play, but never by one of them: then nothing below could tell a win from a
  // loss, so nobody is asked.
  if(winners.size&&![...winners.keys()].some(winner=>seats.has(winner))){const {at:seen,state,raw}=winners.values().next().value;place(seen);broken('status-inconsistent',{state,rule:'strange-winner',returned:raw});O=null;}
 }
 post({playouts:tally});

 // ---- the computer player in single states
 const slowest={},decide=(level,state,list,...purpose)=>{
  const seed=hash([plan.gameId,level,...purpose]),times=[];
  const measure=()=>{const took=watch(),answer=call(O,'chooseAction',state,JSON.stringify(level),seed);times.push(took());return answer;};
  // A first call can be slow for reasons of the machine. It is repeated from the same seed, and the least time counts.
  const answer=measure();if(limits.repeat||times[0]>plan.movems){measure();measure();}
  slowest[level]=Math.max(slowest[level]??0,Math.min(...times));
  const value=answer.error?'':answer.value,key=value?canonical(value):'';
  return {level,error:answer.error,used:answer.used,odd:answer.odd,value,index:key?list.findIndex(action=>canonical(action)===key):-1,times:times.map(Math.round)};};
 // What each legal action leads to: the mover wins, the game ends otherwise, the mover moves again, another side can win
 // at once, or none of these. Another side is one that was seen to move: a word like draw for the winner is nobody's win.
 // The number of calls is bounded by count, so the answer never depends on the machine.
 const examine=item=>{
  place(item.at);const {state}=item,now=status(state),list=now&&legal(state);if(!list||now.over||!list.length)return null;
  let calls=0;const replies=[],outcomes=list.map((action,index)=>{
   const next=step(state,action),after=next&&status(next);if(!after)return 'unknown';
   if(same(next,state))broken('legal-action-changed-nothing',{state,action});
   if(after.over)return after.winner===now.toMove?'win':seats.has(after.winner)?'lost':'over';
   if(after.toMove===now.toMove)return 'again';
   if(after.toMove!==NONE)seats.add(after.toMove);
   const answers=legal(next);if(!answers)return 'unknown';
   for(const reply of answers){
    if(++calls>limits.replies)return 'unknown';
    const last=step(next,reply),result=last&&status(last);if(!result)return 'unknown';
    if(result.over&&result.winner!==now.toMove&&seats.has(result.winner)){replies[index]=reply;return 'lets';}
   }
   return 'safe';});
  return {at:item.at,state,actions:list,outcomes,replies};};
 const sample={sampled:0,examined:0,judged:0,cut:false};
 if(O&&plays){
  const from=cpu(),until=from+limits.positionMs;
  const chosen=new Map();for(const start of plan.starts)chosen.set(start.state,{at:{scenario:start.name+', playout 1',step:0},state:start.state});
  for(const item of ends)chosen.set(item.state,chosen.get(item.state)??item);
  const room=Math.max(0,limits.positions-chosen.size),every=Math.max(1,Math.ceil(regular.length/Math.max(1,room)));
  for(const [i,item] of regular.entries())if(room&&i%every===0)chosen.set(item.state,chosen.get(item.state)??item);
  // Looking ahead gets two fifths of the allowance; the rest is for the player's own decisions.
  const states=[];sample.sampled=chosen.size;
  for(const item of chosen.values()){if(cpu()>=from+limits.positionMs*.4){sample.cut=true;break;}const seen=examine(item);if(seen)states.push(seen);}
  sample.examined=states.length;
  // Where a sound level can fail comes first, so a cut takes away the least.
  const rank=item=>item.outcomes.includes('win')?0:item.outcomes.some(outcome=>outcome==='lets'||outcome==='lost')&&item.outcomes.some(outcome=>outcome==='safe'||outcome==='over')?1:2;
  const order=states.map((item,index)=>({...item,rank:rank(item),index})).sort((a,b)=>a.rank-b.rank||a.index-b.index);
  judging:for(const item of order){
   for(const [i,level] of plan.levels.entries()){
    if(cpu()>=until){sample.cut=true;break judging;}
    if(!i)post({state:{number:item.index,...item.at,state:item.state,actions:item.actions,outcomes:item.outcomes,replies:item.replies}});
    place(item.at);post({choice:{number:item.index,...decide(level.id,item.state,item.actions,'state',item.index)}});
   }
   sample.judged++;
  }
 }
 post({states:sample});

 // ---- games between levels
 if(O&&plays){
  const spent=watch();
  const game=(level,against,number)=>{
   const opening=generator(plan.gameId,'opening',level.id,against,number),chance=generator(plan.gameId,'random',level.id,number);let state=plan.starts[0].state,first=null;
   for(let move=0;move<limits.gameActions;move++){
    place({scenario:'game '+number+' against '+against,step:move});
    if(spent()>=limits.gamesMs)return 'unfinished';
    const now=status(state),list=now&&legal(state);if(!list)return 'broken';
    // Even games: the measured level plays the side that acted first and the other level every other side; odd games: the reverse.
    first??=now.toMove;const mine=side=>(side===first)===(number%2===0);
    if(now.over||!list.length)return !seats.has(now.winner)?'drawn':mine(now.winner)?'won':'lost';
    let action;
    if(move<2)action=one(list,opening);
    else{
     const player=mine(now.toMove)?level.id:against;
     if(player==='random')action=one(list,chance);
     else{const choice=decide(player,state,list,'game',level.id,against,number,move);
      if(choice.index<0||choice.used||Math.min(...choice.times)>plan.movems)post({move:{...at,state,...choice}});
      if(choice.index<0)return 'broken';action=list[choice.index];}
    }
    const next=step(state,action);if(next===null)return 'broken';state=next;
   }
   return 'cut';};
  for(const level of plan.levels)if(level.beats){
   const [against,wins,games]=level.beats,results={won:0,lost:0,drawn:0,cut:0,broken:0};let played=0,unfinished=false;
   while(played<games&&results.won<wins&&results.won+games-played>=wins){
    const result=game(level,against,played);if(result==='unfinished'){unfinished=true;break;}
    results[result]++;played++;}
   post({series:{level:level.id,against,wins,games,played,...results,unfinished}});
  }
 }
 post({done:{totals,slowest:Object.fromEntries(Object.entries(slowest).map(([level,ms])=>[level,Math.round(ms)])),processorMs:Math.round(cpu())}});
 process.exit();
}

// ---- The process in the sandbox: starts that thread, watches its calls and hands its facts on.
function driverProgram() {
 'use strict';
 const fs=require('node:fs'),path=require('node:path').posix,{Worker}=require('node:worker_threads');
 const {plan,limits,context,worker}=JSON.parse(fs.readFileSync(0,'utf8')),ts=require('typescript');
 const read=file=>{let source;try{source=fs.readFileSync(file,'utf8');}catch{return {missing:true};}
  return {code:ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText};};
 const engine=read(plan.enginePath),opponent=plan.opponentPath?read(plan.opponentPath):null;
 if(opponent?.code){
  // The ways to write an import of the engine: relative or from the root, with or without its extension.
  const bare=file=>file.replace(/\.(?:ts|mjs|js)$/,''),target=bare(plan.enginePath);
  const leads=spec=>{const file=spec.startsWith('@/')?path.normalize(spec.slice(2)):spec.startsWith('.')?path.join(path.dirname(plan.opponentPath),spec):null;return file!==null&&(bare(file)===target||path.join(file,'index')===target);};
  opponent.names=[...new Set([...opponent.code.matchAll(/\brequire\(\s*(["'`])([^"'`]+)\1\s*\)/g)].map(found=>found[2]))].filter(leads);
 }
 const shared=new SharedArrayBuffer(16+65536),head=new Int32Array(shared,0,3),facts=[],CALLS=['','load','transition','legalActions','status','open','chooseAction'];
 const cpu=()=>{const {user,system}=process.cpuUsage();return (user+system)/1000;},began=performance.now();let ended=false;
 const running=()=>{const [seen='{}',action='',state='']=Buffer.from(new Uint8Array(shared,16,Atomics.load(head,2)).slice()).toString('utf8').split('\n');return {call:CALLS[Atomics.load(head,1)],...JSON.parse(seen),action,state};};
 // Written before anything is stopped, and then the whole process ends at once: a thread inside a long native call would
 // not let it end in an orderly way.
 const end=result=>{if(ended)return;ended=true;
  const report=Buffer.from('{"version":1,"facts":['+facts.join(',')+'],"end":'+JSON.stringify({...result,processorMs:Math.round(cpu()),wallMs:Math.round(performance.now()-began)})+'}'),pause=new Int32Array(new SharedArrayBuffer(4));
  // The pipe takes a part at a time and refuses more until it was read.
  for(let sent=0;sent<report.length;)try{sent+=fs.writeSync(1,report,sent);}catch(error){if(error.code!=='EAGAIN')throw error;Atomics.wait(pause,0,0,5);}
  process.kill(process.pid,'SIGKILL');};
 const thread=new Worker(worker,{eval:true,env:{},resourceLimits:{maxOldGenerationSizeMb:limits.memoryMb},workerData:{plan,limits,context,engine,opponent,shared}});
 thread.on('message',fact=>facts.push(fact));
 thread.on('error',error=>end(error?.code==='ERR_WORKER_OUT_OF_MEMORY'&&Atomics.load(head,1)?{memory:running()}:{failed:String(error?.stack??error).slice(0,1500)}));
 thread.on('exit',()=>end({}));
 // The limits of a call count from the moment it is first seen here. Only the whole process has a clock that another
 // thread can read; what this one uses is next to nothing.
 let number=-1,since=null,told=0;
 setInterval(()=>{
  const now=Atomics.load(head,0),kind=Atomics.load(head,1),wall=performance.now();
  if(wall-began>=told+30000){told=wall-began;try{fs.writeSync(2,'probe: '+Math.round(told/1000)+' s, '+Math.round(cpu()/1000)+' s of processor time\n');}catch{/* nobody reads it now */}}
  if(!kind){since=null;return;}
  // One step that asks for far more memory than the thread may have ends this whole process, and nothing can report it then.
  // So the call that runs while much memory is in use is named beforehand.
  if(process.memoryUsage.rss()>limits.memoryMb*2**19){const {state,action,...at}=running();try{fs.writeSync(2,'running '+JSON.stringify({...at,...(at.call==='chooseAction'?{action}:{})})+'\n');}catch{/* nobody reads it now */}}
  if(now!==number||!since){number=now;since={wall,cpu:cpu()};return;}
  const used=cpu()-since.cpu,limit=CALLS[kind]==='chooseAction'||CALLS[kind]==='open'?limits.opponentCallMs:limits.engineCallMs;
  if(used>=limit)end({stuck:{...running(),usedMs:Math.round(used)}});
  else if(wall-since.wall>=limits.callWallMs)end({starved:{...running(),usedMs:Math.round(used),waitedMs:Math.round(wall-since.wall)}});
 },limits.tickMs);
}

// ---- outside the sandbox: the plan as the programs above read it, and one run of them
const programText=program=>'('+program+')';
function probeInput({enginePath,rules,acceptance},limits) {
 const {opponent}=acceptance,start=id=>JSON.stringify(positionState(rules,acceptance,id));
 return {plan:{gameId:acceptance.gameId,enginePath,opponentPath:opponent?.path??null,movems:opponent?.movems,levels:(opponent?.levels??[]).map(({id,beats})=>({id,beats})),
   starts:[{name:'initial state',state:start()},...acceptance.positions.map(({id})=>({name:'position '+id,position:id,state:start(id)}))],
   scenarios:acceptance.scenarios.filter(s=>s.kind==='model').map(s=>({id:s.id,start:start(s.from),steps:s.steps.map(step=>JSON.stringify(step.action))}))},
  limits:{...limits,findings:FINDINGS},context:programText(candidateContext),worker:programText(workerProgram)+'('+programText(ownTime)+')'};
}
const unfinished=note=>Object.assign(Error(note),{inconclusive:true});
// Code is compiled on the thread that runs it. A compiler in the background gets no turn on a busy machine, the code stays
// in its slow form, and the same move then takes several times the processor time: the machine would decide the verdict.
const STEADY='--no-concurrent-recompilation';
function observe(game,command,args,cwd,limits) {
 const run=spawnSync(command,[...args,STEADY,'-e',programText(driverProgram)+'()'],{input:JSON.stringify(probeInput(game,limits)),cwd,encoding:'utf8',timeout:limits.gameMs,killSignal:'SIGKILL',maxBuffer:256*1024*1024});
 let report=null;try{report=JSON.parse(run.stdout);}catch{/* it was stopped before it could write one */}
 const text=String(run.stderr??'').trim(),fatal=/^FATAL ERROR: .*$/m.exec(text)?.[0],said=fatal??text.slice(-300);
 if(!report&&fatal?.includes('heap limit'))return {facts:[],end:{memory:read([...text.matchAll(/^running (.*)$/gm)].at(-1)?.[1])??{}}};
 // Nothing below says anything about the candidate: the machine or the sandbox did not carry the checks to their end.
 if(!report)throw unfinished(run.error?.code==='ETIMEDOUT'?'The game checks did not end within '+Math.round(limits.gameMs/1000)+' s of wall time. '+said:'The game checks could not run: '+(run.error?.message??'exit '+(run.status??run.signal))+'. '+said);
 const {facts,end}=report,{starved}=end;
 if(starved)throw unfinished('The machine did not give the game checks their processor time: '+CALLS[starved.call]+' ('+starved.scenario+(starved.step===undefined?'':', step '+starved.step)+') had '+starved.usedMs+' ms of processor time in '+starved.waitedMs+' ms.');
 if(end.failed||!end.stuck&&!end.memory&&!facts.some(fact=>fact.done))throw unfinished('The game checks ended early: '+(end.failed??said));
 return report;
}

// ---- verdicts
const CALLS={load:'loading the engine file',open:'loading the computer player',transition:'transition',legalActions:'legalActions',status:'status',chooseAction:'chooseAction'};
const STATUS_RULES={shape:'status must return {over, toMove, winner} with over true or false','over-with-actions':'status says that the game is over, but legalActions still lists actions',
 'actions-missing':'legalActions lists nothing, but status says that the game is not over','over-to-move':'status says that the game is over, but toMove is not null',
 'no-side-to-move':'status says that the game is not over, but toMove is null','winner-too-early':'status names a winner although the game is not over',
 'strange-winner':'status names a winner that toMove never names; both must call a side the same'};
const CODES=['engine-interface','engine-threw','engine-call-did-not-return','engine-uses-chance-or-clock','model-scenario','input-mutated','not-deterministic','unserializable-state','status-inconsistent','duplicate-legal-action','legal-action-changed-nothing','terminal-state-changed','unlisted-action-accepted',
 'opponent-interface','opponent-threw','opponent-call-did-not-return','opponent-reads-clock','opponent-illegal-action','opponent-missed-win','opponent-allowed-loss','opponent-too-slow','opponent-beats-not-met','opponent-games-unfinished'];
// Findings in the order they were made, a few of each code and level, and how often each was made. `detail` never holds a
// measured number: the repair recognises a repeated failure by its text. What was measured goes into `evidence`.
function ledger() {
 const kept=[],totals={},cut=text=>text?.length>SHOWN_CHARS?text.slice(0,SHOWN_CHARS)+' ... (cut)':text;
 const add=(code,detail,{element,scenario,step,action,difference,evidence,state}={})=>{
  const key=code+(element?' '+element:''),nth=totals[key]=(totals[key]??0)+1;if(nth>FINDINGS)return;
  // One state of each kind is shown when it is short; the local command below shows all of them.
  const notes=[evidence,nth===1&&state&&state.length<=450?'state: '+state:''].filter(Boolean).join('; ');
  kept.push({nth,failure:{code,...(element?{element}:{}),...(scenario?{scenario}:{}),...(step===undefined?{}:{step}),...(action?{action:cut(action)}:{}),...(difference?{difference}:{}),detail:cut(detail),...(notes?{evidence:notes}:{}),...(state?{state:cut(state)}:{})}});};
 // One of every kind comes before the second of any, because a reader keeps only the first part of a long list.
 const failures=()=>kept.map((item,index)=>({...item,index})).sort((a,b)=>a.nth-b.nth||CODES.indexOf(a.failure.code)-CODES.indexOf(b.failure.code)||a.index-b.index).map(item=>item.failure);
 return {add,totals,failures};
}
const read=text=>{try{return JSON.parse(text);}catch{return undefined;}};
const between=(expected,actual)=>{const a=read(expected),b=read(actual);return a===undefined||b===undefined?undefined:firstDifference(a,b,'$',true)??undefined;};
function judgeEngine(game,facts,add) {
 const load=facts.find(fact=>fact.engine)?.engine;
 if(!load)return; // the run ended while the file was loading, and the call that ended it says so
 const {missing,error,used,outside,exports}=load,lacks=['transition','legalActions','status'].filter(name=>!exports.includes(name));
 if(missing)add('engine-interface','The engine file '+game.enginePath+' does not exist.');
 else if(outside)add('engine-interface','The engine file imports '+outside+'; it must stand by itself.');
 else if(used)add('engine-uses-chance-or-clock','Loading the engine file used '+used+'. The engine has no chance and no clock: chance comes only from a seed in the state.');
 else if(error)add('engine-threw','Loading the engine file failed: '+error);
 else if(lacks.length)add('engine-interface','The engine file must export the functions transition, legalActions and status; it lacks '+lacks.join(', ')+'.');
 for(const {broken:fact} of facts.filter(fact=>fact.broken)){
  const {code,scenario,step,state,action,call,position}=fact;
  const words={
   'engine-interface':()=>'legalActions must return a list of actions as plain JSON, not '+fact.returned+'.',
   'engine-threw':()=>call+' threw: '+fact.error+(call==='transition'?'. For an action that is not legal it returns the state unchanged.':''),
   'engine-uses-chance-or-clock':()=>call+' used '+fact.used+'. The engine has no chance and no clock: chance comes only from a seed in the state.',
   'input-mutated':()=>call+' changed the '+fact.changed+' it was given; it must return a new value and leave its arguments alone.',
   'not-deterministic':()=>'The same call of '+call+' gave two different results.',
   'unserializable-state':()=>'transition returned a state that does not survive a JSON round trip: $'+fact.odd+'.',
   'status-inconsistent':()=>STATUS_RULES[fact.rule]+'; it returned '+fact.returned+'.',
   'duplicate-legal-action':()=>'legalActions lists this action more than once.',
   'legal-action-changed-nothing':()=>'legalActions lists this action, but transition returns the state unchanged for it.',
   'terminal-state-changed':()=>'The game is over, but transition still changed the state for this action.',
   'unlisted-action-accepted':()=>'legalActions does not list this action here, but transition changed the state for it.'}[code]();
  add(code,(position?'In registered position '+position+' itself (plan data): ':'')+words,{scenario,step,action,state,difference:between(fact.expected,fact.actual)});
 }
}
function judgeOpponent(game,facts,add) {
 const {path,levels,movems}=game.acceptance.opponent,load=facts.find(fact=>fact.opponent)?.opponent;
 if(load?.missing)add('opponent-interface','The file of the computer player '+path+' does not exist.');
 else if(load?.outside)add('opponent-interface','The computer player imports '+load.outside+'; it may import only the engine.');
 else if(load?.used)add('opponent-reads-clock','Loading the computer player used '+load.used+'. The clock is not available to it.');
 else if(load?.error)add('opponent-threw','Loading the computer player failed: '+load.error);
 else if(load&&!load.exports.includes('chooseAction'))add('opponent-interface','The file of the computer player must export the function chooseAction.');
 const slowest=facts.find(fact=>fact.done)?.done.slowest??{},states=new Map(facts.filter(fact=>fact.state).map(fact=>[fact.state.number,fact.state]));
 const rows=new Map(levels.map(({id,sound})=>[id,{id,sound,judged:0,winAvailable:0,lossToAvoid:0,undecided:0,slowestMoveMs:slowest[id]??null}]));
 // What every level must do, whatever it was asked for.
 const move=(choice,seen)=>{
  const at={element:'level '+choice.level,scenario:seen.scenario,step:seen.step,state:seen.state},value=choice.value||undefined;
  if(choice.used)add('opponent-reads-clock','chooseAction used '+choice.used+'. The clock is not available to the computer player.',at);
  if(choice.error){if(!choice.used)add('opponent-threw','chooseAction threw: '+choice.error,at);return;}
  if(movems!==undefined&&Math.min(...choice.times)>movems)add('opponent-too-slow','The move takes more processor time than the declared movems of '+movems+'.',{...at,action:value,evidence:'processor time of three runs: '+choice.times.join(', ')+' ms'});
  if(choice.index<0)add('opponent-illegal-action',!value?'chooseAction returned nothing; it must return one of legalActions(state).':/instance of Promise/.test(choice.odd)?'chooseAction returned a Promise; it must return one of legalActions(state) at once.':'chooseAction returned an action that legalActions does not list for this state.',{...at,action:value});
 };
 for(const {choice} of facts.filter(fact=>fact.choice)){
  const seen=states.get(choice.number),{actions,outcomes,replies}=seen,row=rows.get(choice.level),wins=outcomes.indexOf('win');
  move(choice,seen);row.judged++;
  const loses=outcome=>outcome==='lets'||outcome==='lost',safe=index=>['win','over','safe'].includes(outcomes[index]);
  if(wins>=0)row.winAvailable++;else if(outcomes.some(loses)&&outcomes.some((_,index)=>safe(index)))row.lossToAvoid++;
  if(!row.sound||choice.index<0)continue;
  const at={element:'level '+choice.level,scenario:seen.scenario,step:seen.step,action:actions[choice.index],state:seen.state},result=outcomes[choice.index];
  if(wins>=0&&result!=='win')add('opponent-missed-win','The level passed over a win: '+actions[wins]+' ends the game at once with the mover as winner.',at);
  if(result==='unknown')row.undecided++;
  if(!loses(result))continue;
  const better=outcomes.findIndex((_,index)=>safe(index));
  if(better>=0)add('opponent-allowed-loss',(result==='lost'?'This action ends the game at once with another side as winner; ':'After this action another side wins at once with '+replies[choice.index]+'; ')+actions[better]+' avoids that.',at);
  // An action after which the mover moves again may be the better one, and only a deeper look could tell.
  else if(outcomes.some(outcome=>outcome==='again'||outcome==='unknown'))row.undecided++;
 }
 for(const {move:choice} of facts.filter(fact=>fact.move))move(choice,choice);
 for(const {series} of facts.filter(fact=>fact.series)){
  const {level,against,wins,games,played,won,lost,drawn,cut,broken,unfinished:stopped}=series,element='level '+level,rival=against==='random'?'random play':'level '+against;
  Object.assign(rows.get(level),{games:{against,needed:wins,of:games,played,won,lost,drawn,cut,broken}});
  const evidence='played '+played+' of '+games+' games: won '+won+', lost '+lost+', drawn '+drawn+', cut '+cut+'; slowest move '+(slowest[level]??0)+' ms of processor time';
  if(stopped)add('opponent-games-unfinished','The games against '+rival+' were not decided within the processor time the verifier gives all games together.',{element,evidence});
  // Games that ended on a move reported above are not held against the level a second time.
  else if(won+broken+games-played<wins)add('opponent-beats-not-met','The level does not win the declared '+wins+' of '+games+' games against '+rival+'.',{element,evidence});
 }
 return [...rows.values()];
}
function judge(game,{facts,end}) {
 const {add,totals,failures}=ledger(),{stuck,memory}=end,{opponent}=game.acceptance;
 judgeEngine(game,facts,add);
 const levels=opponent?judgeOpponent(game,facts,add):[];
 // The call that ended the run. What was seen before it stands.
 const last=stuck??memory;
 if(last){
  const player=last.call==='chooseAction'||last.call==='open',seconds=(player?end.limits.opponentCallMs:end.limits.engineCallMs)/1000,level=last.call==='chooseAction'?read(last.action):undefined;
  add(stuck?(player?'opponent':'engine')+'-call-did-not-return':(player?'opponent':'engine')+'-threw',(CALLS[last.call]??'The game code')+(stuck?' did not return within the '+seconds+' s of processor time that one call may take.':' used more than the '+end.limits.memoryMb+' MB of memory that game code may take.'),
   {...(level?{element:'level '+level}:{}),...(last.scenario==='loading'?{}:{scenario:last.scenario,step:last.step}),...(last.action&&!player?{action:last.action}:{}),state:last.state||undefined,evidence:stuck?'processor time of the call: '+last.usedMs+' ms':''});
 }
 return {failures:failures(),totals,levels};
}

// The transition function that `runGameModelAcceptance` replays: it answers from what the engine returned in the sandbox.
const NO_RECORD='the engine was not asked for this step';
function recorded(facts) {
 const order=x=>Array.isArray(x)?'['+x.map(order).join(',')+']':x&&typeof x==='object'?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+order(x[k])).join(',')+'}':JSON.stringify(x);
 const steps=new Map();for(const {replay} of facts)if(replay){const key=order(read(replay.state))+order(read(replay.action));if(!steps.has(key))steps.set(key,replay);}
 return (state,action)=>{
  const step=steps.get(order(state)+order(action));
  if(!step)throw Error(NO_RECORD);
  if(step.error)throw Error('Game engine execution failed: '+(step.used?'it used '+step.used:step.error));
  if(step.changed)throw Error('Game transition mutated prior state');
  return step.next?read(step.next):undefined;};
}
function probe(game,command,args,cwd,limits) {
 const report=observe(game,command,args,cwd,limits);report.end.limits=limits;
 const {failures,totals,levels}=judge(game,report),counts=name=>report.facts.find(fact=>fact[name])?.[name];
 return {transition:recorded(report.facts),failures,receipt:{acceptanceVersion:2,playouts:counts('playouts'),states:counts('states'),levels,findings:totals,processorMs:report.end.processorMs,wallMs:report.end.wallMs}};
}
// Runs the checks of one registered game in the sandbox. Throws an error with `inconclusive` when they could not be made.
export function probeGame(context,workspace,dependencies,limits={}) {
 return probe(context.game,'bwrap',[...sandboxArgs(workspace,{dependencies}),process.execPath],undefined,{...PROBE_LIMITS,...limits});
}
// All findings of a run: those of the probe and one for each registered scenario that the engine does not follow. A
// scenario the engine was never asked for is no finding of its own as long as another one says why.
export function gameFailures(model,{failures}) {
 const failed=model.modelChecks.filter(check=>!check.passed),asked=failed.filter(check=>!check.reason.includes(NO_RECORD));
 const scenarios=(failures.length||asked.length?asked:failed).map(({id,step,reason,difference})=>({code:'model-scenario',scenario:id,...(step===undefined?{}:{step}),...(difference?{difference}:{}),detail:difference?'The engine does not reach the registered state after this step.':reason}));
 // The registered scenarios are the plainest statement of the rules, so they lead.
 return [...scenarios,...failures];
}
export const failedCodes=failures=>[...new Set(failures.map(failure=>failure.code))].sort((a,b)=>CODES.indexOf(a)-CODES.indexOf(b)).join(', ');

// ---- the same checks without the sandbox, for the coder: node scripts/project-game-probe.mjs --local <request file>
// The registration stands in the last line of the coder's request, or in its project marker when that was left as it was.
async function requestedGame(file) {
 const text=readFileSync(file,'utf8');let project=read(text.trimEnd().split('\n').at(-1))?.projectContext;
 project??=(await import('./project-context.mjs')).parseProjectContext(text);
 if(!project?.game)throw Error('this request registers no game');
 const game=structuredClone(project.game);
 for(const scenario of game.acceptance.scenarios){const found=/^projectContext\.contract\.scenarios\[(\d+)\]\.steps$/.exec(scenario.stepsRef??'');if(found){delete scenario.stepsRef;scenario.steps=project.contract.scenarios[Number(found[1])].steps;}}
 return game;
}
async function local(file,limits) {
 const game=await requestedGame(file);
 if(game.acceptance.schemaVersion!==2)throw Error('this game is registered under acceptance version '+game.acceptance.schemaVersion+', which these checks do not read');
 const seen=probe(game,process.execPath,[],process.cwd(),{...PROBE_LIMITS,...limits}),failures=gameFailures(runGameModelAcceptance(game.rules,game.acceptance,seen.transition),seen);
 for(const [index,{code,element,scenario,step,action,detail,difference,evidence,state}] of failures.entries())
  console.log([`${index+1}. [${code}]${element?' '+element:''}${scenario?' | '+scenario:''}${step===undefined?'':', step '+step}${action?' | action '+action:''}`,detail,difference?`at ${difference.path} expected ${difference.expected} but actual ${difference.actual}`:'',evidence&&!evidence.startsWith('state: ')?evidence.replace(/; state: .*$/s,''):'',state?'state: '+state:''].filter(Boolean).join('\n   '));
 console.log('GAME_PROBE_RECEIPT '+JSON.stringify(seen.receipt));
 console.log(failures.length?'GAME CHECKS FAILED: '+failedCodes(failures):'GAME CHECKS PASSED');
 return failures.length?1:0;
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
 const [mode,file,option,values]=process.argv.slice(2);
 if(mode!=='--local'||!file||option&&option!=='--limits'){console.error('Usage: node scripts/project-game-probe.mjs --local <request file>');process.exit(2);}
 try{process.exitCode=await local(file,option?JSON.parse(values):{});}
 catch(error){console.error((error.inconclusive?'GAME CHECKS NOT FINISHED: ':'GAME CHECKS NOT RUN: ')+error.message);process.exitCode=3;}
}
