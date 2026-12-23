import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {nativeWorkerRequestView} from '../scripts/benchmark/native-worker-request.mjs';
import {canonicalJSON,contractHash,parseProjectContext,projectMarker} from '../scripts/project-context.mjs';
import {PROBE_LIMITS} from '../scripts/project-game-probe.mjs';
import {gameFixture} from './fixtures/game-project.mjs';
import {contractOf,rowGame} from './fixtures/played-games.mjs';

const contract={path:'/example',scenarios:[{name:'submit',steps:[{action:'goto',path:'/example'},{action:'click',selector:'#submit'},{action:'expectText',selector:'#status',value:'Saved'}]}]};
const context={version:1,projectId:'00000000-0000-4000-8000-000000000001',baseSha:'a'.repeat(40),baselineSha:'b'.repeat(40),allowedPaths:['app/example/page.tsx'],cumulativePaths:['app/example/'],contractHash:contractHash(contract),contract};
const native='<!-- katie-native-developer:c3ludGhldGlj.c2lnbmF0dXJl -->';
const source=ctx=>native+'\n'+projectMarker(ctx)+'\n';
const parseView=text=>{
 const marker='\n\nPROJECT CONTEXT (validated source data):\n',at=text.lastIndexOf(marker);
 return {body:text.slice(text.indexOf('\n\n')+2,at),context:JSON.parse(text.slice(at+marker.length)).projectContext};
};
function expand(value,anchor){
 if(!value||typeof value!=='object')return value;
 if(Array.isArray(value))return value.map(item=>expand(item,anchor));
 if(Object.keys(value).length===1&&value.$nativeRequestRef==='projectContext.contract')return anchor;
 const result={...value};
 if(typeof result.stepsRef==='string'){
  const match=result.stepsRef.match(/^projectContext\.contract\.scenarios\[(\d+)\]\.steps$/);
  if(match){delete result.stepsRef;result.steps=anchor.scenarios[Number(match[1])].steps;}
 }
 return Object.fromEntries(Object.entries(result).map(([key,item])=>[key,expand(item,anchor)]));
}
test('preserves the complete request and verified scope while decoding transport',()=>{
 const original='Original owner instructions, including all constraints.\n\nUnique source evidence remains unchanged.\n';
 const raw=source(context)+original,before=structuredClone(context),result=nativeWorkerRequestView(raw,parseProjectContext(raw));
 const view=parseView(result.text);
 assert.deepEqual(view.context,context);assert.equal(view.body,'\n\n'+original);
 assert.deepEqual(context,before);assert.equal(result.metrics.sourceSha256,createHash('sha256').update(raw).digest('hex'));
 assert.ok(!result.text.includes('katie-native-developer:'));assert.ok(!result.text.includes('katie-project:'));
 assert.ok(result.text.includes(JSON.stringify(context.allowedPaths)));assert.ok(result.text.includes(context.baselineSha));
});
test('one complete browser anchor reconstructs every identical JSON contract and step set',()=>{
 const browser={id:'submit',kind:'browser',ruleIds:['rule-1'],invariantIds:['invariant-1'],steps:contract.scenarios[0].steps};
 const unique={id:'different',kind:'browser',steps:[{action:'expectText',selector:'#status',value:'Different requirement'}],description:'Do not remove this requirement'};
 const model={id:'model',kind:'model',given:{value:0},actions:[{type:'increment'}],expected:{value:1}};
 // The production parser validates this game shape upstream. Use a metadata
 // extension directly here to test that unique game fields are never dropped.
 const ctx={...context,game:{rules:{sources:['owner'],unknowns:[],invariants:['invariant-1']},acceptance:{scenarios:[browser,unique,model]},enginePath:'app/example/engine.ts'},gameFinal:true};
 const header='<!-- katie-project: '+Buffer.from(JSON.stringify(ctx)).toString('base64url')+' -->';
 const object={milestone:{title:'Keep this full title',contract:structuredClone(contract)},uniqueContract:{path:'/different',scenarios:[]},details:['complete source']};
 const line=JSON.stringify(object),raw=native+'\n'+header+'\nKeep this exact prose.\n'+line+'\nEnd prose.';
 const result=nativeWorkerRequestView(raw,ctx),view=parseView(result.text);
 assert.deepEqual(expand(view.context,contract),ctx);
 const projected=JSON.parse(view.body.split('\n').find(x=>x.startsWith('{')));
 assert.deepEqual(expand(projected,contract),object);
 assert.ok(view.body.includes('Keep this exact prose.'));assert.ok(view.body.endsWith('End prose.'));
 assert.equal(result.metrics.contractReferences,1);assert.equal(result.metrics.browserStepReferences,1);
 assert.deepEqual(view.context.game.acceptance.scenarios[1],unique);assert.deepEqual(view.context.game.acceptance.scenarios[2],model);
 assert.equal(canonicalJSON(view.context.contract),canonicalJSON(contract));
});
test('changed browser steps remain inline instead of silently referencing the anchor',()=>{
 const changed={...contract,scenarios:[{...contract.scenarios[0],steps:[...contract.scenarios[0].steps,{action:'expectVisible',selector:'#extra'}]}]};
 const raw=source(context)+JSON.stringify({contract:changed});
 const result=nativeWorkerRequestView(raw,context),view=parseView(result.text);
 assert.equal(result.metrics.contractReferences,0);assert.deepEqual(JSON.parse(view.body.trim()),{contract:changed});
});
test('rejects mismatched, duplicate, absent and nonordinary handoffs before projection',()=>{
 const raw=source(context)+'task';
 assert.throws(()=>nativeWorkerRequestView(raw,{...context,allowedPaths:['app/other/']}),/CONTEXT_CHANGED/);
 assert.throws(()=>nativeWorkerRequestView(raw+'\n'+projectMarker(context),context),/PROJECT_MARKER/);
 assert.throws(()=>nativeWorkerRequestView(raw+'\n'+native,context),/ORDINARY_ONLY/);
 assert.throws(()=>nativeWorkerRequestView(raw.replace('native-developer','native-task4a'),context),/ORDINARY_ONLY/);
 assert.throws(()=>nativeWorkerRequestView('task',context),/PROJECT_MARKER/);
});
test('trusted host mounts only the view for ordinary packages and keeps original verifier inputs',()=>{
 const host=readFileSync(new URL('../scripts/benchmark/native-development-host.mjs',import.meta.url),'utf8');
 const workflow=readFileSync(new URL('../.github/workflows/autonomous-development.yml',import.meta.url),'utf8');
 assert.ok(host.includes('const workerRequestView=constrainedOrdinary?nativeWorkerRequestView(requestBody,wipContext):null'));
 assert.ok(host.includes("'--ro-bind',workerRequestFile,'/trusted/AGENT_REQUEST.md'"));
 assert.ok(host.includes("'project-scope.mjs'),requestFile"));
 assert.ok(host.includes("'--request',requestFile,'--output'"));
 assert.ok(host.includes('requestFile,context:wipContext'));
 assert.ok(host.indexOf('nativeWorkerRequestView(requestBody,wipContext)')<host.indexOf("denied('atomic owner execution claim rejected')"));
 assert.ok(workflow.includes('native-request-admission,native-worker-request,authenticated-native-gateway'));
});

test('reserved reference collisions preserve the exact original request',()=>{
 for(const value of [{$nativeRequestRef:'projectContext.contract'},{nested:{kind:'browser',stepsRef:'projectContext.contract.scenarios[0].steps'}}]){
  const raw=source(context)+JSON.stringify(value),result=nativeWorkerRequestView(raw,context);
  assert.equal(result.text,raw);assert.equal(result.metrics.fallback,'reserved_reference_collision');
  assert.equal(result.metrics.sourceSha256,result.metrics.viewSha256);
 }
 const ctx={...context,extension:{$nativeRequestRef:'projectContext.contract'}};
 const raw=native+'\n<!-- katie-project: '+Buffer.from(JSON.stringify(ctx)).toString('base64url')+' -->\nOwner text';assert.equal(nativeWorkerRequestView(raw,ctx).text,raw);
});

test('exact worker authority precedes historical director package paths',()=>{
 const raw=source(context)+'DIRECTOR WORK PACKAGE\n'+JSON.stringify({paths:['app/example/']})+'\nASSIGNMENT: edit only listed files.';
 const view=nativeWorkerRequestView(raw,context).text;
 const header=view.slice(0,view.indexOf('\n\n'));
 assert.ok(header.startsWith('AUTHORITATIVE WORKER WRITE SCOPE'));
 assert.ok(header.includes(JSON.stringify(context.allowedPaths)));
 assert.match(header,/Parent package paths, cumulativePaths, historical plans and existing sibling files are context only/);
 assert.ok(view.includes(JSON.stringify({paths:['app/example/']})));
});

test('final game workers see the exact registered state and model actions before prose without changing the contract',()=>{
 const initialState={mode:'two_player',winner:'',status:"X's turn",board:Array(9).fill('')};
 const game={enginePath:'lib/game/engine.ts',rules:{stateModel:{initialState}},acceptance:{scenarios:[
  {kind:'model',steps:['play','play','reset','setMode','noop'].map(type=>({action:{type},expectedState:initialState}))}
 ]}};
 const ctx={...context,gameFinal:true,game};
 const header='<!-- katie-project: '+Buffer.from(JSON.stringify(ctx)).toString('base64url')+' -->';
 const result=nativeWorkerRequestView(native+'\n'+header+'\nOwner brief.',ctx);
 const first=result.text.split('\n\n')[0];
 assert.ok(first.includes(JSON.stringify(initialState)));
 assert.ok(first.includes('"actions":["play","reset","setMode","noop"]'));
 assert.match(first,/44 by 44 CSS pixels on mobile/);
 assert.match(first,/transition\(state, action\)/);
 assert.deepEqual(parseView(result.text).context.game,game);
 assert.ok(parseView(result.text).body.includes('Owner brief.'));
 assert.doesNotMatch(nativeWorkerRequestView(source(context),context).text,/REGISTERED GAME MODEL/);
});

const viewOf=(game,extra={})=>{
 const shown={...contractOf(game),...extra},ctx={...context,contract:shown,contractHash:contractHash(shown),game,gameFinal:true,allowedPaths:['lib/row/'],cumulativePaths:['lib/row/']};
 const text=nativeWorkerRequestView(source(ctx)+'Owner brief.',ctx).text;
 return {text,note:text.slice(0,text.indexOf('\n\n')),registered:JSON.parse(text.trimEnd().split('\n').at(-1)).projectContext};
};
test('the whole text that the coder of a version 1 game reads is what it was before version 2',()=>{
 const {game,contract:shown,allowedPaths}=gameFixture();
 const ctx={...context,projectId:'00000000-0000-4000-8000-000000000001',baseSha:'a'.repeat(40),baselineSha:'b'.repeat(40),allowedPaths,cumulativePaths:allowedPaths,contractHash:contractHash(shown),contract:shown,game,gameFinal:true};
 const {text}=nativeWorkerRequestView('<!-- katie-native-developer:c3ludGhldGlj.c2lnbmF0dXJl -->\n'+projectMarker(ctx)+'\nOwner brief.',ctx);
 assert.deepEqual([text.length,createHash('sha256').update(text).digest('hex')],[5053,'be263b44addee5f385b245efd08ebae7e520af5551709bca390536246fc3bdf2']);
});
test('the coder of a version 2 game is told its interface, its computer player and the command that checks both',()=>{
 const {game}=rowGame(),{note,registered}=viewOf(game,{firstscreen:[{selector:'#board',cells:[3,3]}]});
 for(const part of ['GAME INTERFACE (acceptance version 2)','legalActions(state) and status(state)','returns the state unchanged for an action that is not legal','an empty list exactly when the game is over','never lists an action of the page such as a reset',
  '{over, toMove, winner}','no computer player, no page mode, no level','chance comes only from a seed in the state, and an outcome such as a throw is never a field of an action, an entry of legalActions or a side in toMove',
  'For an action with free text it lists a few fixed examples, each wherever it is legal','No function changes its arguments, and a state is plain JSON without undefined fields','the initial state with the fields of the position replaced','/row?position=<id>',"the page's searchParams or from window.location.search after mount",
  'lib/row/player.mjs exports chooseAction(state, level)','answers for whichever side acts','Import only the engine.','The clock is not available','Math.random is allowed and the verifier seeds it','Levels: easy, hard (sound).','takes an action that wins at once whenever there is one','takes no action that loses at once, or after which another side can win at once, while another action avoids that',
  'hard wins at least 6 of 10 games against easy','A move may take 1000 ms; move time is processor time on the verifier: leave a margin.',
  'FIRST SCREEN: every element in projectContext.contract.firstscreen must be entirely visible at once, without scrolling','44 by 44 CSS pixels',
  'node scripts/project-game-probe.mjs --local /trusted/AGENT_REQUEST.md','npx tsc --noEmit'])assert.ok(note.includes(part),part);
 // The scenarios of this version start where they say, and nobody replays them by hand any more.
 assert.doesNotMatch(note,/from initialState|fresh structuredClone of rules\.stateModel\.initialState|throwaway script/);
 assert.ok(note.includes('all games together have '+PROBE_LIMITS.gamesMs/1000+' s of processor time'),'the note gives the allowance of the checks');
 // The whole registration stays in the last line, where the local command reads it.
 assert.deepEqual(registered.game.acceptance.positions,game.acceptance.positions);assert.deepEqual(registered.game.acceptance.opponent,game.acceptance.opponent);
 assert.deepEqual(registered.game.acceptance.scenarios.map(({from})=>from),[undefined,'win-now','one-left',undefined]);
 assert.deepEqual(expand(registered,registered.contract).game,game);
});
test('the note leaves out what a game does not have',()=>{
 const {note}=viewOf(rowGame({opponent:null}).game);
 assert.match(note,/GAME INTERFACE/);assert.doesNotMatch(note,/COMPUTER PLAYER|chooseAction|FIRST SCREEN/);
 const plain=rowGame({opponent:{path:'lib/row/player.mjs',levels:[{id:'strong',sound:true,beats:['random',7,10]}]}});
 const other=viewOf(plain.game).note;assert.match(other,/strong wins at least 7 of 10 games against random play/);assert.doesNotMatch(other,/A move may take/);
});
test('a first screen is explained to every coder whose contract has one, and to no other',()=>{
 const shown={...contract,firstscreen:[{selector:'#status'}]},ctx={...context,contract:shown,contractHash:contractHash(shown)};
 const note=nativeWorkerRequestView(source(ctx)+'task',ctx).text;
 assert.match(note,/projectContext\.\n?.* FIRST SCREEN: every element in projectContext\.contract\.firstscreen/);
 assert.doesNotMatch(nativeWorkerRequestView(source(context)+'task',context).text,/FIRST SCREEN/);
});
