import {createHash} from 'node:crypto';
import {getSupabaseAdminClient} from '@/lib/data/supabase/admin';
import {estimateProjectResources} from './resource-forecast.mjs';
import {validateProjectPlan} from './contract';
import {loadSpecificationRecovery,specificationProjectAdmission} from './specification-recovery';
import type {Project} from './store';
import {standingDecidesProject,type StandingDb} from './standing-authorization';

type Usage={actual_tokens:number|null;reserved_tokens:number|null;project_kind:string};
const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
export async function recoveryResourceProposal(p:Project,ownerId?:string) {
 if(p.phase==='research'&&['blocked','failed'].includes(p.status)&&p.organization_version===1&&ownerId){
  const {data,error}=await getSupabaseAdminClient().rpc('project_research_resource_offer',{p_owner:ownerId,p_project:p.id});
  if(error)throw Error('Cannot read authenticated research capacity offer');
  const offer=data as {kind:'bounded_execution_capacity';scopeHash:string;used:number;authorized:number;remaining:number;expectedAdditional:number;upperAdditional:number;proposedCeiling:number;proposedMaxMissions:number;needsAuthorization:boolean;codingJobs:number;dollarCeilingMicrousd:number;priorDeadline:string;forecast:{rationale:string;totals:{lowerTokens:number;expectedTokens:number;upperTokens:number}}}|null;
  return offer?{...offer,state:'estimated' as const}:null;
 }
 if(p.status!=='blocked'||p.phase!=='specification'||p.approved_hash) return null;
 const db=getSupabaseAdminClient();
 const {data:missions,error:me}=await db.from('agent_missions').select('actual_tokens,reserved_tokens,project_kind').eq('project_id',p.id).returns<Usage>();
 if(me)throw Error('Cannot read historical resource usage');
 const used=(missions??[]).reduce((sum,m)=>sum+Math.max(m.actual_tokens??0,m.reserved_tokens??0),0);
 const {data:drafts,error:de}=await db.from('project_runs').select('mission_id').eq('project_id',p.id).eq('kind','specification').order('created_at',{ascending:false}).limit(10).returns<{mission_id:string}>();
 if(de)throw Error('Cannot read saved specification lineage');
 let spec=p.spec;
 if(!spec){
  const recovery=await loadSpecificationRecovery(p.id,(drafts??[]).map(r=>({...r,kind:'specification'})),`ORIGINAL USER OUTCOME (must remain authoritative):\n${p.objective}\n${p.clarifications}`);
  if(recovery.checkpoint)spec=validateProjectPlan(JSON.parse(recovery.checkpoint.text));
 }
 // The developer must not invent a financial estimate from an invalid specification.
 if(!spec)return {state:'needs_specialist_estimate' as const,used,authorized:p.token_allowance,remaining:Math.max(0,p.token_allowance-used),reason:'No validated, source-grounded specification for resource planning'};
 const forecast=estimateProjectResources(spec,p.objective+' '+p.clarifications);
 // Forecast remaining scope independently; prior usage is not an estimate of future cost.
 const pending=Math.max(forecast.totals.upperTokens,specificationProjectAdmission(true,spec.milestones.length).requiredTokens);
 const expected=forecast.totals.expectedTokens;
 const ceiling=Math.ceil((used+pending)/1000)*1000;
 const scopeHash=hash(JSON.stringify({projectId:p.id,missionId:p.active_mission_id,used,authorized:p.token_allowance,scope:spec,forecast:forecast.totals}));
 const needsAuthorization=ceiling>p.token_allowance || new Date(p.deadline).getTime()<=Date.now()+30*60*1000 || (missions?.length??0)>=p.max_missions-1;
 return {state:'estimated' as const,used,authorized:p.token_allowance,remaining:Math.max(0,p.token_allowance-used),expectedAdditional:expected,upperAdditional:pending,proposedCeiling:Math.max(p.token_allowance,ceiling),priorMissionCount:missions?.length??0,proposedMaxMissions:Math.max(p.max_missions,(missions?.length??0)+Math.max(3,spec.milestones.length*2+2)),forecast,scopeHash,needsAuthorization,authorizationSource:p.budget_authorization_source??'legacy_default'};
}

export async function announceBlockedRecoveryResources(p:Project){
 // A covered project's owner is not asked for spending approval (see CLAUDE.md, standing directives).
 if(await standingDecidesProject(getSupabaseAdminClient() as unknown as StandingDb,p))return false;
 const proposal=await recoveryResourceProposal(p);
 if(!proposal||proposal.state!=='estimated'||!proposal.needsAuthorization)return false;
 const db=getSupabaseAdminClient();
 // A completed authorization must not suppress a later request for new resources.
 const {data:events,error:pe}=await db.from('project_events').select('event,created_at')
   .eq('project_id',p.id).in('event',['developer_resource_approval_requested','resource_authorization'])
   .order('created_at',{ascending:false}).limit(100)
   .returns<{event:string;created_at:string}>();
 if(pe)throw Error('Cannot inspect prior developer resource approval request');
 const recent=events??[];
 const latestApproval=recent.find(e=>e.event==='resource_authorization');
 const pending=recent.some(e=>e.event==='developer_resource_approval_requested'
   && (!latestApproval || new Date(e.created_at).getTime()>new Date(latestApproval.created_at).getTime()));
 if(pending)return false;
 const {error}=await db.from('project_events').insert({project_id:p.id,event:'developer_resource_approval_requested',
  data:{scopeHash:proposal.scopeHash,used:proposal.used,authorized:p.token_allowance,
   expectedAdditional:proposal.expectedAdditional,upperAdditional:proposal.upperAdditional,
   proposedCeiling:proposal.proposedCeiling,proposedMaxMissions:proposal.proposedMaxMissions,
   originalDeadline:p.deadline,reason:'Saved-state recovery requires owner resource authorization'}}); 
 if(error)throw Error('Cannot save developer resource approval request');
 await db.rpc('project_publish',{p_id:p.id,p_text:'Developer Orchestrator recovered the saved work and prepared a resource estimate. Additional spending approval is required in the project before resuming. Existing charges and artifacts are preserved.'});
 return true;
}
