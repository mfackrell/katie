import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync,readFileSync,readdirSync,renameSync,symlinkSync,writeFileSync,rmSync,cpSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sharp from 'sharp';
import {chromium as playwright} from 'playwright-core';
import chromium from '@sparticuz/chromium';
import {modules} from './helpers/load-project-modules.mjs';
import {runScenarios,runScenarioMatrix,runVisualChecks,launchLocalChromium} from '../scripts/project-browser-engine.mjs';
import {VISUAL_PROFILES,MATRIX_PROFILES,SHEET,firstScreenArea,firstScreenFeasibility,sheetLayout,sheetLabel,inspectVisualPage,visualManifest,saveVisualEvidence,readVisualEvidence,createVisualComparison,bindVisualReview} from '../scripts/project-visual-check.mjs';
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

// ---- review sheets as evidence ----
// The pictures here are plain colours, one for each thing a sheet shows, so that every place of a composed sheet can be read
// back. `phoneNoise` makes those of the phones large. Composing the sheets of a first review in a browser is tested in its own file.
const COLOUR={prior:[190,40,40],opened:[40,160,40],end:[40,60,190],turned:[190,160,40],turnedEnd:[160,40,160]};
const paint=(width,height,[r,g,b],noise=0)=>sharp({create:noise?{width,height,channels:3,background:'#fff',noise:{type:'gaussian',mean:128,sigma:noise}}:{width,height,channels:3,background:{r,g,b}}}).jpeg({quality:75}).toBuffer();
const captured=(opened,{sheets=true,phoneNoise=0}={})=>Promise.all(VISUAL_PROFILES.map(async profile=>{
 const {width,height}=profile,noise=profile.isMobile?phoneNoise:0,capture={...profile,passed:true,issues:[],controlsInspected:9,image:await paint(width,height,opened,noise)};
 if(!sheets)return capture;
 const last='last screen of "Red & <green>\u0007"',panels=[{label:last,width,height,image:await paint(width,height,COLOUR.end,noise)}];
 if(profile.isMobile)panels.push({label:'landscape, as opened',width:height,height:width,image:await paint(height,width,COLOUR.turned,noise)},{label:'landscape, '+last,width:height,height:width,image:await paint(height,width,COLOUR.turnedEnd,noise)});
 const layout=sheetLayout(profile,[{width,height},...panels]);
 return{...capture,sheet:{image:await paint(layout.width,layout.height,[255,255,255]),panels}};
}));
async function evidenceIn(t,name,candidate,captures){const directory=join(t.root??=mkdtempSync(join(tmpdir(),'review-sheets-')),name);t.after(()=>rmSync(t.root,{recursive:true,force:true}));saveVisualEvidence(directory,visualManifest(candidate,captures),captures);return directory;}
const project=()=>{const {digest}=modules()('@/lib/projects/contract');return{id:identity.projectId,verified_sha:identity.headSha,spec:{finalContract:contract},hash:digest(contract)};};
const decided=(comparison=null)=>({verdict:'pass',visualReview:{headSha:identity.headSha,profiles:VISUAL_PROFILES.map(p=>({id:p.id,passed:true,findings:'Every panel shows a legible board.',comparison}))}});

test('a listed grid that fits no layout is named with the numbers of the window it misses by most',()=>{
 const upright={width:390,height:844},sideways={width:844,height:390},desktop={width:1280,height:900};
 // The header is above the page in a narrow window, the sidebar beside it in a wide one, and neither on a frame-free route.
 assert.deepEqual([upright,sideways,desktop].map(window=>firstScreenArea('/game',window)),[{width:390,height:788},{width:844,height:334},{width:1040,height:900}]);
 assert.deepEqual([upright,sideways,desktop].map(window=>firstScreenArea('/project-pilots/game',window)),[upright,sideways,desktop]);
 assert.deepEqual(firstScreenArea('/project-pilot/project-pilots',sideways),{width:844,height:334});
 const judge=(path,...cells)=>firstScreenFeasibility({path,firstscreen:cells.map((grid,i)=>({selector:'#grid-'+i,...(grid?{cells:grid}:{})}))}).map(({selector,cells,profile,viewport,needed,available,frameFreeFits})=>[selector,cells.join('x'),profile.replace(/-(?:light|dark)/,''),viewport,needed,available,frameFreeFits]);
 assert.deepEqual(judge('/game',[3,3],undefined,[8,8],[7,7]),[['#grid-2','8x8','mobile-390-landscape',sideways,{width:352,height:352},{width:844,height:334},true]]);
 assert.deepEqual(judge('/project-pilots/game',[8,8]),[]);
 // Too high for any phone held sideways, and too wide for any phone held upright: no route helps.
 assert.deepEqual(judge('/game',[10,10]),[['#grid-0','10x10','mobile-390-landscape',sideways,{width:440,height:440},{width:844,height:334},false]]);
 assert.deepEqual(judge('/project-pilots/game',[9,1]),[['#grid-0','9x1','mobile-390',upright,{width:396,height:44},upright,false]]);
 // A route without the frame must fit in every window, not only in the one the framed route misses by most.
 assert.deepEqual(judge('/game',[9,8]).map(entry=>[entry[2],entry.at(-1)]),[['mobile-390-landscape',false]]);
 assert.deepEqual([firstScreenFeasibility({path:'/game'}),judge('/game',undefined)],[[],[]]);
 assert.equal(MATRIX_PROFILES.length,10);
});
test('a sheet fits what the reviewer can take, whatever is on it',()=>{
 for(const profile of VISUAL_PROFILES){
  const {width,height,isMobile}=profile,own={width,height},turned={width:height,height:width};
  const first=isMobile?[own,own,turned,turned]:[own,own],later=isMobile?[own,own,own,turned,turned]:[own,own];
  for(const panels of [first,later])for(let count=1;count<=panels.length;count++){
   const layout=sheetLayout(profile,panels.slice(0,count));
   assert.ok(layout.width<=2048&&layout.height<=2048&&layout.blocks<=2500,JSON.stringify(layout));
   assert.equal(layout.blocks,Math.ceil(layout.width/32)*Math.ceil(layout.height/32));
   // Every panel has its label right above it, lies on the sheet, and covers no other panel and no other label.
   const boxes=layout.panels.map(p=>({left:p.left,right:p.left+p.width,top:p.labelTop,bottom:p.top+p.height}));
   for(const [i,a] of boxes.entries()){
    assert.equal(layout.panels[i].top-a.top,SHEET.label);assert.ok(a.left>=0&&a.right<=layout.width&&a.bottom<=layout.height);
    for(const b of boxes.slice(i+1))assert.ok(a.right<=b.left||b.right<=a.left||a.bottom<=b.top||b.bottom<=a.top);
   }
  }
 }
 const sizes=(id,panels)=>{const profile=VISUAL_PROFILES.find(p=>p.id===id),{width,height}=profile,own={width,height},{blocks,...layout}=sheetLayout(profile,panels.map(kind=>kind==='own'?own:{width:height,height:width}));return[layout.width,layout.height,blocks];};
 assert.deepEqual(sizes('mobile-390-light',['own','own','turned','turned']),[844,1708,1458]);assert.deepEqual(sizes('mobile-430-dark',['own','own','turned','turned']),[932,1876,1770]);
 assert.deepEqual(sizes('mobile-390-light',['own','own','own','turned','turned']),[1170,1708,1998]);assert.deepEqual(sizes('mobile-430-dark',['own','own','own','turned','turned']),[1290,1876,2419]);
 assert.deepEqual(sizes('desktop-dark',['own','own']),[1280,1856,2320]);
 // Six sheets travel in one request body of 2,000,000 bytes.
 assert.ok(6*Math.ceil(SHEET.maxBytes/3)*4<=1_700_000);
 assert.equal(sheetLabel('A "b" <c> & \u0007\u202e'),'A &#34;b&#34; &#60;c&#62; &#38;   ');
});

test('a first review looks at the sheets, and its receipt is accepted by the unchanged rule of the server',async t=>{
 const p=project(),candidate={...identity,contractHash:p.hash},captures=await captured(COLOUR.opened),directory=await evidenceIn(t,'first',candidate,captures);
 const {manifest,images,manifestHash}=readVisualEvidence(directory,candidate);
 for(const [i,profile] of manifest.profiles.entries()){
  assert.ok(images[i].path.endsWith('/review-'+profile.id+'.jpg'));assert.deepEqual(readFileSync(images[i].path),captures[i].sheet.image);
  assert.deepEqual(readFileSync(join(directory,profile.screenshot.file)),captures[i].image,'the capture keeps its place');
  assert.deepEqual(profile.panels.map(panel=>[panel.file,panel.label,panel.width,panel.height]),captures[i].sheet.panels.map((panel,n)=>[`panel-${profile.id}-${n+1}.jpg`,panel.label,panel.width,panel.height]));
  for(const [n,panel] of profile.panels.entries())assert.deepEqual(readFileSync(join(directory,panel.file)),captures[i].sheet.panels[n].image);
 }
 assert.equal(readdirSync(directory).length,1+6+6+4*3+2);
 // The sheets have to be transmitted; the plain captures behind them do not count.
 assert.throws(()=>bindVisualReview({manifest,images,manifestHash},decided(),new Set(manifest.profiles.map(profile=>profile.screenshot.sha256))),/NOT_TRANSMITTED/);
 const receipt=bindVisualReview({manifest,images,manifestHash},decided(),new Set(images.map(image=>image.sha256))),{boundVisualReview}=modules()('@/lib/projects/visual-acceptance');
 assert.deepEqual(receipt.profiles.map(profile=>[profile.screenshotSha256,profile.reviewImageSha256]),manifest.profiles.map((profile,i)=>[profile.screenshot.sha256,images[i].sha256]));
 assert.equal(boundVisualReview(p,receipt),true);assert.equal(boundVisualReview(p,{...receipt,headSha:'c'.repeat(40)}),false);
});

test('sheets and panels that do not belong to the evidence, or were altered, are refused',async t=>{
 const directory=await evidenceIn(t,'altered',identity,await captured(COLOUR.opened)),file=join(directory,'manifest.json'),original=readFileSync(file,'utf8'),phone=VISUAL_PROFILES[0].id;
 const refused=(change,reason)=>{const manifest=JSON.parse(original);change(manifest.profiles[0],manifest);writeFileSync(file,JSON.stringify(manifest));assert.throws(()=>readVisualEvidence(directory,identity),reason,String(change));};
 // Without panels a review image is the comparison with a prior candidate, and there is none.
 refused(p=>{delete p.panels;},/comparison baseline missing/);refused(p=>{p.previousScreenshot=p.screenshot;},/comparison baseline missing/);
 for(const change of [p=>{p.panels=[];},p=>{p.panels.push(p.panels[0]);},p=>{p.panels={};},p=>{p.panels=null;},p=>{delete p.reviewScreenshot;},p=>{p.panels[0].label=7;},p=>{p.panels[1].width=390;},p=>{p.panels[0].height=100;},p=>{p.panels[0]=null;}])refused(change,/review panels invalid/);
 refused(p=>{p.panels.reverse();},/profile mismatch/);refused(p=>{p.panels[0].file='../panel.jpg';},/profile mismatch/);refused(p=>{p.panels[0].mimeType='image/png';},/profile mismatch/);
 refused(p=>{p.panels[0].sha256='0'.repeat(64);},/integrity failure/);refused(p=>{p.panels[0].bytes+=1;},/integrity failure/);
 writeFileSync(file,original);readVisualEvidence(directory,identity);
 for(const name of ['panel-'+phone+'-2.jpg','review-'+phone+'.jpg']){
  const path=join(directory,name),bytes=readFileSync(path),changed=Buffer.from(bytes);changed[changed.length-9]^=1;
  writeFileSync(path,changed);assert.throws(()=>readVisualEvidence(directory,identity),/integrity failure/,name);
  writeFileSync(path+'.other',bytes);rmSync(path);symlinkSync(path+'.other',path);assert.throws(()=>readVisualEvidence(directory,identity),/path invalid/,name);
  rmSync(path);assert.throws(()=>readVisualEvidence(directory,identity),/ENOENT/,name);renameSync(path+'.other',path);
 }
 readVisualEvidence(directory,identity);
});

const next={...identity,headSha:'c'.repeat(40)};
// The colour in the middle of every panel, and the size of the picture.
const seen=async(path,panels)=>{const {data,info}=await sharp(path).raw().toBuffer({resolveWithObject:true});return{size:[info.width,info.height],colours:panels.map(({left,top,width,height})=>{const at=(Math.round(top+height/2)*info.width+Math.round(left+width/2))*info.channels;return Object.entries(COLOUR).find(([,rgb])=>rgb.every((value,i)=>Math.abs(value-data[at+i])<12))?.[0]??'none';})};};
test('a later review shows on one sheet the prior candidate beside everything the current one shows',async t=>{
 const prior=await evidenceIn(t,'prior',identity,await captured(COLOUR.prior)),captures=await captured(COLOUR.opened),current=await evidenceIn(t,'current',next,captures);
 const {manifest,images}=await createVisualComparison(current,prior);
 assert.equal(manifest.previousHeadSha,identity.headSha);
 for(const [i,profile] of VISUAL_PROFILES.entries()){
  const {width,height,isMobile}=profile,own={width,height},turned={width:height,height:width},record=manifest.profiles[i];
  if(isMobile){
   const layout=sheetLayout(profile,[own,own,own,turned,turned]),{size,colours}=await seen(images[i].path,layout.panels);
   assert.deepEqual(size,[layout.width,layout.height]);assert.deepEqual(colours,['prior','opened','end','turned','turnedEnd'],profile.id);
   assert.ok(images[i].bytes<=SHEET.maxBytes);assert.deepEqual(record.panels.map(panel=>panel.label),captures[i].sheet.panels.map(panel=>panel.label));
  }else{
   // The largest picture the reviewer can take holds two desktop windows: the pair, as ever.
   const {size,colours}=await seen(images[i].path,[{left:0,top:28,...own},{left:0,top:height+56,...own}]);
   assert.deepEqual(size,[width,height*2+56]);assert.deepEqual(colours,['prior','opened']);assert.equal(record.panels,undefined);
  }
  assert.equal(readdirSync(current).filter(file=>file.startsWith('panel-'+profile.id)).length,isMobile?3:0,'panels stay while a picture shows them');
 }
 assert.deepEqual(readVisualEvidence(current,next).manifest,manifest);
 const accepted=new Set(images.map(image=>image.sha256)),decision=decided({regression:false,findings:'Same board, new colour.'});decision.visualReview.headSha=next.headSha;
 const receipt=bindVisualReview({manifest,images,manifestHash:'f'.repeat(64)},decision,accepted);assert.equal(receipt.passed,true);assert.equal(receipt.profiles[0].previousScreenshotSha256,manifest.profiles[0].previousScreenshot.sha256);
});

test('a later sheet names the commit of the prior candidate and that of the current one',async t=>{
 const [phone]=VISUAL_PROFILES,{width,height}=phone,own={width,height},turned={width:height,height:width},layout=sheetLayout(phone,[own,own,own,turned,turned]),sheets=[];
 const [before,now]=[await captured(COLOUR.prior),await captured(COLOUR.opened)],at=letter=>({...identity,headSha:letter.repeat(40)});
 for(const [i,[prior,current]] of [['b','c'],['d','c'],['b','e']].entries()){
  const {images}=await createVisualComparison(await evidenceIn(t,'named-'+i,at(current),now),await evidenceIn(t,'named-prior-'+i,at(prior),before));
  sheets.push(await Promise.all(layout.panels.map(({left,labelTop,width})=>sharp(images[0].path).extract({left,top:labelTop,width,height:SHEET.label}).raw().toBuffer())));
 }
 const same=other=>sheets[0].map((strip,i)=>strip.equals(sheets[other][i]));
 assert.deepEqual(same(1),[false,true,true,true,true],'the prior commit stands above its picture only');
 assert.deepEqual(same(2),[true,false,true,true,true],'the current commit stands above its picture');
});

test('a candidate without panels, prior or current, is compared as a pair as before',async t=>{
 for(const [name,older,newer] of [['prior',false,true],['current',true,false],['both',false,false]]){
  const prior=await evidenceIn(t,name+'-prior',identity,await captured(COLOUR.prior,{sheets:older})),current=await evidenceIn(t,name+'-current',next,await captured(COLOUR.opened,{sheets:newer}));
  const {manifest,images}=await createVisualComparison(current,prior);
  for(const [i,{width,height,id}] of VISUAL_PROFILES.entries()){
   const {size,colours}=await seen(images[i].path,[{left:0,top:28,width,height},{left:0,top:height+56,width,height}]);
   assert.deepEqual([size,colours],[[width,height*2+56],['prior','opened']],name+' '+id);assert.equal('panels' in manifest.profiles[i],false);
  }
  assert.deepEqual(readdirSync(current).filter(file=>file.startsWith('panel-')),[]);assert.equal(readdirSync(current).length,19);
 }
});

test('a comparison sheet that stays too large at the lower quality gives way to the pair; one that fits is kept',async t=>{
 for(const [phoneNoise,sheet] of [[12,true],[24,false]]){
  const prior=await evidenceIn(t,'prior-'+phoneNoise,identity,await captured(COLOUR.prior,{phoneNoise})),current=await evidenceIn(t,'current-'+phoneNoise,next,await captured(COLOUR.opened,{phoneNoise}));
  const {manifest,images}=await createVisualComparison(current,prior);
  for(const [i,profile] of VISUAL_PROFILES.entries())if(profile.isMobile){
   const {width}=await sharp(images[i].path).metadata();
   assert.deepEqual([width===profile.width*3,Boolean(manifest.profiles[i].panels)],[sheet,sheet],phoneNoise+' '+profile.id+' '+images[i].bytes);
   assert.ok(images[i].bytes<=(sheet?SHEET.maxBytes:250_000));
  }
 }
});
