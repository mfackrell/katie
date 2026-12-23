import {reconcileExecutiveFinance} from '@/lib/executive/autonomous';
import {reconcileExecutiveManagement} from '@/lib/executive/general';
import {runRecoveryBatch} from '@/lib/recovery/worker';
import {runProjectBatch} from '@/lib/projects/worker';
import { NextRequest,NextResponse } from 'next/server';
import { assertCronAuth } from '@/lib/runpod/durable-results';
import { runMissionBatch } from '@/lib/missions/worker';
import { runOneSavedImageReplay } from '@/lib/chat/one-time-image-replay';
export const dynamic='force-dynamic';
// As long as the longest lease of a step (claim_mission_work_release_epoch). A step ends two minutes before its lease.
export const maxDuration=720;
export async function GET(request:NextRequest){
 if(!assertCronAuth(request))return NextResponse.json({error:'unauthorized'},{status:401});
 // The platform may end this invocation as soon as it has answered, and a step may think for minutes. The answer waits for
 // every part, also when one of them has failed.
 try{const parts=[runProjectBatch(),runMissionBatch(),
  runRecoveryBatch().catch(error=>{console.error('[Recovery] Supervisor failed',error instanceof Error?error.message:'Unknown error');return{status:'unavailable',discovered:0};})] as const;
  await Promise.allSettled(parts);
  const [projects,missions,recovery]=await Promise.all(parts);
  const executive=await reconcileExecutiveFinance().catch(error=>{console.error('[Executive] Reconcile failed',error);return{verified:0,blocked:0};});
  const executiveManagement=await reconcileExecutiveManagement().catch(error=>{console.error('[Executive] Management reconciliation failed',error);return{completed:0,blocked:0,working:0};});
  const imageReplay = await runOneSavedImageReplay().catch(error=>{console.error('[ImageReplay] worker unavailable', error instanceof Error?error.message:'Unknown error');return{status:'unavailable'};});
  return NextResponse.json({...missions,projects,recovery,executive,executiveManagement,imageReplay},{headers:{'Cache-Control':'no-store'}});}
 catch(error){console.error('[Missions] Background dispatcher failed',error);return NextResponse.json({error:'Mission dispatcher unavailable'},{status:503});}
}
