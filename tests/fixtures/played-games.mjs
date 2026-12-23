// Games registered in acceptance version 2, for the tests of the checks that play them (scripts/project-game-probe.mjs). The
// expected states come from the reference engine beside this file: here it stands for a correct specification.
import {readFileSync} from 'node:fs';
import * as row from './played-games/row-engine.mjs';
import * as checkers from './played-games/checkers-engine.mjs';

const source=name=>readFileSync(new URL('./played-games/'+name,import.meta.url),'utf8');
// One registration. `scenarios` maps an id to [position or null, ...actions]; the browser scenario opens the first position.
export function registration({id,enginePath,engine,initialState,positions,scenarios,opponent=null}){
 const stateOf=from=>({...structuredClone(initialState),...structuredClone(positions[from]??{})});
 const model=Object.entries(scenarios).map(([name,[from,...actions]])=>{
  let state=stateOf(from);
  return {id:name,description:'Registered play',kind:'model',...(from?{from}:{}),ruleIds:['play'],invariantIds:['whole'],steps:actions.map(action=>({action,expectedState:state=structuredClone(engine.transition(state,action))}))};
 });
 const [shown]=Object.keys(positions);
 return {enginePath,
  rules:{schemaVersion:1,game:{id,title:id,edition:'Test edition',kind:'original'},sources:[{id:'brief',kind:'user',reference:'Test brief'}],
   rules:[{id:'play',description:'The sides play by the rules of the game',category:'action',status:'verified',sourceIds:['brief']},{id:'page',description:'The page shows the game',category:'ui',status:'verified',sourceIds:['brief']}],
   unknowns:[],invariants:[{id:'whole',description:'The state is whole',ruleIds:['play']}],stateModel:{initialState,phases:['play']}},
  acceptance:{schemaVersion:2,gameId:id,scenarios:[...model,{id:'opens',description:'The page opens a position',kind:'browser',ruleIds:['page'],invariantIds:['whole'],steps:[{action:'goto',path:'/'+id+'?position='+shown},{action:'expectVisible',selector:'#board'}]}],
   positions:Object.entries(positions).map(([name,state])=>({id:name,state})),opponent:structuredClone(opponent)}};
}
export const contractOf=({acceptance})=>({path:'/'+acceptance.gameId,scenarios:acceptance.scenarios.filter(s=>s.kind==='browser').map(({id,steps})=>({name:id,steps}))});

const place=cell=>({type:'place',cell});
const board=text=>[...text.replace(/ /g,'')].map(cell=>cell==='.'?'':cell);
const ROW_PLAYER={path:'lib/row/player.mjs',levels:[{id:'easy',sound:false},{id:'hard',sound:true,beats:['easy',6,10]}],movems:1000};
// Two sides on nine cells. In each position the late rules need one step.
export function rowGame({opponent=ROW_PLAYER}={}){
 const game=registration({id:'row',enginePath:'lib/row/row-engine.mjs',engine:row,opponent,
  initialState:{cells:board('... ... ...'),width:3,need:3,sides:['x','o'],toMove:'x',winner:null,over:false},
  positions:{finished:{cells:board('xxx oo. ...'),over:true,winner:'x'},'win-now':{cells:board('xx. oo. ...')},'must-block':{cells:board('xx. o.. ...'),toMove:'o'},'one-left':{cells:board('xox xoo o.x')}},
  scenarios:{opening:[null,place(4),place(4),place(0)],'win-ends-play':['win-now',place(2),place(5)],draw:['one-left',place(7)]}});
 return {game,files:{'lib/row/row-engine.mjs':source('row-engine.mjs'),'lib/row/player.mjs':source('row-player.mjs')}};
}
// Three sides on sixteen cells: the same engine and the same player.
export function threeSides(){
 const game=registration({id:'three',enginePath:'lib/row/row-engine.mjs',engine:row,opponent:{path:'lib/row/player.mjs',levels:[{id:'easy',sound:false},{id:'hard',sound:true,beats:['easy',5,10]}]},
  initialState:{cells:board('.... .... .... ....'),width:4,need:3,sides:['x','o','z'],toMove:'x',winner:null,over:false},
  positions:{'two-threats':{cells:board('xx.. oo.. zz.. ....'),toMove:'z'}},scenarios:{opening:[null,place(0),place(5),place(10),place(0)],late:['two-threats',place(10)]}});
 return {game,files:rowGame().files};
}
const move=(from,to)=>({type:'move',from,to});
const pieces=placed=>{const empty=Array(64).fill('');for(const [row,column,piece] of placed)empty[row*8+column]=piece;return empty;};
// A whole game with capturing, crowning, blocked sides and a draw by quiet moves.
export function checkersGame({opponent={path:'lib/checkers/player.mjs',levels:[{id:'easy',sound:false},{id:'medium',sound:true},{id:'hard',sound:true,beats:['easy',9,10]}],movems:1000}}={}){
 const game=registration({id:'checkers',enginePath:'lib/checkers/checkers-engine.mjs',engine:checkers,opponent,initialState:checkers.start(),
  positions:{'last-piece':{board:pieces([[4,3,'b'],[3,4,'w']])},'must-capture':{board:pieces([[4,3,'b'],[3,4,'w'],[6,1,'b'],[0,1,'w']])},'double-jump':{board:pieces([[5,2,'b'],[4,3,'w'],[2,5,'w'],[0,7,'w'],[7,0,'b']])},
   'crown-in-capture':{board:pieces([[2,1,'b'],[1,2,'w'],[1,4,'w'],[7,0,'b'],[5,6,'w']])},blocked:{board:pieces([[0,1,'w'],[1,0,'b'],[2,3,'b'],[2,1,'b']])},
   'quiet-79':{board:pieces([[7,0,'B'],[0,7,'W'],[7,6,'B'],[0,1,'W']]),quiet:79},'light-wins-now':{board:pieces([[1,0,'b'],[1,2,'W'],[5,5,'w']]),toMove:'light'}},
  scenarios:{opening:[null,move(40,33),move(17,26)],'capture-is-compulsory':['must-capture',move(49,40),move(35,21)],'double-jump':['double-jump',move(42,28),move(56,49),move(28,14)],
   'crowned-man-stops':['crown-in-capture',move(17,3),move(3,21)],'last-piece-wins':['last-piece',move(35,21)],'blocked-side-loses':['blocked',move(17,10)],'forty-quiet-moves':['quiet-79',move(56,49)]}});
 return {game,files:{'lib/checkers/checkers-engine.mjs':source('checkers-engine.mjs'),'lib/checkers/player.mjs':source('checkers-player.mjs')}};
}
