import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync,writeFileSync,rmSync,cpSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sharp from 'sharp';
import {chromium as playwright} from 'playwright-core';
import chromium from '@sparticuz/chromium';
import {modules} from './helpers/load-project-modules.mjs';
import {runScenarios,runScenarioMatrix,runVisualChecks,launchLocalChromium} from '../scripts/project-browser-engine.mjs';
import {VISUAL_PROFILES,inspectVisualPage,visualManifest,saveVisualEvidence,readVisualEvidence,createVisualComparison,bindVisualReview} from '../scripts/project-visual-check.mjs';
const contract={path:'/',scenarios:[{name:'Board is rendered',steps:[{action:'expectVisible',selector:'#board'}]}]};
const identity={projectId:'12345678-1234-4234-8234-123456789abc',headSha:'a'.repeat(40),contractHash:'b'.repeat(64)};
const document=(paint,extra='')=>`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>
*{box-sizing:border-box}body{margin:0;padding:24px;background:#fff;color:#111;font:16px sans-serif}button{font:inherit;color:inherit;border:0;background:transparent}#board{display:grid;grid-template-columns:repeat(3,64px);gap:8px;width:208px}#board button{width:64px;height:64px;${paint?'border:2px solid #444;background:#eee;':''}}#reset{margin-top:20px;width:120px;height:48px;border:2px solid #333;background:#eee}@media(prefers-color-scheme:dark){body{background:#151515;color:#fff}#reset{background:#333;border-color:#aaa}${paint?'#board button{background:#333;border-color:#aaa}':''}}</style></head><body><h1>Board game</h1><p>X turn</p><div id="board">${Array.from({length:9},(_,i)=>`<button aria-label="Square ${i+1}" onclick="this.textContent='X'"></button>`).join('')}</div><button id="reset">New game</button>${extra}</body></html>`;
async function withApp(html,run){const server=createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end(html);});await new Promise(r=>server.listen(0,'127.0.0.1',r));try{return await run('http://127.0.0.1:'+server.address().port);}finally{await new Promise(r=>server.close(r));}}
const render=html=>withApp(html,origin=>runVisualChecks(contract,origin,{timeout:60000}));
test('actual390/430mobile and desktop light/dark captures reject transparent empty controls',{timeout:90000},async()=>{
 const profiles=await render(document(false));assert.deepEqual(profiles.map(p=>p.id),VISUAL_PROFILES.map(p=>p.id));
 for(const p of profiles){assert.equal(p.passed,false,p.id);assert.equal(p.issues.filter(i=>i.code==='undiscernible-control').length,9,JSON.stringify(p.issues));assert.ok(Buffer.isBuffer(p.image)&&p.image.length>1000);assert.equal(p.viewportWidth,p.width);}
 const manifest=visualManifest(identity,profiles);assert.equal(manifest.passed,false);assert.equal(manifest.independentReviewRequired,true);assert.equal(manifest.headSha,identity.headSha);
});
test('identical click tests accept invisible grid, but full functional and visual matrix rejects it and accepts visible repair',{timeout:90000},async()=>{
 const functional={path:'/',scenarios:[{name:'Place a mark',steps:[{action:'expectVisible',selector:'#board'},{action:'click',selector:'#board button:nth-child(1)'},{action:'expectText',selector:'#board button:nth-child(1)',value:'X'}]}]};
 await withApp(document(false),async origin=>{assert.equal((await runScenarios(functional,origin,{timeout:10000}))[0].passed,true);const strict=await runScenarioMatrix(functional,origin,{timeout:60000});assert.equal(strict[0].passed,false);assert.match(strict[0].detail,/visual acceptance failed/);});
 await withApp(document(true),async origin=>{const strict=await runScenarioMatrix(functional,origin,{timeout:60000});assert.equal(strict[0].passed,true,JSON.stringify(strict));});
 const changed=document(true,'<script>document.querySelector("#board button").addEventListener("click",()=>{if(matchMedia("(prefers-color-scheme: dark)").matches&&innerWidth===430)document.querySelector("#reset").style.opacity="0"})</script>');
 await withApp(changed,async origin=>{const strict=await runScenarioMatrix(functional,origin,{timeout:60000});assert.equal(strict[0].passed,false);assert.match(strict[0].detail,/mobile-430-dark.*transparent/);assert.doesNotMatch(strict[0].detail,/mobile-390-/);});
 const terminal=document(true,'<p id="status">Ready</p><script>document.querySelector("#reset").onclick=()=>{const p=document.querySelector("#status");p.textContent="Completed";p.style.color="#fff";p.style.background="#fff"}</script>');
 const terminalContract={path:'/',scenarios:[{name:'Complete',steps:[{action:'click',selector:'#reset'},{action:'expectText',selector:'#status',value:'Completed'}]}]};
 await withApp(terminal,async origin=>{assert.equal((await runScenarios(terminalContract,origin,{timeout:10000}))[0].passed,true);const strict=await runScenarioMatrix(terminalContract,origin,{timeout:60000});assert.equal(strict[0].passed,false);assert.match(strict[0].detail,/#status.*text contrast 1.00:1/);});
});
test('repair comparison binds actual prior/current images and requires settled transmission plus independent comparison findings',{timeout:90000},async()=>{
 const before=await render(document(false)),after=await render(document(true)),root=mkdtempSync(join(tmpdir(),'visual-comparison-')),oldDir=join(root,'old'),newDir=join(root,'new');
 try{saveVisualEvidence(oldDir,visualManifest(identity,before),before);const next={...identity,headSha:'c'.repeat(40)};saveVisualEvidence(newDir,visualManifest(next,after),after);const evidence=await createVisualComparison(newDir,oldDir);assert.equal(evidence.manifest.previousHeadSha,identity.headSha);assert.ok(evidence.images.every(i=>i.path.includes('/review-')));
 // Pinned SDK0.164.0 preserves JPEG bytes within2048px and2500 32px patches.
 for(const image of evidence.images){const m=await sharp(image.path).metadata();assert.equal(m.format,'jpeg');assert.ok(m.width<=2048&&m.height<=2048);assert.ok(Math.ceil(m.width/32)*Math.ceil(m.height/32)<=2500);assert.ok(image.bytes<=250000);}
 const visualReview={headSha:next.headSha,profiles:VISUAL_PROFILES.map(p=>({id:p.id,passed:true,findings:'Current board cells have visible borders and usable size.',comparison:{regression:false,findings:'Previously invisible cells are now visibly outlined; headings and controls remain legible.'}}))};
 const decision={verdict:'pass',visualReview},accepted=new Set(evidence.images.map(i=>i.sha256));
 assert.throws(()=>bindVisualReview(evidence,decision,new Set()),/NOT_TRANSMITTED/);const bound=bindVisualReview(evidence,decision,accepted);assert.equal(bound.passed,true);assert.equal(bound.previousHeadSha,identity.headSha);assert.equal(bound.profiles[0].previousScreenshotSha256,evidence.manifest.profiles[0].previousScreenshot.sha256);
 const missing=structuredClone(decision);missing.visualReview.profiles[0].comparison=null;assert.throws(()=>bindVisualReview(evidence,missing,accepted),/COMPARISON_MISSING/);
 const regression=structuredClone(decision);regression.visualReview.profiles[0].comparison.regression=true;assert.equal(bindVisualReview(evidence,regression,accepted).passed,false);
 if(process.env.KATIE_VISUAL_ARTIFACTS)cpSync(newDir,process.env.KATIE_VISUAL_ARTIFACTS,{recursive:true});
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('visible usable controls pass heuristics while immutable evidence still requires independent screenshot review',{timeout:90000},async()=>{
 const profiles=await render(document(true));for(const p of profiles)assert.equal(p.passed,true,p.id+JSON.stringify(p.issues));
 const manifest=visualManifest(identity,profiles),root=mkdtempSync(join(tmpdir(),'visual-evidence-'));
 try{saveVisualEvidence(root,manifest,profiles);const read=readVisualEvidence(root,identity);assert.equal(read.images.length,6);assert.equal(read.manifest.independentReviewRequired,true);assert.equal(read.manifest.passed,true);assert.throws(()=>readVisualEvidence(root,{...identity,headSha:'c'.repeat(40)}),/candidate mismatch/);writeFileSync(join(root,manifest.profiles[0].screenshot.file),Buffer.from('substituted screenshot'));assert.throws(()=>readVisualEvidence(root,identity),/integrity failure/);}finally{rmSync(root,{recursive:true,force:true});}
});
test('actual rendered names, touch sizes, positions and contrast are acceptance failures',{timeout:90000},async()=>{
 const profiles=await render(document(true,'<button style="width:10px;height:10px;background:#eee">x</button><button style="width:60px;height:48px;background:#fff;color:#eee" aria-label="Low contrast">Low</button><button style="width:60px;height:48px;background:#333"></button><button style="position:fixed;left:-50px;top:400px;width:60px;height:48px">Cut</button>'));
 for(const p of profiles){const codes=new Set(p.issues.map(i=>i.code));for(const code of ['accessible-name','control-size','clipped-control','text-contrast'])assert.ok(codes.has(code),p.id+JSON.stringify(p.issues));assert.equal(p.passed,false);}
});
test('retained deployed visual-only inspection returns failed manifest without replaying historical interactions',{timeout:90000},async()=>{
 const keys=['PROJECT_PREVIEW_BYPASS_SECRET','PROJECT_PREVIEW_HOST_PATTERN'],prior=Object.fromEntries(keys.map(k=>[k,process.env[k]]));process.env.PROJECT_PREVIEW_BYPASS_SECRET='synthetic-transport-only';process.env.PROJECT_PREVIEW_HOST_PATTERN='^visual-([a-z0-9]{9})\\.vercel\\.app$';
 try{await withApp(document(false),async origin=>{const {verifyDeployedVisual}=modules()('@/lib/projects/preview'),preview={url:'https://visual-abcdef123.vercel.app/',headSha:identity.headSha,deploymentId:17,statusId:19};const retainedContract={path:'/',scenarios:[{name:'Historical interaction',steps:[{action:'click',selector:'#historical-only-control'},{action:'expectText',selector:'#historical-only-control',value:'Previously accepted'}]}]};const captured=await verifyDeployedVisual(preview,retainedContract,identity.projectId,async(_url,options)=>options.headers?.['x-vercel-protection-bypass']?new Response(null,{status:302,headers:{'set-cookie':'_vercel_jwt=fixture; Path=/; Secure; HttpOnly; Max-Age=105'}}):new Response('Synthetic edge transport',{status:200}),async(c,_origin,options)=>{assert.equal(c,retainedContract);assert.ok(options.timeout<=90000);return runVisualChecks(c,origin,{timeout:60000});});assert.equal(captured.manifest.passed,false);assert.equal(captured.manifest.headSha,identity.headSha);assert.equal(captured.manifest.deploymentId,17);assert.equal(captured.manifest.statusId,19);assert.equal(captured.images.length,6);assert.ok(captured.manifest.profiles.every(p=>p.issues.some(i=>i.code==='undiscernible-control')));assert.ok(captured.manifest.profiles.every(p=>p.issues.every(i=>!i.detail.includes('historical-only-control'))));});}finally{for(const key of keys)if(prior[key]===undefined)delete process.env[key];else process.env[key]=prior[key];}
});

test('focus-only skip links are inspected after reveal while hidden buttons and nonrevealing links still fail',{timeout:90000},async()=>{
 const hidden='#skip{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}';
 const reveal='#skip:focus{width:auto;height:auto;min-width:44px;min-height:44px;padding:16px;margin:0;overflow:visible;clip:auto;top:0;left:0;z-index:100;background:#111;color:white}';
 const valid=await render(document(true,'<style>'+hidden+reveal+'</style><a id="skip" href="#main">Skip to content</a><main id="main">Application content</main>'));
 for(const profile of valid)assert.equal(profile.passed,true,profile.id+JSON.stringify(profile.issues));
 const invalid=await render(document(true,'<style>'+hidden+'</style><a id="skip" href="#main">Skip to content</a><main id="main">Application content</main>'));
 for(const profile of invalid)assert.ok(profile.issues.some(i=>i.element==='#skip'&&i.code==='control-size'),profile.id+JSON.stringify(profile.issues));
 const button=await render(document(true,'<style>'+hidden+reveal+'</style><button id="skip">Hidden action</button><main id="main">Application content</main>'));
 for(const profile of button)assert.ok(profile.issues.some(i=>i.element==='#skip'&&i.code==='control-size'),profile.id+JSON.stringify(profile.issues));
});

test('skip-link reveal must actually focus, unclip and enter the viewport, then restore previous focus',{timeout:30000},async()=>{
 const browser=await playwright.launch({executablePath:await chromium.executablePath(),args:chromium.args.filter(arg=>arg!=='--single-process'),headless:true});
 try{for(const profile of VISUAL_PROFILES){const page=await browser.newPage({viewport:{width:profile.width,height:profile.height},colorScheme:profile.colorScheme,isMobile:profile.isMobile});
  try{for(const variant of ['valid','clipped-offscreen','clipped','offscreen','focus-redirect']){
   const clip=['clipped-offscreen','clipped'].includes(variant)?'rect(0,0,0,0)':'auto',top=['clipped-offscreen','offscreen'].includes(variant)?'-100px':'0';
   const css='#skip{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0)}#skip:focus{width:160px;height:48px;margin:0;clip:'+clip+';left:0;top:'+top+';background:#111;color:white;z-index:100}';
   await page.setContent(document(true,'<style>'+css+'</style><a id="skip" href="#main" '+(variant==='focus-redirect'?'onfocus="document.getElementById(\'reset\').focus()"':'')+'>Skip to content</a><main id="main">Application content</main>'));await page.locator('#reset').focus();
   const result=await inspectVisualPage(page,profile);if(variant==='valid')assert.deepEqual(result.issues,[],profile.id+JSON.stringify(result.issues));else assert.ok(result.issues.some(i=>i.element==='#skip'&&i.code==='focus-reveal'),variant+profile.id+JSON.stringify(result.issues));
   assert.equal(await page.evaluate(()=>document.activeElement?.id),'reset',variant+' must restore the prior focus');
  }}finally{await page.close();}
 }}finally{await browser.close();}
});


test('local Chromium retries only the observed pre-context startup exit, bounded by the original deadline',async()=>{
 const startup=new Error('browserType.launch: Target page, context or browser has been closed\nBrowser logs:');
 const deadline=Date.now()+5000, timeouts=[], browser={};
 const result=await launchLocalChromium(async timeout=>{
  timeouts.push(timeout);
  if(timeouts.length===1)throw startup;
  return browser;
 },deadline);
 assert.equal(result,browser);
 assert.equal(timeouts.length,2);
 assert.ok(timeouts[0]<=5000&&timeouts[1]<timeouts[0]);
 let calls=0;
 await assert.rejects(launchLocalChromium(async()=>{calls++;throw startup},Date.now()+5000),e=>e===startup);
 assert.equal(calls,2,'Repeated startup failure is terminal');
 calls=0;
 await assert.rejects(launchLocalChromium(async()=>{calls++;throw startup},Date.now()+500),e=>e===startup);
 assert.equal(calls,1,'No renewed deadline for startup');
 calls=0;
 const different=new Error('browserType.launch: executable does not exist');
 await assert.rejects(launchLocalChromium(async()=>{calls++;throw different},Date.now()+5000),e=>e===different);
 assert.equal(calls,1,'Other setup failures remain terminal');
});
