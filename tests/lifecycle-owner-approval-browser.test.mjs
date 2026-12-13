import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {chromium} from 'playwright-core';
import bundledChromium from '@sparticuz/chromium';

test('owner sees one exact proposal; only committed decisions change status',{timeout:90000},async()=>{
 const browser=await chromium.launch({executablePath:process.env.KATIE_TEST_CHROMIUM||await bundledChromium.executablePath(),args:bundledChromium.args,headless:true});
 try{
  const page=await browser.newPage(),posts=[],errors=[];page.on('pageerror',e=>errors.push(e.message));let state='pending',fail=false,release,holdDiscovery;let slowGets=0;
  const position={cumulativeTokens:625000,developmentTokens:448279,developmentCalls:32,completionCalls:4,completionTokens:60000,assessmentTokens:60000,assessmentCalls:null,accountEncumberedTokens:474895,developmentConsumedCalls:28,committedMicrousd:'5657365',outstandingMicrousd:'123450',ceilingMicrousd:'10000000',expiresAt:Date.now()+3600000};
  let proposal={id:'c'.repeat(64),binding:{taskId:'11111111-1111-4111-8111-111111111111',projectId:'22222222-2222-4222-8222-222222222222',scopeHash:'f'.repeat(64)},checkpointSha:'a'.repeat(40),scope:'unchanged scope',acceptance:'frozen requirements',currentPhase:'repair',completed:['implementation','initial_review'],remaining:['repair','verification','final_review','do_completion','assessment'],shortages:['nativeCalls'],uncertainties:['token_estimate_unknown'],evidence:[],current:position,proposed:{...position,developmentCalls:34},additions:{tokens:0,nativeCalls:2},estimatedIncrementalMicrousd:null,conservativeIncrementalMicrousd:null,knownEstimatedIncrementalMicrousd:'66000',unestimatedCostStages:['assessment','browser_delivery'],expiresAt:Date.now()+3600000};
  const code=ts.transpileModule(readFileSync('components/lifecycle-owner-approval.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  const scripts=['react/umd/react.production.min.js','react-dom/umd/react-dom.production.min.js'].map(p=>readFileSync('node_modules/'+p,'utf8'));
  const html=`<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script>${scripts.join('\n')}</script><script>const exports={};const require=name=>name==='react'?React:name==='react/jsx-runtime'?{Fragment:React.Fragment,jsx:(t,p,k)=>React.createElement(t,{...p,key:k}),jsxs:(t,p,k)=>React.createElement(t,{...p,key:k})}:{ownerSessionBearer:async()=> 'synthetic-owner-session'};${code};ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(exports.LifecycleOwnerApproval));</script></body></html>`;
  await page.route('http://localhost/**',async route=>{
   const req=route.request();if(!new URL(req.url()).pathname.startsWith('/api/'))return route.fulfill({contentType:'text/html',body:html});
   assert.equal(req.headers().authorization,'Bearer synthetic-owner-session');
   if(req.method()==='POST'){
    posts.push(req.postDataJSON());await new Promise(r=>{release=r});
    if(fail)return route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({state:'stale',error:'Task changed. Refresh before deciding again.'})});
    state=posts.at(-1).decision;
   }
   if(req.method()==='GET'&&holdDiscovery){slowGets++;await holdDiscovery;}
   if(state==='unavailable')return route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({state:'evidence_required',error:'Approval evidence unavailable; no proposal.'})});
   return route.fulfill({contentType:'application/json',body:JSON.stringify({state,proposal})});
  });
  await page.goto('http://localhost/approval');
  const approve=page.getByRole('button',{name:'Approve exactly this amendment'});try{await approve.waitFor({timeout:5000});}catch(e){assert.fail(JSON.stringify({errors,body:await page.locator('body').innerText()}));}
  const text=await page.locator('body').innerText();for(const expected of ['2 additional native calls','0 additional cumulative tokens','$5.66','$0.12','$10.00','Unknown','Protected completion','Protected assessment','initial_review','Known stages’ estimated spending: $0.07','Costs remain unestimated for: assessment, browser_delivery','total completion cost remains unknown'])assert.ok(text.includes(expected),expected);
  assert.equal(posts.length,0);await approve.click();try{await page.getByRole('button',{name:'Recording decision…'}).waitFor({timeout:5000});}catch{assert.fail(JSON.stringify({errors,posts,body:await page.locator('body').innerText()}));}
  assert.equal(await page.getByText('Amendment authorized; continuation queued',{exact:true}).count(),0);
  assert.deepEqual(posts,[{taskId:proposal.binding.taskId,proposalId:proposal.id,decision:'approved'}]);while(!release)await new Promise(r=>setTimeout(r,5));release();release=undefined;
  await page.getByText('Amendment authorized; continuation queued',{exact:true}).waitFor();await page.reload();await page.getByText('Amendment authorized; continuation queued',{exact:true}).waitFor();assert.equal(posts.length,1);
  state='pending';fail=true;await page.reload();await approve.click();try{await page.getByRole('button',{name:'Recording decision…'}).waitFor({timeout:5000});}catch{assert.fail(JSON.stringify({errors,posts,body:await page.locator('body').innerText()}));}while(!release)await new Promise(r=>setTimeout(r,5));release();release=undefined;await page.getByRole('alert').waitFor();assert.equal(await page.getByText('Amendment authorized; continuation queued',{exact:true}).count(),0);
  assert.equal(await approve.count(),0,'a stale decision must become non-actionable');
  await page.getByRole('button',{name:'Refresh proposal and status'}).click();
  await approve.waitFor();
  fail=false;await page.getByRole('button',{name:'Reject amendment',exact:true}).click();try{await page.getByRole('button',{name:'Recording decision…'}).waitFor({timeout:5000});}catch{assert.fail(JSON.stringify({errors,posts,body:await page.locator('body').innerText()}));}while(!release)await new Promise(r=>setTimeout(r,5));release();release=undefined;await page.getByText('Owner rejected; saved work remains recoverable',{exact:true}).waitFor();assert.equal(posts.at(-1).decision,'rejected');
  for(const value of ['expired','stale','resumed','continuation_failed']){state=value;await page.reload();if(value==='resumed')await page.getByRole('region',{name:'Development resource approval'}).waitFor();else await page.getByRole('dialog').waitFor();assert.equal(await approve.count(),0);}
  const beforeReentry=posts.length;
  const parentAmendment={projectTokens:{current:1894000,proposed:1950309},root:{current:1894000,proposed:1950309},worker:{current:665720,proposed:759931}};
  proposal={...proposal,current:{...position,committedMicrousd:'348371',outstandingMicrousd:'0'},proposed:{...position,ceilingMicrousd:'8850954'},
   conservativeIncrementalMicrousd:'8502583',evidence:[{parentAmendment,currentDelegated:{developmentTokens:450000,packageTokens:510000},
    resources:{developmentTokens:512211,packageTokens:572211}}]};
  state='pending';await page.reload();await approve.waitFor();
  const exact=await page.getByRole('dialog').innerText();
  for(const part of ['$8.850954','$0.348371','Maximum additional native spending is $8.502583','759,931','512,211'])assert.ok(exact.includes(part),part);
  assert.equal(posts.length,beforeReentry);
  proposal={version:'ordinary-native-authorization-v1',id:'d'.repeat(64),binding:proposal.binding,model:'gpt-5.3-codex',scope:{frozen:true},current:{nativeAuthorityEstablished:false,projectTokens:300000,projectEncumberedTokens:5000},proposed:{cumulativeTokens:180000,developmentTokens:120000,developmentCalls:12,completionTokens:60000,completionCalls:4,assessmentTokens:60000,assessmentCalls:4,ceilingMicrousd:'5040000',perCallMicrousd:'3360000',durationSeconds:3600},expiresAt:Date.now()+3600000};
  if(process.env.KATIE_ORDINARY_PROPOSAL_FILE)proposal=JSON.parse(readFileSync(process.env.KATIE_ORDINARY_PROPOSAL_FILE,'utf8'));
  state='pending';await page.reload();const initial=page.getByRole('button',{name:'Approve exactly this authority'});await initial.waitFor();
  const initialText=await page.locator('body').innerText();for(const text of ['not yet established','Protected completion','Protected assessment','not estimated spending',proposal.binding.taskId])assert.ok(initialText.includes(text),text);
  const previous=posts.length;await initial.click();while(!release)await new Promise(r=>setTimeout(r,5));
  assert.equal(posts.length,previous+1);assert.deepEqual(posts.at(-1),{taskId:proposal.binding.taskId,proposalId:proposal.id,decision:'approved'});
  assert.equal(await page.getByText('Amendment authorized; continuation queued',{exact:true}).count(),0);release();release=undefined;
  await page.getByText('Amendment authorized; continuation queued',{exact:true}).waitFor();
  assert.deepEqual(errors,[]);
  // A failed status fetch cannot create a blocking modal without an actual offer.
  state='unavailable';await page.reload();const statusRegion=page.getByRole('region',{name:'Development resource approval'});
  await statusRegion.getByRole('alert').waitFor();assert.equal(await statusRegion.getByRole('alert').innerText(),'Approval evidence unavailable; no proposal.');
  assert.equal(await page.getByRole('dialog').count(),0);assert.equal(await initial.count(),0);
  const decisionsBeforeRefresh=posts.length;state='pending';await statusRegion.getByRole('button',{name:'Refresh proposal and status'}).click();
  await page.getByRole('dialog').waitFor();await initial.waitFor();assert.equal(posts.length,decisionsBeforeRefresh);assert.deepEqual(errors,[]);
  // A real retained owner read crossed both the 15s poll and 20s request
  // deadline. Advance the browser clock while its response is still in flight.
  let answer;
  holdDiscovery=new Promise(resolve=>{answer=resolve;});
  await page.clock.install();
  const started=page.waitForRequest(req=>req.url().includes('/api/projects/lifecycle-approval'));
  await page.reload();await started;
  await page.clock.runFor(31000);
  const requestCount=await page.evaluate(()=>performance.getEntriesByType('resource').filter(e=>e.name.includes('/api/projects/lifecycle-approval')).length);
  answer();
  await initial.waitFor({timeout:5000});
  assert.equal(slowGets,1,'a timer must not overlap an authentication or evidence read');
  assert.equal(requestCount,0,'the active evidence read should not time out after 20 seconds');
  await page.clock.runFor(30000);
  assert.equal(slowGets,1,'a displayed pending proposal should not trigger a fresh inspection every tick');
  state='stale';proposal={...proposal,expiresAt:await page.evaluate(()=>Date.now()+90000)};
  const refetch=page.waitForRequest(req=>req.url().includes('refresh=true'),{timeout:5000});
  await page.getByRole('button',{name:'Refresh proposal and status'}).click();
  await refetch;
  await page.getByText(/Proposal stale/).waitFor();
  assert.equal(await initial.count(),0);
  await page.clock.runFor(60000);
  assert.equal(slowGets,2,'a stale offer must not reauthenticate the same evidence every tick');
  state='pending';proposal={...proposal,id:'e'.repeat(64),expiresAt:proposal.expiresAt+3600000};
  await page.clock.runFor(46000);
  await initial.waitFor({timeout:5000});
  assert.equal(slowGets,3,'check once when a fresh offer becomes possible');
  assert.equal(posts.length,decisionsBeforeRefresh);
 }finally{await browser.close();}
});

test('actual lifecycle modal remains above conversation at desktop/mobile light/dark; footer, errors, and committed decisions',{timeout:150000},async()=>{
 // The bundled Lambda Chromium can terminate/hang when its single-process
 // contexts are recycled. Each profile gets its own isolated local browser.
 const executablePath=process.env.KATIE_TEST_CHROMIUM||await bundledChromium.executablePath();
  const code=ts.transpileModule(readFileSync('components/lifecycle-owner-approval.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  const scripts=['react/umd/react.production.min.js','react-dom/umd/react-dom.production.min.js'].map(p=>readFileSync('node_modules/'+p,'utf8'));
  const position={cumulativeTokens:265000,developmentTokens:205000,developmentCalls:12,completionCalls:4,completionTokens:60000,assessmentTokens:60000,assessmentCalls:4,accountEncumberedTokens:52178,developmentConsumedCalls:4,committedMicrousd:'132326',outstandingMicrousd:'0',ceilingMicrousd:'3710000',expiresAt:Date.now()+3600000};
  const proposal={id:'e'.repeat(64),binding:{taskId:'11111111-1111-4111-8111-111111111111',projectId:'22222222-2222-4222-8222-222222222222',scopeHash:'f'.repeat(64)},checkpointSha:'a'.repeat(40),scope:{requirements:Array.from({length:100},(_,i)=>'Frozen requirement '+i)},acceptance:'unchanged acceptance',currentPhase:'implementation',completed:[],remaining:['implementation','review','delivery'],shortages:['nativeCalls'],uncertainties:['token_estimate_unknown'],evidence:[],current:position,proposed:{...position,developmentCalls:16},additions:{tokens:0,nativeCalls:4},estimatedIncrementalMicrousd:null,conservativeIncrementalMicrousd:null,expiresAt:Date.now()+3600000};
  const html='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;font:16px sans-serif}#root{position:relative;height:128px;overflow:hidden;transform:translateZ(0)}#conversation{position:fixed;inset:0;z-index:2147483647;background:#71717a}body:not(:has(dialog[open])) #conversation{z-index:-1}</style></head><body><div id="root"></div><button id="conversation" onclick="window.backgroundClicks++">Conversation content</button><script>'+scripts.join('\n')+'</script><script>window.backgroundClicks=0;window.committed=0;const exports={};const require=name=>name==="react"?React:name==="react/jsx-runtime"?{Fragment:React.Fragment,jsx:(t,p,k)=>React.createElement(t,{...p,key:k}),jsxs:(t,p,k)=>React.createElement(t,{...p,key:k})}:{ownerSessionBearer:async()=> "synthetic-owner-session"};'+code+';ReactDOM.createRoot(document.getElementById("root")).render(React.createElement(exports.LifecycleOwnerApproval,{onCommitted:()=>window.committed++}));</script></body></html>';
  for(const viewport of [{width:1440,height:900},{width:390,height:844}])for(const colorScheme of ['light','dark']){
   const profile=viewport.width+'x'+viewport.height+' '+colorScheme;
   console.log('LIFECYCLE_MODAL_START '+profile);
   const browser=await chromium.launch({executablePath,args:bundledChromium.args.filter(arg=>arg!=='--single-process'),headless:true,timeout:20000});
   try{
    const context=await browser.newContext({viewport,colorScheme});
    const page=await context.newPage(),posts=[],errors=[];page.setDefaultTimeout(10000);page.setDefaultNavigationTimeout(15000);
    let state='expired',fail=true,gets=0;page.on('pageerror',e=>errors.push(e.message));
    await page.route('http://localhost/**',async route=>{
     const request=route.request(),url=new URL(request.url());if(!url.pathname.startsWith('/api/'))return route.fulfill({contentType:'text/html',body:html});
     assert.equal(request.headers().authorization,'Bearer synthetic-owner-session');
     if(request.method()==='POST'){
      posts.push(request.postDataJSON());
      if(fail)return route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({error:'Exact submission failure: task changed.'})});
      state=posts.at(-1).decision;
     }else{gets++;if(url.searchParams.get('refresh')==='true')state='pending';}
     return route.fulfill({contentType:'application/json',body:JSON.stringify({state,proposal})});
    });
    await page.goto('http://localhost/modal');const modal=page.getByRole('dialog');await modal.waitFor();
    assert.equal(await modal.evaluate(el=>el.matches(':modal')),true,'Must use the browser top layer');
    assert.equal(await modal.evaluate(el=>getComputedStyle(el,'::backdrop').backgroundColor),'rgba(0, 0, 0, 0.68)');
    assert.equal(await modal.evaluate(el=>getComputedStyle(el).backgroundColor),colorScheme==='light'?'rgb(255, 255, 255)':'rgb(24, 24, 27)');
    assert.equal(await page.getByRole('button',{name:'Approve exactly this amendment'}).count(),0,'Expired offers cannot be approved');
    const refresh=modal.getByRole('button',{name:'Refresh proposal and status'});
    await refresh.click();const approve=modal.getByRole('button',{name:'Approve exactly this amendment'}),reject=modal.getByRole('button',{name:'Reject amendment'});await approve.waitFor();
    const scroll=modal.locator('.katie-lifecycle-body'),footer=modal.locator('footer');
    await scroll.locator('summary').click();
    const before=await footer.boundingBox();const overflow=await scroll.evaluate(el=>{el.scrollTop=el.scrollHeight;return {top:el.scrollTop,height:el.scrollHeight,visible:el.clientHeight}});
    assert.ok(overflow.top>0&&overflow.height>overflow.visible,'Terms scroll independently');
    const after=await footer.boundingBox();assert.deepEqual(after,before,'Footer must not move as terms scroll');
    for(const button of [approve,reject,refresh]){
     const rect=await button.boundingBox();assert.ok(rect&&rect.x>=0&&rect.y>=0&&rect.x+rect.width<=viewport.width&&rect.y+rect.height<=viewport.height&&rect.height>=44);
     assert.ok(await button.evaluate(el=>{const b=el.getBoundingClientRect();return el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))}),'Conversation must not cover any action');
    }
    await page.mouse.click(1,1);assert.equal(await page.evaluate(()=>window.backgroundClicks),0,'Backdrop blocks underlying conversation');
    await approve.click();await modal.getByRole('alert').waitFor();assert.equal(await modal.getByRole('alert').innerText(),'Exact submission failure: task changed.');assert.equal(await page.evaluate(()=>window.committed),0);
    assert.equal(await modal.evaluate(el=>el.matches(':modal')),true);
    assert.deepEqual(posts[0],{taskId:proposal.binding.taskId,proposalId:proposal.id,decision:'approved'});
    fail=false;const getCount=gets;const refreshed=page.waitForResponse(r=>r.request().method()==='GET'&&new URL(r.url()).pathname==='/api/projects/lifecycle-approval');await approve.click();await modal.waitFor({state:'hidden'});await refreshed;
    await page.getByText('Amendment authorized; continuation queued',{exact:true}).waitFor();assert.equal(await page.evaluate(()=>window.committed),1);
    assert.ok(gets>getCount,'Refresh server state after confirmed approval');assert.equal(posts.length,2);
    state='pending';await page.reload();await modal.waitFor();await modal.getByRole('button',{name:'Close approval'}).click();await modal.waitFor({state:'hidden'});await page.getByRole('button',{name:'Review development approval'}).click();await modal.waitFor();
    await modal.getByRole('button',{name:'Reject amendment'}).click();await modal.waitFor({state:'hidden'});await page.getByText('Owner rejected; saved work remains recoverable',{exact:true}).waitFor();
    assert.equal(posts.at(-1).decision,'rejected');assert.deepEqual(errors,[]);
    console.log('LIFECYCLE_MODAL_PASS '+profile);
   }catch(error){throw new Error('Lifecycle modal profile '+profile+': '+error.message,{cause:error});}
   finally{await browser.close();}
  }
});
