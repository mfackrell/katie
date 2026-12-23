// The computer player of that game. Above easy it takes a win, keeps clear of a loss in the next move and leaves the rest
// to chance.
import {legalActions,status,transition} from './row-engine.mjs';
const one=list=>list[Math.floor(Math.random()*list.length)];
export function chooseAction(state,level){
 const actions=legalActions(state),me=status(state).toMove;
 if(level==='easy')return one(actions);
 const after=new Map(actions.map(action=>[action,transition(state,action)]));
 const winning=actions.filter(action=>status(after.get(action)).winner===me);
 if(winning.length)return one(winning);
 const loses=next=>legalActions(next).some(reply=>![null,me].includes(status(transition(next,reply)).winner));
 const safe=actions.filter(action=>!loses(after.get(action)));
 return one(safe.length?safe:actions);
}
