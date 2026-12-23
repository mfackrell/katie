// The engine of a whole game with late rules: American checkers. Dark moves first, towards row 0. Capturing is compulsory,
// one piece goes on capturing within its turn, a man that is crowned stops, and forty quiet moves of each side are a draw.
const DARK='dark',LIGHT='light',other=side=>side===DARK?LIGHT:DARK;
const owner=piece=>piece==='b'||piece==='B'?DARK:piece==='w'||piece==='W'?LIGHT:null;
const directions=piece=>piece==='B'||piece==='W'?[[-1,-1],[-1,1],[1,-1],[1,1]]:piece==='b'?[[-1,-1],[-1,1]]:[[1,-1],[1,1]];
const square=(row,column)=>row>=0&&row<8&&column>=0&&column<8?row*8+column:null;
function reach(board,from,capturing){
 const row=Math.floor(from/8),column=from%8,side=owner(board[from]),found=[];
 for(const [down,right] of directions(board[from])){
  const near=square(row+down,column+right),far=square(row+2*down,column+2*right);
  if(!capturing&&near!==null&&board[near]==='')found.push({from,to:near});
  if(capturing&&far!==null&&owner(board[near])===other(side)&&board[far]==='')found.push({from,to:far,captured:near});
 }
 return found;
}
function moves({board,toMove,jumping}){
 if(jumping!==null)return reach(board,jumping,true);
 const mine=board.flatMap((piece,index)=>owner(piece)===toMove?[index]:[]),captures=mine.flatMap(from=>reach(board,from,true));
 return captures.length?captures:mine.flatMap(from=>reach(board,from,false));
}
export function legalActions(state){
 return state.over?[]:moves(state).map(({from,to})=>({type:'move',from,to}));
}
export function status(state){
 return {over:state.over,toMove:state.over?null:state.toMove,winner:state.winner};
}
export function transition(state,action){
 const move=action.type==='move'&&!state.over?moves(state).find(({from,to})=>from===action.from&&to===action.to):undefined;
 if(!move)return state;
 const next=structuredClone(state),{board}=next,man=board[move.from],row=Math.floor(move.to/8),crowned=man==='b'&&row===0||man==='w'&&row===7;
 board[move.from]='';board[move.to]=crowned?man.toUpperCase():man;
 if(move.captured!==undefined){
  board[move.captured]='';
  if(!crowned&&reach(board,move.to,true).length){next.jumping=move.to;next.quiet=0;return next;}
 }
 next.jumping=null;
 next.quiet=move.captured!==undefined||man==='b'||man==='w'?0:state.quiet+1;
 next.toMove=other(state.toMove);
 if(!moves(next).length){next.over=true;next.winner=state.toMove;}
 else if(next.quiet>=80)next.over=true;
 return next;
}
export function start(){
 const board=Array(64).fill('');
 for(let row=0;row<8;row++)for(let column=0;column<8;column++)if((row+column)%2===1&&row!==3&&row!==4)board[row*8+column]=row<3?'w':'b';
 return {board,toMove:DARK,jumping:null,quiet:0,over:false,winner:null};
}
