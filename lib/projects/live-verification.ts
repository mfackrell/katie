// The live checks of a definition of done, on the running production, one per scheduler tick. Results are stored as
// units of the deployed acceptance; the release decides with them (project_release_definition_guard).
import {createClient} from '@supabase/supabase-js';
import {createHash} from 'node:crypto';
import {SESSION_ACCESS_COOKIE} from '@/lib/standalone-accounting/auth';
import {LIVE_ENGINE_VERSION,LIVE_SCENARIO_MS,runLiveScenario,type LiveObservation} from '../../scripts/project-live-scenarios.mjs';
import {DEPLOYED_ACCEPTANCE_POLICY,type AcceptanceBinding,type AcceptanceStore,type StoredUnit} from './deployed-acceptance';
import type {DefinitionOfDone} from './definition-of-done';
import {productionAccess} from './preview';

export type LiveCheck={name:string;passed:boolean;detail:string;observed:LiveObservation[]};
export type LiveProgress=
 |{state:'complete';result:{hash:string;live:LiveCheck[]}}
 |{state:'pending'|'unavailable';reason:string|null;detail:string}
 |{state:'needs_owner'};
export type LiveDeps={store:AcceptanceStore;deadline:number;now?:()=>number;run?:typeof runLiveScenario;request?:typeof fetch;
 /** A short session of the owner for one check, or null while the owner has not allowed it. */
 session:()=>Promise<{cookies:Record<string,string>;end:()=>Promise<void>}|null>};

// A failed check runs a second time before it counts: one slow answer of a real service is no defect, two are.
const TRIES=2;
export async function advanceLiveChecks(target:{origin:string;headSha:string},definition:DefinitionOfDone,hash:string,projectId:string,deps:LiveDeps):Promise<LiveProgress>{
 const now=deps.now??Date.now,run=deps.run??runLiveScenario;
 const binding:AcceptanceBinding={projectId,purpose:'release_live',headSha:target.headSha,deploymentId:0,statusId:0,contractHash:hash,engineVersion:LIVE_ENGINE_VERSION};
 const rows=new Map((await deps.store.read(binding)).map(row=>[row.unit,row]));
 const unit=(i:number,n:number)=>`live:${i}:${n}`,stored=(i:number,n:number)=>{const row=rows.get(unit(i,n));return row?.status==='complete'?row.result as LiveCheck:null;};
 const verdict=(i:number)=>{for(let n=1;n<=TRIES;n++){const result=stored(i,n);if(!result)return null;if(result.passed||n===TRIES)return result;}return null;};
 const pending=()=>definition.live.map((scenario,i)=>({scenario,i})).filter(({i})=>!verdict(i));
 for(const {scenario,i} of pending()){
  const attempt=[1,2].find(n=>!stored(i,n))!,row:StoredUnit|undefined=rows.get(unit(i,attempt));
  if(row&&row.attempts>=DEPLOYED_ACCEPTANCE_POLICY.maxUnitAttempts)
   return{state:'unavailable',reason:row.reason,detail:`The live check ${JSON.stringify(scenario.name)} could not run after ${row.attempts} attempts: ${row.detail??''}`};
  if(deps.deadline-now()<LIVE_SCENARIO_MS)return{state:'pending',reason:null,detail:progress()};
  const session=scenario.signedIn?await deps.session():undefined;
  if(session===null)return{state:'needs_owner'};
  try{
   const {origin,cookies}=await productionAccess(target.origin,deps.request);
   const token=createHash('sha256').update([hash,target.headSha,i,attempt,row?.attempts??0].join(':')).digest('hex').slice(0,10);
   const result=await run(scenario,origin,{deadline:deps.deadline,run:token,cookies,session:session?.cookies,
    // The single-process browser died here before: the next attempt runs it as separate processes.
    separate:row?.reason==='browser'});
   rows.set(unit(i,attempt),await deps.store.store(binding,result.status==='complete'
    ?{unit:unit(i,attempt),status:'complete',result:{name:scenario.name,passed:result.passed,detail:result.detail,observed:result.observed}}
    :{unit:unit(i,attempt),status:'inconclusive',reason:result.reason,detail:result.detail.slice(0,600)}));
   // The next browser on this machine would die as well and use up an attempt of its check.
   if(result.status!=='complete'&&result.reason==='browser')break;
  }finally{await session?.end().catch(()=>{});}
 }
 if(pending().length)return{state:'pending',reason:null,detail:progress()};
 return{state:'complete',result:{hash,live:definition.live.map((_,i)=>verdict(i)!)}};
 function progress(){return `Checking the live product: ${definition.live.length-pending().length} of ${definition.live.length} checks are decided.`;}
}

/** A session of the owner made by the server for one check: no password, no message, ended right after it. The owner's
 * recorded permission (owner_live_check_grants) is read each time. */
export async function ownerCheckSession():Promise<{cookies:Record<string,string>;end:()=>Promise<void>}|null>{
 const owner=process.env.KATIE_OWNER_AUTH_USER_ID,url=process.env.NEXT_PUBLIC_SUPABASE_URL,key=process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,service=process.env.SUPABASE_SERVICE_ROLE_KEY;
 if(!owner||!url||!key||!service)throw Error('Owner check session is not configured');
 const options={auth:{autoRefreshToken:false,persistSession:false,detectSessionInUrl:false},global:{fetch:(input:RequestInfo|URL,init?:RequestInit)=>fetch(input,{...init,signal:AbortSignal.timeout(10_000),redirect:'error' as const})}};
 const admin=createClient(url,service,options);
 const {data:grant,error:unread}=await admin.from('owner_live_check_grants').select('id').eq('owner_id',owner).is('revoked_at',null).limit(1);
 if(unread)throw Error('Owner check permission could not be read');
 if(!grant?.length)return null;
 const user=await admin.auth.admin.getUserById(owner);
 if(user.error||!user.data.user?.email)throw Error('Owner check session unavailable');
 const link=await admin.auth.admin.generateLink({type:'magiclink',email:user.data.user.email});
 if(link.error||!link.data.properties?.hashed_token)throw Error('Owner check session unavailable');
 const session=await createClient(url,key,options).auth.verifyOtp({token_hash:link.data.properties.hashed_token,type:'magiclink'});
 const token=session.data.session?.access_token;
 if(session.error||!token||session.data.user?.id!==owner)throw Error('Owner check session unavailable');
 return{cookies:{[SESSION_ACCESS_COOKIE]:token},end:async()=>{await admin.auth.admin.signOut(token,'local');}};
}
