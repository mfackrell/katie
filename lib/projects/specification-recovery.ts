import {getSupabaseAdminClient} from '@/lib/data/supabase/admin';
import {canonical,digest,specificationView,projectPlanSchema,validateProjectPlan} from './contract';
import {parseJSON} from '@/lib/missions/types';
import {simulationEvidence} from '@/lib/missions/simulation';

// Hard stage ceilings, not permission to spend or predicted actual usage.
// Native token counting and the existing fenced reservations remain authoritative.
export const SPECIFICATION_STAGE_TOKENS={compose:30000,review:24000,revision:40000,review_again:24000,routing:2000} as const;
export function specificationMissionTokens(recovered:boolean){
 return (recovered?0:SPECIFICATION_STAGE_TOKENS.compose)+SPECIFICATION_STAGE_TOKENS.review+
  SPECIFICATION_STAGE_TOKENS.revision+SPECIFICATION_STAGE_TOKENS.review_again+SPECIFICATION_STAGE_TOKENS.routing;
}
export function specificationProjectAdmission(recovered:boolean,milestones=1,assessmentTokens=120000){
 const missionTokens=specificationMissionTokens(recovered);
 // Existing project child ceiling for each remaining development milestone and
 // whole-project assessment. This is headroom, not an additional charge/grant.
 const futureMissions=milestones+1;
 const futureTokens=milestones*120000+assessmentTokens;
 return {missionTokens,futureMissions,futureTokens,
  requiredTokens:missionTokens+futureTokens,requiredMissionSlots:futureMissions+1};
}
export type SpecificationJob={id:string;mission_id:string;job_key:string;role:string;status:string;dependencies?:string[];created_at:string;updated_at:string;result:Record<string,unknown>|null};
// Only a changed candidate or authoritative user scope permits another recovery.
// Reviewer wording, copied job IDs and transport diagnostics cannot reopen it.
export function specificationRecoveryKey(sourceHash:string,objective:string,clarifications:string){
 return digest({sourceHash,objective,clarifications:clarifications??''});
}
export function specificationFindings(result:Record<string,unknown>|null){
 if(!result)return null;
 const findings=Array.isArray(result.findings)?result.findings:typeof result.findings==='string'?[result.findings]:[];
 const duplicateSummary=typeof result.summary==='string'&&result.summary===findings.join('\n');
 return {verdict:result.verdict,...(!duplicateSummary?{summary:result.summary}:{}),findings,clarification:result.clarification,
  failedChecks:Array.isArray(result.checks)?result.checks.filter((c:Record<string,unknown>)=>c.passed!==true):[]};
}
/** Select by artifact completion, never a stale recovery-event pointer. A later
 * invalid draft remains evidence; it is not permission for blank generation. */
export function selectSpecificationRecovery(jobs:SpecificationJob[],originalRequirements:string){
 const ordered=[...jobs].sort((a,b)=>Date.parse(b.updated_at)-Date.parse(a.updated_at)||Date.parse(b.created_at)-Date.parse(a.created_at)||b.id.localeCompare(a.id));
 const diagnostics:Array<{sourceJobId:string;detail:string}>=[];
 let selected:{job:SpecificationJob;plan:ReturnType<typeof validateProjectPlan>}|undefined;
 for(const job of ordered.filter(j=>j.status==='completed'&&['compose','revise'].includes(j.role))){
  if(typeof job.result?.text!=='string')continue;
  try{selected={job,plan:validateProjectPlan(parseJSON(job.result.text))};break;}
  catch(error){diagnostics.push({sourceJobId:job.id,detail:error instanceof Error?error.message:String(error)});}
 }
 if(!selected){
  const hasPriorDraft=ordered.some(j=>['compose','revise'].includes(j.role)&&
   (typeof j.result?.text==='string'||typeof j.result?.rejectedSpecification==='string'));
  return {checkpoint:null,priorReviews:[],diagnostics,hasPriorDraft,fingerprint:null};
 }
 const {job,plan}=selected;
 // Preserve substantive findings, not duplicated blind criteria/passing checks.
 // Pass receipts are retained too: only a fresh exact-candidate review can close.
 const priorReviews=ordered.filter(j=>j.role==='review'&&j.status==='completed'&&j.result)
  .map(j=>({sourceJobId:j.id,sourceMissionId:j.mission_id,...specificationFindings(j.result)}));
 const findings=[...new Map(priorReviews.map(r=>{const {sourceJobId,sourceMissionId,...content}=r;void sourceJobId;void sourceMissionId;return[canonical(content),content];})).values()];
 const fingerprint=digest({candidate:plan,originalRequirements,findings,diagnostics:diagnostics.map(d=>d.detail)});
 return {checkpoint:{sourceJobId:job.id,sourceMissionId:job.mission_id,text:job.result!.text as string,
   fullSpecificationHash:digest(plan),status:'unreviewed' as const,
   instruction:'Reuse this exact saved artifact. Preserve original requirements and address saved independent findings. Fresh independent review is mandatory; no research or full regeneration is authorized.'},
  priorReviews,diagnostics,hasPriorDraft:true,fingerprint};
}
const REVIEWS_HANDED_OVER=12,MISSIONS_READ=50;
/** The text the next version of a covered project's plan starts from. Such a project revises its plan until the independent
 * review approves it, so nothing here ends the work. A valid text that no review has judged goes to the review as it is, which
 * judges it against everything the owner has said by then. Every other text goes back to its writer with the findings of its
 * reviews: one that was refused, and one that does not validate. The findings of many rounds are larger than the evidence of a mission, so only
 * the ids of the newest reviews are handed over; the mission worker reads them (lib/missions/plan-revision.ts). */
export function selectPlanRevision(jobs:SpecificationJob[]){
 const ordered=[...jobs].sort((a,b)=>Date.parse(b.updated_at)-Date.parse(a.updated_at)||Date.parse(b.created_at)-Date.parse(a.created_at)||b.id.localeCompare(a.id));
 const writers=ordered.filter(j=>['compose','revise'].includes(j.role)&&j.result);
 // An answer without the form of a plan never replaces an earlier text that has it.
 const source=writers.find(j=>hasPlanForm(savedPlanText(j)))??writers.find(j=>savedPlanText(j)!==null);
 // What came after that text without a usable one, for example an answer that was cut off.
 const failure=writers.find(j=>j.status==='failed');
 const diagnostics=failure&&(!source||writers.indexOf(failure)<=writers.indexOf(source))?[{sourceJobId:failure.id,
  detail:(String(failure.result!.detail??'The last answer brought no usable specification.')+(typeof failure.result!.incompleteReason==='string'?` (${failure.result!.incompleteReason})`:'')).slice(0,600)}]:[];
 const priorReviews=ordered.filter(j=>j.role==='review'&&j.status==='completed'&&j.result).slice(0,REVIEWS_HANDED_OVER)
  .map(j=>({sourceJobId:j.id,sourceMissionId:j.mission_id,verdict:j.result!.verdict}));
 if(!source)return {checkpoint:null,priorReviews,diagnostics,hasPriorDraft:false,fingerprint:null};
 const text=savedPlanText(source)!,saved={sourceJobId:source.id,sourceMissionId:source.mission_id,text};
 const reviewed=jobs.some(j=>j.mission_id===source.mission_id&&j.role==='review'&&j.status==='completed'&&j.dependencies?.includes(source.job_key));
 let hash:string|null=null;
 // PostgreSQL reads the saved text itself, so only a text that both read alike is reused.
 if(source.status==='completed'&&!reviewed)try{const plan=validateProjectPlan(JSON.parse(text));if(digest(JSON.parse(text))===digest(plan))hash=digest(plan);}catch{/* It goes back to its writer. */}
 return {checkpoint:hash?{...saved,fullSpecificationHash:hash,status:'unreviewed' as const,instruction:'Reuse this exact saved artifact. A fresh independent review is mandatory.'}
   :{...saved,status:'revise' as const,instruction:'Write the next complete version of this saved artifact with the findings of its reviews. A fresh independent review is mandatory.'},
  priorReviews,diagnostics,hasPriorDraft:true,fingerprint:null};
}
const hasPlanForm=(text:string|null)=>{try{return text!==null&&projectPlanSchema.safeParse(parseJSON(text)).success;}catch{return false;}};
/** The plan a writer returned: its accepted text, or the last one that did not validate. */
export function savedPlanText(job:{status:string;result:Record<string,unknown>|null}){
 return job.status==='completed'&&typeof job.result?.text==='string'?job.result.text
  :typeof job.result?.rejectedSpecification==='string'?job.result.rejectedSpecification:null;
}
export async function loadSpecificationRecovery(projectId:string,runs:Array<{kind:string;mission_id:string}>,originalRequirements:string,covered=false){
 const select=(jobs:SpecificationJob[])=>covered?selectPlanRevision(jobs):selectSpecificationRecovery(jobs,originalRequirements);
 // Many versions may precede the next one of a covered project. The newest are enough for it.
 const ids=runs.filter(r=>r.kind==='specification').map(r=>r.mission_id).slice(covered?-MISSIONS_READ:0);
 if(!ids.length)return select([]);
 const {data,error}=await getSupabaseAdminClient().from('mission_assignments')
  .select('id,mission_id,job_key,role,status,dependencies,created_at,updated_at,result')
  .in('mission_id',ids).in('role',['compose','revise','review']).returns<SpecificationJob>();
 if(error)throw Error('Saved specification lineage could not be read; no regeneration authorized');
 return select(data??[]);
}
/** One candidate per repair request. Duplicate contracts use the canonical
 * lossless view; the complete expanded artifact stays stored and hashed. */
export function specificationCandidateEvidence(result:Record<string,unknown>){
 const plan=validateProjectPlan(parseJSON(String(result.text)));
 // Review the validated canonical contract, not the composition-only wire format.
 // Keep its complete scenarios visible once and bind every identical occurrence
 // explicitly; omitting both fields made a real reviewer infer missing tests.
 return {specification:plan.game?specificationView(plan):plan,fullSpecificationHash:digest(plan),sources:result.sources,calculations:result.calculations,
  ...(result.simulation?{simulation:simulationEvidence(result.simulation)}:{}),
  referenceNote:'Server-validated lossless view of the complete saved specification. finalContract contains every full browser scenario and step. A milestone with contractRef:"finalContract" has exactly that complete contract in the saved artifact; game browser scenarios with stepsRef have exactly the referenced finalContract steps. Every distinct contract remains inline. Resolve these explicit references before assessing missing contracts or test coverage. Serialization instructions apply to composition transport, not gameplay requirements. Independently check every original requirement and prior finding against this current candidate; neither normalization nor structural validation establishes semantic approval.'};
}
