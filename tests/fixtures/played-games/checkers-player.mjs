// The computer player of that game: a search of a few turns that counts pieces. Its easy level plays at random.
import {legalActions,status,transition} from './checkers-engine.mjs';
const DEPTH={medium:2,hard:4},WORTH={b:1,B:1.5,w:-1,W:-1.5,'':0};
function value(state,depth,low,high,me){
 const {over,toMove,winner}=status(state);
 if(over)return winner===null?0:winner===me?100+depth:-100-depth;
 if(depth<=0)return state.board.reduce((sum,piece)=>sum+WORTH[piece],0)*(me==='dark'?1:-1);
 let best=toMove===me?-Infinity:Infinity;
 for(const action of legalActions(state)){
  const next=transition(state,action),found=value(next,next.toMove===toMove&&!next.over?depth:depth-1,low,high,me);
  if(toMove===me){best=Math.max(best,found);low=Math.max(low,best);}else{best=Math.min(best,found);high=Math.min(high,best);}
  if(low>=high)break;
 }
 return best;
}
export function chooseAction(state,level){
 const actions=legalActions(state);
 if(level==='easy')return actions[Math.floor(Math.random()*actions.length)];
 const me=status(state).toMove;let best=null,most=-Infinity;
 for(const action of actions){
  const next=transition(state,action),found=value(next,DEPTH[level]-(next.toMove===me&&!next.over?0:1),-Infinity,Infinity,me);
  if(found>most){most=found;best=action;}
 }
 return best;
}
