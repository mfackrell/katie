import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {chromium} from 'playwright-core';
import bundled from '@sparticuz/chromium';
import {modules} from './helpers/load-project-modules.mjs';

const original='fe9d2658-41e3-44c1-ae8e-a0cba98371fe',child='5af9f23a-4746-475b-a7f4-87f19fb9e20a';
const packageId='f88d4d10-dfe4-479e-a2cf-41b3e8209e47',chat='970e28c6-6caf-4340-894c-4b66c8aa0d21';
const actor='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',owner='04ed6c05-a586-4a56-ba81-1b50e378746b';
const release='f'.repeat(40),deployment='dpl_CombinedOwnerControls',generation=101,clock=Date.parse('2026-12-02T17:00:00Z');
const transpile=s=>ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;

test('shared conversation renders both real owner controls and refreshes original consent to the chosen child window',{timeout:150000},async t=>{
 const env={VERCEL_ENV:'production',VERCEL_GIT_COMMIT_SHA:release,VERCEL_DEPLOYMENT_ID:deployment,KATIE_OWNER_AUTH_USER_ID:owner};
 const saved=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]])),oldNow=Date.now;
 Object.assign(process.env,env);Date.now=()=>clock;
 t.after(()=>{Date.now=oldNow;for(const k in saved)if(saved[k]===undefined)delete process.env[k];else process.env[k]=saved[k];});
 let signedHours=null,childStatus='blocked',resourceWrites=[],originalWrites=[],lib;
 const deadline=hours=>new Date(clock+hours*3600000).toISOString().replace('.000Z','.313368+00:00');
 const resource={state:'estimated',kind:'bounded_execution_capacity',projectId:child,scopeHash:'d'.repeat(64),used:589632,authorized:600000,
  expectedAdditional:1305368,upperAdditional:1305368,proposedCeiling:1895000,proposedMaxMissions:64,needsAuthorization:true,codingJobs:8,dollarCeilingMicrousd:300000000,
  forecast:{rationale:'Bounded native stage capacity; prior charges remain counted.',totals:{lowerTokens:1305368,expectedTokens:1305368,upperTokens:1305368}}};
 const offer=hours=>({stage:'authorize',projectId:original,packageId,priorAuthorizationId:owner,releaseSha:release,releaseGeneration:generation,deploymentId:deployment,
  scopeHash:'4849dff2cfce136b3a1f3db675ee3cc8e6e84315aa3cc3700ca529dcd84fe6c6',cutoff:deadline(hours),stateHash:(hours===48?'a':'b').repeat(64),contractFingerprint:'c'.repeat(64),
  managerId:owner,coderId:actor,writerId:actor,reviewerId:child,paths:[],developmentPaths:['app/milestone-3-tic-tac-toe/'],terms:lib.PACKAGE_TERMS,
  visualCorrection:{priorCutoff:'2026-11-29T14:00:00.000Z',checkpointAuthorizationId:owner,settlementId:'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
   candidateSha:'7b0a415189ffd849bbaa645ce1bea499693bee94',usedMissions:116,usedAttempts:4,paidInferences:25,nativeInferences:15,
   renewalHours:hours,waitForProjectId:child,terms:lib.visualCorrectionTerms(hours)}});
 const mock=modules({
  '@/lib/projects/owner-authorization':{verifiedProjectOwnerSession:async r=>r.headers.get('authorization')==='Bearer synthetic-owner'&&(r.method==='GET'||r.headers.get('origin')===new URL(r.url).origin)},
  '@/lib/data/persistence-store':{getChatById:async id=>id===chat?{actorId:actor}:null,getMessages:async()=>[]},
  '@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>({from:table=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:table==='work_projects'?{actor_id:actor,chat_id:chat,status:'failed',phase:'assessment'}:{project_id:child},error:null})})})})})},
  '@/lib/projects/store':{projectForChat:async(a,c)=>a===actor&&c===chat?{id:child,actor_id:actor,chat_id:chat,status:childStatus,phase:'research',organization_version:1,
   token_allowance:600000,max_missions:64,max_cycles:8,deadline:signedHours?deadline(signedHours):'2026-12-02T16:47:00Z'}:null,
   projectRpc:async(name,args)=>{
    if(name==='project_provider_mode')return false;
    assert.equal(name,'project_authorize_research_resources');assert.equal(args.p_project,child);assert.equal(args.p_owner,owner);assert.equal(args.p_hash,resource.scopeHash);
    assert.equal(args.p_ceiling,resource.proposedCeiling);assert.equal(args.p_release,release);assert.ok([48,72].includes(args.p_hours));
    resourceWrites.push(JSON.parse(JSON.stringify(args)));signedHours=args.p_hours;childStatus='running';return{status:'running',deadline:deadline(signedHours)};
   }},
  '@/lib/projects/recovery-budget':{recoveryResourceProposal:async(p,who)=>who===owner&&p.status==='blocked'?resource:null},
  '@/lib/executive/delivery':{hasPendingExecutiveDelivery:async()=>false},
  '@/lib/projects/mission79-active-release':{verifyMission79ActiveProductionSha:async()=>true},
  '@/lib/missions/store':{rpc:async(name,args)=>{
   if(name==='project_org_package_visual_correction_offer')return signedHours===args.p_hours?offer(signedHours):null;
   if(name.endsWith('_offer'))throw Error('No obsolete owner offer');
   if(name==='project_org_retest_release_epoch')return{generation,active:true,deploymentId:deployment};
   assert.equal(name,'project_org_package_checkpoint_authorize');assert.equal(args.p_cutoff,deadline(signedHours));assert.equal(args.p_terms.renewalHours,signedHours);
   originalWrites.push(JSON.parse(JSON.stringify(args)));return{...offer(signedHours),stage:'authorized',authorizationId:args.p_authorization};
  }}
 });
 lib=mock('@/lib/projects/package-execution-authorization');
 const projectRoute=mock('@/app/api/projects/route'),orgRoute=mock('@/app/api/projects/organization/route');
 const panel=readFileSync('components/chat-panel.tsx','utf8');
 const pollingStart=panel.indexOf('  const projectProgressSignature = useMemo'),pollingEnd=panel.indexOf('  async function approveProject(',pollingStart);
 const approveStart=panel.indexOf('  async function approveRecovery('),approveEnd=panel.indexOf('  function requestProjectChanges()',approveStart);
 const controlsStart=panel.indexOf('{resourceRecovery?.chatId===chatId'),controlsEnd=panel.indexOf('{gameTrial?.chatId===chatId',controlsStart);
 assert.ok(pollingStart>=0&&pollingEnd>pollingStart&&approveStart>=0&&approveEnd>approveStart&&controlsStart>=0&&controlsEnd>controlsStart);
 // Use the actual parent polling, owner PATCH handler and rendered controls.
 // Only persistence/RPC and session boundaries use synthetic test identities.
 const harness=transpile(`import {useState,useEffect,useMemo} from 'react';import {ownerSessionBearer} from '@/lib/tools/browser-owner-session';
  export function CombinedHarness({actorId,chatId,managedAgentId}){
   const loading=false;const [messages,setMessages]=useState([]),[,setMessagesByChatId]=useState({});
   const [resourceRecovery,setResourceRecovery]=useState(null),[directorRecovery,setDirectorRecovery]=useState(null);
   const [projectApprovalPending,setProjectApprovalPending]=useState(false),[projectApprovalError,setProjectApprovalError]=useState(null);
   const [,setProjectApproval]=useState(null),[,setOrganizationApproval]=useState(null),[,setGameTrial]=useState(null);
   const [gameTrialRefresh,setGameTrialRefresh]=useState(0),[statusMessage,setStatusMessage]=useState('');
   ${panel.slice(pollingStart,pollingEnd)}${panel.slice(approveStart,approveEnd)}
   return <main data-testid="combined-owner-harness">${panel.slice(controlsStart,controlsEnd)}<p role="status">{statusMessage}</p></main>;
  }`);
 const source={harness,director:transpile(readFileSync('components/director-recovery-control.tsx','utf8')),
  package:transpile(readFileSync('components/package-execution-control.tsx','utf8')),resource:transpile(readFileSync('components/developer-resource-card.tsx','utf8'))};
 const react=['react/umd/react.production.min.js','react-dom/umd/react-dom.production.min.js'].map(f=>readFileSync('node_modules/'+f,'utf8')).join('\n');
 const browser=await chromium.launch({executablePath:process.env.KATIE_TEST_CHROMIUM||await bundled.executablePath(),args:bundled.args,headless:true});
 try{
  const context=await browser.newContext({timezoneId:'UTC'});
  for(const scenario of ['no-owner','wrong-chat','managed-agent',48,72]){
   childStatus='blocked';signedHours=scenario===72?48:null;
   const beforeResources=resourceWrites.length,beforeOriginal=originalWrites.length;
   const bearer=scenario==='no-owner'?null:'synthetic-owner',page=await context.newPage(),errors=[];
   page.on('pageerror',e=>errors.push(e.message));
   const bootstrap=`Date.now=()=>${clock};const jsx={Fragment:React.Fragment,jsx:(t,p,k)=>React.createElement(t,{...p,key:k}),jsxs:(t,p,k)=>React.createElement(t,{...p,key:k})};
    const load=(code,extra={})=>{const exports={};const require=n=>n==='react'?React:n==='react/jsx-runtime'?jsx:n==='@/lib/tools/browser-owner-session'?{ownerSessionBearer:async()=>${JSON.stringify(bearer)}}:extra[n]||{};new Function('exports','require',code)(exports,require);return exports;};
    const pkg=load(${JSON.stringify(source.package)}),resource=load(${JSON.stringify(source.resource)});
    const {DirectorRecoveryControl}=load(${JSON.stringify(source.director)},{'./package-execution-control':pkg});const {DeveloperResourceCard}=resource;
    const harnessCode=${JSON.stringify(source.harness)};const exports={};const require=n=>n==='react'?React:n==='react/jsx-runtime'?jsx:{ownerSessionBearer:async()=>${JSON.stringify(bearer)}};
    new Function('exports','require','DirectorRecoveryControl','DeveloperResourceCard',harnessCode)(exports,require,DirectorRecoveryControl,DeveloperResourceCard);
    ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(exports.CombinedHarness,{actorId:${JSON.stringify(actor)},chatId:${JSON.stringify(scenario==='wrong-chat'?'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb':chat)},managedAgentId:${JSON.stringify(scenario==='managed-agent'?'worker':null)}}));`;
   await page.route('http://localhost/**',async intercepted=>{
    const req=intercepted.request(),url=new URL(req.url());
    if(url.pathname==='/control')return intercepted.fulfill({contentType:'text/html',body:'<html><meta charset="utf-8"><div id="root"></div><script>'+react+'</script><script>'+bootstrap+'</script></html>'});
    const request=new Request(req.url(),{method:req.method(),headers:{...req.headers(),Origin:'http://localhost'},...(req.method()==='GET'?{}:{body:req.postData()})});request.nextUrl=url;
    const response=url.pathname==='/api/projects'?(req.method()==='GET'?await projectRoute.GET(request):await projectRoute.PATCH(request)):await orgRoute.POST(request);
    return intercepted.fulfill({status:response.status,json:await response.json()});
   });
   await page.goto('http://localhost/control');await page.getByTestId('combined-owner-harness').waitFor({state:'attached'});
   const resourcePanel=page.getByRole('region',{name:'Developer resource approval'}),originalPanel=page.getByRole('complementary',{name:'Original package visual correction'});
   if(typeof scenario!=='number'){
    await page.waitForTimeout(100);assert.equal(await resourcePanel.count(),0);assert.equal(await originalPanel.count(),0);
    assert.equal(resourceWrites.length,beforeResources);assert.equal(originalWrites.length,beforeOriginal);assert.deepEqual(errors,[]);await page.close();continue;
   }
   await resourcePanel.waitFor();assert.match(await resourcePanel.innerText(),/1,895,000 tokens/);assert.match(await resourcePanel.innerText(),/monetary ceiling remains \$300/);
   if(scenario===72){await originalPanel.waitFor();assert.match(await originalPanel.innerText(),/same 48 hours/);await originalPanel.getByRole('checkbox').check();}
   else assert.equal(await originalPanel.count(),0,'Original correction is unavailable before any signed child window');
   assert.equal(resourceWrites.length,beforeResources);assert.equal(originalWrites.length,beforeOriginal,'Rendering either proposal never approves it');
   await resourcePanel.getByRole('button',{name:'Authorize and renew '+scenario+' hours',exact:true}).click();
   await page.getByRole('status').filter({hasText:'Resource authorization saved.'}).waitFor();
   assert.equal(resourceWrites.length,beforeResources+1);assert.equal(resourceWrites.at(-1).p_hours,scenario);assert.equal(originalWrites.length,beforeOriginal);
   // The actual existing 15-second project poll refreshes the original offer.
   await originalPanel.getByText('Window:',{exact:false}).filter({hasText:'same '+scenario+' hours'}).waitFor({timeout:25000});
   assert.ok((await originalPanel.innerText()).includes(deadline(scenario)));assert.match(await originalPanel.innerText(),/does not start a new clock/);
   const originalButton=originalPanel.getByRole('button',{name:'Authorize original visual correction and delivery',exact:true});
   assert.equal(await originalPanel.getByRole('checkbox').isChecked(),false,'A changed owner window clears prior original-project consent');assert.equal(await originalButton.isDisabled(),true);
   assert.equal(originalWrites.length,beforeOriginal,'Child approval and offer refresh never approve the original project');
   await originalPanel.getByRole('checkbox').check();await originalButton.click();
   await originalPanel.getByRole('status').filter({hasText:'Signed visual correction authorization:'}).waitFor();
   assert.equal(originalWrites.length,beforeOriginal+1);assert.equal(originalWrites.at(-1).p_terms.renewalHours,scenario);assert.equal(originalWrites.at(-1).p_cutoff,deadline(scenario));
   assert.equal(originalWrites.at(-1).p_terms.additionalPaidInferences,16);assert.deepEqual(errors,[]);await page.close();
  }
 }finally{await browser.close();}
 assert.equal(resourceWrites.length,2);assert.equal(originalWrites.length,2);
 console.log('COMBINED_OWNER_CONTROLS_BROWSER_PASS: actual shared-chat polling, resource PATCH and both rendered controls; explicit synthetic48/72 approvals; refreshed exact original cutoff clears stale consent; no automatic or production authorization');
});
