import {reconcileExecutiveFinance} from '@/lib/executive/autonomous';
import {reconcileExecutiveManagement} from '@/lib/executive/general';
import {runRecoveryBatch} from '@/lib/recovery/worker';
import {runProjectBatch,runProjectSteps} from '@/lib/projects/worker';
import {releaseProductionOrigin} from '@/lib/projects/release';
import { after,NextRequest,NextResponse } from 'next/server';
import { assertCronAuth } from '@/lib/runpod/durable-results';
import { runMissionBatch } from '@/lib/missions/worker';
import { runOneSavedImageReplay } from '@/lib/chat/one-time-image-replay';
export const dynamic='force-dynamic';
// As long as the longest lease of a step (claim_mission_work_release_epoch). A step ends two minutes before its lease.
export const maxDuration=720;
// What a finished step has made due starts at once, in an invocation of its own that has the whole time for it, through the same
// leases, claims and limits. Nothing depends on it: whatever it does not reach starts with the next minute of the schedule.
// The hosting asks every visitor of this address to sign in, also this server itself, which has its pass for that.
async function startNext(){
 const origin=process.env.VERCEL_ENV==='production'?releaseProductionOrigin(process.env):null;
 if(!origin||!process.env.CRON_SECRET)return;
 const pass=process.env.PROJECT_PREVIEW_BYPASS_SECRET;
 try{
  const response=await fetch(origin+'/api/internal/missions/run?next=1',{headers:{authorization:'Bearer '+process.env.CRON_SECRET,...(pass?{'x-vercel-protection-bypass':pass}:{})},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10_000)});
  if(!response.ok)console.warn('[Missions] The next step waits for the schedule',{status:response.status});
 }catch(error){console.warn('[Missions] The next step waits for the schedule',error instanceof Error?error.name:'unknown');}
}
async function runNext(){
 // The project's own steps come first: they start the mission whose step can then be claimed, and the next coding run.
 await runProjectSteps().catch(error=>console.error('[Projects] Next pass failed',error instanceof Error?error.message:'Unknown error'));
 await runMissionBatch(undefined,startNext).catch(error=>console.error('[Missions] Next step failed',error instanceof Error?error.message:'Unknown error'));
}
export async function GET(request:NextRequest){
 if(!assertCronAuth(request))return NextResponse.json({error:'unauthorized'},{status:401});
 if(new URL(request.url).searchParams.has('next')){after(runNext);return NextResponse.json({accepted:true},{status:202,headers:{'Cache-Control':'no-store'}});}
 // The platform may end this invocation as soon as it has answered, and a step may think for minutes. The answer waits for
 // every part, also when one of them has failed.
 try{const parts=[runProjectBatch(startNext),runMissionBatch(undefined,startNext),
  runRecoveryBatch().catch(error=>{console.error('[Recovery] Supervisor failed',error instanceof Error?error.message:'Unknown error');return{status:'unavailable',discovered:0};})] as const;
  await Promise.allSettled(parts);
  const [projects,missions,recovery]=await Promise.all(parts);
  const executive=await reconcileExecutiveFinance().catch(error=>{console.error('[Executive] Reconcile failed',error);return{verified:0,blocked:0};});
  const executiveManagement=await reconcileExecutiveManagement().catch(error=>{console.error('[Executive] Management reconciliation failed',error);return{completed:0,blocked:0,working:0};});
  const imageReplay = await runOneSavedImageReplay().catch(error=>{console.error('[ImageReplay] worker unavailable', error instanceof Error?error.message:'Unknown error');return{status:'unavailable'};});
  return NextResponse.json({...missions,projects,recovery,executive,executiveManagement,imageReplay},{headers:{'Cache-Control':'no-store'}});}
 catch(error){console.error('[Missions] Background dispatcher failed',error);return NextResponse.json({error:'Mission dispatcher unavailable'},{status:503});}
}
