import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';

test('research capacity offer requires explicit owner context and delegates calculation to native saved state',async()=>{
 const owner=randomUUID(),project={id:randomUUID(),phase:'research',status:'blocked',organization_version:1};
 let calls=0;const offer={kind:'bounded_execution_capacity',scopeHash:'a'.repeat(64),proposedCeiling:1894000};
 const {recoveryResourceProposal}=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>({rpc:async(name,args)=>{
  calls++;assert.equal(name,'project_research_resource_offer');assert.equal(args.p_owner,owner);assert.equal(args.p_project,project.id);return {data:offer,error:null};
 }})}})('@/lib/projects/recovery-budget');
 assert.equal(await recoveryResourceProposal(project),null);assert.equal(calls,0);
 assert.deepEqual(JSON.parse(JSON.stringify(await recoveryResourceProposal(project,owner))),{...offer,state:'estimated'});
 assert.equal(calls,1);
});

test('existing resource PATCH requires owner, exact current terms and production release before native renewal',async t=>{
 const keys=['VERCEL_ENV','VERCEL_GIT_COMMIT_SHA','KATIE_OWNER_AUTH_USER_ID'];
 const previous=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 t.after(()=>{for(const k of keys){if(previous[k]===undefined)delete process.env[k];else process.env[k]=previous[k];}});
 const owner=randomUUID(),actor=randomUUID(),chat=randomUUID(),id=randomUUID(),hash='a'.repeat(64),release='b'.repeat(40);
 Object.assign(process.env,{VERCEL_ENV:'production',VERCEL_GIT_COMMIT_SHA:release,KATIE_OWNER_AUTH_USER_ID:owner});
 let authenticated=false,writes=[];const project={id,actor_id:actor,chat_id:chat,phase:'research',status:'blocked',token_allowance:600000,max_missions:64};
 const proposal={state:'estimated',kind:'bounded_execution_capacity',needsAuthorization:true,scopeHash:hash,proposedCeiling:1894000,proposedMaxMissions:64};
 const {PATCH}=modules({
  'next/server':{NextResponse:{json:(body,options)=>Response.json(body,options)}},
  '@/lib/projects/owner-authorization':{verifiedProjectOwnerSession:async()=>authenticated},
  '@/lib/data/persistence-store':{getChatById:async()=>({actorId:actor}),getMessages:async()=>[]},
  '@/lib/projects/store':{projectForChat:async()=>project,projectRpc:async(name,args)=>{writes.push({name,args});return {status:'running'};}},
  '@/lib/projects/recovery-budget':{recoveryResourceProposal:async(p,who)=>{assert.equal(p.id,id);assert.equal(who,owner);return proposal;}},
  '@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>{throw Error('Legacy mutation must not receive research renewal');}},
 })('@/app/api/projects/route');
 const request=(patch={})=>new Request('https://katie.test/api/projects',{method:'PATCH',body:JSON.stringify({actorId:actor,chatId:chat,scopeHash:hash,authorizedCeiling:1894000,renewalHours:48,...patch})});
 assert.equal((await PATCH(request())).status,403);assert.equal(writes.length,0);authenticated=true;
 for(const patch of [{scopeHash:'c'.repeat(64)},{authorizedCeiling:600000},{renewalHours:24},{actorId:randomUUID()}])assert.notEqual((await PATCH(request(patch))).status,200);
 assert.equal(writes.length,0);
 process.env.VERCEL_ENV='preview';assert.equal((await PATCH(request())).status,409);assert.equal(writes.length,0);
 process.env.VERCEL_ENV='production';delete process.env.VERCEL_GIT_COMMIT_SHA;assert.equal((await PATCH(request())).status,409);
 process.env.VERCEL_GIT_COMMIT_SHA=release;
 assert.equal((await PATCH(request())).status,200);assert.equal(writes.length,1);
 assert.equal(writes[0].name,'project_authorize_research_resources');
 assert.deepEqual({...writes[0].args,p_approval:undefined},{p_owner:owner,p_project:id,p_hash:hash,p_ceiling:1894000,p_hours:48,p_approval:undefined,p_release:release});
 assert.match(writes[0].args.p_approval,/^[0-9a-f-]{36}$/);
});
