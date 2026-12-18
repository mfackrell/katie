import {visualManifest} from '../../scripts/project-visual-check.mjs';
import {runScenarioMatrix,runVisualChecks,type PreviewCookie} from '../../scripts/project-browser-engine.mjs';
import {immutablePreviewUrl,verifiedPreviewUrl} from '@/lib/agents/development';
import {browserContract,digest} from './contract';
import type {BrowserContract} from './store';
export class PreviewAccessUnavailable extends Error {constructor(){super('Deployed Preview requires authentication. Configure the production-only preview acceptance connection, then resume this project. Deployment protection remains enabled.');this.name='PreviewAccessUnavailable';}}
function samePreviewOrigin(location:string,origin:string){try{return new URL(location,origin+'/').origin===origin;}catch{return false;}}
// Only Vercel's edge sees the automation secret. Its manual redirect mints an
// HttpOnly cookie restricted to this exact deployment URL; application requests
// and the browser never receive the project-wide secret or a trusted OIDC token.
// productionOrigin: the configured production origin of the release phase; only
// that exact origin is accepted in place of an immutable Preview hostname.
export async function previewCookies(origin:string,request:typeof fetch=fetch,productionOrigin?:string):Promise<PreviewCookie[]>{
 const production=productionOrigin!==undefined&&origin===productionOrigin;
 if(!verifiedPreviewUrl(origin,production?[productionOrigin]:[])||new URL(origin).origin!==origin)throw Error('Exact verified Vercel origin required');
 const secret=process.env.PROJECT_PREVIEW_BYPASS_SECRET;if(!secret)throw new PreviewAccessUnavailable();
 const rule=process.env.PROJECT_PREVIEW_HOST_PATTERN;if(!production&&(!rule||!rule.startsWith('^')||!rule.endsWith('$')||!new RegExp(rule).test(new URL(origin).hostname)))throw new PreviewAccessUnavailable();
 const response=await request(origin+'/',{headers:{'x-vercel-protection-bypass':secret,'x-vercel-set-bypass-cookie':'true'},redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(10000)});
 await response.body?.cancel();
 // Never follow a cross-origin redirect with authentication material.
 const destination=response.headers.get('location');
 if(response.status<300||response.status>=400||(destination&&!samePreviewOrigin(destination,origin)))throw new PreviewAccessUnavailable();
 // Validate attributes on the _vercel_jwt cookie itself, not on another
 // Set-Cookie header. Only a usable host-scoped, Secure HttpOnly cookie passes.
 const lines=response.headers.getSetCookie?.()??[];
 const headers=lines.length?lines:(response.headers.get('set-cookie')??'').split(/,(?=\s*[^\s,;=]+=)/);
 const raw=headers.find(value=>/^\s*_vercel_jwt=/.test(value));
 if(!raw)throw new PreviewAccessUnavailable();
 const parts=raw.split(';'),jwt=parts.shift()!.trim().slice('_vercel_jwt='.length);
 if(!jwt||jwt.length>4096||/[\s,;]/.test(jwt))throw new PreviewAccessUnavailable();
 const attributes=new Map(parts.map(part=>{const i=part.indexOf('=');return [part.slice(0,i<0?undefined:i).trim().toLowerCase(),i<0?'':part.slice(i+1).trim()] as const;}));
 // An explicit Domain attribute creates a domain cookie, not a host-only cookie.
 // Refuse it even when the value equals the deployment hostname.
 const domainAttributePresent=attributes.has('domain');
 const maxAge=attributes.get('max-age');
 const expires=attributes.get('expires');
 // The deployed browser phase has a 90-second shared deadline; a cookie that expires
 // before that bounded acceptance could finish is not usable authentication.
 const ttl=maxAge!==undefined?Number(maxAge):expires!==undefined?(Date.parse(expires)-Date.now())/1000:300;
 if(!attributes.has('httponly')||!attributes.has('secure')||
    domainAttributePresent||
    (attributes.has('path')&&attributes.get('path')!=='/')||
    (maxAge!==undefined&&!/^\d+$/.test(maxAge))||
    !Number.isFinite(ttl)||ttl<105)throw new PreviewAccessUnavailable();
 return[{name:'_vercel_jwt',value:jwt,url:origin+'/',httpOnly:true,secure:true,sameSite:'Lax',expires:Math.floor(Date.now()/1000)+Math.min(300,Math.floor(ttl))}];
}
type PreviewCandidate={url:string;headSha:string;deploymentId:number;statusId:number};
async function prepareDeployedPreview(preview:PreviewCandidate,contract:BrowserContract,request:typeof fetch,productionOrigin?:string){
 // Validate the contract before any credential minting or network request.
 // An absolute contract.path would otherwise redirect cookie-bearing fetch off-origin.
 browserContract.parse(contract);
 // Project delivery persists an app-path URL, not a bare deployment root.
 // Demand that the persisted URL is exactly the approved browser contract path
 // on an immutable deployment, with no arbitrary path, query, hash or alias.
 const target=new URL(preview.url);
 const safe=productionOrigin!==undefined?(target.origin===productionOrigin?verifiedPreviewUrl(productionOrigin+'/',[productionOrigin]):null):immutablePreviewUrl(target.origin);
 if(!safe||target.href!==new URL(contract.path,safe).href)throw Error('Verified Vercel immutable Preview origin and approved path required');
 const origin=target.origin;
 const cookies=await previewCookies(origin,request,productionOrigin);
 const check=await request(new URL(contract.path,origin),{headers:cookies.length?{cookie:'_vercel_jwt='+cookies[0].value}:{},redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(10000)});await check.body?.cancel();
 if(check.status<200||check.status>=400||check.status>=300&&check.status<400&&(!check.headers.get('location')||!samePreviewOrigin(check.headers.get('location')!,origin)))throw new PreviewAccessUnavailable();
 return{origin,cookies};
}
export async function verifyDeployedVisual(preview:PreviewCandidate,contract:BrowserContract,projectId:string,request:typeof fetch=fetch,run=runVisualChecks){
 const deadline=Date.now()+90000;
 const {origin,cookies}=await prepareDeployedPreview(preview,contract,request);
 const profiles=await run(contract,origin,{deployed:true,cookies,timeout:Math.max(1,deadline-Date.now())});
 const manifest=visualManifest({projectId,contractHash:digest(contract),headSha:preview.headSha,deploymentId:preview.deploymentId,statusId:preview.statusId,url:new URL(contract.path,origin).href},profiles);
 // Transient image bytes stay outside database JSON and are not a visual PASS.
 return{manifest,images:profiles.map((p,i)=>({profile:p.id,...manifest.profiles[i].screenshot,data:p.image}))};
}
export async function verifyDeployedPreview(preview:PreviewCandidate,contract:BrowserContract,projectId:string,request:typeof fetch=fetch,run=runScenarioMatrix,visualRun=runVisualChecks,productionOrigin?:string){
 const deadline=Date.now()+90000;
 const {origin,cookies}=await prepareDeployedPreview(preview,contract,request,productionOrigin);
 const checks=await run(contract,origin,{deployed:true,cookies,timeout:Math.max(1,deadline-Date.now()-20000)});
 const profiles=await visualRun(contract,origin,{deployed:true,cookies,timeout:Math.max(1,deadline-Date.now())});
 const visualAcceptance=visualManifest({projectId,contractHash:digest(contract),headSha:preview.headSha,deploymentId:preview.deploymentId,statusId:preview.statusId,url:new URL(contract.path,origin).href},profiles);
 if(!visualAcceptance.passed&&checks.length){const failures=visualAcceptance.profiles.flatMap(p=>p.issues.map(i=>p.id+' '+i.element+': '+i.detail));checks[0]={...checks[0],passed:false,detail:('Rendered visual acceptance failed: '+failures.slice(0,8).join('; ')).slice(0,1900)};}
 return{version:1,projectId,contractHash:digest(contract),headSha:preview.headSha,deploymentId:preview.deploymentId,statusId:preview.statusId,url:new URL(contract.path,origin).href,checkedAt:new Date().toISOString(),passed:visualAcceptance.passed&&checks.length===contract.scenarios.length&&checks.every((c,i)=>c.passed&&c.name===contract.scenarios[i].name),checks,visualAcceptance};
}
// Live verification of a release: the same contract, engine and protected access
// against the configured production origin (exact https origin from configuration,
// never a deployment record). The commit is the one the production runtime runs.
export async function verifyDeployedProduction(target:{origin:string;headSha:string},contract:BrowserContract,projectId:string,request:typeof fetch=fetch,run=runScenarioMatrix,visualRun=runVisualChecks){
 browserContract.parse(contract);
 const origin=new URL(target.origin).origin;if(origin!==target.origin)throw Error('Exact configured production origin required');
 return verifyDeployedPreview({url:new URL(contract.path,origin+'/').href,headSha:target.headSha,deploymentId:0,statusId:0},contract,projectId,request,run,visualRun,origin);
}
