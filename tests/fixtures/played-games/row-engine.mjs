// The engine of a small game: sides take turns to fill one cell of a square board, and `need` cells of one side in a row
// win. Board and sides stand in the state, so one engine serves two and three players.
function wins({cells,width,need},cell){
 const side=cells[cell],at=(row,column)=>row>=0&&row<width&&column>=0&&column<width&&cells[row*width+column]===side,row=Math.floor(cell/width),column=cell%width;
 return [[0,1],[1,0],[1,1],[1,-1]].some(([down,right])=>{
  let run=1;
  for(let n=1;at(row+n*down,column+n*right);n++)run++;
  for(let n=1;at(row-n*down,column-n*right);n++)run++;
  return run>=need;
 });
}
export function legalActions(state){
 return state.over?[]:state.cells.flatMap((cell,index)=>cell===''?[{type:'place',cell:index}]:[]);
}
export function status(state){
 return {over:state.over,toMove:state.over?null:state.toMove,winner:state.winner};
}
export function transition(state,action){
 if(action.type!=='place'||state.over||state.cells[action.cell]!=='')return state;
 const next=structuredClone(state);
 next.cells[action.cell]=state.toMove;
 if(wins(next,action.cell)){next.over=true;next.winner=state.toMove;}
 else if(!next.cells.includes(''))next.over=true;
 else next.toMove=state.sides[(state.sides.indexOf(state.toMove)+1)%state.sides.length];
 return next;
}
