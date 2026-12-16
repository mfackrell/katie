import {createHash} from 'node:crypto';
import {getSupabaseAdminClient} from '@/lib/data/supabase/admin';
import {saveMessage} from '@/lib/data/persistence-store';
import {delegationReplyId} from './delivery';

// Only explicit, standalone financial-analysis objectives enter the pilot.
// Registry capabilities are authoritative; never route software or external writes.
export function financeDelegationIntent(message:string){
 const text=message.trim();
 if(text.length<35||text.length>7000)return false;
 if(!/^(?:please\s+)?(?:analy[sz]e|assess|evaluate|review|prepare\s+(?:a\s+)?(?:financial|cfo)|provide\s+(?:a\s+)?(?:financial|cfo))\b/i.test(text))return false;
 if(!/\b(?:financial|finance|revenue|gross margin|operating margin|profitability|cash flow|income statement|balance sheet|quarterly performance)\b/i.test(text))return false;
 if(/\b(?:create|build|modify|deploy|merge|delete|publish|send|email|purchase|transfer|pay|post|update records|change the database)\b/i.test(text))return false;
 return true;
}
function missionId(key:string){
 const hex=createHash('sha256').update('executive-finance-mission:'+key).digest('hex');
 return [hex.slice(0,8),hex.slice(8,12),'4'+hex.slice(13,16),'8'+hex.slice(17,20),hex.slice(20,32)].join('-');
}
export async function startExecutiveFinance(input:{actorId:string;chatId:string;message:string;requestId:string}):Promise<string|null>{
 if(!financeDelegationIntent(input.message))return null;
 const db=getSupabaseAdminClient(),requestKey='exec-finance-'+createHash('sha256').update(input.requestId).digest('hex').slice(0,40);
 const {data:existing,error:existingError}=await db.from('executive_delegations').select('id,mission_id,status').eq('actor_id',input.actorId).eq('chat_id',input.chatId).eq('request_key',requestKey).maybeSingle();
 if(existingError)throw Error('Executive request history unavailable');
 if(existing){const row=existing as {id:string;status:string};return 'Finance assignment already recorded. Delegation '+row.id+'; status '+row.status+'.';}
 const {data:matches,error:registryError}=await db.from('executive_orchestrators').select('slug,id,capabilities').eq('actor_id',input.actorId).eq('status','active').order('slug',{ascending:true}).limit(100);
 if(registryError)throw Error('Executive specialist registry unavailable');
 const finance=(matches as Array<{id:string;slug:string;capabilities:string[]}>|null)?.find(x=>x.capabilities.includes('financial_analysis'));
 if(!finance)return null; // Ordinary Katie remains responsible if no verified specialist exists.
 const {data:agents,error:agentError}=await db.from('managed_agents').select('id,config').eq('archived',false).limit(100);
 if(agentError)throw Error('Executive worker inventory unavailable');
 const team=agents as Array<{id:string;config:{name?:string}}>|null;
 const leader=team?.find(a=>a.config?.name==='Mission Lead');
 const analyst=team?.find(a=>a.config?.name==='Analysis Agent');
 if(!leader||!analyst)throw Error('Verified finance mission workers unavailable');
 const deadline=new Date(Date.now()+40*60000).toISOString(),id=missionId(requestKey);
 const success=['Calculate accurately using only supplied evidence','Give actionable CFO analysis and label assumptions','Pass independent saved mission review'];
 const {data:delegation,error:delegationError}=await db.rpc<{id:string}>('propose_executive_delegation',{
  p_actor:input.actorId,p_chat:input.chatId,p_slug:finance.slug,p_request:requestKey,
  p_objective:input.message,p_capability:'financial_analysis',p_success:success,p_budget:60000,p_deadline:deadline
 });
 const delegationRow=delegation as {id:string}|null;
 if(delegationError||!delegationRow?.id)throw Error('Executive delegation creation failed');
 const {error:missionError}=await db.rpc('create_mission',{p_id:id,p_objective:input.message,p_agents:[leader.id,analyst.id],p_minutes:30,p_repository:null});
 if(missionError)throw Error('Finance mission creation failed: '+missionError.message.slice(0,150));
 const {error:linkError}=await db.from('executive_delegations').eq('id',delegationRow.id).eq('status','proposed').update({mission_id:id});
 if(linkError)throw Error('Finance mission linkage failed');
 const {error:startError}=await db.rpc('control_mission',{p_id:id,p_action:'start',p_job:null});
 if(startError)throw Error('Finance mission start failed');
 for(const action of ['accept','start']){
  const {data,error}=await db.rpc<{status:string}>('transition_executive_delegation',{p_id:delegationRow.id,p_actor:input.actorId,p_chat:input.chatId,p_action:action,p_evidence:{}});
  if(error||!data)throw Error('Executive delegation transition failed: '+action);
 }
 return 'I delegated this financial analysis to Finance. Katie is executing it through the saved mission worker with independent review. I will post the reviewed result in this conversation when finished. Delegation: '+delegationRow.id+'.';
}


/** Executive delegates repository work to the existing, approval-gated development worker. */
export function developmentDelegationIntent(message:string){
 const text=message.trim();
 if(text.length>7000)return false;
 const cue=/^(?:please\s+)?(?:delegate\s+(?:this\s+)?(?:software\s+)?development|have\s+(?:the\s+)?(?:software\s+)?development\s+(?:orchestrator|agent)\s+(?:build|fix|implement|update|develop)|executive\s*:\s*(?:build|fix|implement|update))\b/i.exec(text);
 if(!cue)return false;
 const objective=text.slice(cue[0].length).replace(/^[\s.,!?:;\-]+|[\s.,!?:;\-]+$/g,'').replace(/^to\s+/i,'').trim();
 const words=objective.match(/[a-z]{2,}/gi)??[];
 return words.length>=2&&objective.length>=8;
}
export async function startExecutiveDevelopment(input:{actorId:string;chatId:string;message:string;requestId:string;activeRepoId?:string|null}):Promise<string|null>{
 if(!developmentDelegationIntent(input.message))return null;
 if(!input.activeRepoId)return 'Select a connected repository before delegating software changes to Development.';
 const db=getSupabaseAdminClient();
 const requestKey='exec-dev-'+createHash('sha256').update(input.requestId).digest('hex').slice(0,40);
 const {data:existing,error:existingError}=await db.from('executive_delegations').select('id,status').eq('actor_id',input.actorId).eq('chat_id',input.chatId).eq('request_key',requestKey).maybeSingle<{id:string;status:string}>();
 if(existingError)throw Error('Development delegation lookup failed');
 if(existing)return 'Development delegation '+existing.id+' already exists; status '+existing.status+'.';
 const {data:registry,error:registryError}=await db.from('executive_orchestrators').select('slug,capabilities').eq('actor_id',input.actorId).eq('status','active').limit(100).returns<{slug:string;capabilities:string[]}>();
 if(registryError)throw Error('Executive development registry unavailable');
 const specialist=registry?.find(r=>r.capabilities.includes('repository_maintenance')&&r.capabilities.includes('web_application_delivery'));
 if(!specialist)return 'An active development specialist with repository authority is not registered.';
 const {data:repo,error:repoError}=await db.from('repo_sync_runs').select('id,repository_full_name').eq('id',input.activeRepoId).maybeSingle<{id:string;repository_full_name:string}>();
 if(repoError||!repo||!repo.repository_full_name.includes('/'))return 'The selected repository is not a verified connected repository.';
 const {data:workers,error:workerError}=await db.from('managed_agents').select('id,config').eq('archived',false).limit(100).returns<{id:string;config:{name?:string;development?:boolean}}>();
 if(workerError)throw Error('Development worker inventory unavailable');
 const leader=workers?.find(a=>a.config?.name==='Mission Lead');
 const developer=workers?.find(a=>a.config?.name==='Development Agent'&&a.config?.development===true);
 if(!leader||!developer)return 'Verified development workers are unavailable; no write was started.';
 const id=missionId(requestKey),deadline=new Date(Date.now()+3*60*60000).toISOString();
 const objective=input.message+'\\nCONNECTED REPOSITORY: '+repo.repository_full_name+'\\nDevelopment must use its existing GitHub issue, draft PR, checks, and independent review. Do not auto-merge or deploy without the existing release authorization.';
 const {data:delegation,error:delegateError}=await db.rpc<{id:string}>('propose_executive_delegation',{p_actor:input.actorId,p_chat:input.chatId,p_slug:specialist.slug,p_request:requestKey,p_objective:objective,p_capability:'repository_maintenance',p_success:['Deliver reviewed implementation evidence from the connected repository','Produce an independently checked draft PR or a truthful blocker','Do not bypass existing approval gates'],p_budget:60000,p_deadline:deadline});
 if(delegateError||!delegation?.id)throw Error('Executive development proposal failed');
 const {error:missionError}=await db.rpc('create_mission',{p_id:id,p_objective:objective,p_agents:[leader.id,developer.id],p_minutes:120,p_repository:repo.id});
 if(missionError)throw Error('Development mission creation failed: '+missionError.message.slice(0,180));
 const {error:linkError}=await db.from('executive_delegations').eq('id',delegation.id).eq('status','proposed').update({mission_id:id});
 if(linkError)throw Error('Development mission link failed');
 const {error:startError}=await db.rpc('control_mission',{p_id:id,p_action:'start',p_job:null});
 if(startError)throw Error('Development mission could not start');
 for(const action of ['accept','start']){
  const {data,error}=await db.rpc<{status:string}>('transition_executive_delegation',{p_id:delegation.id,p_actor:input.actorId,p_chat:input.chatId,p_action:action,p_evidence:{}});
  if(error||!data)throw Error('Development transition failed: '+action);
 }
 return 'Executive delegated the repository work to Development using the existing review-gated GitHub workflow. I will deliver the checked draft PR or a blocker in this chat. Delegation: '+delegation.id+'.';
}

export async function reconcileExecutiveFinance(){
 const db=getSupabaseAdminClient();
 const {data:running,error}=await db.from('executive_delegations').select('id,actor_id,chat_id,mission_id,status,request_key,objective').in('status',['proposed','accepted','running','submitted','verified','cancelled']).order('updated_at',{ascending:false}).limit(100);
 if(error)throw Error('Executive reconciliation inventory unavailable');
 // Use the durable success receipt to skip verified, already-delivered
 // delegations. A missing receipt, legacy ID or failed batch read still takes
 // the original verification/recovery path. Never skip a live transition.
 const delivered=new Set<string>();
 const terminal=((running??[]) as Array<{id:string;status:string;mission_id:string|null}>)
   .filter(d=>d.status==='verified'||d.status==='cancelled');
 const finished=terminal.map(d=>delegationReplyId(d.id,d.status==='verified'));
 if(finished.length){
  const receipts=await db.from('messages').select('id').in('id',finished).returns<{id:string}>();
  if(!receipts.error)for(const m of receipts.data??[])delivered.add(m.id);
 }
 // A delivered blocker alone is insufficient. A formerly blocked mission
 // may now have a passing review and still need a separate success reply.
 // Only skip a receipt with a matching, currently blocked mission. Missing
 // rows and batch errors retain the original per-delegation recovery path.
 const blockedMissions=new Set<string>();
 const priorBlockers=terminal.flatMap(d=>d.status==='cancelled'&&d.mission_id&&delivered.has(delegationReplyId(d.id))?[d.mission_id]:[]);
 if(priorBlockers.length){
  const linked=await db.from('agent_missions').select('id,status').in('id',[...new Set(priorBlockers)]).returns<{id:string;status:string}>();
  if(!linked.error)for(const m of linked.data??[])if(m.status==='blocked')blockedMissions.add(m.id);
 }
 let verified=0,blocked=0;
 for(const d of (running??[]) as Array<{id:string;actor_id:string;chat_id:string;mission_id:string|null;status:string;request_key:string;objective:string}>){
  if(!(d.request_key.startsWith('exec-finance-')||d.request_key.startsWith('exec-dev-')||d.request_key.startsWith('exec-specialist-task-'))||!d.mission_id)continue;
  if(d.status==='verified'&&delivered.has(delegationReplyId(d.id,true)))continue;
  if(d.status==='cancelled'&&blockedMissions.has(d.mission_id)&&delivered.has(delegationReplyId(d.id)))continue;
  const {data:mission,error:missionError}=await db.from('agent_missions').select('status,result,detail').eq('id',d.mission_id).maybeSingle();
  const missionRow=mission as {status:string;result:string|null;detail:string|null}|null;
  if(missionError||!missionRow)continue;
  // The authorized, linked mission may have started before the handoff's
  // accept/start writes were interrupted. Resume those writes, not a new job.
  if(d.status==='proposed'||d.status==='accepted'){
   if(missionRow.status==='draft'){
    const {error:startError}=await db.rpc('control_mission',{p_id:d.mission_id,p_action:'start',p_job:null});
    if(startError)continue;
    missionRow.status='running';
   }
   let resumed=true;
   for(const action of d.status==='proposed'?['accept','start']:['start']){
    const {data,error:transitionError}=await db.rpc<{status:string}>('transition_executive_delegation',{
     p_id:d.id,p_actor:d.actor_id,p_chat:d.chat_id,p_action:action,p_evidence:{}
    });
    if(transitionError||!data){resumed=false;break;}
    d.status=data.status;
   }
   if(!resumed)continue;
  }
  if(!['completed','blocked','failed','stopped'].includes(missionRow.status))continue;
  const {data:review,error:reviewError}=await db.from('mission_assignments').select('job_key,result,status').eq('mission_id',d.mission_id).eq('role','review').eq('status','completed').limit(20);
  if(reviewError)continue;
  const reviewRows=(review as Array<{job_key:string;result:{verdict?:string}|null}>|null)??[];
  const terminalReview=reviewRows.find(r=>r.job_key==='review_again')??reviewRows.find(r=>r.job_key==='review');
  const reviewPassed=terminalReview?.result?.verdict==='pass';
  const succeeded=missionRow.status==='completed'&&reviewPassed&&typeof missionRow.result==='string'&&missionRow.result.length>0;
  let releaseNote='';
  if(['running','submitted'].includes(d.status)&&succeeded){
   if(d.status==='running'){
    const {data:submitted,error:submitError}=await db.rpc<{status:string}>('transition_executive_delegation',{p_id:d.id,p_actor:d.actor_id,p_chat:d.chat_id,p_action:'submit',p_evidence:{deliverable:(missionRow.result??'').slice(0,16000),missionId:d.mission_id,independentReview:'mission-pass'}});
    if(submitError||submitted?.status!=='submitted')continue;
   }
   const {data:accepted,error:acceptError}=await db.rpc<{status:string}>('transition_executive_delegation',{p_id:d.id,p_actor:d.actor_id,p_chat:d.chat_id,p_action:'verify',p_evidence:{independentReview:'pass',missionId:d.mission_id}});
   if(acceptError||accepted?.status!=='verified')continue;
   verified++;
   if(d.request_key.startsWith('exec-dev-')){
    const {authorizedReleaseObjective,dispatchReviewedRelease}=await import('./release-control');
    if(authorizedReleaseObjective(d.objective)){
     try{
      await dispatchReviewedRelease({delegationId:d.id,missionId:d.mission_id});
      releaseNote='\\n\\nProduction release was explicitly authorized and dispatched to the separately gated, reviewed-commit release workflow. Deployment has not yet been verified.';
     }catch(error){
      const detail=error instanceof Error?error.message:'Release dispatch unavailable';
      releaseNote='\\n\\nRelease authorization was recorded, but deployment is blocked: '+detail+'. The reviewed draft PR remains available.';
     }
    }
   }
  }else if(d.status==='running'){
   // An incomplete or unreviewed mission can never be accepted.
   const {data:cancelled,error:cancelError}=await db.rpc<{status:string}>('transition_executive_delegation',{p_id:d.id,p_actor:d.actor_id,p_chat:d.chat_id,p_action:'cancel',p_evidence:{reason:'Mission did not pass independent review',missionId:d.mission_id}});
   if(cancelError||cancelled?.status!=='cancelled')continue;
   blocked++;
  }
  if(d.status==='verified'&&succeeded&&d.request_key.startsWith('exec-dev-')){
   const {authorizedReleaseObjective,dispatchReviewedRelease}=await import('./release-control');
   if(authorizedReleaseObjective(d.objective)){
    try{await dispatchReviewedRelease({delegationId:d.id,missionId:d.mission_id});}
    catch(error){console.error('[Executive] Release retry blocked',{delegationId:d.id,reason:error instanceof Error?error.message:'unknown'});}
   }
  }
  // Persist output after recording the transition, using a stable ID so cron
  // retries cannot generate duplicate final chat messages.
  const label=d.request_key.startsWith('exec-dev-')?'Development':d.request_key.startsWith('exec-specialist-task-')?'Specialist':'Finance';
  const output=succeeded?label+' completed and passed independent review.\n\n'+missionRow.result:label+' could not complete this assignment. '+(missionRow.detail??'Independent acceptance was not established.');
  try{
   const replyId=delegationReplyId(d.id,succeeded);
   if(succeeded){
    const {data:legacy,error}=await db.from('messages').select('content').eq('id',delegationReplyId(d.id)).maybeSingle<{content:string}>();
    if(error)throw error;
    if(legacy?.content?.startsWith(label+' completed and passed independent review.'))continue;
   }
   const {data:existingReply,error:messageLookupError}=await db.from('messages').select('id').eq('id',replyId).maybeSingle();
   if(messageLookupError)throw messageLookupError;
   if(!existingReply)await saveMessage(d.chat_id,{id:replyId,role:'assistant',content:output+releaseNote});
  }catch(e){console.error('[Executive] Chat handoff failed',{delegationId:d.id,error:e instanceof Error?e.message:'unknown'});}
 }
 const {reconcileSpecialistFactory}=await import('./factory-runtime');
 const factory=await reconcileSpecialistFactory();
 const {reconcileExecutiveReleases}=await import('./release-control');
 const release=await reconcileExecutiveReleases().catch(error=>{
  console.error('[Executive] Release verification unavailable',error instanceof Error?error.message:'Unknown');
  return {verified:0};
 });
 return {verified,blocked,activated:factory.activated,factoryBlocked:factory.blocked,releasesVerified:release.verified};
}
