import {NextRequest,NextResponse} from 'next/server';
import {z} from 'zod';
import {verifiedProjectOwnerSession} from '@/lib/projects/owner-authorization';
import {rpc} from '@/lib/missions/store';
const financialTerms=z.object({objective:z.string().min(1).max(8000),clarifications:z.string().max(8000),
 repositoryId:z.string().uuid().nullable(),repository:z.string().nullable(),deadline:z.string().datetime({offset:true}),
 limits:z.object({codingJobs:z.number().int().positive(),missions:z.number().int().positive(),modelTokens:z.number().int().positive()}).strict()}).strict();
const financialInput=z.object({projectId:z.string().uuid(),autonomousExecution:z.literal(true),objectiveHash:z.string().regex(/^[a-f0-9]{64}$/),ceilingMicrousd:z.number().int().positive().max(1_000_000_000),perCallMicrousd:z.number().int().positive(),terms:financialTerms}).strict();
// The same owner's existing authority, bound again to the objective a clarification changed. No amounts: the
// database keeps the authority's ceilings and refuses anything but a stale binding of this owner.
const objectiveReauthorizationInput=z.object({projectId:z.string().uuid(),autonomousExecution:z.literal(true),objectiveHash:z.string().regex(/^[a-f0-9]{64}$/),priorObjectiveHash:z.string().regex(/^[a-f0-9]{64}$/),terms:financialTerms}).strict();
const input=z.union([financialInput,objectiveReauthorizationInput]);
// Neither workers nor cron can activate either kind of owner authority.
export async function POST(request:NextRequest){
 if(!await verifiedProjectOwnerSession(request))return NextResponse.json({error:'Authenticated owner session required'},{status:403});
 const parsed=input.safeParse(await request.json().catch(()=>null));
 if(!parsed.success)return NextResponse.json({error:'Invalid project authority request'},{status:400});
 const p=parsed.data;
 try{
 if('priorObjectiveHash' in p){
  await rpc('project_org_reauthorize_objective',{p_owner:process.env.KATIE_OWNER_AUTH_USER_ID,p_project:p.projectId,p_prior_hash:p.priorObjectiveHash,p_objective_hash:p.objectiveHash,p_terms:p.terms});
  return NextResponse.json({authorized:true});
 }
 await rpc('project_org_authorize',{p_owner:process.env.KATIE_OWNER_AUTH_USER_ID,p_project:p.projectId,p_objective_hash:p.objectiveHash,p_ceiling:p.ceilingMicrousd,p_per_call:p.perCallMicrousd,p_autonomous:p.autonomousExecution,p_terms:p.terms});
 return NextResponse.json({authorized:true});
 }catch{return NextResponse.json({error:'Owner binding, project objective or execution authority changed'},{status:409});}
}
