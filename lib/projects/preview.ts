import {visualManifest} from '../../scripts/project-visual-check.mjs';
import {VISUAL_PROFILES} from '../../scripts/project-visual-check.mjs';
import {ACCEPTANCE_ENGINE_VERSION,acceptanceUnits,assembleMatrixReport,runAcceptanceUnits,runScenarioMatrix,runVisualChecks,type AcceptanceCheck,type PlatformFinding,type PreviewCookie,type ScenarioRecord,type VisualCapture} from '../../scripts/project-browser-engine.mjs';
import {advanceAcceptanceUnits,DEPLOYED_ACCEPTANCE_POLICY,type AcceptancePurpose,type AcceptanceStore,type DeployedAcceptancePolicy} from './deployed-acceptance';
import {immutablePreviewUrl,verifiedPreviewUrl} from '@/lib/agents/development';
import {browserContract,digest} from './contract';
import type {BrowserContract} from './store';
export class PreviewAccessUnavailable extends Error {constructor(){super('Deployed Preview requires authentication. Configure the production-only preview acceptance connection, then resume this project. Deployment protection remains enabled.');this.name='PreviewAccessUnavailable';}}
// The handshake itself failed (status, cookie or first page request), as
// opposed to missing configuration. Incremental acceptance retries it within
// policy before it reports PreviewAccessUnavailable; single-shot callers see
// the parent class exactly as before.
export class PreviewHandshakeFailed extends PreviewAccessUnavailable {readonly handshake=true;}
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
 if(response.status<300||response.status>=400||(destination&&!samePreviewOrigin(destination,origin)))throw new PreviewHandshakeFailed();
 // Validate attributes on the _vercel_jwt cookie itself, not on another
 // Set-Cookie header. Only a usable host-scoped, Secure HttpOnly cookie passes.
 const lines=response.headers.getSetCookie?.()??[];
 const headers=lines.length?lines:(response.headers.get('set-cookie')??'').split(/,(?=\s*[^\s,;=]+=)/);
 const raw=headers.find(value=>/^\s*_vercel_jwt=/.test(value));
 if(!raw)throw new PreviewHandshakeFailed();
 const parts=raw.split(';'),jwt=parts.shift()!.trim().slice('_vercel_jwt='.length);
 if(!jwt||jwt.length>4096||/[\s,;]/.test(jwt))throw new PreviewHandshakeFailed();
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
    !Number.isFinite(ttl)||ttl<105)throw new PreviewHandshakeFailed();
 return[{name:'_vercel_jwt',value:jwt,url:origin+'/',httpOnly:true,secure:true,sameSite:'Lax',expires:Math.floor(Date.now()/1000)+Math.min(300,Math.floor(ttl))}];
}
/** The configured production origin with the existing protected access, for checks that are no browser contract. */
export async function productionAccess(origin:string,request:typeof fetch=fetch){
 if(new URL(origin).origin!==origin)throw Error('Exact configured production origin required');
 return{origin,cookies:await previewCookies(origin,request,origin)};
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
 if(check.status<200||check.status>=400||check.status>=300&&check.status<400&&(!check.headers.get('location')||!samePreviewOrigin(check.headers.get('location')!,origin)))throw new PreviewHandshakeFailed();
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
 return deployedPreviewResult(preview,contract,projectId,origin,checks,profiles);
}
// The deployed acceptance object (single-shot and incremental build the same one).
function deployedPreviewResult(preview:PreviewCandidate,contract:BrowserContract,projectId:string,origin:string,checks:AcceptanceCheck[],profiles:VisualCapture[]){
 const visualAcceptance=visualManifest({projectId,contractHash:digest(contract),headSha:preview.headSha,deploymentId:preview.deploymentId,statusId:preview.statusId,url:new URL(contract.path,origin).href},profiles);
 if(!visualAcceptance.passed&&checks.length){const failures=visualAcceptance.profiles.flatMap(p=>p.issues.map(i=>p.id+' '+i.element+': '+i.detail));checks[0]={name:checks[0].name,passed:false,detail:('Rendered visual acceptance failed: '+failures.slice(0,8).join('; ')).slice(0,1900)};}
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

// ---------------------------------------------------------------------------
// Incremental deployed acceptance (one call per scheduler tick). Same contract,
// engine and protected access as above, but run in units within
// DEPLOYED_ACCEPTANCE_POLICY.browserBudgetMs per call, persisted between calls,
// and as strict as the build-time verifier: contract targets measured on
// rendered pixels and host-chrome findings excused only one for one against a
// control render of the same origin. The scenario matrix runs in the capture
// profiles (the full profile superset, landscape included, stays in the trusted
// build-time verification). Returns
//   complete    -> `result` in exactly the single-shot shape (product failures
//                  are failures in it, as before),
//   pending     -> run again on a later tick (reason names an infrastructure fault, if any),
//   unavailable -> infrastructure stayed faulty beyond the policy bound (never a product failure).
// A protection handshake that stays failing beyond the bound throws
// PreviewAccessUnavailable, as the single-shot path does at once.
export type DeployedProgress<T>=
 |{state:'complete';result:T;platformFindings:PlatformFinding[]}
 |{state:'pending';reason:string|null;detail:string}
 |{state:'unavailable';reason:string;detail:string};
export type IncrementalDeps={store:AcceptanceStore;request?:typeof fetch;runUnits?:typeof runAcceptanceUnits;now?:()=>number;deadline?:number;policy?:DeployedAcceptancePolicy};
const handshakeFault=(error:unknown)=>error instanceof PreviewHandshakeFailed||['TypeError','AbortError','TimeoutError'].includes((error as Error|null)?.name??'');
async function advanceDeployed(purpose:AcceptancePurpose,preview:PreviewCandidate,contract:BrowserContract,projectId:string,kinds:('scenario-matrix'|'visual')[],deps:IncrementalDeps,productionOrigin?:string){
 browserContract.parse(contract);
 const origin=new URL(preview.url).origin,units=acceptanceUnits(contract,{kinds});
 const binding={projectId,purpose,headSha:preview.headSha,deploymentId:preview.deploymentId,statusId:preview.statusId,contractHash:digest(contract),engineVersion:ACCEPTANCE_ENGINE_VERSION};
 const run=deps.runUnits??runAcceptanceUnits;
 const progress=await advanceAcceptanceUnits({binding,units,store:deps.store,now:deps.now,policy:deps.policy,deadline:deps.deadline,open:async()=>{
  let prepared:{origin:string;cookies:PreviewCookie[]};
  try{prepared=await prepareDeployedPreview(preview,contract,deps.request??fetch,productionOrigin);}
  catch(error){if(handshakeFault(error))throw Object.assign(Error('Protection handshake failed: '+((error as Error).name==='PreviewAccessUnavailable'?'the deployment did not grant the acceptance connection':(error as Error).name)),{handshake:true});throw error;}
  return(list,options)=>run(contract,prepared.origin,list,{...options,deployed:true,cookies:prepared.cookies});
 }});
 if(progress.state==='unavailable'&&progress.reason==='protection')throw new PreviewAccessUnavailable();
 return{progress,origin};
}
const unitId=(kind:string,profile:string,scenario?:number)=>kind+':'+profile+(scenario===undefined?'':':'+scenario);
function capturesOf(results:Map<string,unknown>){return VISUAL_PROFILES.map(profile=>results.get(unitId('visual',profile.id)) as VisualCapture);}
function capturePlatformFindings(captures:VisualCapture[]):PlatformFinding[]{
 const found:PlatformFinding[]=[];
 for(const capture of captures)for(const issue of capture.platformIssues??[]){const known=found.find(f=>f.code===issue.code&&f.element===issue.element&&f.detail===issue.detail);if(known)known.profiles.push(capture.id);else if(found.length<32)found.push({...issue,profiles:[capture.id]});}
 return found;
}
export async function advanceDeployedPreview(preview:PreviewCandidate,contract:BrowserContract,projectId:string,deps:IncrementalDeps,purpose:AcceptancePurpose='browser_check',productionOrigin?:string):Promise<DeployedProgress<ReturnType<typeof deployedPreviewResult>>>{
 const {progress,origin}=await advanceDeployed(purpose,preview,contract,projectId,['scenario-matrix','visual'],deps,productionOrigin);
 if(progress.state!=='complete')return progress;
 const perProfile=VISUAL_PROFILES.map(profile=>{
  const units=contract.scenarios.map((_,index)=>progress.results.get(unitId('scenario-matrix',profile.id,index)) as {check:AcceptanceCheck;record:ScenarioRecord|null});
  return{profile,checks:units.map(unit=>unit.check),records:units.map(unit=>unit.record).filter(Boolean)};
 });
 const report=assembleMatrixReport(contract,VISUAL_PROFILES,perProfile,{budgetMs:(deps.policy??DEPLOYED_ACCEPTANCE_POLICY).browserBudgetMs,seconds:0});
 const captures=capturesOf(progress.results),visualFindings=capturePlatformFindings(captures);
 const platformFindings=[...report.platformFindings,...visualFindings.filter(f=>!report.platformFindings.some(m=>m.code===f.code&&m.element===f.element&&m.detail===f.detail))].slice(0,32);
 return{state:'complete',result:deployedPreviewResult(preview,contract,projectId,origin,report.checks,captures),platformFindings};
}
export async function advanceDeployedVisual(preview:PreviewCandidate,contract:BrowserContract,projectId:string,deps:IncrementalDeps):Promise<DeployedProgress<Awaited<ReturnType<typeof verifyDeployedVisual>>>>{
 const {progress,origin}=await advanceDeployed('assessment_visual',preview,contract,projectId,['visual'],deps);
 if(progress.state!=='complete')return progress;
 const captures=capturesOf(progress.results);
 const manifest=visualManifest({projectId,contractHash:digest(contract),headSha:preview.headSha,deploymentId:preview.deploymentId,statusId:preview.statusId,url:new URL(contract.path,origin).href},captures);
 return{state:'complete',result:{manifest,images:captures.map((p,i)=>({profile:p.id,...manifest.profiles[i].screenshot,data:p.image}))},platformFindings:capturePlatformFindings(captures)};
}
export async function advanceDeployedProduction(target:{origin:string;headSha:string},contract:BrowserContract,projectId:string,deps:IncrementalDeps){
 browserContract.parse(contract);
 const origin=new URL(target.origin).origin;if(origin!==target.origin)throw Error('Exact configured production origin required');
 return advanceDeployedPreview({url:new URL(contract.path,origin+'/').href,headSha:target.headSha,deploymentId:0,statusId:0},contract,projectId,deps,'release_production',origin);
}
