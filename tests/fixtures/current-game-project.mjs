// A small game in the current plan format: acceptance version 2 with a computer player and positions, and a contract that
// names its first screen. tests/fixtures/game-project.mjs keeps the version 1 form.
export function currentGameFixture(){
 const path='/project-pilots/count-race',enginePath='lib/count-race/engine.mjs';
 const rules={schemaVersion:1,game:{id:'count-race',title:'Count race',edition:'User-defined test v2',kind:'original'},
  sources:[{id:'brief',kind:'user',reference:'Original controlled acceptance brief'}],
  rules:[
   {id:'add',description:'The side to move adds one or two; any other action preserves the state',category:'action',status:'verified',sourceIds:['brief']},
   {id:'alternate',description:'The two sides move in turn',category:'turn',status:'verified',sourceIds:['brief']},
   {id:'win',description:'The side that reaches five wins and play ends',category:'victory',status:'verified',sourceIds:['brief']},
   {id:'page',description:'The page shows the count, the result and a new game control together',category:'ui',status:'verified',sourceIds:['brief']}],
  unknowns:[],invariants:[{id:'whole-count',description:'The count stays an integer from zero to five',ruleIds:['add']}],
  stateModel:{initialState:{count:0,toMove:'first',winner:null},phases:['playing','over']}};
 const acceptance={schemaVersion:2,gameId:'count-race',scenarios:[
  {id:'model',description:'A move adds, the turn passes and an illegal amount changes nothing',kind:'model',ruleIds:['add','alternate'],invariantIds:['whole-count'],
   steps:[{action:{type:'add',amount:2},expectedState:{count:2,toMove:'second',winner:null}},{action:{type:'add',amount:3},expectedState:{count:2,toMove:'second',winner:null}}]},
  {id:'model-win',description:'The last move wins and nothing follows it',kind:'model',from:'last-move',ruleIds:['win'],invariantIds:['whole-count'],
   steps:[{action:{type:'add',amount:1},expectedState:{count:5,toMove:'second',winner:'first'}},{action:{type:'add',amount:1},expectedState:{count:5,toMove:'second',winner:'first'}}]},
  {id:'browser',description:'A click moves and the page shows the count',kind:'browser',ruleIds:['page'],invariantIds:['whole-count'],
   steps:[{action:'expectVisible',selector:'#board'},{action:'expectVisible',selector:'#new-game'},{action:'click',selector:'#add-one'},{action:'expectText',selector:'#count',value:'1'}]},
  {id:'browser-over',description:'The finished game shows its result',kind:'browser',ruleIds:['win','page'],invariantIds:['whole-count'],
   steps:[{action:'goto',path:path+'?position=over'},{action:'expectText',selector:'#result',value:'First wins'}]}],
  positions:[{id:'last-move',state:{count:4}},{id:'over',state:{count:5,toMove:'second',winner:'first'}}],
  opponent:{path:'lib/count-race/opponent.mjs',levels:[{id:'easy',sound:false},{id:'hard',sound:true,beats:['random',6,10]}]}};
 const game={enginePath,rules,acceptance};
 return {game,allowedPaths:['app/project-pilots/count-race/','lib/count-race/'],
  contract:{path,scenarios:acceptance.scenarios.filter(s=>s.kind==='browser').map(s=>({name:s.id,steps:s.steps})),
   firstscreen:[{selector:'#board',cells:[5,1]},{selector:'#count'},{selector:'#new-game'}]}};
}
// The complete plan of that game, as it is stored.
export function currentGamePlan(){
 const {game,contract,allowedPaths}=currentGameFixture();
 return {name:'Count race',summary:'A complete local count race against the computer.',requirements:['Moves add one or two; the computer answers on two levels.'],allowedPaths,
  milestones:[{title:'Playable count race',instruction:'Build the engine, the computer player and the page with all registered acceptance.',contract:structuredClone(contract)}],finalContract:contract,game};
}
