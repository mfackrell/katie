import {createHash} from 'node:crypto';
import {getSupabaseAdminClient} from '@/lib/data/supabase/admin';
import {getAvailableProviders} from '@/lib/providers';
import {boundedProvider} from '@/lib/orchestration/bounded-provider';
import {boundedModelSupported} from '@/lib/orchestration/request-rejection';
import {initialReviewCountRequest,initialResearchReviewRequest} from '@/lib/missions/initial-review-request';

export type ReviewInputCount={inputTokens:number;provider:string;model:string;requestHash:string;checkedAt:string};
export async function countInitialReviewInput(request:ReturnType<typeof initialResearchReviewRequest>,reference:{provider:string;model:string}):Promise<ReviewInputCount>{
 return countBoundedMissionInput(initialReviewCountRequest(request,reference.model),reference);
}
// Shared authenticated counter, never a model invocation. The caller supplies
// the same instruction/input/schema body used by its established execution path.
export async function countBoundedMissionInput(body:Record<string,unknown>,reference:{provider:string;model:string}):Promise<ReviewInputCount>{
 const {provider:name,model}=reference;
 if(body.model!==model||typeof body.instructions!=='string'||!Array.isArray(body.input))throw Error('Bounded request sizing identity changed');
 const provider=getAvailableProviders().find(p=>p.name===name);
 if(!provider||!boundedModelSupported(name,model))throw Error('Retained review sizing connection unavailable');
 const {data:raw,error}=await getSupabaseAdminClient().from('model_registry')
  .select('is_active,capability_status,pricing_status,pricing_verified_at,pricing_input_per_1m,pricing_output_per_1m')
  .eq('provider_name',name).eq('model_id',model).maybeSingle();
 const data=raw as Record<string,unknown>|null;
 const verified=Date.parse(String(data?.pricing_verified_at??''));
 const rate=(v:unknown)=>v!==null&&v!==undefined&&Number.isFinite(Number(v))&&Number(v)>=0;
 if(error||!data?.is_active||data.capability_status!=='verified'||data.pricing_status!=='verified'
  ||!Number.isFinite(verified)||verified>Date.now()||Date.now()-verified>=86400000
  ||!rate(data.pricing_input_per_1m)||!rate(data.pricing_output_per_1m)
  ||!(await provider.listModels()).includes(model))throw Error('Verified review sizing model unavailable');
 const counted=await boundedProvider({provider,modelId:model,reasoning:'Count the retained lifecycle request; no model selection or inference'})
  .post('/responses/input_tokens',{body,timeout:15000});
 if(!Number.isSafeInteger(counted.input_tokens)||counted.input_tokens<0)throw Error('Authenticated review input count unavailable');
 return {inputTokens:counted.input_tokens,provider:name,model,requestHash:createHash('sha256').update(JSON.stringify(body)).digest('hex'),checkedAt:new Date().toISOString()};
}
