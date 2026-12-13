import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {chromium} from 'playwright-core';
import bundled from '@sparticuz/chromium';
import {modules} from './helpers/load-project-modules.mjs';
const projectId='fe9d2658-41e3-44c1-ae8e-a0cba98371fe',packageId='f88d4d10-dfe4-479e-a2cf-41b3e8209e47',child='5af9f23a-4746-475b-a7f4-87f19fb9e20a';
const owner='04ed6c05-a586-4a56-ba81-1b50e378746b',writer='8421786a-0874-4d86-992e-f0f087d8018e',reviewer='e7d25ada-a761-41bf-8f65-f87056f175fa';
const sha='f'.repeat(40),deployment='dpl_VisualCorrectionOwnerTest',generation=101,clock=Date.parse('2026-12-02T17:00:00Z');
const transpile=s=>ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;

test('original visual correction owner API and real control preserve signed-child48/72-hour consent and cumulative limits',{timeout:90000},async t=>{
 const env={VERCEL_ENV:'production',VERCEL_GIT_COMMIT_SHA:sha,VERCEL_DEPLOYMENT_ID:deployment,KATIE_OWNER_AUTH_USER_ID:owner},old=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]])),oldNow=Date.now;
 Object.assign(process.env,env);Date.now=()=>clock;
 t.after(()=>{Date.now=oldNow;for(const k in old)if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k];});
 let writes=0,reads=0,lastPayload,canonical=true,badOffer=false,signedHours=null;
 const queried=[];
 let lib;
 const offerFor=hours=>({stage:'authorize',projectId,packageId,priorAuthorizationId:owner,releaseSha:sha,releaseGeneration:generation,deploymentId:deployment,scopeHash:'4849dff2cfce136b3a1f3db675ee3cc8e6e84315aa3cc3700ca529dcd84fe6c6',cutoff:hours===48?'2026-12-04T20:40:54.313368+00:00':'2026-12-05T20:40:54.313368+00:00',stateHash:(hours===48?'a':'b').repeat(64),contractFingerprint:'c'.repeat(64),managerId:owner,coderId:writer,writerId:writer,reviewerId:reviewer,paths:[],developmentPaths:['app/milestone-3-tic-tac-toe/'],terms:lib.PACKAGE_TERMS,visualCorrection:{priorCutoff:'2026-11-29T14:00:00.000Z',checkpointAuthorizationId:owner,settlementId:'cccccccc-cccc-4ccc-8ccc-cccccccccccc',candidateSha:'7b0a415189ffd849bbaa645ce1bea499693bee94',usedMissions:116,usedAttempts:4,paidInferences:25,nativeInferences:15,renewalHours:hours,waitForProjectId:child,terms:{...lib.visualCorrectionTerms(hours),...(badOffer?{additionalPaidInferences:17}:{})}}});
 const mock=modules({
  '@/lib/projects/owner-authorization':{verifiedProjectOwnerSession:async request=>request.headers.get('authorization')==='Bearer synthetic-owner'&&(request.method==='GET'||request.headers.get('origin')===new URL(request.url).origin)},
  '@/lib/projects/mission79-active-release':{verifyMission79ActiveProductionSha:async()=>canonical},
  '@/lib/missions/store':{rpc:async(name,args)=>{
   if(name.endsWith('_offer'))queried.push(name);
   if(name==='project_org_package_visual_correction_offer'){reads++;assert.ok([48,72].includes(args.p_hours));return signedHours===args.p_hours?offerFor(args.p_hours):null;}
   if(name.endsWith('_offer'))throw Error('Known visual failure excludes obsolete assessment-only and historical offers');
   if(name==='project_org_retest_release_epoch')return{generation,active:true,deploymentId:deployment};
   assert.equal(name,'project_org_package_checkpoint_authorize');assert.equal(args.p_cutoff,offerFor(args.p_terms.renewalHours).cutoff,'Native authorization receives the exact signed microsecond deadline');writes++;lastPayload=JSON.parse(JSON.stringify(args));return{...offerFor(args.p_terms.renewalHours),stage:'authorized',authorizationId:args.p_authorization};
  }}
 });
 lib=mock('@/lib/projects/package-execution-authorization');const route=mock('@/app/api/projects/organization/route');
 const get=(hours,authenticated=true)=>route.GET(new Request('http://localhost/api/projects/organization?'+new URLSearchParams({projectId,packageId,...(hours===undefined?{}:{hours:String(hours)})}),{headers:authenticated?{Authorization:'Bearer synthetic-owner'}:{}}));
 const payload=hours=>{const o=offerFor(hours),v=o.visualCorrection;return{trialAction:'authorize_package_visual_correction',projectId,packageId,authorizationId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',releaseSha:sha,releaseGeneration:generation,deploymentId:deployment,stateHash:o.stateHash,terms:lib.PACKAGE_TERMS,visualCorrectionTerms:v.terms,renewalHours:hours,cutoff:o.cutoff,candidateSha:v.candidateSha,checkpointAuthorizationId:v.checkpointAuthorizationId,settlementId:v.settlementId,waitForProjectId:child,paidInferenceConsent:true};};
 const post=(value,authenticated=true)=>route.POST(new Request('http://localhost/api/projects/organization',{method:'POST',headers:{Origin:'http://localhost','Content-Type':'application/json',...(authenticated?{Authorization:'Bearer synthetic-owner'}:{})},body:JSON.stringify(value)}));
 assert.equal((await get(48,false)).status,403);assert.equal(reads,0);assert.equal((await get(49)).status,400);assert.equal(reads,0);
 assert.equal((await get()).status,409,'Before child approval, known visual failure cannot fall back to obsolete assessment-only terms');
 assert.ok(queried.includes('project_org_package_invalid_retry_offer'),'Full discovery still reaches older stages');
 queried.length=0;
 await assert.rejects(lib.packageExecutionOffer(projectId,undefined,'assessment'),/Known visual failure/);
 assert.deepEqual(queried,['project_org_package_visual_correction_offer','project_org_package_visual_correction_offer','project_org_package_checkpoint_offer']);
 signedHours=72;
 assert.equal((await lib.packageExecutionOffer(projectId,undefined,'assessment')).visualCorrection.renewalHours,72);
 signedHours=null;
 for(const hours of[48,72]){signedHours=hours;const res=await get(),o=(await res.json()).packageExecutionRecovery;assert.equal(res.status,200);assert.equal(o.visualCorrection.terms.renewalHours,hours);assert.equal(o.cutoff,offerFor(hours).cutoff);assert.equal((await get(hours===48?72:48)).status,409,'An explicit original window cannot diverge from the signed child window');}
 await assert.rejects(lib.packageExecutionOffer(projectId,49),/48-hour or 72-hour/);
 const valid=payload(72);assert.equal((await post(valid,false)).status,403);
 for(const cutoff of[new Date(valid.cutoff).toISOString(),valid.cutoff.replace('313368','313369'),valid.cutoff.replace('+00:00','+01:00'),valid.cutoff.replace('+00:00',''), 'not-a-deadline']){
  assert.ok((await post({...valid,cutoff})).status>=400,'Changed or lossy deadline cannot write owner authority');
  assert.equal(writes,0);
 }
 for(const changed of[{candidateSha:'0'.repeat(40)},{stateHash:'0'.repeat(64)},{renewalHours:48},{waitForProjectId:owner},{cutoff:offerFor(48).cutoff},{releaseGeneration:generation-1},{visualCorrectionTerms:{...valid.visualCorrectionTerms,additionalPaidInferences:17}},{visualCorrectionTerms:{...valid.visualCorrectionTerms,checkpointTerms:{...lib.CHECKPOINT_TERMS,tokenAllowance:600001}}},{visualCorrectionTerms:{...valid.visualCorrectionTerms,renewalHours:48}},{paidInferenceConsent:false}])assert.ok((await post({...valid,...changed})).status>=400);
 canonical=false;assert.equal((await post(valid)).status,409);canonical=true;
 badOffer=true;assert.equal((await get()).status,409);badOffer=false;assert.equal(writes,0);
 const code=transpile(readFileSync('components/package-execution-control.tsx','utf8'));
 const react=['react/umd/react.production.min.js','react-dom/umd/react-dom.production.min.js'].map(f=>readFileSync('node_modules/'+f,'utf8')).join('\n');
 const bootstrap='const jsx={Fragment:React.Fragment,jsx:(t,p,k)=>React.createElement(t,{...p,key:k}),jsxs:(t,p,k)=>React.createElement(t,{...p,key:k})};const exports={};const require=n=>n==="react"?React:n==="react/jsx-runtime"?jsx:n==="@/lib/tools/browser-owner-session"?{ownerSessionBearer:async()=>"synthetic-owner"}:{};new Function("exports","require",'+JSON.stringify(code)+')(exports,require);Date.now=()=>'+clock+';window.refreshes=0;ReactDOM.createRoot(document.getElementById("root")).render(React.createElement(exports.PackageExecutionControl,{initial:'+JSON.stringify(offerFor(72))+',onRefresh:()=>window.refreshes++}));';
 const browser=await chromium.launch({executablePath:process.env.KATIE_TEST_CHROMIUM||await bundled.executablePath(),args:bundled.args,headless:true});
 try{
  const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('http://localhost/**',async routeRequest=>{
   const req=routeRequest.request(),url=new URL(req.url());
   if(url.pathname==='/control')return routeRequest.fulfill({contentType:'text/html',body:'<html><meta charset="utf-8"><div id="root"></div><script>'+react+'</script><script>'+bootstrap+'</script></html>'});
   assert.equal(url.pathname,'/api/projects/organization');assert.equal(req.headers().authorization,'Bearer synthetic-owner');
   const res=req.method()==='GET'?await get(Number(url.searchParams.get('hours'))):await post(req.postDataJSON());
   return routeRequest.fulfill({status:res.status,json:await res.json()});
  });
  await page.goto('http://localhost/control');const button=page.getByRole('button',{name:'Authorize original visual correction and delivery',exact:true});await button.waitFor();
  assert.equal(await button.isDisabled(),true);assert.match(await page.locator('aside').innerText(),/invisible game board/);assert.match(await page.locator('aside').innerText(),/Execution waits/);
  assert.equal(await page.getByRole('combobox').count(),0,'Original approval inherits the signed child window; it cannot independently extend the deadline');
  assert.match(await page.locator('aside').innerText(),/same 72 hours/);assert.match(await page.locator('aside').innerText(),/does not start a new clock/);assert.ok((await page.locator('aside').innerText()).includes(offerFor(72).cutoff));
  await page.getByRole('checkbox').check();assert.equal(await button.isEnabled(),true);assert.equal(writes,0);await button.click();await page.getByRole('status').filter({hasText:'Signed visual correction authorization:'}).waitFor();
  assert.equal(writes,1);assert.equal(lastPayload.p_cutoff,offerFor(72).cutoff);assert.equal(lastPayload.p_terms.renewalHours,72);assert.equal(lastPayload.p_terms.additionalPaidInferences,16);assert.deepEqual(lastPayload.p_terms.checkpointTerms,JSON.parse(JSON.stringify(lib.CHECKPOINT_TERMS)));assert.equal(await page.evaluate(()=>window.refreshes),1);assert.deepEqual(errors,[]);
 }finally{await browser.close();}
 console.log('VISUAL_CORRECTION_OWNER_CONTROL_PASS: synthetic authenticated owner only,signed-child48/72 exact consent, malformed/stale/cross-release authority denied, no real production mutation');
});
