import {getSupabaseAdminClient} from '@/lib/data/supabase/admin';
import {WORKER_BASE} from './initial-review-request';
import {readRepositorySource} from './inspection';
import type {missionModel} from './model';
import {ownerAsks} from './plan-revision';
import {missionInputLimit} from './request-budget';
import type {RepositoryReading} from './source-selection';
import {piece} from './text-room';
import {readMission,rpc} from './store';
import {parseJSON,type Assignment,type Claim} from './types';

type Row=Record<string,unknown>;
const row=(value:unknown):Row=>value&&typeof value==='object'&&!Array.isArray(value)?value as Row:{};
const strings=(value:unknown):string[]=>typeof value==='string'?[value]:Array.isArray(value)?value.filter((v):v is string=>typeof v==='string'):[];

const READING_CHARS=45000,READING_FILES=12,LAYOUT_CHARS=4500;
/** What the reading may take of its worker's time, because the specification itself needs the rest: one choice of files, and everything before a second choice. */
const CHOICE_MS=45_000,FIRST_ROUND_MS=70_000;
const CHOICE_INSTRUCTION=WORKER_BASE+'\nChoose source files for a READ-ONLY reading of the connected repository. A specification of the outcome in the assignment will be written and independently reviewed against what you choose. Prefer the source that shows what the outcome changes or builds on, what already does something similar, the interfaces, sign-in, routes, selectors and visible texts it has to use, how such work is tested, and what it must not break. Return only the requested JSON; never a specification, code or commands.';

/** What the repository is read for: the outcome, and in a revision the plan and what its reviews found, the current one first. */
async function readingAssignment(claim:Claim,jobs:Assignment[],project:{objective:string;clarifications:string|null}):Promise<string>{
 const evidence=row(claim.mission.project_evidence),prior=row(evidence.priorProject),checkpoint=row(evidence.savedSpecificationCheckpoint);
 // An earlier text or review that is handed over by its ids alone is read where it was saved.
 const missions=new Map<string,ReturnType<typeof readMission>>();
 const saved=async(reference:Row):Promise<Row>=>{
  const id=reference.sourceMissionId;if(typeof id!=='string')return {};
  if(!missions.has(id))missions.set(id,readMission(id));
  return row((await missions.get(id)!).jobs.find(j=>j.id===reference.sourceJobId)?.result);
 };
 const source=typeof checkpoint.text==='string'?checkpoint:await saved(checkpoint);
 const text=claim.job.role==='revise'?jobs.find(j=>j.job_key==='compose'&&j.status==='completed')?.result?.text:source.text??source.rejectedSpecification;
 let plan:Row={};try{plan=row(parseJSON(String(text)));}catch{/* There is no plan yet. */}
 const earlier=[...strings(row(prior.savedSpecification).allowedPaths),
  ...(Array.isArray(row(evidence.priorVerifiedImplementation).changedFiles)?row(evidence.priorVerifiedImplementation).changedFiles as unknown[]:[]).flatMap(file=>strings(row(file).path))];
 const recovered=row(evidence.specificationRecovery).priorReviews;
 const reviews=[...jobs.filter(j=>j.role==='review'&&j.status==='completed').map(j=>row(j.result)),
  ...await Promise.all((Array.isArray(recovered)?recovered.map(row):[]).map(async review=>'findings' in review?review:await saved(review)))];
 const findings=[...new Set(reviews.flatMap(review=>strings(review.findings)))].map(finding=>piece(finding,0,700));
 return ['OUTCOME:\n'+piece([project.objective,project.clarifications].filter(Boolean).join('\n'),0,8000),
  earlier.length?'FILES OF THE EARLIER WORK:\n'+piece([...new Set(earlier)].join('\n'),0,2000):'',
  strings(plan.allowedPaths).length?'PLAN TO BE CHECKED OR REVISED:\n'+piece([...strings(plan.allowedPaths),...(Array.isArray(plan.milestones)?plan.milestones:[]).flatMap(m=>strings(row(m).instruction))].join('\n'),0,4000):'',
  findings.length?'WHAT ITS REVIEWS FOUND:\n'+piece(findings.join('\n'),0,6000):''].filter(Boolean).join('\n\n');
}

async function savedReading(missionId:string):Promise<RepositoryReading|null>{
 const {data,error}=await getSupabaseAdminClient().from('mission_repository_readings').select('reading').eq('mission_id',missionId).maybeSingle<{reading:RepositoryReading}>();
 // Without the table there is no reading yet: a server may run before its migration.
 if(error&&!/PGRST205|42P01|mission_repository_readings"? does not exist/.test(error.message))throw Error('Saved reading of the repository unavailable: '+error.message.slice(0,350));
 return data?.reading??null;
}
/** The correction of a plan reads the files of the version it corrects, as they are now, and those that its reviews name. Nobody
 * chooses them again, unless the owner has said something new. */
async function earlierChoice(mission:Claim['mission'],assignment:string):Promise<string|null>{
 const source=row(row(mission.project_evidence).savedSpecificationCheckpoint).sourceMissionId;if(typeof source!=='string')return null;
 const files=(await savedReading(source))?.files??[];
 if(!files.length||ownerAsks((await readMission(source)).mission)!==ownerAsks(mission))return null;
 const named=assignment.split('WHAT ITS REVIEWS FOUND:\n')[1]?.match(/(?:[\w.()[\]-]+\/)+[\w.()[\]-]+\.\w+/g)??[];
 return JSON.stringify({paths:[...new Set([...files.map(f=>f.path),...named])].slice(0,READING_FILES),find:[]});
}
/** A mission with its saved reading among its evidence, as its writer and reviewers see it. */
export async function withSavedReading<M extends Claim['mission']>(mission:M):Promise<M>{
 if(!mission.project_id||mission.project_kind!=='specification')return mission;
 const reading=await savedReading(mission.id);
 return reading?{...mission,project_evidence:{...row(mission.project_evidence),repositoryReading:reading}}:mission;
}
/**
 * The mission with the reading its specification is written against. The first step that writes makes and saves it, so
 * that every later step and every review of this mission sees the same source. A project whose usage is limited keeps the
 * calls it was planned with. A repository that cannot be read now does not stop the work: the reason is returned.
 */
export async function withRepositoryReading(claim:Claim,jobs:Assignment[],model:typeof missionModel):Promise<{mission:Claim['mission'];unavailable?:string}>{
 const {job}=claim,mission=await withSavedReading(claim.mission);
 if(mission!==claim.mission||!mission.project_id||mission.project_kind!=='specification'||!['compose','revise'].includes(job.role))return {mission};
 try{
  if(await rpc<boolean>('project_usage_metered',{p_project:mission.project_id})!==true)return {mission};
  const {data:project,error}=await getSupabaseAdminClient().from('work_projects').select('repository_id,objective,clarifications').eq('id',mission.project_id)
   .maybeSingle<{repository_id:string|null;objective:string;clarifications:string|null}>();
  if(error||!project)throw Error('Project unavailable');
  if(!project.repository_id)return {mission};
  const evidence=row(mission.project_evidence),commit=row(evidence.priorVerifiedImplementation).head??row(row(evidence.priorProject).source).startingCommit;
  const chooser=():Claim=>({mission:{...mission,project_evidence:{...evidence,repositoryReading:{}}},
   job:{...job,lease_until:new Date(Math.min(Date.parse(job.lease_until)||Infinity,Date.now()+CHOICE_MS+120_000)).toISOString()}});
  const assignment=await readingAssignment(claim,jobs,project),chosen=await earlierChoice(claim.mission,assignment);
  const {files,...source}=await readRepositorySource({repositoryId:project.repository_id,...(typeof commit==='string'?{ref:commit}:{}),
   assignment,choose:async input=>chosen??(await model(chooser(),CHOICE_INSTRUCTION,input,'none','source_selection')).text,
   allowance:READING_CHARS,questionLimit:missionInputLimit(chooser()),layout:LAYOUT_CHARS,maxFiles:READING_FILES,
   rounds:chosen?1:2,until:Date.now()+FIRST_ROUND_MS});
  const reading=await rpc<RepositoryReading|null>('checkpoint_mission_repository_reading',{p_id:job.id,p_lease:job.lease,
   p_reading:{...source,files:files.map(({path,totalLines,shownLines,truncated,excerpt})=>({path,totalLines,shownLines,truncated,excerpt}))}});
  if(!reading)throw Error('Worker no longer authorized to save its reading of the repository');
  return {mission:{...mission,project_evidence:{...evidence,repositoryReading:reading}}};
 }catch(error){
  const unavailable=error instanceof Error?error.message.slice(0,350):'Unknown failure';
  console.warn('[Missions] Repository not read for this specification',{missionId:mission.id,jobId:job.id,error:unavailable});
  return {mission,unavailable};
 }
}
