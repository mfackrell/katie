import {Octokit} from '@octokit/rest';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {getSupabaseAdminClient} from '@/lib/data/supabase/admin';
import {parseJSON,type Mission} from './types';
import {DEFAULT_MISSION_INPUT_LIMIT} from './request-budget';
import {closestPaths,sourceExcerpt,sourceLayout,sourceManifest} from './source-selection';
import {piece,shares,size} from './text-room';

// A read binding is separate from permission to dispatch a coding workflow.
export {readOnlyRepositoryObjective} from './types';
export function inspectablePath(path:string){
 return path.length<=250&&!path.startsWith('/')&&!path.split('/').some(x=>x==='..'||x==='node_modules'||x==='.git')
  &&!/(?:^|\/)(?:\.env[^/]*|[^/]*(?:secret|credential|private[-_]?key)[^/]*|[^/]*\.(?:pem|key|p12|pfx))$/i.test(path)
  &&!/(?:package-lock|yarn\.lock|pnpm-lock|bun\.lock)/i.test(path)
  &&/\.(?:[cm]?[jt]sx?|json|ya?ml|sql|md|toml|css|html|py|go|rs|sh)$/i.test(path);
}
export function redactInspection(text:string){
 return text.replace(/(?:sk-proj-|sk-|ghp_|github_pat_)[A-Za-z0-9_-]{10,}/g,'[REDACTED_SECRET]')
  .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+={0,2}/gi,'Bearer [REDACTED]')
  .replace(/((?:authorization|api[_-]?key|password|token|secret|credential|private[_-]?key)s?\s*:\s*(?:string|number|boolean|unknown|any)\s*=\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[^\s,;]+)/gi,'$1"[REDACTED]"')
  .replace(/((?:authorization|api[_-]?key|password|token|secret|credential|private[_-]?key)s?["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[^\s,;]+)/gi,(match,prefix:string)=>/:\s*$/.test(prefix)&&/^(?:string|number|boolean|unknown|any|never|object)(?=[)\];,=:{?]|$)/.test(match.slice(prefix.length))?match:prefix+'"[REDACTED]"');
}
/** What a chooser answers: complete paths, words that occur in the source, and whether a second choice is needless. */
const selectionSchema=z.object({paths:z.array(z.string()),find:z.array(z.string()).nullish(),complete:z.boolean().nullish()});
/** A chosen path as the tree spells it. Nothing stays in it that PostgreSQL refuses in a JSON text. */
const plainPath=(path:string)=>Buffer.from(path).toString().replace(/[\u0000"]/g,'').trim().replace(/^(?:\.?\/)+|\/+$/g,'');
export type SourceRequest={
 repositoryId:string;
 /** The commit or branch to read; the default branch when it is left out. */
 ref?:string;
 /** What the source is read for. */
 assignment:string;
 choose:(input:string)=>Promise<string>;
 /** The characters all excerpts may take in a request together. */
 allowance:number;
 /** The characters one question to the chooser may take, and the list of names in it. */
 questionLimit:number;
 names?:number;
 /** The characters of the layout; there is none without them. */
 layout?:number;
 maxFiles:number;
 /** A second round chooses again with the first excerpts at hand; the first then leaves a third of the files to it. */
 rounds:1|2;
 /** No second round starts after this time. */
 until?:number;
 /** Read the files whose names are closest to the assignment when the answer names none that can be read. */
 closest?:boolean;
 checks?:boolean;
};
/** Read-only source of a connected repository at one commit: the files that are chosen from the names of all its files. */
export async function readRepositorySource(request:SourceRequest){
 const {data:binding,error}=await getSupabaseAdminClient().from('repo_sync_runs').select('repository_full_name').eq('id',request.repositoryId).maybeSingle<{repository_full_name:string}>();
 if(error||!binding||!/^[-\w.]+\/[-\w.]+$/.test(binding.repository_full_name))throw Error('Saved repository read binding unavailable');
 const token=process.env.GITHUB_TOKEN??process.env.GITHUB_PAT??process.env.GH_TOKEN;
 if(!token)throw Error('Existing server-side GitHub connection unavailable for read-only inspection');
 // The client applies no time limit of its own. Each call gets one, so that a silent connection cannot take the worker's whole time.
 const gh=new Octokit({auth:token,request:{fetch:(url:string,init?:RequestInit)=>fetch(url,{...init,signal:AbortSignal.timeout(15000)})}}),[owner,repo]=binding.repository_full_name.split('/');
 const ref=request.ref??(await gh.repos.get({owner,repo})).data.default_branch;
 const head=await gh.repos.getCommit({owner,repo,ref});
 const sha=head.data.sha;
 const tree=await gh.git.getTree({owner,repo,tree_sha:head.data.commit.tree.sha,recursive:'true'});
 // Git blob IDs come from this pinned tree. Symlinks/submodules are never followed.
 const all=new Map(tree.data.tree.filter(x=>x.type==='blob'&&(x.mode==='100644'||x.mode==='100755')&&x.path&&x.sha&&x.size!==undefined&&x.size<=1000000&&inspectablePath(x.path)).map(x=>[x.path!,x]));
 // Only a complete tree shows that a path is absent, and not behind an entry that is no directory, such as a submodule.
 const mayExist=(path:string)=>tree.data.truncated||tree.data.tree.some(x=>(x.path+'/').startsWith(path+'/')||x.type!=='tree'&&path.startsWith(x.path+'/'));
 const paths=[...all.keys()],sources=new Map<string,{blobSha:string;sourceHash:string;text:string}>(),selected:string[]=[],missing=new Set<string>(),unread=new Set<string>();
 const read=async(wanted:string[])=>{
  const results=await Promise.allSettled(wanted.map(async path=>{
   const {sha}=all.get(path)!,blob=await gh.git.getBlob({owner,repo,file_sha:sha!}),raw=Buffer.from(blob.data.content,'base64').toString('utf8');
   // A binary file is no source.
   if(blob.data.encoding==='base64'&&!raw.includes('\u0000'))sources.set(path,{blobSha:sha!,sourceHash:createHash('sha256').update(raw).digest('hex'),text:redactInspection(raw)});
  }));
  for(const path of wanted)if(sources.has(path))selected.push(path);else unread.add(path);
  const failure=results.find(result=>result.status==='rejected');
  if(failure&&!sources.size)throw failure.reason;
 };
 let files:Array<{path:string;blobSha:string;sourceHash:string;url:string;totalLines:number}&ReturnType<typeof sourceExcerpt>>=[],find:string[]=[],leftOut=false,guessed=false,enough=false;
 for(let round=1;round<=request.rounds&&!enough&&(round===1||Date.now()<(request.until??Infinity));round++){
  const known={assignment:request.assignment,repository:binding.repository_full_name,sha,...(round>1?{alreadyRead:files.map(({path,totalLines,shownLines,excerpt})=>({path,totalLines,shownLines,excerpt}))}:{})};
  // Bound path metadata before any inference; no source text or credentials here.
  const manifest=sourceManifest(paths,request.assignment,Math.min(request.names??36000,request.questionLimit-JSON.stringify(known).length-2000));
  leftOut=manifest.omittedFiles>0;
  const most=(round<request.rounds?Math.ceil(request.maxFiles*2/3):request.maxFiles)-files.length;
  const chosen:string[]=[];let words:string[]=[],answered=false,wrong:unknown;
  try{
   const answer=await request.choose(JSON.stringify({...known,files:manifest.files,
    instruction:`files lists ${manifest.omittedDirectories?`the directories of this commit that are closest to the assignment, without ${manifest.omittedDirectories} others`:'the directories of this commit'}, each with the names of its files${leftOut?'; "(+N more)" counts names that are left out here and can still be chosen':''}. ${round===1?'Choose the source that decides the assignment':'alreadyRead is what the first choice showed. Choose what is still missing to decide the assignment: further files, or further words to find in the files already read'}. Return JSON only: {"paths":["path"],"find":["word"],"complete":true or false}, with at most ${most} complete paths, the most important first, and at most 12 words or phrases exactly as the source spells them, such as a function, a route, a selector or a visible text. A long file is shown around these words and its declarations, so fewer files show more of each.${round===1?' complete is true when these files certainly show all that the assignment builds on or changes, as for something new beside the existing source; otherwise you choose again with their excerpts.':' Return empty lists when nothing is missing.'} No invented paths or commands.`}));
   answered=true;
   const selection=selectionSchema.parse(parseJSON(answer));words=selection.find??[];enough=selection.complete===true;
   for(const path of new Set(selection.paths.map(plainPath)))if(all.has(path))chosen.push(path);else if(path)(mayExist(path)?unread:missing).add(path);
  }catch(error){
   // The next attempt asks a provider again that does not answer now. What a first round has read stays useful without a second one.
   if(round===1&&!answered)throw error;
   wrong=error;console.warn('[Missions] No usable choice of source files',{repositoryId:request.repositoryId,round,error:error instanceof Error?error.message.slice(0,350):'Unknown failure'});
  }
  find=[...new Set([...find,...words.slice(0,12)])];
  await read(chosen.filter(path=>!sources.has(path)).slice(0,most));
  if(!sources.size&&request.closest){guessed=true;await read(closestPaths(paths,request.assignment,most));}
  if(!sources.size)throw wrong??Error('Read-only inspection selected a path outside the pinned source manifest');
  const complete=selected.map(path=>size(sourceExcerpt(sources.get(path)!.text,{assignment:'',find:[]},Infinity).excerpt)),room=shares(complete,request.allowance);
  files=selected.map((path,index)=>{
   const {text,...source}=sources.get(path)!;
   return{path,...source,url:`https://github.com/${owner}/${repo}/blob/${sha}/${path}`,totalLines:text.split('\n').length,...sourceExcerpt(text,{assignment:request.assignment,find},room[index])};
  });
 }
 const named=(paths:Set<string>)=>[...paths].slice(0,12).map(path=>piece(path,0,200)).join(', ');
 const checks=request.checks?await gh.actions.listWorkflowRunsForRepo({owner,repo,head_sha:sha,per_page:8}).then(r=>r.data.workflow_runs.map(r=>({id:r.id,name:r.name,status:r.status,conclusion:r.conclusion,headSha:r.head_sha,url:r.html_url}))).catch(()=>null):undefined;
 return{kind:'read_only_repository_inspection',repository:binding.repository_full_name,sha,observedAt:new Date().toISOString(),
  ...(request.layout?{layout:sourceLayout(paths,files.map(f=>f.path),request.layout)}:{}),files,...(checks===undefined?{}:{checks}),
  limitations:['Only the saved connected repository was read. No commands, writes, issues, PRs, deployments or production changes were performed.',
   'Secret-bearing spans may be redacted. Redacted text is not raw source and cannot establish a syntax or type error at the redaction boundary without independent evidence.',
   'Files and excerpts are a bounded selection, not proof that the entire source or running application was inspected. An ellipsis stands for lines that are not shown. Cite exact inspected lines and identify missing coverage.',
   ...(request.layout?['layout names the files beside the ones shown and counts the files of other directories; dependencies, lock files, secrets, media and very large files are not counted.']:[]),
   ...(guessed?['The choice of files named none that can be read, so the files whose names are closest to the assignment were read instead.']:[]),
   ...(missing.size?[`These paths do not exist in this commit: ${named(missing)}.`]:[]),
   ...(unread.size?[`These chosen paths were not read, which says nothing about whether they exist: ${named(unread)}.`]:[]),
   ...(tree.data.truncated?['The source manifest was truncated; omitted paths were not inspected.']:leftOut?['Some file names were left out of the list the files were chosen from.']:[]),
   ...(checks===undefined?[]:checks===null?['CI history unavailable.']:['CI statuses are existing same-commit GitHub records, not tests executed by this worker.'])]};
}
/** The characters of an inspection besides its excerpts. */
export const INSPECTION_RECORD_CHARS=12000;
export async function repositoryInspection(mission:Mission,instruction:string,choose:(input:string)=>Promise<string>,allowance=16000,rounds:1|2=1){
 if(!mission.repository_id)throw Error('Read-only inspection requires a saved connected repository');
 const room=(most:number)=>Math.min(most,Math.max(4000,allowance));
 return readRepositorySource({repositoryId:mission.repository_id,assignment:instruction,choose,questionLimit:DEFAULT_MISSION_INPUT_LIMIT,rounds,closest:true,checks:true,
  // With one choice, as where usage is limited, the question and the inspection stay within the size such work was planned with.
  ...(rounds===1?{names:16500,maxFiles:6,allowance:room(18000)}:{layout:2500,maxFiles:8,allowance:room(24000)})});
}

/** Operational audits only receive the missions explicitly delegated in the same
 * Executive conversation. No arbitrary SQL, table names, user chats or secrets. */
export async function workflowInspection(mission:Mission){
 if(!/\baudit\b/i.test(mission.objective)||!/\b(?:workflow|operational|assignment histor|execution record)/i.test(mission.objective))return null;
 const db=getSupabaseAdminClient();
 const {data:binding,error}=await db.from('executive_delegations').select('actor_id,chat_id').eq('mission_id',mission.id).maybeSingle<{actor_id:string;chat_id:string}>();
 if(error)throw Error('Operational inspection binding unavailable');if(!binding)return null;
 const {data:delegations,error:de}=await db.from('executive_delegations').select('id,mission_id,status,capability,created_at,updated_at').eq('actor_id',binding.actor_id).eq('chat_id',binding.chat_id).order('created_at',{ascending:false}).limit(10).returns<{id:string;mission_id:string|null;status:string;capability:string;created_at:string;updated_at:string} >();
 if(de)throw Error('Scoped delegation trace unavailable');
 const ids=(delegations??[]).flatMap(d=>d.mission_id?[d.mission_id]:[]);if(!ids.includes(mission.id))throw Error('Mission missing from scoped operational trace');
 const [missions,jobs]=await Promise.all([
  db.from('agent_missions').select('id,status,calls,routing_calls,actual_tokens,reserved_tokens,token_allowance,detail,created_at,updated_at').in('id',ids).limit(10),
  db.from('mission_assignments').select('id,mission_id,job_key,role,status,attempts,detail,created_at,updated_at').in('mission_id',ids).order('updated_at',{ascending:false}).limit(25)
 ]);
 if(missions.error||jobs.error)throw Error('Scoped execution trace unavailable');
 const text=JSON.stringify({delegations,missions:missions.data,jobs:jobs.data},(_key,value)=>typeof value==='string'?redactInspection(value):value);
 const clean=JSON.parse(text) as {missions:Array<Record<string,unknown>>};
 return{kind:'scoped_workflow_trace',observedAt:new Date().toISOString(),actorId:binding.actor_id,chatId:binding.chat_id,
  trace:text.length<=12000?clean:{missions:clean.missions.map(m=>({...m,detail:typeof m.detail==='string'?m.detail.slice(0,400):m.detail})),omitted:'Assignment/delegation details exceed the bounded evidence envelope.'},
  limitations:['Only saved missions delegated in this Executive conversation were queried. No other chat content, provider secrets, database-wide logs or live browser behavior was inspected.']};
}
