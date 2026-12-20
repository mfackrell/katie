import type {LifecycleSnapshot,LifecycleOffer,LifecycleDecision} from '@/lib/projects/lifecycle-owner-types';
import {NextRequest,NextResponse} from 'next/server';
import {z} from 'zod';
import {getSupabaseAdminClient} from '@/lib/data/supabase/admin';
import {authenticatedRetainedNativePackageCapacity,authenticatedRejectedRetainedNativePackageInspection,authenticatedLifecycleCheckpoint,prepareLifecycleOwnerProposal,prepareRetainedNativeOwnerProposal,qualifiedDevelopmentAmendmentRelease,qualifiedOrdinaryDevelopmentRelease} from '@/lib/agents/development';
import {digest} from '@/lib/projects/contract';
import {standingAuthorization,type StandingDb} from '@/lib/projects/standing-authorization';
import config from '@/config/benchmark-715-production-qualification.json';
export const runtime='nodejs';
// Task 4A uses only its audited post-paid, same-task owner approval sequence.
const TASK4A='d0e41ff5-149e-4319-9e65-dcc605fb75da';
const reply=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'no-store, private'}});
async function owner(request:NextRequest){
 const bearer=request.headers.get('authorization'),url=process.env.NEXT_PUBLIC_SUPABASE_URL,key=process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
 if(!bearer||!/^Bearer [A-Za-z0-9._~-]+$/.test(bearer)||bearer.length>8192||!key||url!==config.productionDatabaseUrl||process.env.VERCEL_ENV!=='production')return null;
 const r=await fetch(url+'/auth/v1/user',{headers:{Authorization:bearer,apikey:key},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(5000)});
 if(!r.ok)return null;const user=await r.json();
 return user.is_anonymous!==true&&typeof user.id==='string'&&user.id===process.env.KATIE_OWNER_AUTH_USER_ID?user.id:null;
}
const input=z.object({taskId:z.string().uuid(),proposalId:z.string().regex(/^[a-f0-9]{64}$/),decision:z.enum(['approved','rejected'])}).strict();
const retainedOffer=(offer:LifecycleOffer|undefined|null)=>offer?.checkpoint?.kind==='authenticated-retained-wip-capacity';
async function retainedOfferBinding(db:ReturnType<typeof getSupabaseAdminClient>,offer:LifecycleOffer){
 const evidence=offer.proposal.evidence?.[0] as {packageId?:unknown}|undefined;
 const packageId=z.string().uuid().parse(evidence?.packageId);
 const project=await db.from('work_projects').select('active_mission_id').eq('id',offer.project_id).maybeSingle<{active_mission_id:string}>();
 if(project.error||!project.data?.active_mission_id)throw Error('Retained source mission unavailable');
 const job=await db.from('mission_assignments').select('id').eq('mission_id',project.data.active_mission_id).eq('status','failed').eq('job_key','plan').maybeSingle<{id:string}>();
 if(job.error||!job.data?.id)throw Error('Exact failed manager assignment unavailable');
 return {packageId,jobId:job.data.id};
}
class RetainedEvidenceChanged extends Error {}
async function recheckRetainedOffer(principal:string,offer:LifecycleOffer,binding:{packageId:string;jobId:string}){
 const rejected=(offer.checkpoint?.latestFailure as {kind?:unknown}|undefined)?.kind==='authenticated-rejected-checkpoint';
 const evidence=await (rejected?authenticatedRejectedRetainedNativePackageInspection:authenticatedRetainedNativePackageCapacity)(principal,offer.task_id,binding.jobId,binding.packageId);
 if(evidence.lifecycle.ownerId!==principal||evidence.lifecycle.snapshotHash!==offer.snapshot_hash||digest(evidence.checkpoint)!==digest(offer.checkpoint))
  throw new RetainedEvidenceChanged('Retained checkpoint or delegated capacity changed');
 return evidence.checkpoint;
}
export async function GET(request:NextRequest){
 try{
  const principal=await owner(request);if(!principal)return reply({error:'Sign in as the owner to review resource amendments.'},401);
  const db=getSupabaseAdminClient();
  let taskId=request.nextUrl.searchParams.get('taskId');
  const chatId=request.nextUrl.searchParams.get('chatId');if(chatId&&!z.string().uuid().safeParse(chatId).success)return reply({error:'Invalid conversation.'},400);
  if(taskId&&!z.string().uuid().safeParse(taskId).success)return reply({error:'Invalid task.'},400);
  if(!taskId){const pending=await db.rpc<string|null>('developer_next_initial_task',{p_owner:principal,p_chat:chatId??null});if(pending.error)throw Error('Original authority discovery unavailable');taskId=pending.data??null;}
  if(!taskId){let query=db.from('benchmark_native_spending_approvals').select('task_id').eq('owner_id',principal);if(chatId)query=query.eq('chat_id',chatId);
   const recent=await query.order('created_at',{ascending:false}).limit(1).returns<{task_id:string}>();
   if(recent.error)throw Error('Authority unavailable');taskId=recent.data?.[0]?.task_id??null;}
  if(!taskId||taskId===TASK4A)return reply({state:'none'});
  const authority=await db.from('benchmark_native_spending_approvals').select('id,project_id').eq('owner_id',principal).eq('task_id',taskId).limit(1).returns<{id:string;project_id:string|null}>();
  if(authority.error)throw Error('Task authority unavailable');
  // Under the owner's standing authorization the plans of this project are committed by the server itself:
  // there is nothing to review or decide here, and this polling prepares no proposal.
  const covered=authority.data?.[0]?.project_id;
  if(covered&&await standingAuthorization(db as unknown as StandingDb,principal,covered))return reply({state:'none',taskId});
  if(!authority.data?.length){
   const offer=await db.rpc<LifecycleOffer>('developer_prepare_initial',{p_owner:principal,p_task:taskId});
   if(offer.error||!offer.data)return reply({state:'evidence_required',error:'Original native authority needs verified ownership, unused native history, pricing and sufficient protected allocation.'},409);
   const decision=await db.from('benchmark_lifecycle_decisions').select('*').eq('proposal_id',offer.data.id).maybeSingle<LifecycleDecision>();
   if(decision.error)throw Error('Original decision unavailable');
   return reply({state:decision.data?.decision??'pending',taskId,proposal:{...offer.data.proposal,id:offer.data.id},decision:decision.data});
  }
  let result=await db.from('benchmark_lifecycle_proposals').select('*').eq('owner_id',principal).eq('task_id',taskId).order('created_at',{ascending:false}).limit(1).returns<LifecycleOffer>();
  if(result.error)throw Error('Proposal records unavailable');
  const task=await db.from('agent_tasks').select('status,external').eq('id',taskId).maybeSingle<{status:string;external?:{receipt?:{outcome?:string;run_id?:string|number}}}>();
  if(task.error)throw Error('Task state unavailable');
  // The failed manager makes the generic snapshot intentionally ineligible.
  // Only the exact commissioned retained run can enter the separate proof
  // and offer path. Existing retained offers (including decisions) are
  // never replaced by generic owner polling or refreshed into a new grant.
  const runId=String(task.data?.external?.receipt?.run_id);
  const retainedRun=taskId==='1801a8de-17d4-4707-a0d8-de22cc98cd0c'&&
   task.data?.status==='blocked'&&task.data.external?.receipt?.outcome==='BLOCKED'&&
   ['47674797391','47856811505'].includes(runId);
  const sameRetainedRun=retainedOffer(result.data?.[0])&&(result.data?.[0]?.checkpoint.latestFailure as {runId?:unknown}|undefined)?.runId===runId;
  if(retainedRun&&sameRetainedRun&&Date.parse(result.data![0].expires_at)<=Date.now()){
   const prior=await db.from('benchmark_lifecycle_decisions').select('decision').eq('proposal_id',result.data![0].id).maybeSingle<{decision:string}>();
   if(prior.error)throw Error('Retained decision unavailable');
   if(!prior.data){const prepared=await prepareRetainedNativeOwnerProposal(principal,taskId);result={data:[prepared.offer],error:null};}
  }
  if(retainedRun&&!sameRetainedRun){
   const prepared=await prepareRetainedNativeOwnerProposal(principal,taskId);
   result={data:[prepared.offer],error:null};
  }else if(!retainedOffer(result.data?.[0])&&((task.data?.status==='blocked'&&((result.data?.[0]?.proposal as {version?:string}|undefined)?.version!=='ordinary-native-authorization-v1'||task.data.external?.receipt?.outcome==='BLOCKED'))||
     (task.data?.status==='dispatching'&&task.data.external?.receipt?.outcome==='BLOCKED'))){
   const current=await db.rpc<LifecycleSnapshot>('benchmark_lifecycle_snapshot',{p_task:taskId});
   if(current.error||!current.data||current.data.ownerId!==principal)throw Error('Current authority unavailable');
   if((task.data.status==='blocked'||current.data?.expiredUnusedRenewal)&&(!result.data?.length||request.nextUrl.searchParams.get('refresh')==='true'||current.data?.snapshotHash!==result.data[0].snapshot_hash||Date.parse(result.data[0].expires_at)<=Date.now())){
    const prepared=await prepareLifecycleOwnerProposal(taskId);
    if('offer' in prepared&&prepared.offer)result={data:[prepared.offer],error:null};
    else if(!result.data?.length)return reply({...prepared,taskId});
   }
  }
  const offer=result.data?.[0];if(!offer)return reply({state:'none',taskId});
  const decision=await db.from('benchmark_lifecycle_decisions').select('*').eq('proposal_id',offer.id).maybeSingle<LifecycleDecision>();
  if(decision.error)throw Error('Decision unavailable');
  if(decision.data){
   let state:string=decision.data.decision;
   if(state==='approved'){
    const grants=await db.from('benchmark_execution_grants').select('id').eq(decision.data.developer_approval_id?'developer_approval_id':'continuation_id',decision.data.developer_approval_id??decision.data.continuation_id).limit(1).returns<{id:string}>();
    const task=await db.from('agent_tasks').select('status').eq('id',taskId).maybeSingle<{status:string}>();
    if(task.data?.status==='blocked'&&grants.data?.length)state='continuation_failed';
    else if(grants.data?.length)state='resumed';
    if(decision.data.developer_approval_id){const authority=await db.from('benchmark_native_spending_approvals').select('deadline,revoked_at').eq('id',decision.data.developer_approval_id).eq('owner_id',principal).maybeSingle<{deadline:string;revoked_at:string|null}>();if(authority.error||!authority.data)throw Error('Committed ordinary authority unavailable');if(authority.data.revoked_at)state='admission_denied';else if(Date.parse(authority.data.deadline)<=Date.now())state='expired';}
   }
   return reply({state,taskId,proposal:offer.proposal,decision:decision.data});
  }
  let state=Date.parse(offer.expires_at)<=Date.now()?'expired':'pending';
  if(state==='pending'){
   if(retainedOffer(offer)){
    try{await recheckRetainedOffer(principal,offer,await retainedOfferBinding(db,offer));}
    catch(error){if(!(error instanceof RetainedEvidenceChanged))throw error;state='stale';}
   }else{
    const current=await db.rpc<LifecycleSnapshot>('benchmark_lifecycle_snapshot',{p_task:taskId});
    if(current.error||!current.data)throw Error('Current authority unavailable');
    if(current.data.snapshotHash!==offer.snapshot_hash)state='stale';
   }
  }
  return reply({state,taskId,proposal:offer.proposal});
 }catch{return reply({error:'Resource approval evidence is unavailable. Saved work and spending authority are unchanged.',state:'evidence_required'},409);}
}
export async function POST(request:NextRequest){
 try{
  const principal=await owner(request);if(!principal)return reply({error:'Authenticated owner required.'},403);
  if(request.headers.get('origin')!==config.productionUrl)return reply({error:'Approve from the Katie production application.'},403);
  const parsed=input.safeParse(await request.json());if(!parsed.success)return reply({error:'Exact proposal and explicit decision required.'},400);
  const {taskId,proposalId,decision}=parsed.data,db=getSupabaseAdminClient();
  if(taskId===TASK4A)return reply({error:'Task 4A requires its separate post-paid owner approval; generic amendments are disabled.'},409);
  const saved=await db.from('benchmark_lifecycle_proposals').select('*').eq('id',proposalId).eq('owner_id',principal).eq('task_id',taskId).maybeSingle<LifecycleOffer>();
  if(saved.error||!saved.data)return reply({error:'Proposal ownership denied.'},403);
  const prior=await db.from('benchmark_lifecycle_decisions').select('*').eq('proposal_id',proposalId).maybeSingle<LifecycleDecision>();
  if(prior.error)throw Error('Decision unavailable');
  if(prior.data){if(prior.data.decision!==decision)return reply({error:'Proposal already decided.'},409);return reply({state:decision,decision:prior.data});}
  if(Date.parse(saved.data.expires_at)<=Date.now())return reply({error:'Proposal expired. Review a refreshed proposal.',state:'expired'},409);
  if((saved.data.proposal as {version:string}).version==='ordinary-native-authorization-v1'){
   const committed=await db.rpc('developer_decide_initial',{p_owner:principal,p_task:taskId,p_proposal:proposalId,p_decision:decision});
   if(committed.error)return reply({error:'Original authority proposal expired or changed. Refresh before deciding.',state:'stale'},409);
   return reply({state:decision,decision:committed.data});
  }
  if(retainedOffer(saved.data)){
   const binding=await retainedOfferBinding(db,saved.data);
   let checkpoint:Record<string,unknown>|null=null;
   if(decision==='approved'){
    try{checkpoint=await recheckRetainedOffer(principal,saved.data,binding);}
    catch(error){
     if(!(error instanceof RetainedEvidenceChanged))throw error;
     return reply({error:'Pricing, checkpoint, accounting or authority evidence changed. Review a fresh proposal.',state:'stale'},409);
    }
   }
   const release=decision==='approved'?await qualifiedOrdinaryDevelopmentRelease():null;
   if(decision==='approved'&&!release)return reply({error:'The deployed amendment runtime is not qualified.'},409);
   const committed=await db.rpc('project_retained_wip_decide',{p_owner:principal,p_task:taskId,p_job:binding.jobId,p_package:binding.packageId,p_proposal:proposalId,p_decision:decision,p_release:release,p_checkpoint:checkpoint});
   if(committed.error)return reply({error:'Retained proposal expired or its authority changed. Refresh before deciding.',state:'stale'},409);
   return reply(committed.data);
  }
  if(decision==='approved'){
   const evidence=await authenticatedLifecycleCheckpoint(taskId);
   if(evidence.snapshot.ownerId!==principal||evidence.snapshot.snapshotHash!==saved.data.snapshot_hash||digest(evidence.checkpoint)!==digest(saved.data.checkpoint))
    return reply({error:'Task, accounting or latest checkpoint changed. Refresh the proposal.',state:'stale'},409);
  }
  const ordinary=await db.from('benchmark_native_spending_approvals').select('id').eq('task_id',taskId).is('trial_id',null).limit(1).returns<{id:string}>();if(ordinary.error)throw Error('Authority kind unavailable');
  const release=decision==='approved'?await (ordinary.data?.length?qualifiedOrdinaryDevelopmentRelease:qualifiedDevelopmentAmendmentRelease)():null;if(decision==='approved'&&!release)return reply({error:'The deployed amendment runtime is not qualified.'},409);
  const committed=await db.rpc('benchmark_lifecycle_decide',{p_owner:principal,p_task:taskId,p_proposal:proposalId,p_decision:decision,p_release:release});
  if(committed.error)return reply({error:'The proposal became stale, expired, or its authority is unavailable. Refresh before deciding again.',state:'stale'},409);
  return reply(committed.data);
 }catch{return reply({error:'Decision could not be confirmed. Refresh status before retrying; do not assume authorization succeeded.'},503);}
}
