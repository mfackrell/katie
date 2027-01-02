import {canonical,digest,specificationView,projectPlanSchema,requireDefinition,validateProjectPlan,GAME_SPECIFICATION_LIMIT,SPECIFICATION_LIMIT} from '@/lib/projects/contract';
import {savedPlanText,specificationFindings} from '@/lib/projects/specification-recovery';
import {readMission} from './store';
import {piece} from './text-room';
import {parseJSON,type Assignment,type Mission} from './types';

// The plan of a covered project is corrected with the findings of its independent review. The project worker hands the ids of the
// saved plan and its reviews to the next mission (selectPlanRevision); this module reads them, shows them to the writer and
// keeps every request inside its limit.
type Row=Record<string,unknown>;
type Handover={savedSpecificationCheckpoint?:{status?:string;sourceMissionId?:string;sourceJobId?:string};
 specificationRecovery?:{priorReviews?:Row[];diagnostics?:Array<{detail?:string}>}}|null;
/** What the owner asks for, without what the organization adds to the objective. */
export const ownerAsks=(m:Pick<Mission,'objective'|'project_evidence'>)=>JSON.stringify([m.objective.split('\nDIRECTOR STRATEGY AND ACCEPTED COMPONENT EVIDENCE')[0],(m.project_evidence as {ownerClarifications?:unknown}|null)?.ownerClarifications??null]);
const contentHash=(text:unknown)=>{try{return digest(parseJSON(String(text)));}catch{return null;}};

/** The reviews of the earlier versions, the text the next version starts from, and every text that a review refused. The ones that were
 * refused for what the owner asks now are in stillRefused: new words of the owner can make an unchanged text right. */
export async function planLineage(mission:Mission,current:Assignment[]){
 const handed=mission.project_evidence as Handover,checkpoint=handed?.savedSpecificationCheckpoint,references=handed?.specificationRecovery?.priorReviews??[];
 const ids=[...new Set([...references.map(r=>r.sourceMissionId),checkpoint?.sourceMissionId].filter((id):id is string=>typeof id==='string'))];
 const sources=await Promise.all(ids.map(id=>readMission(id)));
 if(sources.some(s=>s.mission.project_id!==mission.project_id||s.mission.project_kind!=='specification'))throw Error('A saved plan does not belong to this project');
 const jobs=sources.flatMap(s=>s.jobs),source=checkpoint?.status==='revise'?jobs.find(j=>j.id===checkpoint.sourceJobId):undefined;
 const sameWords=new Set([mission.id,...sources.filter(s=>ownerAsks(s.mission)===ownerAsks(mission)).map(s=>s.mission.id)]);
 const refused=new Set<string>(),stillRefused=new Set<string>();
 for(const review of [...jobs,...current].filter(j=>j.role==='review'&&j.status==='completed'&&j.result?.verdict!=='pass'))
  for(const writer of [...jobs,...current].filter(j=>j.mission_id===review.mission_id&&review.dependencies.includes(j.job_key)&&typeof j.result?.text==='string')){
   const hash=contentHash(writer.result!.text);if(hash)refused.add(hash);if(hash&&sameWords.has(review.mission_id))stillRefused.add(hash);
  }
 // corrects: this mission writes the next version of a saved one.
 return {corrects:checkpoint?.status==='revise',refused,stillRefused,previous:source?savedPlanText(source):null,simulationProgram:(source?.result?.simulation as {program?:string}|undefined)?.program,lastAttempt:handed?.specificationRecovery?.diagnostics?.[0]?.detail,
  reviews:references.flatMap(r=>{
   const findings=specificationFindings(jobs.find(j=>j.id===r.sourceJobId&&j.role==='review'&&j.status==='completed')?.result??null);
   return findings?[{sourceJobId:r.sourceJobId,...findings} as Row]:[];
  })};
}
export type PlanLineage=Awaited<ReturnType<typeof planLineage>>;

export const IDENTICAL_PLAN='This version is identical to one that the independent review refused, so it was not sent to a review again. Change the specification until every finding in priorReviewFindings is resolved. Where a finding seems to be answered already, state the answer clearly in the requirement, instruction or scenario it is about.';
/** What the validation says about a saved text; null when it is a complete plan. */
export function planValidation(text:string,game:boolean,statements:string[]|null=null){
 try{
  const plan=validateProjectPlan(parseJSON(text));
  if(game&&!plan.game)throw Error('Game specification requires source-grounded rules, a pure engine and registered acceptance');
  requireDefinition(plan,statements);
  return null;
 }catch(error){return error instanceof Error?piece(error.message,0,2000):'Invalid JSON';}
}
/** What a game's plan leaves open for its owner: its blocking questions, and those about a rule it could not settle. A question
 * that the owner was asked already is left out, so its writer has to work with the answer. */
export function ownerQuestion(text:string,ownerWords:string){
 let rules:Row|undefined;
 try{rules=((parseJSON(text) as Row|null)?.game as Row|undefined)?.rules as Row|undefined;}catch{return null;}
 const rows=(value:unknown)=>(Array.isArray(value)?value:[]).filter((r):r is Row=>Boolean(r)&&typeof r==='object');
 const unsettled=new Set(rows(rules?.rules).filter(r=>r.status==='unresolved').map(r=>r.id)),flat=(value:string)=>value.replace(/\s+/g,' ').trim(),said=flat(ownerWords);
 const open=rows(rules?.unknowns).filter(u=>u.status==='open'&&typeof u.question==='string'&&u.question.trim()&&(u.blocking===true||Array.isArray(u.ruleIds)&&u.ruleIds.some(id=>unsettled.has(id))));
 const questions=[...new Set(open.map(u=>flat(String(u.question))))].filter(q=>!said.includes(q)).slice(0,4);
 return questions.length?{question:piece(questions.join('\n'),0,1200),missingFact:'A decision that only the owner can make',essential:true}:null;
}
/** A version of the plan, valid or not. An apology or a cut-off answer is none. */
export const isPlanVersion=(text:unknown)=>{try{return Array.isArray((parseJSON(String(text)) as Row|null)?.milestones);}catch{return false;}};

const size=(plan:ReturnType<typeof validateProjectPlan>)=>({characters:canonical(specificationView(plan)).length,characterLimit:plan.game?GAME_SPECIFICATION_LIMIT:SPECIFICATION_LIMIT});
/** The valid version the writer starts from. */
export function previousVersion(text:string,lastAttempt?:string){
 const plan=validateProjectPlan(parseJSON(text));
 return {status:'EARLIER VERSION, not approved evidence',...size(plan),...(lastAttempt?{lastAttempt}:{}),specification:specificationView(plan) as unknown,
  instruction:'Write the next complete version of this specification. Its reviews are in priorReviewFindings, the newest first. Resolve every finding, meet the complete current objective including every later clarification, and keep what neither of them concerns. Return the complete specification JSON within the character limit.'+
   ` ${plan.game?'contractRef and stepsRef stand':'contractRef stands'} for the identical finalContract content; return fully expanded JSON, never references.`};
}
/** A version that does not validate, as its writer gets it back. (The worker's repair() shows a game's once it has the form of a plan.) */
export function rejectedVersion(text:string,game:boolean,statements:string[]|null=null){
 let specification:unknown=text,characters=text.length;
 try{
  specification=parseJSON(text);
  const plan=projectPlanSchema.safeParse(specification);
  if(plan.success)specification=specificationView(plan.data);
  characters=canonical(specification).length;
 }catch{/* It is shown as it is. */}
 return {currentValidation:planValidation(text,game,statements)??'',status:'REJECTED, not approved evidence',...(game?{}:{characters,characterLimit:SPECIFICATION_LIMIT}),specification,
  instruction:'Correct this saved draft with the validation feedback and every finding in priorReviewFindings, and preserve the original requirements. '+
   (game?'':'The complete JSON counts at most 20,000 characters, where a milestone contract that equals finalContract counts once. ')+'Return the complete corrected specification JSON. A contractRef in this draft stands for the identical finalContract; write every contract out.'};
}

const RESEARCH_KEPT=4000;
/** The request with as much of its evidence as its limit holds. The reviews of the oldest versions are left out first, then the
 * end of the research text, and for a writer the text to start from. The newest review is about the current plan: it stays
 * complete, unless it alone is longer than the room that the requirements and the plan leave. */
export function fittedPlanRequest<T extends object>(request:T,fits:(request:T,reserved:number)=>boolean,reading=0):T{
 const data=request as Row,key=data.priorFindings!==undefined?'priorFindings':'priorReviewFindings',reviews=(data[key]??[]) as Row[];
 const evidence=data.projectEvidence as Row|undefined,research=evidence?.reviewedResearch as Row|undefined,text=typeof research?.text==='string'?research.text:'';
 const draftKey=data.previousPlan!==undefined?'previousPlan':data.rejectedDraft!==undefined?'rejectedDraft':null;
 const build=(kept:number,characters:number,draft:boolean,finding=Infinity)=>({...data,
  ...(kept<reviews.length||finding<Infinity?{[key]:reviews.slice(0,kept).map(r=>shortened(r,finding)),olderReviewsLeftOut:reviews.length-kept}:{}),
  ...(characters<text.length?{projectEvidence:{...evidence,reviewedResearch:{...research,text:text.slice(0,characters),leftOutCharacters:text.length-characters}}}:{}),
  ...(draftKey&&!draft?{[draftKey]:{...data[draftKey] as Row,specification:undefined,leftOut:'The saved text is too long for this request. Write the complete specification anew.'}}:{})}) as T;
 const parts:Array<[number,number,boolean,number?]>=[],newest=Math.min(1,reviews.length);
 for(const draft of draftKey?[true,false]:[true]){
  for(let kept=reviews.length;kept>=newest;kept--)parts.push([kept,text.length,draft]);
  for(let characters=text.length-2000;characters>RESEARCH_KEPT-2000;characters-=2000)parts.push([newest,Math.max(RESEARCH_KEPT,characters),draft]);
 }
 for(const finding of [4000,2000,1000,500])parts.push([newest,Math.min(text.length,RESEARCH_KEPT),true,finding]);
 // The source of the repository takes the room of the older reviews and of the end of the research, never that of the plan. When
 // it does not fit as a whole, it gets everything that these two can give.
 const beside=reading?parts.filter(([,,draft,finding])=>draft&&finding===undefined):[];
 for(const [list,room] of [[beside,reading],[beside.slice(-1),0],[parts,0]] as const)for(const part of list){const fitted=build(...part);if(fits(fitted,room))return fitted;}
 return request;
}
function shortened(review:Row,limit:number):Row{
 const cut=(value:unknown):unknown=>typeof value==='string'&&value.length>limit?`${value.slice(0,limit)} (${value.length-limit} more characters are saved)`
  :Array.isArray(value)?value.map(cut):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([k,v])=>[k,cut(v)])):value;
 return cut(review) as Row;
}
