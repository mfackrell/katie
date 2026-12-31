import {createHash} from 'node:crypto';
import {z} from 'zod';
import {canonical,digest,planProblems,specificationView,validateProjectPlan,GAME_SPECIFICATION_LIMIT,SPECIFICATION_LIMIT} from '@/lib/projects/contract';
import {gameAssessmentCapacity} from '@/lib/projects/game-evidence';
import {parseJSON} from './types';

// The writer of a covered project's plan corrects the version there is. It names the places that change and their new
// values; the application puts them in and validates the complete plan again. What no edit names stays as it was, word for
// word. Nothing here judges a plan: the unchanged validation and a fresh independent review of the complete text do.
type Row=Record<string,unknown>;
type Plan=ReturnType<typeof validateProjectPlan>;
const isRow=(value:unknown):value is Row=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const same=(a:unknown,b:unknown)=>a!==undefined&&b!==undefined&&canonical(a)===canonical(b);
const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
const registered=(plan:Row)=>{
 const scenarios=((plan.game as Row|undefined)?.acceptance as Row|undefined)?.scenarios;
 return Array.isArray(scenarios)?scenarios.filter(s=>isRow(s)&&s.kind==='browser').map(s=>({name:(s as Row).id,steps:(s as Row).steps})):null;
};

/** The plan with everything that it must repeat written once, so that one edit changes every copy of it. */
export function editableSpecification(text:string):Row{
 const plan=parseJSON(text);
 if(!isRow(plan)||!Array.isArray(plan.milestones))throw Error('The saved text has not the form of a plan');
 const contract=plan.finalContract,milestones=plan.milestones.map(m=>{
  if(!isRow(m)||!same(m.contract,contract))return m;
  const {contract:repeated,...rest}=m;void repeated;return {...rest,contractRef:'finalContract'};
 });
 const once=isRow(contract)&&Object.keys(contract).sort().join()==='path,scenarios'&&same(contract.scenarios,registered(plan)??undefined);
 const view:Row={...plan,milestones,...(once?{finalContract:{path:contract.path,scenariosRef:'game.acceptance.scenarios'}}:{})};
 return same(expanded(view),plan)?view:plan;
}
function expanded(view:Row):Row{
 const final=view.finalContract,finalContract=isRow(final)&&final.scenariosRef==='game.acceptance.scenarios'&&final.scenarios===undefined
  ?{path:final.path,scenarios:registered(view)??[]}:final;
 return {...view,finalContract,...(Array.isArray(view.milestones)?{milestones:view.milestones.map(m=>{
  if(!isRow(m)||!('contractRef' in m))return m;
  const {contractRef,...rest}=m;void contractRef;return 'contract' in rest?rest:{...rest,contract:structuredClone(finalContract)};
 })}:{})};
}

const MAX_EDITS=40;
const answerSchema=z.object({edits:z.array(z.object({op:z.enum(['set','add','remove']),path:z.string().min(1).max(500),value:z.unknown()}).strict()).max(MAX_EDITS)});
/** These hold the whole specification or one of its lists. An edit names what changes inside them. */
const WHOLE=new Set(['game','game.rules','game.rules.sources','game.rules.rules','game.rules.invariants','game.rules.stateModel','game.acceptance','game.acceptance.scenarios',
 'requirements','milestones','finalContract','finalContract.scenarios','definitionOfDone','definitionOfDone.outcomes','definitionOfDone.live']);
type Part=string|number|{key:string;value:string};
function parts(path:string):Part[]{
 const found:Part[]=[];let rest=path;
 while(rest){
  const match=/^(?:\.?([\w$-]+)|\[(\d+)\]|\[(id|name)=("(?:[^"\\]|\\.)*"|[^\]]*)\])/.exec(rest);
  if(!match||!found.length&&match[1]===undefined||match[1]!==undefined&&rest.startsWith('.')!==found.length>0)throw Error('the path cannot be read');
  if(match[1]!==undefined&&['__proto__','constructor','prototype'].includes(match[1]))throw Error('the path cannot be read');
  found.push(match[1]??(match[2]!==undefined?Number(match[2]):{key:match[3],value:match[4].startsWith('"')?JSON.parse(match[4]) as string:match[4]}));
  rest=rest.slice(match[0].length);
 }
 return found;
}
/** The key of a part inside its container, or null when nothing stands there. */
function locate(container:unknown,part:Part):string|number|null{
 if(typeof part==='string')return isRow(container)&&Object.hasOwn(container,part)?part:null;
 if(!Array.isArray(container))return null;
 if(typeof part==='number')return part<container.length?part:null;
 const at=container.flatMap((item,i)=>isRow(item)&&item[part.key]===part.value?[i]:[]);
 if(at.length>1)throw Error(`${at.length} entries have this ${part.key}; use the index`);
 return at.length?at[0]:null;
}
function applyEdit(plan:Row,{op,path,value}:z.infer<typeof answerSchema>['edits'][number]){
 if(op!=='remove'&&value===undefined)throw Error('the edit has no value');
 const way=parts(path),last=way.pop()!;let container:unknown=plan;
 for(const part of way){
  const key=locate(container,part);
  if(key===null)throw Error('nothing stands at this path');
  container=(container as Record<string|number,unknown>)[key];
 }
 const key=locate(container,last),target=key===null?undefined:(container as Record<string|number,unknown>)[key];
 if(op==='add'){
  if(Array.isArray(target)){target.push(value);return;}
  if(Array.isArray(container)&&typeof last==='number'&&key!==null){container.splice(last,0,value);return;}
  throw Error('add needs the path of a list, or of the entry it goes before');
 }
 if(op==='remove'){
  if(key===null)throw Error('nothing stands at this path');
  if(WHOLE.has(path))throw Error('a whole part of the specification cannot be removed');
  if(Array.isArray(container))container.splice(key as number,1);else delete (container as Row)[key];
  return;
 }
 const filled=Array.isArray(target)?target.length>0:isRow(target)&&Object.keys(target).length>0;
 if(WHOLE.has(path)&&filled)throw Error('a whole part of the specification cannot be replaced; name the entries that change inside it');
 // A complete new entry under the id that it is named by is an addition.
 if(key===null&&Array.isArray(container)&&typeof last==='object'&&isRow(value)&&value[last.key]===last.value){container.push(value);return;}
 if(key===null&&(!isRow(container)||typeof last!=='string'))throw Error('nothing stands at this path');
 (container as Record<string|number,unknown>)[key??last as string]=value;
}

/** The complete plan after the edits. All of them are applied or none is, and every one that cannot be applied is named. */
export function applySpecificationEdits(base:string,response:string){
 let raw:unknown;
 try{raw=parseJSON(response);}catch{throw Error('The answer is no JSON object {"edits":[...]}');}
 if(isRow(raw)&&!('edits' in raw)&&'milestones' in raw)throw Error('The answer is a complete specification. Return only the edits of the parts that change');
 const answer=answerSchema.safeParse(raw);
 if(!answer.success)throw Error('The answer has not the form {"edits":[{"op","path","value"}]} with at most '+MAX_EDITS+' edits: '+answer.error.issues.slice(0,6).map(i=>`${i.path.join('.')||'answer'}: ${i.message}`).join('; '));
 const plan=structuredClone(editableSpecification(base)),problems:string[]=[];
 answer.data.edits.forEach((edit,i)=>{try{applyEdit(plan,structuredClone(edit));}catch(error){problems.push(`edit ${i+1} (${edit.op} ${edit.path.slice(0,200)}): ${(error as Error).message}`);}});
 if(problems.length)throw Error(problems.join('\n'));
 const text=JSON.stringify(expanded(plan));
 return {text,specificationEdits:{baseHash:hash(base),resultHash:hash(text),edits:answer.data.edits}};
}

/** The version its writer corrects, with every problem the validation finds in it and where. */
export function currentSpecification(text:string,game:boolean,statements:string[]|null){
 const raw=parseJSON(text) as Plan,specification=editableSpecification(text);
 let measured:{characters?:number;assessmentCapacity?:unknown}={};
 try{measured={characters:canonical(specificationView(raw)).length,...(game?{assessmentCapacity:gameAssessmentCapacity(raw)}:{})};}catch{/* Its form is broken, and the problems say where. */}
 return {status:'NOT APPROVED. What no finding and no problem is about stays as it is.',validationProblems:planProblems(raw,game,statements),
  ...measured,characterLimit:game?GAME_SPECIFICATION_LIMIT:SPECIFICATION_LIMIT,sha256:digest(raw),specification};
}

export const SPECIFICATION_EDIT_INSTRUCTION=`TARGETED CORRECTIONS (this supersedes every instruction to write, repeat or return a complete specification): currentSpecification.specification is the saved version. Return ONLY JSON {"edits":[{"op":"set"|"add"|"remove","path":"...","value":...}]}, at most ${MAX_EDITS} edits. An empty list says that this version already answers everything below. The application applies them in their order, validates the complete result and sends it to a fresh independent review.
path names a place in that specification: game.rules.rules[id=r-one].status, game.acceptance.scenarios[id=m-one].steps[2].expectedState, definitionOfDone.live[name="Full game"].steps, requirements[3]. An entry of a list is named by its id, its name, or its index from 0; earlier edits move the indexes after them. "set" replaces the value there or writes a field that is missing; a complete new entry set at its own id or name joins the list. "add" appends value to the list at path, or puts it before the entry at an index. "remove" deletes the entry or field and has no value.
Resolve every entry of currentSpecification.validationProblems and every finding of priorReviewFindings, everywhere it applies, and correct whatever depends on a changed part. Change nothing else: every other requirement, criterion, rule, scenario and check stays word for word, and no requirement of the owner and no check is made weaker so that a problem disappears. When several steps of one scenario change, set its steps once. Whole parts such as game.rules, requirements or finalContract cannot be replaced.
contractRef and scenariosRef stand for the identical content they name, which is written once: correct it there. When specificationEditProblem is present, your last edits were not applied for that reason and the specification is unchanged.`;
