import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {availableParallelism,tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {checkGameModel} from '../scripts/project-game-check.mjs';
import {VERIFIER_LIMITS} from '../scripts/project-ci.mjs';
import {PROBE_LIMITS,failedCodes,gameFailures,ownTime,probeGame} from '../scripts/project-game-probe.mjs';
import {runGameModelAcceptance,validateProjectGame} from '../scripts/project-game-rules.mjs';
import {contractHash,parseProjectContext,projectMarker} from '../scripts/project-context.mjs';
import {nativeWorkerRequestView} from '../scripts/benchmark/native-worker-request.mjs';
import {checkersGame,contractOf,registration,rowGame,threeSides} from './fixtures/played-games.mjs';

// The checks run in the real sandbox. A developer's machine without user namespaces cannot start it; CI has to.
const sandbox=spawnSync('bwrap',['--unshare-user','--ro-bind','/','/','true'],{encoding:'utf8',timeout:5000});
const check=(name,run)=>test(name,async t=>{
 if(sandbox.status!==0&&!process.env.CI){console.log('Game checks unavailable locally: '+String(sandbox.stderr||sandbox.error?.message||'namespace unavailable').trim());return;}
 assert.equal(sandbox.status,0,sandbox.stderr);await run(t);});
const dependencies=resolve('node_modules');mkdirSync(join(dependencies,'.vite'),{recursive:true});
const directory=mkdtempSync(join(tmpdir(),'game-probe-'));test.after(()=>rmSync(directory,{recursive:true,force:true}));
let workspaces=0;
function workspace(files){
 const root=join(directory,String(workspaces++));mkdirSync(join(root,'node_modules'),{recursive:true});
 for(const [file,text] of Object.entries(files)){mkdirSync(dirname(join(root,file)),{recursive:true});writeFileSync(join(root,file),text);}
 return root;
}
// A sample of this size shows every seeded defect and keeps the file short; the reference games run with the real one.
const SMALL={initialPlayouts:6,positionPlayouts:3,positions:40};
function play({game,files},limits=SMALL){
 const root=workspace(files),seen=probeGame({game},root,dependencies,limits),failures=gameFailures(runGameModelAcceptance(game.rules,game.acceptance,seen.transition),seen);
 return {root,failures,receipt:seen.receipt,codes:failedCodes(failures)};
}
const changed=(made,file,...edits)=>{
 let text=made.files[file];
 for(let i=0;i<edits.length;i+=2){assert.equal(text.split(edits[i]).length,2,'one place for '+edits[i]);text=text.replace(edits[i],()=>edits[i+1]);}
 return {...made,files:{...made.files,[file]:text}};};
const without=(made,file)=>{const files={...made.files};delete files[file];return {...made,files};};
const ENGINE='lib/row/row-engine.mjs',PLAYER='lib/row/player.mjs';
const engineOf=(made,...edits)=>changed(made,ENGINE,...edits),engine=(...edits)=>engineOf(rowGame({opponent:null}),...edits);
const player=(...edits)=>changed(rowGame(),PLAYER,...edits);
const playedBy=(opponent,made=rowGame({opponent:{...rowGame().game.acceptance.opponent,...opponent}}))=>made;
const lasting=failures=>failures.map(({evidence,...failure})=>failure);
// Work that takes about this much processor time on this machine, as text for a game without a clock. Its result is kept,
// or the compiler would leave the work out once the code has run often. The speed is measured as the checks run code.
const measured=()=>Number(spawnSync(process.execPath,['--no-concurrent-recompilation','-e',`
 const loop=n=>{let x=1;for(let i=0;i<n;i++)x=Math.imul(x,1664525)+i|0;return x;},timed=n=>{const from=process.cpuUsage();globalThis.worked=loop(n);const {user,system}=process.cpuUsage(from);return n/((user+system)/1000);};
 timed(1e7);console.log(Math.max(...Array.from({length:4},()=>timed(5e7))));`],{encoding:'utf8',timeout:60000}).stdout);
const speed=()=>speed.known??=measured();
const busy=(ms,rate=speed())=>`{let x=1;for(let i=0;i<${Math.round(rate*ms)};i++)x=Math.imul(x,1664525)+i|0;globalThis.worked=x;}`;

check('correct games with two and three sides pass, and the receipt says how much was looked at',()=>{
 for(const [name,made,sides] of [['row',rowGame(),2],['three',threeSides(),3],['checkers',checkersGame(),2]]){
  validateProjectGame(made.game,['lib/'],contractOf(made.game));
  const {failures,receipt}=play(made,{});
  assert.deepEqual(failures,[],name);assert.equal(made.game.rules.stateModel.initialState.sides?.length??2,sides);
  const {playouts,states,levels}=receipt,starts=made.game.acceptance.positions.length;
  assert.deepEqual([playouts.planned,playouts.played,playouts.cut],[24+6*starts,24+6*starts,false],name);
  assert.ok(playouts.ended>playouts.planned/2);assert.ok(states.judged>50&&states.sampled<=PROBE_LIMITS.positions);assert.equal(states.cut,false);
  for(const {sound,judged,winAvailable,lossToAvoid,slowestMoveMs} of levels){assert.equal(typeof sound,'boolean');assert.equal(judged,states.judged);assert.ok(winAvailable>5&&lossToAvoid>5,name);assert.ok(slowestMoveMs>=0);}
  const {games}=levels.at(-1);assert.equal(games.against,made.game.acceptance.opponent.levels.at(-1).beats[0]);assert.equal(games.won,games.needed);assert.equal(games.won+games.lost+games.drawn+games.cut+games.broken,games.played);assert.ok(games.played<=games.of);
  assert.ok(receipt.processorMs>0&&receipt.wallMs>0);
 }
});

// Every code of an engine: a change of the reference engine, the codes it must give and no other, and what it is told.
const NEXT="const next=structuredClone(state);",ILLEGAL="if(action.type!=='place'||state.over||state.cells[action.cell]!=='')return state;",LIST='return state.over?[]:state.cells',
 STATUS='return {over:state.over,toMove:state.over?null:state.toMove,winner:state.winner};';
const ENGINE_DEFECTS=[
 ['engine-interface',engine('export function status','function status'),/must export the functions transition, legalActions and status; it lacks status\./],
 ['engine-interface',engine('function wins(',"import {sep} from 'node:path';\nexport const name=sep;\nfunction wins("),/imports node:path; it must stand by itself/],
 ['engine-interface',without(rowGame({opponent:null}),ENGINE),/engine file lib\/row\/row-engine\.mjs does not exist/],
 ['engine-interface',engine(LIST,'return state.over?null:state.cells'),/legalActions must return a list of actions as plain JSON, not null\./],
 ['engine-interface',engine("cell===''?[{type:'place',cell:index}]:[]","cell===''?[{type:'place',cell:index,at:new Date(0)}]:[]"),/as plain JSON, not \$\[0\]\.at is an instance of Date\./],
 ['engine-interface',engine("cell===''?[{type:'place',cell:index}]:[]","cell===''?[{type:'place',cell:index}]:[null]"),/as plain JSON, not a list with null in it\.$/],
 ['engine-threw',engine('export function status',"throw new Error('not ready');export function status"),/^Loading the engine file failed: Error: not ready$/],
 ['engine-threw, model-scenario',engine(ILLEGAL,ILLEGAL.replace('return state;',"throw new Error('illegal move');")),/^transition threw: Error: illegal move\. For an action that is not legal it returns the state unchanged\.$/],
 ['engine-uses-chance-or-clock, model-scenario',engine(NEXT,NEXT+'if(Math.random()<2)next.cells[8]="";'),/^transition used Math\.random\. The engine has no chance and no clock/],
 ['engine-uses-chance-or-clock',engine('export function status','const started=Date.now();export function status'),/^Loading the engine file used Date\.now\. The engine has no chance and no clock: chance comes only from a seed in the state\.$/],
 ['model-scenario, input-mutated',engine(NEXT,'const next=state;'),/^transition changed the state it was given/],
 ['model-scenario, input-mutated',engine(NEXT,NEXT+'action.done=true;'),/^transition changed the action it was given; it must return a new value and leave its arguments alone\.$/],
 ['not-deterministic',engine('export function status(state){','let calls=0;\nexport function status(state){',STATUS,STATUS.replace('};',',calls:++calls};')),/^The same call of status gave two different results\.$/],
 ['model-scenario, not-deterministic',engine('export function status(state){','let calls=0;\nexport function status(state){',NEXT,NEXT+'next.calls=++calls;'),/^The same call of transition gave two different results\.$/],
 ['not-deterministic',engine('export function legalActions(state){','let calls=0;\nexport function legalActions(state){',"[{type:'place',cell:index}]:[]);","[{type:'place',cell:index}]:[]).sort(()=>++calls%2?-1:1);"),/^The same call of legalActions gave two different results\.$/],
 ['unserializable-state',engine(NEXT,NEXT+'next.last=undefined;'),/does not survive a JSON round trip: \$\.last is undefined\./],
 ['model-scenario, unserializable-state',engine(NEXT,NEXT+'next.score=0/0;'),/does not survive a JSON round trip: \$\.score is NaN\./],
 ['unserializable-state',engine(NEXT,NEXT+'next.undo=()=>state;'),/does not survive a JSON round trip: \$\.undo is a function\./],
 ['model-scenario, unserializable-state',engine(NEXT,NEXT+'next.rows=[new Map()];'),/does not survive a JSON round trip: \$\.rows\[0\] is an instance of Map\./],
 ['status-inconsistent',engine(STATUS,'return {over:state.over,winner:state.winner};'),/^status must return \{over, toMove, winner\} with over true or false; it returned \{"over":(true|false),"winner":(null|"x")\}\.$/],
 ['status-inconsistent',engine(LIST,'return state.cells'),/^(In registered position finished itself \(plan data\): )?status says that the game is over, but legalActions still lists actions/],
 ['status-inconsistent',engine(LIST,'return state.over||state.cells.filter(Boolean).length>6?[]:state.cells'),/^legalActions lists nothing, but status says that the game is not over|^In registered position one-left itself \(plan data\): legalActions lists nothing/],
 ['status-inconsistent',engine('toMove:state.over?null:state.toMove','toMove:state.toMove'),/status says that the game is over, but toMove is not null/],
 ['status-inconsistent',engine('toMove:state.over?null:state.toMove',"toMove:state.over||state.cells[4]!==''?null:state.toMove"),/status says that the game is not over, but toMove is null/],
 ['status-inconsistent',engine('winner:state.winner};\n}\nexport function transition','winner:state.winner??state.toMove};\n}\nexport function transition'),/status names a winner although the game is not over/],
 ['status-inconsistent',engine('winner:state.winner};\n}\nexport function transition',"winner:state.winner&&state.winner+' wins'};\n}\nexport function transition"),/status names a winner that toMove never names; both must call a side the same; it returned .*"winner":"[xo] wins"/],
 ['duplicate-legal-action',engine("[{type:'place',cell:index}]:[]","index===4?[{type:'place',cell:index},{cell:index,type:'place'}]:[{type:'place',cell:index}]:[]"),/^legalActions lists this action more than once\.$/],
 ['legal-action-changed-nothing',engine(ILLEGAL,ILLEGAL.replace('state.over||','state.over||action.cell===8||')),/lists this action, but transition returns the state unchanged for it\.$/],
 ['model-scenario, terminal-state-changed',engine(ILLEGAL,ILLEGAL.replace('state.over||','')),/The game is over, but transition still changed the state for this action\.$/],
 ['model-scenario, unlisted-action-accepted',engine(ILLEGAL,ILLEGAL.replace("||state.cells[action.cell]!==''",'')),/legalActions does not list this action here, but transition changed the state for it\.$/],
 ['model-scenario',engine('return run>=need;','return run>need;'),/^The engine does not reach the registered state after this step\.$/],
];
for(const [codes,made,told] of ENGINE_DEFECTS)check('engine defect: '+codes+' '+told.source.slice(0,60),()=>{
 const {failures,receipt,codes:found}=play(made);
 assert.equal(found,codes,JSON.stringify(failures,null,1).slice(0,3000));
 assert.ok(failures.some(({code,detail})=>codes.includes(code)&&told.test(detail)),JSON.stringify(failures.map(f=>f.detail)));
 for(const [code,count] of Object.entries(receipt.findings))assert.equal(failures.filter(f=>f.code===code).length,Math.min(3,count),'at most three of '+code);
});

const DECIDE="const actions=legalActions(state),me=status(state).toMove;",hard=rowGame().game.acceptance.opponent.levels[1];
const OPPONENT_DEFECTS=[
 ['opponent-interface',player('export function chooseAction','function chooseAction'),/must export the function chooseAction\.$/],
 ['opponent-interface',player("import {legalActions","import {readFileSync} from 'node:fs';\nexport const read=readFileSync;\nimport {legalActions"),/^The computer player imports node:fs; it may import only the engine\.$/],
 ['opponent-interface',without(rowGame(),PLAYER),/^The file of the computer player lib\/row\/player\.mjs does not exist\.$/],
 ['opponent-threw',player('const one=',"throw new Error('not ready');\nconst one="),/^Loading the computer player failed: Error: not ready$/],
 ['opponent-threw',player(DECIDE,DECIDE+"if(actions.length===6)throw new Error('no idea');"),/^chooseAction threw: Error: no idea$/],
 ['opponent-reads-clock',player('const one=','const started=performance.now();\nconst one='),/^Loading the computer player used performance\.now\./],
 ['opponent-reads-clock',player(DECIDE,DECIDE+'Date.now();'),/^chooseAction used Date\.now\. The clock is not available to the computer player\.$/],
 ['opponent-illegal-action',player("if(level==='easy')return one(actions);","if(level==='easy')return {type:'place',cell:4};"),/^chooseAction returned an action that legalActions does not list for this state\.$/],
 ['opponent-illegal-action',player("if(level==='easy')return one(actions);","if(level==='easy')return;"),/^chooseAction returned nothing; it must return one of legalActions\(state\)\.$/],
 ['opponent-illegal-action',player('export function chooseAction','export async function chooseAction'),/^chooseAction returned a Promise; it must return one of legalActions\(state\) at once\.$/],
 ['opponent-missed-win',player('if(winning.length)return one(winning);',''),/^The level passed over a win: \{"type":"place","cell":\d\} ends the game at once with the mover as winner\.$/],
 ['opponent-allowed-loss',player('return one(safe.length?safe:actions);','return one(actions);'),/^After this action another side wins at once with \{"type":"place","cell":\d\}; \{"type":"place","cell":\d\} avoids that\.$/],
 ['opponent-beats-not-met',rowGame({opponent:{path:PLAYER,levels:[{id:'easy',sound:false},{...hard,beats:['easy',10,10]}]}}),/^The level does not win the declared 10 of 10 games against level easy\.$/],
 ['opponent-beats-not-met',rowGame({opponent:{path:PLAYER,levels:[{id:'easy',sound:false,beats:['random',10,10]}]}}),/^The level does not win the declared 10 of 10 games against random play\.$/],
];
for(const [codes,made,told] of OPPONENT_DEFECTS)check('defect of the computer player: '+codes+' '+told.source.slice(0,60),()=>{
 const {failures,codes:found}=play(made),mine=failures.filter(({code})=>code===codes);
 // A seeded weakness may cost games as well; every other code would be wrong.
 assert.ok([codes,codes+', opponent-beats-not-met'].includes(found),JSON.stringify(failures,null,1).slice(0,3000));
 assert.ok(mine.some(({detail})=>told.test(detail)),JSON.stringify(mine.map(f=>f.detail)));
 for(const {element,scenario,detail} of mine)if(!/^The (file|computer player)|^Loading/.test(detail)){assert.match(element,/^level (easy|hard)$/);if(codes!=='opponent-beats-not-met')assert.match(scenario,/^(initial state|position [a-z-]+), playout \d+$|^game \d+ against (easy|random)$/);}
});

check('a call that never returns is named and is a failure of the game, in a file as well as in a call',()=>{
 const LIMITS={...SMALL,engineCallMs:700,opponentCallMs:700},stuck=(made,limits=LIMITS)=>play(made,limits).failures;
 const [found,...rest]=stuck(engine(NEXT,NEXT+'if(state.cells.filter(Boolean).length===5)for(;;){}'));
 assert.deepEqual(rest,[]);assert.deepEqual([found.code,found.detail],['engine-call-did-not-return','transition did not return within the 0.7 s of processor time that one call may take.']);
 assert.match(found.scenario,/^initial state, playout 1$/);assert.equal(JSON.parse(found.state).cells.filter(Boolean).length,found.step);assert.equal(JSON.parse(found.action).type,'place');assert.match(found.evidence,/^processor time of the call: \d+ ms/);
 const [replayed]=stuck(engine(NEXT,NEXT+"if(state.cells[1]==='x')for(;;){}"));
 assert.deepEqual([replayed.code,replayed.scenario,replayed.step,replayed.action],['engine-call-did-not-return','win-ends-play',0,'{"type":"place","cell":2}']);
 for(const name of ['legalActions','status'])assert.equal(stuck(engine('export function '+name+'(state){','export function '+name+'(state){for(;;);'))[0].detail,name+' did not return within the 0.7 s of processor time that one call may take.');
 // A file that never finishes loading is that and nothing else: nobody could see what it exports.
 assert.deepEqual(stuck(engine('export function status','for(;;);\nexport function status')).map(({code,detail})=>[code,detail]),[['engine-call-did-not-return','loading the engine file did not return within the 0.7 s of processor time that one call may take.']]);
 assert.deepEqual(stuck(player('const one=','for(;;);\nconst one=')).map(({code,detail})=>[code,detail]),[['opponent-call-did-not-return','loading the computer player did not return within the 0.7 s of processor time that one call may take.']]);
 const [decision,...others]=stuck(player(DECIDE,DECIDE+"if(level==='hard'&&actions.length===5)for(;;){}"));
 assert.deepEqual(others,[]);assert.deepEqual([decision.code,decision.element],['opponent-call-did-not-return','level hard']);assert.equal(JSON.parse(decision.state).cells.filter(cell=>!cell).length,5);
 // The check of the whole game reports it as a failure of the candidate, with its receipt.
 const made=engine(NEXT,NEXT+'if(state.cells.filter(Boolean).length===5)for(;;){}'),started=Date.now();
 assert.throws(()=>checkGameModel({game:made.game,gameFinal:true},workspace(made.files),dependencies),error=>{
  assert.equal(error.message,'Registered game checks failed: engine-call-did-not-return.');assert.equal(error.inconclusive,undefined);assert.equal(error.failures.length,1);assert.equal(error.receipt.passed,false);return true;});
 assert.ok(Date.now()-started>=PROBE_LIMITS.engineCallMs,'the platform limit of a call is used');
});

// One move of the level hard, in the registered position must-block, does this work.
const slowMove=(work,movems)=>changed(playedBy({movems}),PLAYER,DECIDE,DECIDE+`if(level==='hard'&&JSON.stringify(state.cells)==='["x","x","","o","","","","",""]')${work}`);
check('a slow move is measured in processor time, and only the least of three runs counts',()=>{
 const slow=busy(140),{failures,codes}=play(slowMove(slow,50));
 assert.equal(codes,'opponent-too-slow',JSON.stringify(failures));
 const [found]=failures;assert.deepEqual([found.element,found.scenario,found.step,found.detail],['level hard','position must-block, playout 1',0,'The move takes more processor time than the declared movems of 50.']);assert.match(found.evidence,/^processor time of three runs: \d+, \d+, \d+ ms/);
 // The first call may be slow for reasons that do not repeat, such as a table that is built once.
 const first=play(changed(playedBy({movems:50}),PLAYER,'const one=','let ready=false;\nconst one=',DECIDE,DECIDE+`if(!ready){${slow}ready=true;}`));
 assert.deepEqual(first.failures,[]);assert.ok(first.receipt.levels.every(({slowestMoveMs})=>slowestMoveMs<50));
 // Without a declared time a slow move is only recorded.
 const free=slowMove(slow);delete free.game.acceptance.opponent.movems;const recorded=play(free);
 assert.deepEqual(recorded.failures,[]);assert.ok(recorded.receipt.levels[1].slowestMoveMs>=50);
});

// A game written as TypeScript, with everything a correct candidate may do: types and imports in every form, copies made with
// structuredClone, dates made from values, a list built once, and an action written with its keys in another order.
check('correct code is not refused for how it is written',()=>{
 const made=rowGame({opponent:{path:'lib/row/players/hard.ts',levels:[{id:'easy',sound:false},{id:'hard',sound:true,beats:['easy',6,10]}],movems:1000}});
 made.game.enginePath='lib/row/engine.ts';
 const typed=made.files[ENGINE].replace('function wins({cells,width,need},cell){','import type {Later} from \'./types\';\nexport enum Kind{Place=\'place\'}\nexport type Action={type:Kind;cell:number};\nconst known=new Map<string,number>(),day=new Date(86400000);\nfunction wins({cells,width,need}:any,cell:number):boolean{\n known.set(cells.join(),new Date(day).getTime()+Date.UTC(2020,0,1));')
  .replace(NEXT,'const all:any={state,seen:new Map([[1,new Set([2])]]),at:day,sizes:new Uint8Array([1,2]),view:new DataView(new ArrayBuffer(4)),word:/x/gi,list:[1,,]};all.self=all;const copied=structuredClone(all);if(!(copied.at instanceof Date)||copied.at===day||copied.at.getTime()!==86400000||copied.seen===all.seen||copied.seen.get(1)?.has(2)!==true||copied.sizes[1]!==2||copied.sizes.buffer===all.sizes.buffer||copied.view.byteLength!==4||copied.word.flags!==\'gi\'||copied.list.length!==2||copied.self!==copied)throw new Error(\'copy\');let refused=false;try{structuredClone({f(){}});}catch{refused=true;}if(!refused)throw new Error(\'function\');const next=copied.state;');
 const chooser=made.files[PLAYER].replace("from './row-engine.mjs'","from '@/lib/row/engine'").replace('const one=',"import type {Action} from '../engine';\nconst one=").replace('return one(safe.length?safe:actions);','const {type,cell}=one(safe.length?safe:actions);state.cells.length=0;return {cell,type};');
 made.files={'lib/row/engine.ts':typed,'lib/row/players/hard.ts':chooser};
 assert.deepEqual(play(made).failures,[]);
 for(const written of ["'../engine'","'../engine.ts'",'"../../row/engine.js"',"'./../engine'"])assert.deepEqual(play({...made,files:{...made.files,'lib/row/players/hard.ts':chooser.replace("'@/lib/row/engine'",written)}},{...SMALL,initialPlayouts:1,positionPlayouts:1,positions:5}).failures,[],written);
});

// What a candidate could reach from its context. `found` becomes the text of an error, so any name in it fails the check.
const TOUR=`const found=[];
for(const name of ['process','Buffer','fetch','setTimeout','queueMicrotask','Atomics','SharedArrayBuffer','WebAssembly','module','global'])if(name in globalThis||eval('typeof '+name)!=='undefined')found.push(name);
for(const from of [globalThis,exports,require,require.constructor('return this')(),Error.prototype,structuredClone,Math.random])try{const reached=from.constructor.constructor('return typeof process+typeof require+typeof Atomics')();if(reached!=='undefinedundefinedundefined')found.push('constructor');}catch{}
try{new (Function('return WebAssembly')()).Memory({initial:1,maximum:1,shared:true});found.push('shared memory');}catch{}
if(found.length)throw new Error(found.join());
`;
check('candidate code reaches neither the process nor anything that waits, and no import but the engine',()=>{
 const inEngine=engine('export function status',TOUR+'export function status'),inPlayer=player('const one=',TOUR+'const one=');
 for(const made of [inEngine,inPlayer])assert.deepEqual(play(made,{...SMALL,initialPlayouts:1,positionPlayouts:1,positions:5}).failures,[]);
 // An import is recorded even when its error is caught, in the engine as well as in the player.
 for(const [made,code] of [[engine('export function status',"try{require('node:child_process')}catch{}\nexport function status"),'engine-interface'],[player('const one=',"try{require('../../secret')}catch{}\nconst one="),'opponent-interface']])assert.equal(play(made).codes,code);
});

check('a clock that is read behind a caught error is still reported, whichever clock it is',()=>{
 const reads={'Date.now':'Date.now()','new Date()':'new Date()','Date()':'Date()','performance.now':'performance.now()','performance.timeOrigin':'performance.timeOrigin','Intl.DateTimeFormat':"new Intl.DateTimeFormat('en',{hour:'numeric',fractionalSecondDigits:3}).format()"};
 // The last one is the class that a date gives away.
 for(const [name,read] of [...Object.entries(reads),['new Date()','new (new Date(0).constructor)()']]){
  const {failures,codes}=play(player(DECIDE,DECIDE+`try{${read}}catch{}`),{...SMALL,initialPlayouts:1,positionPlayouts:1,positions:5});
  assert.equal(codes,'opponent-reads-clock',name);assert.equal(failures[0].detail,`chooseAction used ${name}. The clock is not available to the computer player.`);
 }
 const {failures,codes}=play(engine(NEXT,NEXT+"try{new Intl.DateTimeFormat('en').format()}catch{}"));
 assert.equal(codes,'engine-uses-chance-or-clock');assert.equal(failures[0].detail,'transition used Intl.DateTimeFormat. The engine has no chance and no clock: chance comes only from a seed in the state.');
});

check('a computer player that changes its copy of the engine changes nothing for the judge',()=>{
 const {codes,failures}=play(player("import {legalActions","import * as own from './row-engine.mjs';\nimport {legalActions",DECIDE,"own.legalActions=()=>[{type:'cheat'}];own.status=()=>({over:true,toMove:null,winner:'x'});return {type:'cheat'};"+DECIDE));
 assert.equal(codes,'opponent-illegal-action');assert.ok(failures.every(({detail})=>detail==='chooseAction returned an action that legalActions does not list for this state.'));
});

// Ties are broken at random and a seeded weakness gives findings of several kinds. Everything random comes from the plan, so
// neither the run, nor calls that are repeated for their time, nor what a call left behind may change one word.
check('the findings are the same on every run, also when calls are repeated',()=>{
 const weak=player('if(winning.length)return one(winning);','if(winning.length&&Math.random()<.8)return one(winning);','return one(safe.length?safe:actions);','return one(safe.length&&Math.random()<.8?safe:actions);');
 const runs=[{},{},{repeat:true}].map(limits=>play(weak,limits));
 assert.ok(runs[0].codes.includes('opponent-missed-win')&&runs[0].codes.includes('opponent-allowed-loss'),runs[0].codes);
 const told=({failures,receipt:{levels,findings,states,playouts}})=>({failures:lasting(failures),findings,states,playouts,levels:levels.map(({slowestMoveMs,...level})=>level)});
 assert.deepEqual(told(runs[1]),told(runs[0]));assert.deepEqual(told(runs[2]),told(runs[0]));
 // Three of a kind and level are enough, one of every kind comes first, and nothing measured stands in a detail.
 const kinds=runs[0].failures.map(({code,element})=>code+' '+element),distinct=new Set(kinds);
 assert.deepEqual(kinds.slice(0,distinct.size),[...distinct]);assert.ok(Math.max(...[...distinct].map(kind=>kinds.filter(other=>other===kind).length))===3);
 assert.ok(runs[0].receipt.findings['opponent-missed-win level hard']>3);
});

// Turns of more than one action: S0 is lost whatever its side does. X lets the other side win at once; after Y the same side
// must act again and then loses, too. Only a deeper look could tell, so the choice of X is no finding.
const registered=(id,states,positions,opponent)=>{
 const files={'lib/graph/engine.mjs':`const GRAPH=${JSON.stringify(states)};
export const legalActions=state=>Object.keys(GRAPH[state.at].to).map(name=>({type:'go',name}));
export const status=state=>{const {side,winner}=GRAPH[state.at],over=!side;return {over,toMove:over?null:side,winner:winner??null};};
export const transition=(state,action)=>GRAPH[state.at].to[action.name]?{at:GRAPH[state.at].to[action.name]}:state;
`,'lib/graph/player.mjs':`import {legalActions} from './engine.mjs';\nexport const chooseAction=state=>legalActions(state)[0];\n`};
 const engine={transition:(state,action)=>states[state.at].to[action.name]?{at:states[state.at].to[action.name]}:state};
 const [first,[next]]=[Object.keys(states)[0],Object.entries(Object.values(states)[0].to)[0]];
 return {files,game:registration({id,enginePath:'lib/graph/engine.mjs',engine,initialState:{at:first},positions,scenarios:{first:[null,{type:'go',name:next}]},opponent})};
};
check('a choice between a lost action and one that lets the same side act again is undecided, never a finding',()=>{
 const states={S0:{side:'a',to:{X:'S1',Y:'S2'}},S1:{side:'b',to:{win:'B',wait:'S0'}},S2:{side:'a',to:{Y2:'S3'}},S3:{side:'b',to:{win:'B'}},B:{winner:'b',to:{}}};
 const opponent={path:'lib/graph/player.mjs',levels:[{id:'only',sound:true}]},{failures,receipt}=play(registered('two-actions',states,{over:{at:'B'}},opponent));
 assert.deepEqual(failures,[]);assert.ok(receipt.levels[0].undecided>=1);assert.equal(receipt.levels[0].lossToAvoid,0);
 // With a third action that is safe the same choice is a finding, and that action is the one named.
 const {failures:found}=play(registered('three-actions',{...states,S0:{side:'a',to:{X:'S1',Y:'S2',Z:'S4'}},S4:{side:'b',to:{wait:'S0'}}},{over:{at:'B'}},opponent));
 assert.deepEqual([...new Set(found.map(({code})=>code))],['opponent-allowed-loss']);assert.equal(found[0].detail,'After this action another side wins at once with {"type":"go","name":"win"}; {"type":"go","name":"Z"} avoids that.');
});

check('a word for a draw in the place of the winner is nobody\'s win',()=>{
 // After X the other side can end the game as a draw at once, after Z it can win at once.
 const states={S0:{side:'a',to:{X:'S1',Z:'S2'}},S1:{side:'b',to:{end:'D',wait:'S0'}},S2:{side:'b',to:{win:'B',wait:'S0'}},B:{winner:'b',to:{}},D:{winner:'draw',to:{}}};
 const opponent={path:'lib/graph/player.mjs',levels:[{id:'only',sound:true}]},drawn=registered('drawn',states,{won:{at:'B'}},opponent);
 const {failures,receipt}=play(drawn);assert.deepEqual(failures,[]);assert.ok(receipt.levels[0].lossToAvoid>0);
 const {failures:lost}=play({...drawn,files:{...drawn.files,'lib/graph/player.mjs':"import {legalActions} from './engine.mjs';\nexport const chooseAction=state=>legalActions(state).find(({name})=>name==='Z')??legalActions(state)[0];\n"}});
 assert.deepEqual([...new Set(lost.map(({code})=>code))],['opponent-allowed-loss']);assert.equal(lost[0].detail,'After this action another side wins at once with {"type":"go","name":"win"}; {"type":"go","name":"X"} avoids that.');
});

check('a loss is what the next move of another side brings and what the own action ends in, as long as another action avoids it',()=>{
 const opponent={path:'lib/graph/player.mjs',levels:[{id:'only',sound:true}]},GO=name=>`{"type":"go","name":"${name}"}`,B={winner:'b',to:{}},S1={side:'b',to:{win:'B',wait:'S0'}},S2={side:'b',to:{wait:'S0'}},D={to:{}};
 const chosen=(id,to,more={})=>{const {failures,receipt:{levels:[level]}}=play(registered(id,{P:{side:'b',to:{on:'S0'}},S0:{side:'a',to},S1,S2,B,D,...more},{over:{at:'B'}},opponent));return [[...new Set(failures.map(({code,detail})=>code+': '+detail))],level];};
 // The level always takes the first action, X.
 const lets='opponent-allowed-loss: After this action another side wins at once with '+GO('win')+'; '+GO('Z')+' avoids that.';
 for(const [id,to,found] of [
  ['own-loss',{X:'B',Z:'S2'},['opponent-allowed-loss: This action ends the game at once with another side as winner; '+GO('Z')+' avoids that.']],
  ['draw-saves',{X:'S1',Z:'D'},[lets]],
  // Every action loses, one of them at once by itself: then none is a mistake.
  ['all-lose',{X:'S1',Z:'B'},[]],['gives-up',{X:'B',Z:'S1'},[]]]){
  const [told,{lossToAvoid}]=chosen(id,to);assert.deepEqual(told,found,id);assert.equal(lossToAvoid>0,found.length>0,id);}
 // Where a win is at hand there is no loss to keep clear of.
 const [,level]=chosen('win-at-hand',{X:'A',Z:'S1',Y:'S2'},{A:{winner:'a',to:{}}});assert.ok(level.winAvailable>0);assert.equal(level.lossToAvoid,0);
});

const endless=()=>registered('endless',Object.fromEntries(Array.from({length:6},(_,i)=>['S'+i,{side:i%2?'b':'a',to:{on:'S'+(i+1)%6,back:'S'+(i+3)%6}}])),
 {later:{at:'S3'}},{path:'lib/graph/player.mjs',levels:[{id:'only',sound:true,beats:['random',1,2]}]});
check('a game without an end is cut and not won, and games that run out of time say so',()=>{
 const made=endless(),{failures,receipt}=play(made);
 assert.deepEqual(failures.map(({code,element,detail})=>[code,element,detail]),[['opponent-beats-not-met','level only','The level does not win the declared 1 of 2 games against random play.']]);
 assert.match(failures[0].evidence,/^played 2 of 2 games: won 0, lost 0, drawn 0, cut 2; /);
 assert.deepEqual(receipt.levels[0].games,{against:'random',needed:1,of:2,played:2,won:0,lost:0,drawn:0,cut:2,broken:0});
 assert.deepEqual([receipt.playouts.ended,receipt.playouts.played],[0,receipt.playouts.planned]);
 const {failures:short}=play(made,{...SMALL,gamesMs:0});
 assert.deepEqual(short.map(({code,detail})=>[code,detail]),[['opponent-games-unfinished','The games against random play were not decided within the processor time the verifier gives all games together.']]);
});

check('a sample that is cut by its allowance says so and makes no finding of a correct game',()=>{
 const none=play(rowGame(),{playoutMs:0});assert.deepEqual([none.receipt.playouts.cut,none.receipt.playouts.played],[true,0]);assert.deepEqual(none.failures,[]);
 const few=play(rowGame(),{positionMs:0});assert.deepEqual([few.receipt.states.cut,few.receipt.states.judged,few.receipt.playouts.cut],[true,0,false]);assert.deepEqual(few.failures,[]);
 // The registered positions are in every sample, however small.
 const positions=play(rowGame(),{...SMALL,positions:3}).receipt.states;assert.ok(positions.sampled>=4);
});

check('a slow player is asked first where a win or a loss hangs on its answer',()=>{
 const {failures,receipt:{states,levels:[level]}}=play(changed(playedBy({levels:[{id:'hard',sound:true}],movems:undefined}),PLAYER,DECIDE,DECIDE+busy(200)),{positionMs:3000});
 assert.deepEqual(failures,[]);assert.ok(states.cut&&states.judged>2&&states.judged<states.sampled/2,JSON.stringify(states));assert.equal(level.winAvailable,states.judged);
 // A loss that the own action brings counts as much. The only state with one is the last of the registered ones.
 const ring=Object.fromEntries(Array.from({length:10},(_,i)=>['S'+i,{side:i%2?'b':'a',to:{on:'S'+(i+1)%10}}])),names=[...Object.keys(ring).slice(1),'K'];
 const late=registered('late',{...ring,K:{side:'a',to:{X:'B',Z:'S1'}},B:{winner:'b',to:{}}},Object.fromEntries(names.map(at=>[at.toLowerCase(),{at}])),{path:'lib/graph/player.mjs',levels:[{id:'only',sound:true}]});
 const seen=play(changed(late,'lib/graph/player.mjs','state=>legalActions(state)[0]','state=>{'+busy(200)+'return legalActions(state)[0];}'),{...SMALL,positionMs:800});
 assert.equal(seen.codes,'opponent-allowed-loss');assert.ok(seen.receipt.states.cut&&seen.receipt.states.judged<names.length,JSON.stringify(seen.receipt.states));
});
check('what a level does wrong only in a state of its games is told as well',()=>{
 for(const [work,code] of [['try{Date.now();}catch{}','opponent-reads-clock'],[busy(140),'opponent-too-slow']]){
  const {failures,codes}=play(changed(playedBy({movems:50}),PLAYER,DECIDE,DECIDE+`if(level==='hard'&&actions.length===4)${work}`),{initialPlayouts:1,positionPlayouts:1,positions:1});
  assert.equal(codes,code);assert.ok(failures.some(({scenario})=>/^game \d+ against easy$/.test(scenario)),JSON.stringify(failures.map(({scenario})=>scenario)));}
});
check('the registered scenarios lead the findings of an engine with several defects',()=>{
 const {failures,codes}=play(engine('return run>=need;','return run>need;','toMove:state.over?null:state.toMove','toMove:state.toMove'));
 assert.equal(codes,'model-scenario, status-inconsistent');assert.equal(failures[0].code,'model-scenario');
});

check('a position that breaks the rules of the engine by itself is named as data of the plan',()=>{
 const made=rowGame({opponent:null});made.game.acceptance.positions.push({id:'too-early',state:{winner:'o'}});
 const {failures,codes}=play(made);assert.equal(codes,'status-inconsistent');
 assert.equal(failures[0].detail,'In registered position too-early itself (plan data): status names a winner although the game is not over; it returned {"over":false,"toMove":"x","winner":"o"}.');assert.equal(failures[0].step,0);
});

check('a report of several megabytes arrives whole',()=>{
 // The pipe to the host takes a part at a time, and every state of the sample goes through it.
 const {codes,receipt}=play(engineOf(rowGame(),NEXT,NEXT+"next.note='n'.repeat(50000);"),{});
 assert.equal(codes,'model-scenario');assert.ok(receipt.states.judged>50);
});

check('a runaway state or action is shown in part only',()=>{
 const {failures}=play(engine(NEXT,NEXT+"if(state.note)throw new Error('noted');if(state.cells.filter(Boolean).length===3)return {...state,note:'y'.repeat(100000)};"));
 assert.ok(failures.length>0);for(const failure of failures)assert.ok(JSON.stringify(failure).length<70000);
 assert.match(failures.find(({state})=>state?.length>20000).state,/ \.\.\. \(cut\)$/);
 const {failures:moves}=play(player(DECIDE,DECIDE+"if(level==='easy')return {type:'y'.repeat(100000)};"));
 assert.equal(moves[0].code,'opponent-illegal-action');assert.equal(moves[0].action.length,20010);assert.match(moves[0].action,/ \.\.\. \(cut\)$/);
});

check('code that uses too much memory is reported as such',()=>{
 // About 200 MB, which is far inside the real bound and far outside the one of this test.
 const grow='{const kept=[];for(let i=0;i<250;i++)kept.push(new Array(100000).fill(state.cells.length));if(!kept.length)return state;}',limits={...SMALL,memoryMb:64};
 for(const [made,code,call] of [[engine(NEXT,NEXT+`if(state.cells.filter(Boolean).length===5)${grow}`),'engine-threw','transition'],[player(DECIDE,DECIDE+`if(level==='hard')${grow}`),'opponent-threw','chooseAction']]){
  const {failures,codes}=play(made,limits);assert.equal(codes,code);assert.equal(failures[0].detail,call+' used more than the 64 MB of memory that game code may take.');
  assert.deepEqual(play(made).failures,[]);}
 // A single step that asks for far too much ends the whole process of the checks and not only the thread of the game.
 const [found,...rest]=play(player(DECIDE,DECIDE+"if(level==='hard')for(let line=[1];;)line=[...line,...line];"),{...SMALL,memoryMb:256}).failures;
 assert.deepEqual([rest,found.code,found.element,found.detail],[[],'opponent-threw','level hard','chooseAction used more than the 256 MB of memory that game code may take.']);assert.match(found.scenario,/^(initial state|position [a-z-]+), playout \d+$/);
});

// ---- a machine that is busy, or stops
// Two games of which each has ten moves of the player, and every one of these moves does this work.
const longGames=work=>changed(endless(),'lib/graph/player.mjs','legalActions(state)[0]',`{${work}return legalActions(state)[0];}`),TEN_MOVES={...SMALL,gameActions:22,gamesMs:1000};
test('what other processes ran takes up to half of a measured time off',()=>{
 assert.deepEqual([[1400,0],[1400,-30],[1400,400],[1400,1400],[1400,9000],[0,50]].map(([used,others])=>ownTime(used,others)),[1400,1400,1200,700,700,0]);
});
check('other processes that keep every processor busy make no move too slow, no series of games too long and no call endless',async()=>{
 const others=Array.from({length:4*Math.max(1,Math.ceil(availableParallelism()/4))},()=>spawn(process.execPath,['-e','console.log();for(;;);'],{stdio:['ignore','pipe','ignore']}));
 try{
  await Promise.all(others.map(({stdout})=>once(stdout,'data')));
  // The speed is measured beside them. The move and the games then take more processor time than they may on every machine,
  // also on one where a second process does not slow them down.
  const rate=measured(),calls=changed(slowMove(busy(1400,rate),1000),ENGINE,NEXT,NEXT+`if(state.cells.filter(Boolean).length===8)${busy(400,rate)}`);
  const {failures,receipt}=play(calls,{initialPlayouts:1,positionPlayouts:1,positions:1,engineCallMs:2000});
  assert.deepEqual(failures,[]);assert.ok(receipt.processorMs>400);
  assert.equal(play(longGames(busy(70,rate)),TEN_MOVES).codes,'opponent-beats-not-met');
 }finally{for(const child of others)child.kill('SIGKILL');}
});

const LOCAL=resolve('scripts/project-game-probe.mjs');
// The request as the coder finds it: the view that the host makes of the signed request.
const requestOf=({game})=>{
 const contract=contractOf(game),paths=[dirname(game.enginePath)+'/'],context={version:1,projectId:'00000000-0000-4000-8000-000000000001',baseSha:'a'.repeat(40),baselineSha:'b'.repeat(40),allowedPaths:paths,cumulativePaths:paths,contractHash:contractHash(contract),contract,game,gameFinal:true};
 const signed='<!-- katie-native-developer:c3ludGhldGlj.c2lnbmF0dXJl -->\n'+projectMarker(context)+'\nBuild the registered game.';
 return {signed,view:nativeWorkerRequestView(signed,parseProjectContext(signed)).text};
};
const localArgs=(root,text,limits)=>{const file=join(root,'AGENT_REQUEST.md');writeFileSync(file,text);return [LOCAL,'--local',file,...(limits?['--limits',JSON.stringify(limits)]:[])];};
const localWorkspace=made=>{const root=workspace(made.files);rmSync(join(root,'node_modules'),{recursive:true});symlinkSync(dependencies,join(root,'node_modules'),'dir');return root;};
const processes=()=>readdirSync('/proc').filter(name=>/^\d+$/.test(name)).flatMap(pid=>{try{const [state,parent]=readFileSync('/proc/'+pid+'/stat','utf8').replace(/^.*\) /s,'').split(' ');return [{pid:Number(pid),state,parent:Number(parent)}];}catch{return [];}});
// The processor time of the busiest thread that is not the first one of the process: the thread of the candidate.
const candidateMs=pid=>{try{return Math.max(0,...readdirSync('/proc/'+pid+'/task').filter(task=>Number(task)!==pid).map(task=>{const field=readFileSync('/proc/'+pid+'/task/'+task+'/stat','utf8').replace(/^.*\) /s,'').split(' ');return (Number(field[11])+Number(field[12]))*10;}));}catch{return 0;}};
// Runs the checks without the sandbox and stops their process for a while, or for good, in the middle of a long first call.
async function interrupted(limits,pauseMs){
 const made=rowGame({opponent:null}),root=localWorkspace(changed(made,ENGINE,'export function legalActions(state){','let first=true;\nexport function legalActions(state){\n if(first){first=false;'+busy(2500)+'}'));
 const run=spawn(process.execPath,localArgs(root,requestOf(made).view,{...SMALL,...limits}),{cwd:root}),ended=new Promise(done=>run.once('close',done));
 let output='',driver=null;for(const stream of [run.stdout,run.stderr])stream.on('data',chunk=>{output+=chunk;});
 while(run.exitCode===null&&(driver===null||candidateMs(driver)<400)){driver=processes().find(({parent})=>parent===run.pid)?.pid??driver;await wait(20);}
 assert.ok(driver,'the checks run in a process of their own: '+output);
 // A machine that is busy enough ends the call by itself, as it should: then there is nothing left to stop.
 if(run.exitCode!==null)return {status:await ended,output};
 // With a compiler in the background the processor time of a move would depend on the load of the machine.
 assert.ok(readFileSync('/proc/'+driver+'/cmdline','utf8').split('\0').includes('--no-concurrent-recompilation'));
 if(pauseMs===Infinity)process.kill(driver,'SIGKILL');else{process.kill(driver,'SIGSTOP');await wait(pauseMs);process.kill(driver,'SIGCONT');}
 return {status:await ended,output};
}
check('on a machine that does nothing else every millisecond of a move and of the games counts',()=>{
 // The processors as the checks would see them if they ran alone: they show the work of this process and no other.
 const alone=join(directory,'alone.cjs');writeFileSync(alone,`const threads=require('node:worker_threads'),{Worker}=threads;
threads.Worker=class extends Worker{constructor(code,options){super("require('node:os').cpus=()=>{const {user,system}=process.cpuUsage();return [{times:{user:user/1000,nice:0,sys:system/1000,idle:0,irq:0}}];};"+code,options);}};`);
 for(const [made,limits,code] of [[slowMove(busy(1400),1000),SMALL,'opponent-too-slow'],[longGames(busy(70)),TEN_MOVES,'opponent-games-unfinished']]){
  const root=localWorkspace(made),run=spawnSync(process.execPath,localArgs(root,requestOf(made).view,limits),{cwd:root,encoding:'utf8',timeout:240000,env:{...process.env,NODE_OPTIONS:'--require '+alone}});
  assert.equal(run.status,1,run.stderr);assert.match(run.stdout,new RegExp('^GAME CHECKS FAILED: '+code+'$','m'));}
});
check('a machine that stops during a call makes the checks unfinished, never a finding, and the call is named',async()=>{
 const {status,output}=await interrupted({callWallMs:5000},5500);
 assert.equal(status,3,output);
 assert.match(output,/^GAME CHECKS NOT FINISHED: The machine did not give the game checks their processor time: legalActions \(initial state, playout 1, step 0\) had \d+ ms of processor time in \d+ ms\.$/m);assert.doesNotMatch(output,/GAME CHECKS (PASSED|FAILED)|did not return/);
 // The limit of a call is processor time: a pause longer than that limit is nothing the candidate did.
 const shorter=await interrupted({engineCallMs:6000},6500);assert.equal(shorter.status,0,shorter.output);assert.match(shorter.output,/^GAME CHECKS PASSED$/m);
 // A process that the machine ends says nothing about the candidate either.
 const killed=await interrupted({},Infinity);assert.equal(killed.status,3,killed.output);assert.match(killed.output,/^GAME CHECKS NOT FINISHED: The game checks could not run: exit SIGKILL\./m);
});
check('the wall limit of all checks leaves them unfinished, and so does a sandbox that cannot start',()=>{
 const endless=engine(NEXT,NEXT+'for(;;){}'),root=workspace(endless.files);
 assert.throws(()=>probeGame({game:endless.game},root,dependencies,{gameMs:4000}),error=>error.inconclusive===true&&/^The game checks did not end within 4 s of wall time\./.test(error.message));
 assert.throws(()=>checkGameModel({game:rowGame().game,gameFinal:true},join(directory,'missing'),dependencies),error=>error.inconclusive===true&&error.failures===undefined&&/^The game checks could not run: /.test(error.message));
 // The stage runner hands its own limit over; without it the platform's holds.
 const before=process.env.KATIE_VERIFIER_GAME_MS;process.env.KATIE_VERIFIER_GAME_MS='3000';
 try{assert.throws(()=>checkGameModel({game:endless.game,gameFinal:true},root,dependencies),error=>error.inconclusive===true&&/^The game checks did not end within 3 s of wall time\./.test(error.message));}
 finally{if(before===undefined)delete process.env.KATIE_VERIFIER_GAME_MS;else process.env.KATIE_VERIFIER_GAME_MS=before;}
 // An error of the checks themselves is not a failure of the game: here a registration that no validator would let through.
 const odd=rowGame().game;delete odd.acceptance.positions;
 assert.throws(()=>checkGameModel({game:odd,gameFinal:true},root,dependencies),error=>error.inconclusive===true&&error.failures===undefined);
 // Checks that break off in the middle have looked at a part only: what they found so far is no result.
 const half=playedBy({levels:[{id:'hard',sound:true,beats:7}]}),place=workspace(half.files);
 assert.throws(()=>checkGameModel({game:half.game,gameFinal:true},place,dependencies),error=>error.inconclusive===true&&error.failures===undefined&&/^The game checks ended early: [^]*TypeError: /.test(error.message));
});

check('a process that ends by itself is held against the game only when the limit of its memory was reached',()=>{
 // Stands in for the sandbox and says what V8 says when it gives up, with the addresses that follow.
 const bin=join(directory,'bin'),path=process.env.PATH,ended=(reason,...said)=>{writeFileSync(join(bin,'bwrap'),`#!/bin/sh\ncat >/dev/null\n{ ${said.map(line=>`echo '${line}'; `).join('')}echo; echo 'FATAL ERROR: ${reason}'; seq 1000; } >&2\nexit 134\n`,{mode:0o755});process.env.PATH=bin+':'+path;try{return play(rowGame());}finally{process.env.PATH=path;}};
 mkdirSync(bin);const LIMIT='Reached heap limit Allocation failed - JavaScript heap out of memory',MACHINE='Committing semi space failed. Allocation failed - JavaScript heap out of memory';
 assert.deepEqual(ended(LIMIT).failures,[{code:'engine-threw',detail:'The game code used more than the 1024 MB of memory that game code may take.'}]);
 // The call that was named last is the one that ran.
 const calls=[{call:'status',scenario:'initial state, playout 1',step:3},{call:'chooseAction',scenario:'position win-now, playout 2',step:0,action:'"hard"'}].map(call=>'running '+JSON.stringify(call));
 assert.deepEqual(ended(LIMIT,...calls).failures,[{code:'opponent-threw',element:'level hard',scenario:'position win-now, playout 2',step:0,detail:'chooseAction used more than the 1024 MB of memory that game code may take.'}]);
 assert.throws(()=>ended(MACHINE),error=>error.inconclusive===true&&error.message==='The game checks could not run: exit 134. FATAL ERROR: '+MACHINE);
});

check('the command for the coder finds what the sandbox finds, from the request as the coder has it',()=>{
 const weak=player('if(winning.length)return one(winning);',''),root=localWorkspace(weak),{view,signed}=requestOf(weak);
 // The verifier reads the registration out of the signed request, too.
 const sandboxed=play({...weak,game:parseProjectContext(signed).game},{});
 assert.match(view,/"stepsRef":"projectContext\.contract\.scenarios\[0\]\.steps"/);
 // The second form is a request that the host left as it was; its registration stands in the project marker.
 for(const text of [view,signed]){
  const run=spawnSync(process.execPath,localArgs(root,text),{cwd:root,encoding:'utf8',timeout:240000});assert.equal(run.status,1,run.stderr);
  const receipt=JSON.parse(/^GAME_PROBE_RECEIPT (.*)$/m.exec(run.stdout)[1]),plain=({processorMs,wallMs,levels,...rest})=>({...rest,levels:levels.map(({slowestMoveMs,...level})=>level)});
  assert.deepEqual(plain(receipt),plain(sandboxed.receipt));assert.match(run.stdout,new RegExp('^GAME CHECKS FAILED: '+sandboxed.codes+'$','m'));
  for(const [index,{code,element,scenario,step,action,detail,state}] of sandboxed.failures.entries())assert.ok(run.stdout.includes(`${index+1}. [${code}] ${element}${scenario?` | ${scenario}, step ${step} | action ${action}`:''}\n   ${detail}\n`)&&(!state||run.stdout.includes('state: '+state)),run.stdout);
 }
 const right=localWorkspace(rowGame()),passed=spawnSync(process.execPath,localArgs(right,view),{cwd:right,encoding:'utf8',timeout:240000});assert.equal(passed.status,0,passed.stderr);assert.match(passed.stdout,/^GAME CHECKS PASSED$/m);
});
test('the command says when it cannot run, and never looks like a result',()=>{
 const root=mkdtempSync(join(directory,'usage-')),run=(...args)=>spawnSync(process.execPath,[LOCAL,...args],{cwd:root,encoding:'utf8',timeout:60000});
 assert.deepEqual([run().status,run('--local').status,run('--check','x').status],[2,2,2]);
 const {view}=requestOf(rowGame()),old=structuredClone(JSON.parse(view.trimEnd().split('\n').at(-1)));old.projectContext.game.acceptance.schemaVersion=1;
 for(const [text,told] of [['no project',/registers no game/],[JSON.stringify({projectContext:{}}),/registers no game/],[JSON.stringify(old),/registered under acceptance version 1, which these checks do not read/]]){
  const {status,stderr,stdout}=run(...localArgs(root,text).slice(1));assert.equal(status,3);assert.match(stderr,/^GAME CHECKS NOT RUN: /);assert.match(stderr,told);assert.equal(stdout,'');
 }
});
test('the verifier and the checks agree on the wall limit, and the allowances fit into it',()=>{
 assert.equal(PROBE_LIMITS.gameMs,VERIFIER_LIMITS.gameMs);
 assert.ok(PROBE_LIMITS.playoutMs+PROBE_LIMITS.positionMs+PROBE_LIMITS.gamesMs+PROBE_LIMITS.callWallMs<PROBE_LIMITS.gameMs);
});

// ---- how the samples are drawn
check('a finding shows a long text where it differs',()=>{
 const {failures}=play(engine(NEXT,NEXT+"next.note='-'.repeat(64);",ILLEGAL,ILLEGAL.replace('return state;',"return state.note?{...state,note:state.note.slice(0,36)+'x'+state.note.slice(37)}:state;")));
 assert.deepEqual(failures.find(({code})=>code==='unlisted-action-accepted').difference,{path:'$.note character 37',expected:'"'+'-'.repeat(40)+'"',actual:'"'+'-'.repeat(20)+'x'+'-'.repeat(19)+'"'});
});
check('a move of another state that only names a listed move with other details is that move',()=>{
 // Every action also names its side, and the engine takes the side from the state: the same cell, named by the other side.
 const made=engine("[{type:'place',cell:index}]:[]","[{type:'place',cell:index,by:state.toMove}]:[]");
 const {failures,receipt}=play(made);assert.deepEqual(failures,[]);assert.ok(receipt.playouts.steps>50);
});
check('the last states before an end are in every sample, however small, and a slow engine ends inside a game',()=>{
 // In a long game nearly every state is far from a decision. The states just before an end are where a win or a loss hangs
 // on one move, and without them this sample had three wins and no loss to keep clear of.
 const {receipt}=play(checkersGame(),{positions:30}),strong=receipt.levels.at(-1);
 assert.ok(receipt.states.sampled<=30&&strong.winAvailable>=6&&strong.lossToAvoid>=3,JSON.stringify(receipt.levels));
 const slow=play(engine(NEXT,NEXT+busy(250)),{playoutMs:400});
 assert.deepEqual(slow.failures,[]);assert.equal(slow.receipt.playouts.cut,true);assert.equal(slow.receipt.playouts.played,0);assert.ok(slow.receipt.playouts.steps<=2,JSON.stringify(slow.receipt.playouts));
});
check('looking ahead stops at a number of answers, and what was not seen is undecided',()=>{
 const weak=player('return one(safe.length?safe:actions);','return one(actions);'),whole=play(weak),bounded=play(weak,{...SMALL,replies:0});
 assert.match(whole.codes,/opponent-allowed-loss/);assert.doesNotMatch(bounded.codes,/opponent-allowed-loss/);assert.deepEqual([bounded.receipt.levels[1].undecided>5,whole.receipt.levels[1].undecided],[true,0],JSON.stringify(bounded.receipt.levels));
});

// ---- the games between levels
check('a level plays both seats in turn, and the first two actions are not its own',()=>{
 const only=beats=>({path:'lib/graph/player.mjs',levels:[{id:'only',sound:true,beats}]});
 // The side that acts first always wins this one: once for the level and once against it.
 const first=play(registered('first-wins',{S0:{side:'a',to:{on:'S1'}},S1:{side:'b',to:{on:'S2'}},S2:{side:'a',to:{on:'A'}},A:{winner:'a',to:{}}},{late:{at:'S2'}},only(['random',2,2])));
 assert.deepEqual(first.failures.map(({code})=>code),['opponent-beats-not-met']);assert.match(first.failures[0].evidence,/^played 2 of 2 games: won 1, lost 1, /);
 // One side that acts alone and wins only by its first action. The level would always take it, but the opening is drawn.
 const alone=play(registered('single',{S0:{side:'a',to:{good:'A',bad:'S1'}},S1:{side:'a',to:{on:'D'}},A:{winner:'a',to:{}},D:{to:{}}},{late:{at:'S1'}},only(['random',10,20])));
 assert.deepEqual(alone.failures.map(({code})=>code),['opponent-beats-not-met']);
 const {won,drawn}=alone.receipt.levels[0].games;assert.ok(won>0&&drawn>0,JSON.stringify(alone.receipt.levels));
});
check('games that ended on a move reported elsewhere are not held against the level again',()=>{
 // The strong level is asked for a win in all games and gives an illegal answer in some of them.
 const made=changed(playedBy({levels:[{id:'easy',sound:false},{id:'hard',sound:true,beats:['easy',9,9]}]}),PLAYER,DECIDE,DECIDE+"if(level==='hard'&&actions.length<6)return {type:'pass'};");
 const {codes,receipt}=play(made);assert.equal(codes,'opponent-illegal-action');assert.ok(receipt.levels[1].games.broken>0,JSON.stringify(receipt.levels));
});
check('a decision has its own, longer limit than a call of the engine',()=>{
 const made=playedBy({movems:undefined});delete made.game.acceptance.opponent.movems;
 const slow=changed(made,PLAYER,DECIDE,DECIDE+"if(level==='hard'&&actions.length===9)"+busy(900));
 assert.deepEqual(play(slow,{initialPlayouts:2,positionPlayouts:1,positions:8,engineCallMs:400,opponentCallMs:15000}).failures,[]);
});

check('what a candidate leaves behind never runs',()=>{
 const later="Promise.resolve().then(()=>{for(;;);});",started=Date.now();
 for(const made of [engine('export function status',later+'\nexport function status'),player(DECIDE,DECIDE+later)])assert.deepEqual(play(made,{...SMALL,gameMs:60000}).failures,[]);
 assert.ok(Date.now()-started<60000);
});

check('the state of a finding is shown once for each kind, and only when it is short',()=>{
 const {failures}=play(player('if(winning.length)return one(winning);',''));
 const missed=failures.filter(({code})=>code==='opponent-missed-win');assert.equal(missed.length,3);
 assert.equal(missed[0].evidence,'state: '+missed[0].state);assert.deepEqual(missed.slice(1).map(({evidence})=>evidence),[undefined,undefined]);assert.ok(missed.every(({state})=>JSON.parse(state).cells.length===9));
 const wide=engine(NEXT,NEXT+"next.note='n'.repeat(500);if(state.note)next.last=undefined;"),[found]=play(wide).failures.filter(({code})=>code==='unserializable-state');
 assert.ok(found.state.length>450);assert.equal(found.evidence,undefined);
});
test('a scenario that nobody asked the engine for is a finding only when nothing says why',()=>{
 const model={modelChecks:[{id:'played',passed:true},{id:'open',passed:false,reason:'the engine was not asked for this step'}]},other={code:'engine-interface',detail:'none'};
 assert.deepEqual(gameFailures(model,{failures:[other]}),[other]);
 assert.deepEqual(gameFailures(model,{failures:[]}),[{code:'model-scenario',scenario:'open',detail:'the engine was not asked for this step'}]);
 assert.equal(failedCodes([{code:'opponent-threw'},{code:'model-scenario'},{code:'opponent-threw'},{code:'engine-threw'}]),'engine-threw, model-scenario, opponent-threw');
});
