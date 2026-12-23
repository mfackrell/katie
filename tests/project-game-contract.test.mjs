import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {gameFixture} from './fixtures/game-project.mjs';
import {contractOf,rowGame} from './fixtures/played-games.mjs';
import {GAME_ACCEPTANCE_VERSIONS,GAME_RULE_CATEGORIES,firstDifference,positionState,runGameModelAcceptance,validateGameAcceptance,validateProjectGame} from '../scripts/project-game-rules.mjs';
import {checkGameModel} from '../scripts/project-game-check.mjs';
import {sanitizeEvidence} from '../scripts/benchmark/native-execution-evidence.mjs';
import {projectMarker,parseProjectContext,contractHash} from '../scripts/project-context.mjs';
test('registration preserves complete rules and exact browser scenarios in the immutable owner context',()=>{
 const f=gameFixture();assert.equal(validateProjectGame(f.game,f.allowedPaths,f.contract),f.game);
 const c={version:1,projectId:'11111111-1111-4111-8111-111111111111',baseSha:'a'.repeat(40),baselineSha:'a'.repeat(40),allowedPaths:f.allowedPaths,contractHash:contractHash(f.contract),contract:f.contract,game:f.game,gameFinal:true};
 assert.deepEqual(parseProjectContext(projectMarker(c)),c);
 assert.deepEqual(parseProjectContext(projectMarker({...c,gameFinal:false})).game,f.game);
 assert.equal(checkGameModel({game:f.game,gameFinal:false},'/unavailable','/unavailable'),null);
 const swapped={...f.contract,scenarios:[{name:'title-only',steps:[{action:'expectVisible',selector:'#title'}]}]};
 assert.throws(()=>projectMarker({...c,contract:swapped,contractHash:contractHash(swapped)}),/exactly execute/);
 const missing=structuredClone(f.game);missing.rules.unknowns=[{id:'edition',question:'Which edition?',status:'open',blocking:true,ruleIds:['increment']}];
 assert.throws(()=>validateProjectGame(missing,f.allowedPaths,f.contract),/resolve game rules/);
 assert.throws(()=>validateProjectGame(f.game,['app/elsewhere/'],f.contract),/outside approved/);
 assert.throws(()=>validateProjectGame(f.game,f.allowedPaths,{...f.contract,scenarios:[{name:'loading-only',steps:[{action:'expectVisible',selector:'#title'}]}]}),/exactly execute/);
 assert.throws(()=>parseProjectContext(projectMarker({...c,game:{...f.game,enginePath:'app/counter/../../secrets.ts'}})),/engine path/);
});
test('trusted model runner tests the actual isolated engine and rejects wrong, mutating and fake-output implementations',()=>{
 const probe=spawnSync('bwrap',['--unshare-user','--ro-bind','/','/','true'],{encoding:'utf8',timeout:5000});
 if(probe.status!==0&&!process.env.CI){console.log('Model execution unavailable locally: '+String(probe.stderr||probe.error?.message||'namespace unavailable').trim());return;}
 assert.equal(probe.status,0,probe.stderr);
 const root=mkdtempSync(join(tmpdir(),'game-engine-'));
 try{
  mkdirSync(join(root,'app/counter'),{recursive:true});mkdirSync(join(root,'node_modules'));
  const dependencies=resolve('node_modules');mkdirSync(join(dependencies,'.vite'),{recursive:true});const f=gameFixture();const context={game:f.game,gameFinal:true};
  const engine=code=>writeFileSync(join(root,f.game.enginePath),code);
  engine('export function transition(state,action){return action.type === "increment" ? {count:state.count+1} : state;}');
  assert.equal(checkGameModel(context,root,dependencies).passed,true);
  engine('export function transition(state,action){return {count:99};}');
  assert.throws(()=>checkGameModel(context,root,dependencies),/disagreed with expected/);
  engine('export function transition(state,action){if(action.type === "increment")state.count++;return state;}');
  assert.throws(()=>checkGameModel(context,root,dependencies),/mutated prior/);
  engine('export function transition(){return {passed:true};}');
  assert.throws(()=>checkGameModel(context,root,dependencies),/disagreed with expected/);
 }finally{rmSync(root,{recursive:true,force:true});}
});

// What the validators said to these registrations before version 2 existed. A stored plan is read again at every run, so
// neither a verdict nor a text of version 1 may move.
const VERSION_ONE=[
 ['acceptance schema/game mismatch',a=>{a.schemaVersion=3;}],['acceptance schema/game mismatch',a=>{a.gameId='other';}],['scenarios must be nonempty',a=>{a.scenarios=[];}],['scenarios needs unique stable ids',a=>{a.scenarios[1].id='model';}],
 ['scenario model needs kind/description',a=>{a.scenarios[0].kind='manual';}],['scenario model needs kind/description',a=>{a.scenarios[0].description='';}],['scenario model ruleIds references must resolve',a=>{a.scenarios[0].ruleIds=['nothing'];}],
 ['scenario model ruleIds contains duplicate references',a=>{a.scenarios[0].ruleIds=['increment','increment'];}],['scenario model invariantIds references must resolve',a=>{a.scenarios[0].invariantIds=[];}],['scenario model needs steps',a=>{a.scenarios[0].steps=[];}],['model scenario model needs exact expected states',a=>{a.scenarios[0].steps[0].action={};}],
 ['model scenario model needs exact expected states',a=>{delete a.scenarios[0].steps[0].expectedState;}],['unsupported browser action',a=>{a.scenarios[1].steps[0].action='hover';}],['browser scenario browser needs assertion',a=>{a.scenarios[1].steps.pop();}],
 ['browser scenario browser invalid path/selector',a=>{a.scenarios[1].steps[0].selector='';}],['browser expected value missing',a=>{delete a.scenarios[1].steps[1].value;}],['a browser game needs model and real-browser contracts',a=>{a.scenarios.pop();}],['a browser game needs model and real-browser contracts',a=>{a.scenarios.shift();}],
 ['approved rule late missing acceptance coverage; approved rule later missing acceptance coverage',(a,r)=>{r.rules.push({...r.rules[0],id:'late'},{...r.rules[0],id:'later'});}],['scenario model claims unresolved rule increment',(a,r)=>{r.rules[0].status='unresolved';}],
 ['identify game and edition',(a,r)=>{r.game.edition='';}],['pure engine path required',(a,r,g)=>{g.enginePath='app/counter/engine.js';}],['engine outside approved paths',(a,r,g)=>{g.enginePath='lib/other/engine.ts';}],['game registration fields',(a,r,g)=>{g.extra=1;}],
 ['final browser contract must exactly execute registered game scenarios',(a,r,g,c)=>{c.scenarios[0].name='other';}],['resolve game rules and blocking unknowns before coding',(a,r)=>{r.unknowns=[{id:'u1',question:'Which?',status:'open',blocking:true,ruleIds:['increment']}];}],
];
test('a version 1 registration gets the verdicts, the texts and the receipt it always got',()=>{
 for(const [text,change] of VERSION_ONE){const f=gameFixture();change(f.game.acceptance,f.game.rules,f.game,f.contract);
  assert.throws(()=>validateProjectGame(f.game,f.allowedPaths,f.contract),{message:'Game contract invalid: '+text},change.toString());}
 const {rules,acceptance}=gameFixture().game,receipt=(passed,...checks)=>({gameId:'counter-pilot',passed,modelChecks:[{id:'model',passed,...checks[0]}],browserChecks:'NOT_RUN',readyToRelease:false,pendingAmbiguities:[]});
 assert.deepEqual(validateGameAcceptance(rules,acceptance),{gameId:'counter-pilot',scenarioCount:2,modelScenarioCount:1,browserScenarioCount:1,pendingAmbiguities:[],contractReady:true});
 assert.deepEqual(runGameModelAcceptance(rules,acceptance,(state,action)=>action.type==='increment'?{count:state.count+1}:state),receipt(true,{steps:2}));
 assert.deepEqual(runGameModelAcceptance(rules,acceptance,()=>({count:99})),receipt(false,{reason:'action 0 {"type":"increment"} disagreed with expected state at $.count: expected 1, actual 99',step:0,difference:{path:'$.count',expected:'1',actual:'99'}}));
 assert.deepEqual(runGameModelAcceptance(rules,acceptance,state=>{state.count++;return state;}),receipt(false,{reason:'Game contract invalid: action 0 mutated previous state'}));
 assert.deepEqual(runGameModelAcceptance(rules,acceptance,()=>undefined),receipt(false,{reason:'Game contract invalid: action 0 returned unserializable state'}));
});
test('version 1 refuses the keys of version 2 instead of ignoring them',()=>{
 for(const [text,change] of [['opponent requires',a=>{a.opponent=null;}],['positions requires',a=>{a.positions=[];}],['opponent and positions requires',a=>{a.positions=[];a.opponent={};}],['from in scenario model requires',a=>{a.scenarios[0].from='late';}]]){
  const f=gameFixture();change(f.game.acceptance);assert.throws(()=>validateProjectGame(f.game,f.allowedPaths,f.contract),{message:'Game contract invalid: '+text+' acceptance schemaVersion 2'});}
});

// One violation of every rule of version 2, each alone in its message.
const levels=(...list)=>a=>{a.opponent.levels=list;},hard=change=>a=>{Object.assign(a.opponent.levels[1],change);};
const VERSION_TWO=[
 ['positions must list 1 to 24 positions {id,state}; scenario win-ends-play starts from an undeclared position: win-now; scenario draw starts from an undeclared position: one-left; browser scenario opens opens an undeclared position: finished',a=>{a.positions=[];}],
 ['positions must list 1 to 24 positions {id,state}; scenario win-ends-play starts from an undeclared position: win-now; scenario draw starts from an undeclared position: one-left; browser scenario opens opens an undeclared position: finished',a=>{a.positions=Array.from({length:25},(_,i)=>({id:'p'+i,state:{toMove:'o'}}));}],
 ['position 5 needs an id like late-capture (at most 40 characters of a-z, 0-9 and -)',a=>{a.positions.push({id:'Late',state:{toMove:'o'}});}],
 ['position win-now is declared twice',a=>{a.positions.push({id:'win-now',state:{toMove:'o'}});}],
 ['position win-now has unknown keys: note',a=>{a.positions[1].note='x';}],
 ['position extra needs state: the top-level fields of initialState that differ',a=>{a.positions.push({id:'extra',state:['x']});}],
 ['position win-now has fields that initialState lacks: turn',a=>{a.positions[1].state.turn='x';}],
 ['position win-now field cells must be of kind array as in initialState, not string',a=>{a.positions[1].state.cells='xx.oo....';}],
 ['position extra is the initial state: list the fields that differ',a=>{a.positions.push({id:'extra',state:{toMove:'x'}});}],
 ['opponent must be {path,levels,movems?}, or null when the game has no computer player',a=>{a.opponent='lib/row/player.mjs';}],
 ['acceptance needs opponent: {path,levels,movems?}, or null when the game has no computer player',a=>{delete a.opponent;}],
 ['opponent has unknown keys: seats',a=>{a.opponent.seats=['o'];}],
 ['opponent.path must name a .ts or .mjs file under app/ or lib/',a=>{a.opponent.path='lib/row/../player.mjs';}],
 ['opponent.movems must be an integer from 50 to 5000',a=>{a.opponent.movems=49;}],['opponent.movems must be an integer from 50 to 5000',a=>{a.opponent.movems=5001;}],
 ['opponent.levels must list 1 to 4 levels {id,sound,beats?}',levels()],['opponent.levels must list 1 to 4 levels {id,sound,beats?}',levels(...['a','b','c','d','e'].map(id=>({id,sound:true})))],
 ['level 1 needs an id like hard (at most 40 characters of a-z, 0-9 and -)',levels({id:'Very hard',sound:true})],['level 1 needs an id like hard (at most 40 characters of a-z, 0-9 and -)',levels({id:'a'.repeat(41),sound:true})],
 ["a level may not be called random: that word names the verifier's own random player",levels({id:'random',sound:false})],
 ['level hard is declared twice',levels({id:'hard',sound:true},{id:'hard',sound:true})],
 ['level hard has unknown keys: depth',hard({depth:4})],['level hard needs sound: true or false',hard({sound:'yes'})],
 ...[['easy',9],['easy',6,10,1],['easy',0,10],['easy',11,10],['easy',1.5,10],'easy',{}].map(beats=>['level hard beats must be [<level id> or "random", wins, games] with 1 <= wins <= games',hard({beats})]),
 ['level hard beats must name another declared level or "random"',hard({beats:['hard',1,2]})],['level hard beats must name another declared level or "random"',hard({beats:['medium',1,2]})],
 ['all beats games of a plan together must be at most 20, not 21',levels({id:'easy',sound:false,beats:['random',1,10]},{id:'hard',sound:true,beats:['easy',9,11]})],
 ['acceptance has unknown keys: checks',a=>{a.checks={};}],['acceptance schema/game mismatch: gameId must be row',a=>{a.gameId='other';}],
 ['scenario draw has unknown keys: start',a=>{a.scenarios[2].start='one-left';}],
 ['browser scenario opens may not have from: it opens a position with a goto whose path has ?position=<id>',a=>{a.scenarios[3].from='finished';}],
 ['scenario draw starts from an undeclared position: nowhere',a=>{a.scenarios[2].from='nowhere';}],
 ['browser scenario opens opens an undeclared position: nowhere',a=>{a.scenarios[3].steps.push({action:'goto',path:'/row?position=nowhere'});}],
 ['at least one browser scenario must open a position: a goto whose path has ?position=<id>',a=>{a.scenarios[3].steps[0].path='/row';}],
 ['at least one browser scenario must open a position: a goto whose path has ?position=<id>',a=>{a.scenarios[3].steps[0].path='/row';a.scenarios[3].steps.push({action:'click',selector:'#board',path:'/row?position=finished'});}],
 ['a browser game needs model and real-browser contracts; approved rule page missing acceptance coverage',a=>{a.scenarios.pop();}],
 ['approved rule late (category victory) is not cited by a scenario of kind model; start one from a position when the rule applies late; if it is a rule of the page and not of the engine, its category is ui',(a,r)=>{r.rules.push({...r.rules[0],id:'late',category:'victory'});a.scenarios[3].ruleIds.push('late');}],
 ['approved rule sound missing acceptance coverage',(a,r)=>{r.rules.push({...r.rules[0],id:'sound',category:'ui'});}],
 ['model scenario draw needs exact expected states',a=>{delete a.scenarios[2].steps[0].expectedState;}],['unsupported browser action',a=>{a.scenarios[3].steps[1].action='open';}],
 ['identify game and edition',(a,r)=>{r.game.edition='';}],
 ['engine outside approved paths',(a,r,g)=>{g.enginePath='app/row/engine.mjs';}],['pure engine path required',(a,r,g)=>{g.enginePath='lib/row/engine.js';}],['game registration fields',(a,r,g)=>{g.extra=1;}],
 ['opponent.path is outside approved paths',a=>{a.opponent.path='lib/other/player.mjs';}],
 ['opponent.path must differ from enginePath: the computer player is its own file beside the engine',a=>{a.opponent.path='lib/row/row-engine.mjs';}],
 ['resolve game rules and blocking unknowns before coding',(a,r)=>{r.unknowns=[{id:'u1',question:'Which?',status:'open',blocking:true,ruleIds:['play']}];}],
 // A rule that is still open needs no scenario yet; that it is open is what stands in the way.
 ['resolve game rules and blocking unknowns before coding',(a,r)=>{r.rules.push({...r.rules[0],id:'late',category:'victory',status:'unresolved'});}],
];
const refusal=change=>{const {game}=rowGame(),whole=contractOf(game);change(game.acceptance,game.rules,game);const contract=Array.isArray(game.acceptance.scenarios)&&game.acceptance.scenarios.every(Boolean)?contractOf(game):whole;try{validateProjectGame(game,['lib/row/'],contract);}catch(error){return error.message;}return 'accepted';};
test('every rule of version 2 refuses its violation, and a whole registration passes',()=>{
 assert.deepEqual([...GAME_ACCEPTANCE_VERSIONS],[1,2]);
 const {game}=rowGame();assert.equal(validateProjectGame(game,['lib/row/'],contractOf(game)),game);
 assert.deepEqual(validateGameAcceptance(game.rules,game.acceptance),{gameId:'row',scenarioCount:4,modelScenarioCount:3,browserScenarioCount:1,pendingAmbiguities:[],contractReady:true});
 for(const [text,change] of VERSION_TWO)assert.equal(refusal(change),'Game contract invalid: '+text,change.toString());
 // Allowed at the edges: no computer player, a field that is null on one side, the largest numbers.
 for(const change of [a=>{a.opponent=null;},a=>{a.positions[0].state.winner='o';},a=>{a.positions[1].state.toMove=null;},a=>{a.positions=[...a.positions,...Array.from({length:20},(_,i)=>({id:'p'+i,state:{toMove:'o'}}))];},a=>{a.opponent.movems=5000;},a=>{a.opponent.levels=[{id:'a'.repeat(40),sound:true,beats:['random',20,20]}];}])assert.equal(refusal(change),'accepted',change.toString());
 assert.equal(refusal((a,r)=>{const {game:other}=rowGame();assert.ok(other);a.scenarios[3].steps[0].path='/row?position=finished&position=win-now';}),'Game contract invalid: browser scenario opens opens an undeclared position: finished, win-now; at least one browser scenario must open a position: a goto whose path has ?position=<id>');
});
test('a rule that the engine decides is proved by a model scenario, every other rule by any scenario',()=>{
 for(const category of GAME_RULE_CATEGORIES){
  const cited=(...scenarios)=>refusal((a,r)=>{r.rules.push({...r.rules[0],id:'late',category});for(const index of scenarios)a.scenarios[index].ruleIds.push('late');}),engine=['action','turn','phase','combat','victory'].includes(category);
  assert.equal(cited(0),'accepted',category);
  if(engine)assert.ok(cited(3).startsWith('Game contract invalid: approved rule late (category '+category+') is not cited by a scenario of kind model; start one from a position'),category);else assert.equal(cited(3),'accepted',category);
  assert.match(cited(),engine?/ is not cited by a scenario of kind model/:/^Game contract invalid: approved rule late missing acceptance coverage$/,category);
 }
});
test('a writer reads all violations of a draft in one bounded message',()=>{
 const three=refusal((a,r)=>{a.opponent.movems=9;a.scenarios[2].from='nowhere';r.rules.push({...r.rules[0],id:'late',category:'victory'});});
 for(const part of ['opponent.movems must be an integer','scenario draw starts from an undeclared position: nowhere','approved rule late (category victory) is not cited'])assert.ok(three.includes(part),part);
 assert.equal(three.split('; approved rule').length,2);
 assert.equal(refusal((a,r)=>{r.game.edition='';a.opponent.movems=9;}),'Game contract invalid: identify game and edition; opponent.movems must be an integer from 50 to 5000');
 // Also the rules of the registration around it, and the same violation of two scenarios is said once.
 assert.equal(refusal((a,r,g)=>{g.extra=1;g.enginePath='lib/other/engine.mjs';a.opponent=null;for(const s of [a.scenarios[3],a.scenarios[4]=structuredClone(a.scenarios[3])])s.steps[1].action='open';a.scenarios[4].id='again';}),
  'Game contract invalid: game registration fields; engine outside approved paths; unsupported browser action');
 // Every reader of a registration refuses it, not only the one that knows the paths.
 const {game}=rowGame();game.acceptance.opponent.movems=9;
 for(const read of [()=>validateGameAcceptance(game.rules,game.acceptance),()=>runGameModelAcceptance(game.rules,game.acceptance,state=>state)])assert.throws(read,{message:'Game contract invalid: opponent.movems must be an integer from 50 to 5000'});
 // The recovery that looks for the coverage text of other rules is not started by a rule that a model scenario must cite.
 assert.doesNotMatch(three,/missing acceptance coverage/);
 const many=refusal((a,r)=>{for(let i=0;i<60;i++)r.rules.push({...r.rules[0],id:'late-rule-'+i,category:'phase'});});
 assert.ok(many.length<=1500&&many.length>1300,String(many.length));
 const [,rest]=many.match(/; and (\d+) more$/),named=many.match(/approved rule late-rule-\d+ \(category phase\) is not cited by a scenario of kind model(?=;)/g);
 assert.equal(named.length+Number(rest),60);assert.equal(many.match(/start one from a position/g).length,1);
 // A draft that is malformed throughout is refused with a text, not with an error of the validator.
 for(const change of [a=>{a.scenarios=null;},a=>{a.positions={};a.scenarios=[null,1];},a=>{a.opponent={levels:[null]};},(a,r)=>{r.rules=null;},(a,r,g)=>{g.rules=null;},(a,r)=>{r.stateModel=null;},(a,r)=>{r.stateModel.initialState=[1];}])assert.match(refusal(change),/^Game contract invalid: /,change.toString());
});
test('two long texts are shown around the character that differs, and the repair can read them; version 1 keeps its texts',()=>{
 const board='-'.repeat(64),wrong=board.slice(0,36)+'x'+board.slice(37),around='"'+'-'.repeat(40)+'"',told=({rules,acceptance})=>{acceptance.scenarios[0].steps=[{action:{type:'play'},expectedState:{board}}];return runGameModelAcceptance(rules,acceptance,()=>({board:wrong})).modelChecks[0];};
 const {difference,reason}=told(rowGame().game);assert.deepEqual(difference,{path:'$.board character 37',expected:around,actual:'"'+'-'.repeat(20)+'x'+'-'.repeat(19)+'"'});
 assert.equal(sanitizeEvidence(reason),reason);assert.ok(sanitizeEvidence('"'+board+'"').includes('REDACTED'),'a board without a gap is taken for encoded data');
 assert.deepEqual(told(gameFixture().game).difference,{path:'$.board',expected:JSON.stringify(board),actual:JSON.stringify(wrong)});
 // One text may end before the other, and short texts and other values are shown whole.
 const near=(expected,actual)=>Object.values(firstDifference({value:expected},{value:actual},'$',true));
 assert.deepEqual(near('a'.repeat(45),'a'.repeat(41)),['$.value character 42','"'+'a'.repeat(24)+'"','"'+'a'.repeat(20)+'"']);
 assert.deepEqual(near('a'.repeat(45),'a'.repeat(9)),['$.value character 10','"'+'a'.repeat(40)+'"','"'+'a'.repeat(9)+'"']);
 assert.deepEqual(near('b'+'a'.repeat(60),'a'.repeat(60)),['$.value character 1','"b'+'a'.repeat(39)+'"','"'+'a'.repeat(40)+'"']);
 assert.deepEqual(near('a'.repeat(40),'b'.repeat(40)),['$.value','"'+'a'.repeat(40)+'"','"'+'b'.repeat(40)+'"']);assert.deepEqual(near(board,null),['$.value',JSON.stringify(board),'null']);
});
test('a scenario that names a position starts there, and the plan itself stays as it is',()=>{
 const {game}=rowGame(),{rules,acceptance}=game,before=structuredClone(game),initial=rules.stateModel.initialState;
 assert.deepEqual(positionState(rules,acceptance,'win-now'),{...initial,cells:['x','x','','o','o','','','','']});assert.deepEqual(positionState(rules,acceptance),initial);
 const starts=[];runGameModelAcceptance(rules,acceptance,state=>{starts.push(structuredClone(state));state.cells.push('touched');return state;});
 assert.deepEqual(starts,[initial,positionState(rules,acceptance,'win-now'),positionState(rules,acceptance,'one-left')]);assert.deepEqual(game,before);
});
