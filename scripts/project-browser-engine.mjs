import {chromium as playwright} from 'playwright-core';
import chromium from '@sparticuz/chromium';
import {accessSync,constants} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {VISUAL_PROFILES,MATRIX_PROFILES,SHEET,sheetLayout,sheetLabel,inspectVisualPage,gatherVisualPage} from './project-visual-check.mjs';
import {PERCEPTION,measureFirstScreen,keepPaused,judgeFirstScreen,sameFirstScreen,unsettledFirstScreen,MEASURE_ATTEMPTS,PixelProbe,describeTarget,gatherTarget,unstableTarget,attributeIssues,validatePlatformFindings,platformReference,groupFindings,foldFindings,boundedJoin,profileSetLabel,describeProfiles} from './project-perception.mjs';
// Only the trusted parent of the browser namespace calls this. The extracted
// binary and its fonts are prepared on the CI runner before UID mapping;
// unprivileged child processes must never invoke tar/chown for /tmp/fonts.
export async function prepareTrustedChromium() {
  const executablePath = await chromium.executablePath();
  if(executablePath !== '/tmp/chromium')throw Error('Unexpected Chromium executable location');
  accessSync(executablePath,constants.X_OK);
  return executablePath;
}
import {validateContract} from './project-context.mjs';
const TOTAL_MS=150000;
// Time allowances are derived from the size of the approved contract and of the
// profile list, never from one project. Measured on a loaded four-core machine
// with a synthetic 30-step, 3-scenario contract: about 0.5 s per profile to
// start a browser, 0.8 s per scenario (fresh context, settled navigation) and
// up to 0.14 s per step with pixel measurement. The per-unit allowances are
// about three times those figures, and no allowance is ever smaller than the
// fixed budgets used before (150 s matrix, 75 s captures).
const BUDGET=Object.freeze({start:35_000,profile:2_000,scenario:2_500,step:500,capture:75_000,control:3_000});
export function acceptanceBudget(contract,{profiles=MATRIX_PROFILES}={}){
 validateContract(contract);
 const scenarios=contract.scenarios.length,steps=contract.scenarios.reduce((sum,scenario)=>sum+scenario.steps.length,0);
 // matrixMs includes starting the application under test, as it always has.
 const matrixMs=Math.max(150_000,BUDGET.start+profiles.length*(BUDGET.profile+scenarios*BUDGET.scenario+steps*BUDGET.step));
 const captureMs=BUDGET.capture,controlMs=Math.max(30_000,profiles.length*BUDGET.control);
 return{scenarios,steps,profiles:profiles.length,matrixMs,captureMs,controlMs,totalMs:controlMs+matrixMs+captureMs};
}
// Receipts allow 2000 characters per check detail.
const DETAIL_LIMIT=1900;
const budgetExceeded=what=>`budget-exceeded: the time allowed for rendered acceptance ran out ${what}; no result was assumed`;
const sameIssue=(a,b)=>a.code===b.code&&a.element===b.element&&a.detail===b.detail;
// The time an operation may take: its own limit, or what the budget has left when that is less. A timeout under such a cut
// limit says nothing about the page. It is an expired budget, also when it fires a few milliseconds before the clock
// reaches the deadline; a timeout under the full limit stays the page's own failure.
const allowance=(limit,deadline)=>{const left=deadline-Date.now();return{timeout:Math.max(1,Math.min(limit,left)),cut:left<limit};};
const timedOut=error=>error?.name==='TimeoutError';
const LAUNCH_MS=20_000;
// Tells the caller, who sees only the error, that the budget ended the run: by a cut limit or by closing the browser.
const markExpired=(error,cut,ended=false)=>ended||(cut&&timedOut(error))?Object.assign(error,{expired:true}):error;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
// A measurement of the first screen counts when the same page gives it again this much later: several drawn frames, so a
// layout that a script is still moving is not mistaken for one at rest.
const FIRST_SCREEN_PAUSE=100;

// Chromium can exit before opening any context (observed during the isolated
// visual-capture matrix). Retry only that startup failure, within the original
// deadline and with identical launch options. Never replay a rendered assertion,
// navigation, click, screenshot or a deployed application's browser session.
export async function launchLocalChromium(launch,deadline){
 const start=async()=>{const {timeout,cut}=allowance(LAUNCH_MS,deadline);try{return await launch(timeout);}catch(error){throw markExpired(error,cut);}};
 try{return await start();}
 catch(error){
  if(!/^browserType\.launch: Target page, context or browser has been closed(?:\n|$)/.test(String(error?.message??''))||deadline-Date.now()<1500)throw error;
  console.warn('Local Chromium exited during startup; one bounded fresh launch');
  await new Promise(resolve=>setTimeout(resolve,250));
  if(deadline-Date.now()<1000)throw error;
  return start();
 }
}
export function localRequestAllowed(raw, origin, method = 'GET') {
  try {
    const url = new URL(raw);
    return url.origin === origin && !url.username && !url.password && ['http:','https:'].includes(url.protocol) && ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(method);
  } catch { return false; }
}
export function platformToolbar(raw,type,deployed){try{const u=new URL(raw);return deployed&&type==='script'&&u.origin==='https://vercel.live'&&u.pathname==='/_next-live/feedback/feedback.js';}catch{return false;}}
/** Never install Preview bypass auth in Chromium's cookie jar. Playwright's
 * addCookies(url=...) can make it visible to child domains; inject only into
 * a single exact-origin request after the network-confinement check.
 */
export function protectedPreviewHeaders(url, origin, original, cookies) {
 const expected=origin+'/';
 const cookie=cookies.length===1?cookies[0]:null;
 if(new URL(url).origin!==origin||!cookie||cookie.url!==expected||
    cookie.name!=='_vercel_jwt'||typeof cookie.value!=='string'||!cookie.value||
    !cookie.secure||!cookie.httpOnly)
   throw Error('Protected Preview request must stay bound to the exact deployment origin');
 const headers={...original};
 const appCookies=Object.entries(headers).filter(([key])=>key.toLowerCase()==='cookie')
  .flatMap(([,value])=>String(value).split(';').map(v=>v.trim()))
  .filter(value=>value&&!/^_vercel_jwt\s*=/i.test(value));
 for(const key of Object.keys(headers))if(key.toLowerCase()==='cookie')delete headers[key];
 // Preserve unrelated first-party application cookies; replace, never duplicate
 // an existing _vercel_jwt. Off-origin requests never reach this function.
 return {...headers,cookie:[...appCookies,'_vercel_jwt='+cookie.value].join('; '),
  'x-vercel-skip-toolbar':'1'};
}
// The scenarios whose last screen the reviewer is shown, at most one for each review sheet: first those that open a
// registered position, because they reach the late states of a game, then in contract order.
const framedScenarios=contract=>{
 const late=({steps})=>{const first=steps.find(step=>step.action==='goto');return Boolean(first)&&new URL(first.path,'http://127.0.0.1').searchParams.has('position');};
 const order=contract.scenarios.map((scenario,index)=>index);
 return[...order.filter(i=>late(contract.scenarios[i])),...order.filter(i=>!late(contract.scenarios[i]))].slice(0,VISUAL_PROFILES.length);
};
const samePage=(first,second)=>new URL(first,'http://127.0.0.1').pathname===new URL(second,'http://127.0.0.1').pathname;
export async function runScenarios(contract, origin, { executablePath, timeout = TOTAL_MS - 15_000, deployed = false, cookies = [], proxy, visualProfile, profile, perception = !deployed, excused, observe, cache = new Map(), control = false, browser: shared, signals, frames } = {}) {
  validateContract(contract);
  const platform = validatePlatformFindings(excused);
  const parsed = new URL(origin);
  if ((!deployed && (parsed.hostname !== '127.0.0.1' || parsed.protocol !== 'http:')) || (deployed && (parsed.protocol!=='https:' || !/^[a-z0-9-]+\.vercel\.app$/i.test(parsed.hostname))) || parsed.pathname !== '/' || parsed.search || parsed.hash || parsed.username || parsed.password) throw Error('Local browser origin required');
  let browser, timer;
  const checks = [];
  const deadline = Date.now() + timeout, STEP_MS = deployed ? 20_000 : 10_000;
  // Whether the limit of the operation now running was cut by the deadline, and whether the deadline closed the browser.
  let limited = false, ended = false;
  const limit = most => { const { timeout: allowed, cut } = allowance(most, deadline); limited = cut; return allowed; };
  // Contract targets are measured on rendered pixels in every matrix profile.
  // The deployed Preview path runs these same functions; pixel measurement is
  // off there by default only because its serverless time limit cannot hold
  // it (measured on a real contract: about 17-22 s per profile). Perceivability
  // is enforced by the isolated CI acceptance of the very same head commit.
  const measuring = Boolean(profile) && perception;
  // The elements the contract wants on the first screen, and those of them this profile already waited for in vain.
  const listed = profile && !visualProfile ? contract.firstscreen ?? [] : [], absent = new Set();
  try {
    // Keep the multi-process browser for isolated local CI. The Lambda-tuned
    // Chromium executable needs its packaged --single-process argument when
    // running inside Vercel. In that mode use a fresh browser per scenario:
    // recycling its contexts can terminate the entire serverless browser.
    const launch = async (launchTimeout=limit(LAUNCH_MS)) => playwright.launch({
      executablePath: executablePath ?? await chromium.executablePath(),
      args: deployed ? chromium.args : chromium.args.filter(arg=>arg!=='--single-process'),
      ...(proxy?{proxy}:{}), headless: true,
      timeout: launchTimeout
    });
    // A caller-owned browser (unit execution) is shared between units and is
    // never launched or closed here; each scenario still gets a fresh context.
    let context;
    if (shared) browser = shared;
    else if (!deployed) browser = await launchLocalChromium(launch,deadline);
    timer = setTimeout(() => { ended = true; void (shared ? context?.close() : browser?.close())?.catch(() => {}); }, Math.max(1, deadline - Date.now()));
    for (const [scenarioIndex, scenario] of (visualProfile?[{name:'Rendered visual inspection',steps:[]}]:contract.scenarios).entries()) {
    if(deployed && !shared) browser = await launch();
    // Scenarios are independent test cases. Navigation within a scenario keeps
    // its storage, so reload persistence is tested without contaminating peers.
    const viewportProfile=visualProfile??profile;
    context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false,...(viewportProfile?{viewport:{width:viewportProfile.width,height:viewportProfile.height},screen:{width:viewportProfile.width,height:viewportProfile.height},colorScheme:viewportProfile.colorScheme,isMobile:viewportProfile.isMobile,hasTouch:viewportProfile.isMobile,deviceScaleFactor:1}:{}),...(deployed?{extraHTTPHeaders:{'x-vercel-skip-toolbar':'1'}}:{}) });
    if(deployed && (cookies.length!==1||cookies[0]?.url!==origin+'/'))throw Error('Exact-origin Preview authorization required');
    let denied = [], starved = false;
    // Document responses with a server error status: an unhealthy deployment,
    // reported to unit execution as an infrastructure signal.
    const serverErrors = [];
    const signal = (message, expired = Date.now() >= deadline) => signals?.push({ index: scenarioIndex, message: message ?? null, expired: Boolean(message) && expired, serverErrors: [...serverErrors] });
    await context.route('**/*', async route => {
      const request = route.request();
      if (!localRequestAllowed(request.url(), origin, request.method())) {
        // Vercel can inject its developer toolbar into a Preview even when
        // automation suppression is requested. Abort that exact platform script
        // too; it is not application functionality and never receives a request.
        if(!platformToolbar(request.url(),request.resourceType(),deployed))denied.push('External or unsupported request blocked');
        await route.abort('blockedbyclient');
      } else {
        // continue() lets Chromium follow redirects without another route hook.
        // Fetch one hop in Playwright, then fulfill it so the browser's next
        // request is independently checked before any bytes leave the process.
        const { timeout: allowed, cut } = allowance(STEP_MS, deadline);
        try {
          const response = await route.fetch({ ...(deployed?{headers:protectedPreviewHeaders(request.url(),origin,request.headers(),cookies)}:{}),maxRedirects: 0, timeout: allowed });
          if (response.status() >= 500 && request.isNavigationRequest()) serverErrors.push(response.status());
          const location = response.headers().location;
          if (location && response.status() >= 300 && response.status() < 400 &&
              !localRequestAllowed(new URL(location, request.url()).href, origin, request.method())) {
            denied.push('External redirect blocked');
            await route.abort('blockedbyclient');
          } else await route.fulfill({ response });
        } catch (error) {
          if (cut && timedOut(error)) starved = true; else denied.push('Local request failed');
          await route.abort('failed').catch(() => {});
        }
      }
    });
    // WebSockets are unnecessary for acceptance and could bypass HTTP routing.
    await context.routeWebSocket('**/*', socket => { denied.push('WebSocket blocked'); socket.close(); });
      const page = await context.newPage();
      // The first screen is looked at between the pictures of the page.
      if (listed.length) { const shoot = page.screenshot.bind(page); page.screenshot = options => keepPaused(page, () => shoot(options)); }
      page.on('popup', popup => { denied.push('Unexpected popup blocked'); void popup.close(); });
      page.on('download', download => { denied.push('Unexpected download blocked'); void download.cancel(); });
      const stepTimeout = () => limit(STEP_MS);
      // A request that the budget cut off leaves a page nobody can judge.
      const assertServed = () => { if (starved && !denied.length) throw Error(budgetExceeded('while the page was loading')); };
      let assertions = 0, current = null;
      // Audit findings the candidate answers for, findings on its contract
      // targets (never excusable), and findings the platform reference excuses.
      const stateIssues=[],targetIssues=[],platformIssues=[];
      const record=observed=>{
        const attributed=attributeIssues(observed.allIssues??observed.issues,platform,profile.id);
        for(const issue of attributed.project.slice(0,32))if(stateIssues.length<24&&!stateIssues.some(old=>sameIssue(old,issue)))stateIssues.push(issue);
        for(const issue of attributed.platform)if(platformIssues.length<64&&!platformIssues.some(old=>sameIssue(old,issue)))platformIssues.push(issue);
      };
      const audit=async()=>{if(profile)record(await inspectVisualPage(page,profile,{pixels:perception,cache,complete:true,deadline:Date.now()+stepTimeout()}));};
      const noteTarget=(issues,step)=>{for(const issue of issues)if(targetIssues.length<24&&!targetIssues.some(old=>old.code===issue.code&&old.element===issue.element))targetIssues.push(step?{...issue,action:step.action,selector:step.selector}:issue);};
      // Measures the asserted or operated target in the state the step sees.
      // An assertion does not change the page, so its target and the page audit
      // of that same state share one set of pictures. Returns whether the
      // audit of this state was recorded.
      const perceive=async(target,step,expecting)=>{
        for(let attempt=1;;attempt++){
          const probe=new PixelProbe(page,{deadline:Date.now()+stepTimeout()});
          let gathered,inspection=null,settled;
          try{
            const facts=await describeTarget(target,{action:step.action,expected:step.value??'',selector:step.selector,deadline:probe.deadline});
            if(expecting&&!facts.moved.length)inspection=await gatherVisualPage(page,profile,{probe,pixels:true,cache,complete:true});
            gathered=await gatherTarget(probe,target,{action:step.action,expected:step.value??'',mobile:profile.isMobile,cache,selector:step.selector,facts});
          }finally{settled=await probe.settle();}
          await gathered.restore();
          const result=gathered.conclude(settled);
          if(result.unstable&&attempt<MEASURE_ATTEMPTS)continue;
          noteTarget(result.unstable?[unstableTarget(result.facts)]:result.issues,step);
          if(!inspection||result.unstable)return false;
          // A page that moved during the shared pictures is audited on its own.
          const observed=inspection.conclude(settled);
          if(observed.unstable)return false;
          record(observed);return true;
        }
      };
      // Judges the contract's first screen in a state the contract itself defines: the page as opened, a passed assertion,
      // the end. Never right after a click or a fill, also not when it is the last step: the page may be on its way to the
      // next state, and the verdict would depend on how far it got.
      let accepted=null;
      const firstScreen=async(opening=false)=>{
        if(!listed.length)return;
        const selectors=listed.map(entry=>entry.selector),minimum=PERCEPTION.targetSize[profile.isMobile?'mobile':'desktop'];
        // A page that navigates in the middle of a measurement was not measured: one more change of its state.
        const measure=()=>measureFirstScreen(page,selectors).catch(error=>{if(/Execution context was destroyed|only in the context they were created/.test(String(error?.message)))return null;throw error;});
        if(opening){
          // Waits once, within the limit of one step, for fonts and for elements that a script adds after loading. What did
          // not appear in that time is not waited for again in the other scenarios of this profile.
          const until=Date.now()+stepTimeout(),short=limited,missing=facts=>selectors.filter((selector,i)=>!facts?.[i].displayed&&!absent.has(selector));
          // The scripts of the page have run: before that the window shows the markup of the server.
          await page.waitForLoadState('networkidle',{timeout:Math.max(1,until-Date.now())}).catch(()=>{});
          await page.evaluate(ms=>Promise.race([document.fonts.ready,new Promise(done=>setTimeout(done,ms))]).then(()=>{}),until-Date.now()).catch(()=>{});
          for(let left;(left=missing(await measure())).length;await pause(FIRST_SCREEN_PAUSE)){
            if(Date.now()<until)continue;
            if(short)throw Error(budgetExceeded('while the first screen was loading'));
            for(const selector of left)absent.add(selector);
          }
        }
        for(let attempt=0,last=null;;attempt++){
          const facts=await measure(),{records,findings}=facts?judgeFirstScreen(listed,facts,{minimum,opening}):{records:null};
          if(records&&(sameFirstScreen(records,accepted)||sameFirstScreen(records,last))){accepted=records;noteTarget(findings);return;}
          if(attempt>=MEASURE_ATTEMPTS){noteTarget(selectors.filter((_,i)=>!sameFirstScreen([records?.[i]],[last?.[i]])||!records).map(unsettledFirstScreen));return;}
          last=records;await pause(FIRST_SCREEN_PAUSE);
        }
      };
      // One picture of the window for the reviewer. A picture that cannot be taken fails nothing.
      const picture=animations=>page.screenshot({type:'jpeg',quality:75,animations,timeout:stepTimeout()}).catch(()=>null);
      // Operating a control scrolls it into view. The last screen is shown from its beginning again, because a page that is
      // cut off at the top looks like a defect; what the page scrolled by itself stays as it is.
      const lastScreen=async()=>{
        for(const selector of new Set(scenario.steps.filter(step=>step.action==='click'||step.action==='fill').map(step=>step.selector)))
          await page.locator(selector).evaluateAll(operated=>{for(const element of operated)for(let a=element;a;a=a.parentElement??a.getRootNode().host)if(a.scrollLeft||a.scrollTop)a.scrollTo({left:0,top:0,behavior:'instant'});}).catch(()=>{});
        return picture('disabled');
      };
      const report=(passed,detail,failure)=>{
        checks.push({ name: scenario.name, passed, detail });
        observe?.({scenario:scenario.name,index:scenarioIndex,profile:profile?.id??null,passed,detail,failure:failure??null,
          issues:[...targetIssues.map(issue=>({...issue,source:'target'})),...stateIssues.filter(issue=>!targetIssues.some(old=>sameIssue(old,issue))).map(issue=>({...issue,source:'audit'}))],
          platformIssues:[...platformIssues]});
      };
      try {
        // DOMContentLoaded is not proof that Next.js has hydrated its client
        // event handlers. Under CI load a visible button can be clicked before
        // React attaches onClick, yielding a false functional failure. Wait for
        // same-origin subresources to settle; never retry a click or relax any
        // rendered-state assertion. Bound this by the existing scenario deadline.
        const navigationReady = deployed ? 'domcontentloaded' : 'networkidle';
        const opened = await page.goto(origin + contract.path, { waitUntil: navigationReady, timeout: stepTimeout() });
        if(visualProfile){
          await page.waitForLoadState('networkidle',{timeout:stepTimeout()});
          await page.evaluate(()=>document.fonts.ready);
          const {allIssues,...observed}=await inspectVisualPage(page,visualProfile,{pixels:perception,cache,complete:true,deadline:Date.now()+stepTimeout()});
          assertServed();
          if(control){
            // The platform reference: every finding of a render that contains no
            // project content. Only the application's own not-found response qualifies.
            checks.push({...visualProfile,...observed,issues:allIssues,passed:allIssues.length===0,status:opened?.status()??0,denied:denied.length});
            signal(null);
            continue;
          }
          const attributed=attributeIssues(allIssues,platform,visualProfile.id);
          observed.issues=attributed.project.slice(0,32);
          if(denied.length)observed.issues.push({code:'browser-policy',element:'page',detail:denied[0]});
          const image=await page.screenshot({type:'jpeg',quality:75,timeout:stepTimeout()});
          checks.push({...visualProfile,...observed,passed:observed.issues.length===0,image,...(platform.length?{platformIssues:attributed.platform.slice(0,32)}:{})});
          signal(null);
          continue;
        }
        await audit();
        await firstScreen(true);
        // Never with animations at rest: that ends them, and the page is told, before the first step.
        if (frames && scenarioIndex === 0) frames.opening = await picture('allow');
        for (const [stepIndex, step] of scenario.steps.entries()) {
          current = {step:stepIndex+1,action:step.action,selector:step.action==='goto'?step.path:step.selector};
          if (Date.now() >= deadline) throw Error(budgetExceeded('before this step'));
          let audited = false;
          const expecting = step.action === 'expectVisible' || step.action === 'expectText';
          if (step.action === 'goto') await page.goto(origin + step.path, { waitUntil: navigationReady, timeout: stepTimeout() });
          else {
            const target = page.locator(step.selector);
            // Operated targets are measured before the action, so they too
            // must first be visible (the action itself waits for the same).
            if (expecting || measuring) await target.waitFor({ state: 'visible', timeout: stepTimeout() });
            if (step.action === 'expectText') {
              // Retry actual rendered text without executing model-supplied JS.
              const until = Date.now() + stepTimeout(), short = limited;
              while ((await target.innerText({ timeout: stepTimeout() })).trim() !== step.value && Date.now() < until) await new Promise(r => setTimeout(r, 50));
              if ((await target.innerText({ timeout: stepTimeout() })).trim() !== step.value) throw Object.assign(Error('Rendered text does not equal approved expected value'), { expired: short });
            }
            // Judged in the state that satisfied the assertion, before the pixel measurement, which takes its time.
            if (expecting) await firstScreen();
            if (measuring) audited = await perceive(target, step, expecting);
            if (step.action === 'click') await target.click({ timeout: stepTimeout() });
            if (step.action === 'fill') await target.fill(step.value, { timeout: stepTimeout() });
            if (expecting) assertions++;
          }
          if (!localRequestAllowed(page.url(), origin)) throw Error('Navigation escaped local origin');
          if (!audited) await audit();
          if (step.action === 'goto' && samePage(step.path, contract.path)) await firstScreen(true);
        }
        current = null;
        assertServed();
        if (!assertions || denied.length) throw Error(denied[0] ?? 'No assertions executed');
        if (!['click', 'fill'].includes(scenario.steps.at(-1).action)) await firstScreen();
        const visual=[...targetIssues,...stateIssues.filter(issue=>!targetIssues.some(old=>sameIssue(old,issue)))];
        if(visual.length)throw Object.assign(Error('Rendered visual acceptance failed: '+visual.map(i=>i.element+': '+i.detail).join('; ')),{visual:true});
        report(true, `${assertions} rendered application assertion(s) passed`);
        signal(null);
        if (frames?.scenarios.includes(scenarioIndex)) {
          const image = await lastScreen();
          if (image) frames.ends.push({ scenario: scenarioIndex, name: scenario.name, image });
        }
      } catch (error) {
        // Running out of time is its own, explicit failure: nothing that was
        // not measured is assumed to have passed.
        const original = String(error?.message ?? error), spent = original.startsWith('budget-exceeded');
        const expired = !error?.visual && (spent || ended || Date.now() >= deadline || error?.expired === true || (limited && timedOut(error)));
        signal(original, expired);
        if(visualProfile){let image;try{image=await page.screenshot({type:'jpeg',quality:75,timeout:stepTimeout()});}catch{}checks.push({...visualProfile,passed:false,issues:[{code:'browser-visual-check',element:'page',detail:String(error.message).slice(0,600)}],controlsInspected:0,image});}
        else {
          const message = (expired && !spent ? budgetExceeded('during this scenario') + ' (' + original.slice(0, 300) + ')' : original).slice(0, 600);
          report(false, message, error.visual ? null : {...(current ?? {step:null,action:null,selector:null}), message});
        }
      }
      finally {
        await context.close().catch(() => {});
        if(deployed && !shared) { await browser?.close().catch(()=>{}); browser=undefined; }
      }
    }
  } catch (error) {
    throw markExpired(error, limited, ended);
  } finally {
    clearTimeout(timer);
    if (!shared) await browser?.close().catch(() => {});
  }
  return checks;
}

// A retained candidate can be inspected without repeating accepted interactions.
// `excused` (platform findings from the verified reference) moves matching audit
// findings out of `issues` into `platformIssues`; nothing else is excused.
export async function runVisualChecks(contract,origin,options={}){
 const deadline=Date.now()+(options.timeout??BUDGET.capture),profiles=[],cache=options.cache??new Map();
 for(const profile of VISUAL_PROFILES){
  const captures=await runScenarios(contract,origin,{...options,profiles:undefined,observe:undefined,control:false,cache,timeout:Math.max(1,deadline-Date.now()),visualProfile:profile});
  profiles.push(captures[0]);
 }
 return profiles;
}
// Audits a render that contains no project content: a path that cannot exist,
// answered by the application's own not-found handling inside its shared
// layout, on the SAME origin that is being verified. Its findings, per profile,
// are the only ones a candidate may be excused for, and only one for one
// (attributeIssues). This is sound because the candidate can change only the
// files of its approved paths (enforced by the host's scope check): it cannot
// add its own defect to the shared layout or the not-found handling without
// that change being rejected, and an identical defect it adds next to an
// existing one is counted twice, so only the existing one is excused. A
// profile whose control render is not a plain not-found response contributes
// no excuse at all.
export async function runControlAudit(origin,options={}){
 const profiles=options.profiles??MATRIX_PROFILES,path='/__control__/'+randomBytes(12).toString('hex');
 const contract={path,scenarios:[{name:'Platform control render',steps:[{action:'expectVisible',selector:'[data-platform-control]'}]}]};
 const deadline=Date.now()+(options.timeout??Math.max(30_000,profiles.length*BUDGET.control)),cache=options.cache??new Map(),audited=[];
 for(const profile of profiles){
  let capture=null,reason='';
  try{
   if(Date.now()>=deadline)throw Error(budgetExceeded('before '+profile.id));
   [capture]=await runScenarios(contract,origin,{...options,profiles:undefined,excused:undefined,observe:undefined,cache,timeout:Math.max(1,deadline-Date.now()),visualProfile:profile,control:true});
  }catch(error){reason=String(error.message).slice(0,300);}
  if(capture&&capture.status===undefined)reason=capture.issues?.[0]?.detail??'Control render failed';
  else if(capture&&capture.status!==404)reason='Control path answered HTTP '+capture.status+' instead of the application not-found response';
  else if(capture?.denied)reason='Control render made a blocked request';
  audited.push(reason?{id:profile.id,available:false,reason,issues:[]}:{id:profile.id,available:true,issues:capture.issues});
 }
 const reference=platformReference(audited.filter(entry=>entry.available));
 return{path,available:audited.every(entry=>entry.available),profiles:audited,findings:reference.findings,omitted:reference.omitted};
}
// Fresh acceptance runs every approved scenario at every actual viewport/theme
// of the matrix profile list (data; a superset of the capture profiles).
// The historical ordered scenario receipt shape is preserved: exactly one
// {name, passed, detail} per approved scenario. The report adds the same
// outcome in structured form and, when `frames` is asked for, per profile the
// page as opened and the last screen of the passed scenarios chosen for review.
export async function runScenarioMatrixReport(contract,origin,options={}){
 validateContract(contract);
 const profiles=options.profiles??(options.deployed?VISUAL_PROFILES:MATRIX_PROFILES);
 const allowed=options.timeout??acceptanceBudget(contract,{profiles}).matrixMs,started=Date.now(),deadline=started+allowed,results=[],frames=[],cache=options.cache??new Map();
 for(const profile of profiles){
  let checks;const records=[],taken=options.frames?{profile:profile.id,scenarios:framedScenarios(contract),opening:null,ends:[]}:undefined;
  try{if(Date.now()>=deadline)throw Error(budgetExceeded('before this profile started'));checks=await runScenarios(contract,origin,{...options,profiles:undefined,control:false,cache,timeout:Math.max(1,deadline-Date.now()),profile,frames:taken,observe:record=>records.push(record)});}
  catch(error){
   const original=String(error.message),message=((error?.expired===true||Date.now()>=deadline)&&!original.startsWith('budget-exceeded')?budgetExceeded('in this profile')+' ('+original.slice(0,300)+')':original).slice(0,600);
   checks=contract.scenarios.map(s=>({name:s.name,passed:false,detail:message}));records.length=0;if(taken)taken.ends=[];
  }
  results.push({profile,checks,records});
  if(taken)frames.push({...taken,ends:taken.scenarios.flatMap(i=>taken.ends.filter(end=>end.scenario===i))});
 }
 const report=assembleMatrixReport(contract,profiles,results,{budgetMs:allowed,seconds:Math.round((Date.now()-started)/100)/10});
 return options.frames?{...report,frames}:report;
}
// Folds per-profile scenario results ({profile, checks, records}, in profile
// order; records as observed by runScenarios) into the matrix report. Shared by
// the single-shot matrix and by unit execution, so both report identically.
export function assembleMatrixReport(contract,profiles,results,{budgetMs,seconds}){
 const ids=profiles.map(p=>p.id),label=list=>profileSetLabel(list,profiles),failures=[],findings=[],platformSeen=[];
 const checks=contract.scenarios.map((scenario,index)=>{
  const functional=new Map(),visual=[];
  for(const result of results){
   const check=result.checks[index],record=result.records.find(r=>r.index===index&&r.scenario===scenario.name);
   for(const issue of record?.platformIssues??[])platformSeen.push({profile:result.profile.id,issue});
   if(check?.name===scenario.name&&check.passed)continue;
   const failure=record?.failure??(record?.issues.length?null:{step:null,action:null,selector:null,message:check?.name===scenario.name?check.detail:'Missing actual profile result'});
   if(failure){
    const key=JSON.stringify([failure.step,failure.action,failure.selector,failure.message]);
    if(!functional.has(key))functional.set(key,{...failure,profiles:[]});
    functional.get(key).profiles.push(result.profile.id);
   }
   // Findings made before a scenario stopped are real and reported with it.
   for(const issue of record?.issues??[])visual.push({profile:result.profile.id,issue});
  }
  const segments=[];
  for(const failure of functional.values()){
   failures.push({scenario:scenario.name,profiles:failure.profiles,step:failure.step,action:failure.action,selector:failure.selector,message:failure.message});
   segments.push(label(failure.profiles)+': '+(failure.step?`step ${failure.step} ${failure.action} ${JSON.stringify(failure.selector)}: `:'')+failure.message);
  }
  const grouped=groupFindings(visual,ids);
  for(const finding of grouped)findings.push({scenario:scenario.name,...finding});
  const folded=foldFindings(grouped,profiles);
  if(folded.length)segments.push('Rendered visual acceptance failed: '+folded[0],...folded.slice(1));
  if(!segments.length)return{name:scenario.name,passed:true,detail:'Approved rendered application assertions passed in '+describeProfiles(profiles)};
  return{name:scenario.name,passed:false,detail:boundedJoin(segments,DETAIL_LIMIT)};
 });
 // One entry per finding across scenarios, for structured consumers.
 const issues=[];
 for(const finding of findings){
  const known=issues.find(old=>sameIssue(old,finding));
  if(known){for(const id of finding.profiles)if(!known.profiles.includes(id))known.profiles.push(id);if(!known.scenarios.includes(finding.scenario))known.scenarios.push(finding.scenario);}
  else issues.push({code:finding.code,element:finding.element,detail:finding.detail,profiles:[...finding.profiles],attribution:'project',source:finding.source,...(finding.selector?{action:finding.action,selector:finding.selector}:{}),scenarios:[finding.scenario]});
 }
 for(const issue of issues)issue.profiles.sort((a,b)=>ids.indexOf(a)-ids.indexOf(b));
 const platformFindings=groupFindings(platformSeen,ids).slice(0,32).map(({code,element,detail,profiles:list})=>({code,element,detail,profiles:list}));
 return{checks,profiles:ids,failures,issues,platformFindings,budgetMs,seconds};
}
export async function runScenarioMatrix(contract,origin,options={}){
 return(await runScenarioMatrixReport(contract,origin,options)).checks;
}

// ---------------------------------------------------------------------------
// Review sheets. The reviewer gets one picture per capture profile. A sheet
// puts in that one picture what the matrix saw and the capture does not show:
// the last screen of a scenario and, for a phone, the phone held sideways.
// ---------------------------------------------------------------------------
// Which candidate each of the six sheets shows: six candidates are each seen
// once, three are each seen in a light and a dark profile, and two reach the
// phones and the desktop.
const SHEET_CANDIDATE=[0,3,1,4,2,5];
// `frames` as returned by the matrix, `captures` as returned by runVisualChecks.
// Returns per capture {image, panels:[{label,width,height,image}]} or null when
// the capture alone is reviewed; `skipped` names every sheet that should exist
// and does not, with the reason. Never throws.
export async function composeReviewSheets(executablePath,frames,captures,{deadline=Date.now()+60_000}={}){
 const sheets=captures.map(()=>null),skipped=[],frameOf=id=>frames.find(frame=>frame.profile===id);
 const plans=captures.map((capture,i)=>{
  const {width,height}=capture,own=frameOf(capture.id),turned=frameOf(capture.id+'-landscape');
  // A scenario that ends where the page opened shows the reviewer nothing new.
  const candidates=(own?.ends??[]).filter(end=>!own.opening?.equals(end.image)),end=candidates[SHEET_CANDIDATE[i]%candidates.length];
  const last=end&&`last screen of "${[...end.name.replace(/\p{C}/gu,' ')].slice(0,120).join('')}"`,sideways={width:height,height:width};
  // `leaves`: the order in which panels leave a sheet that is too large.
  return[
   {label:last,width,height,image:end?.image,leaves:1},
   {label:'landscape, as opened',...sideways,image:turned?.opening,leaves:3},
   {label:'landscape, '+last,...sideways,image:end&&turned?.ends.find(other=>other.scenario===end.scenario)?.image,leaves:2}
  ].filter(panel=>{
   if(!panel.image||!capture.image)return false;
   if(panel.image.length>SHEET.maxPanelBytes)skipped.push({profile:capture.id,reason:`a panel is larger than ${SHEET.maxPanelBytes} bytes`});
   return panel.image.length<=SHEET.maxPanelBytes;
  });
 });
 let browser;
 try{
  if(plans.some(panels=>panels.length)){
   const limit=()=>{if(Date.now()>=deadline)throw Error('the time allowed for the sheets ran out');return allowance(10_000,deadline).timeout;};
   limit();
   browser=await launchLocalChromium(timeout=>playwright.launch({executablePath,args:chromium.args.filter(arg=>arg!=='--single-process'),headless:true,timeout}),deadline);
   // The sheet is a picture of trusted pictures: no script and no network.
   const page=await(await browser.newContext({javaScriptEnabled:false,offline:true,deviceScaleFactor:1})).newPage();
   for(const [i,capture]of captures.entries()){
    const compose=async(panels,quality)=>{
     const layout=sheetLayout(capture,[{label:capture.id+', as opened',width:capture.width,height:capture.height,image:capture.image},...panels]);
     await page.setViewportSize({width:layout.width,height:layout.height});
     await page.setContent(`<!doctype html><style>body{margin:0;background:#fff;color:#000;font:14px/${SHEET.label}px sans-serif}p,img{position:absolute;margin:0}p{box-sizing:border-box;padding:0 8px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}</style>`+layout.panels.map(panel=>`<p style="left:${panel.left}px;top:${panel.labelTop}px;width:${panel.width}px">${sheetLabel(panel.label)}</p><img alt="" style="left:${panel.left}px;top:${panel.top}px;width:${panel.width}px;height:${panel.height}px" src="data:image/jpeg;base64,${panel.image.toString('base64')}">`).join(''),{waitUntil:'load',timeout:limit()});
     return page.screenshot({type:'jpeg',quality,timeout:limit()});
    };
    let panels=plans[i],image=null;
    try{
     while(panels.length&&!image){
      for(const quality of SHEET.qualities){image=await compose(panels,quality);if(image.length<=SHEET.maxBytes)break;image=null;}
      if(!image){const first=Math.min(...panels.map(panel=>panel.leaves));panels=panels.filter(panel=>panel.leaves!==first);}
     }
     if(image)sheets[i]={image,panels:panels.map(({label,width,height,image})=>({label,width,height,image}))};
     else if(plans[i].length)skipped.push({profile:capture.id,reason:`larger than ${SHEET.maxBytes} bytes`});
    }catch(error){skipped.push({profile:capture.id,reason:String(error?.message??error).split('\n')[0].slice(0,200)});}
   }
  }
 }catch(error){captures.forEach((capture,i)=>{if(plans[i].length&&!sheets[i])skipped.push({profile:capture.id,reason:String(error?.message??error).split('\n')[0].slice(0,200)});});}
 finally{await browser?.close().catch(()=>{});}
 return{sheets,skipped};
}

// ---------------------------------------------------------------------------
// Unit execution. A unit is (kind, profile[, scenario]); kinds: 'control' (the
// platform reference render of one profile), 'scenario-matrix' (one approved
// scenario in one profile) and 'visual' (the capture of one profile). A unit
// ends COMPLETE (pass, or product findings in the existing shapes) or
// INCONCLUSIVE with a typed infrastructure reason; an inconclusive unit never
// counts as a pass or as a product failure. One browser serves all units of an
// invocation (relaunched only if it went away), with a fresh context for every
// scenario and profile. The single-shot functions above are unchanged.
// ---------------------------------------------------------------------------
// Changes whenever unit semantics or result shapes change; persisted progress
// made by another engine version is never reused.
export const ACCEPTANCE_ENGINE_VERSION='acceptance-units-1';
export const INFRASTRUCTURE_REASONS=Object.freeze(['deadline','browser','network','server-error','redirect-loop','protection','measurement']);
// A unit starts only while this much of the invocation's deadline remains
// (measured: up to about 8 s per scenario unit with pixel measurement on a
// loaded four-core machine; three times that).
export const UNIT_START_MS=25_000;
const unitKey=unit=>unit.kind+':'+unit.profile+(unit.kind==='scenario-matrix'?':'+unit.scenario:'');
// Every unit of a deployed acceptance in execution order: per profile its
// control render first (its findings excuse that profile's matching audit
// findings one for one), then each scenario, then the capture.
export function acceptanceUnits(contract,{kinds=['scenario-matrix','visual'],profiles=VISUAL_PROFILES}={}){
 validateContract(contract);
 const units=[];
 for(const profile of profiles){
  units.push({id:unitKey({kind:'control',profile:profile.id}),kind:'control',profile:profile.id});
  if(kinds.includes('scenario-matrix'))contract.scenarios.forEach((_,scenario)=>units.push({id:unitKey({kind:'scenario-matrix',profile:profile.id,scenario}),kind:'scenario-matrix',profile:profile.id,scenario}));
  if(kinds.includes('visual'))units.push({id:unitKey({kind:'visual',profile:profile.id}),kind:'visual',profile:profile.id});
 }
 return units;
}
// The infrastructure reason of a scenario end signal, or null when the outcome
// belongs to the application. Never consulted for a passing assertion.
export function classifyInfrastructure(signal){
 if(!signal)return null;
 if(signal.serverErrors?.length)return'server-error';
 const message=String(signal.message??'');
 if(!message)return null;
 if(signal.expired||message.startsWith('budget-exceeded'))return'deadline';
 if(/ERR_TOO_MANY_REDIRECTS/.test(message))return'redirect-loop';
 if(/browserType\.launch|Target page, context or browser has been closed|Browser has been closed|Target crashed|browser has disconnected/i.test(message))return'browser';
 if(/net::ERR_|ECONNREFUSED|ECONNRESET|EAI_AGAIN|socket hang up|Local request failed|^page\.goto: Timeout|^page\.waitForLoadState: Timeout/.test(message))return'network';
 if(/^page\.screenshot:|Pixel measurement unavailable/.test(message))return'measurement';
 return null;
}
const firstInfrastructure=signals=>{for(const signal of signals){const reason=classifyInfrastructure(signal);if(reason)return{reason,detail:signal.serverErrors?.length?'The deployment answered HTTP '+signal.serverErrors[0]:String(signal.message).slice(0,300)};}return null;};
async function launchUnitBrowser({executablePath,deployed=false,proxy},deadline){
 const launch=async(launchTimeout=Math.min(20_000,Math.max(1,deadline-Date.now())))=>playwright.launch({
  executablePath:executablePath??await chromium.executablePath(),
  args:deployed?chromium.args:chromium.args.filter(arg=>arg!=='--single-process'),
  ...(proxy?{proxy}:{}),headless:true,timeout:launchTimeout});
 return launchLocalChromium(launch,deadline);
}
// The excuse list of one profile from its completed control render; an
// unavailable control render excuses nothing.
export function controlExcuses(entry){
 return entry?.available?platformReference([{id:entry.id,issues:entry.issues}]).findings:[];
}
// Runs `units` in order until `deadline` (epoch ms). `controls` holds control
// results completed earlier (by profile id); a scenario or capture unit runs
// only after the control render of its profile is complete. Every attempted or
// skipped unit yields exactly one result; `onUnit` (awaited) persists it before
// the next unit starts. Results:
//   {unit, status:'complete', seconds, result}
//   {unit, status:'inconclusive', started, seconds, reason, detail}
//   {unit, status:'waiting', started:false} (its control render is not complete)
export async function runAcceptanceUnits(contract,origin,units,{deadline,minStartMs=UNIT_START_MS,controls={},onUnit,perception=true,launchBrowser=launchUnitBrowser,freshBrowserPerUnit,...options}={}){
 validateContract(contract);
 if(!Number.isFinite(deadline))throw Error('Unit execution deadline required');
 const known={...controls},results=[],cache=new Map();
 // The serverless Chromium runs single-process, and recycling contexts in one
 // such browser can terminate it: there every unit gets a browser of its own.
 const isolate=freshBrowserPerUnit??Boolean(options.deployed);
 let browser=null;
 const done=async result=>{results.push(result);await onUnit?.(result);};
 try{
  for(const unit of units){
   const profile=MATRIX_PROFILES.find(p=>p.id===unit.profile);
   if(!profile||!['control','scenario-matrix','visual'].includes(unit.kind)||(unit.kind==='scenario-matrix'&&!contract.scenarios[unit.scenario]))throw Error('Unknown acceptance unit');
   if(unit.kind!=='control'&&!known[unit.profile]){await done({unit,status:'waiting',started:false});continue;}
   if(deadline-Date.now()<minStartMs){await done({unit,status:'inconclusive',started:false,seconds:0,reason:'deadline',detail:budgetExceeded('before this unit started')});continue;}
   const started=Date.now(),seconds=()=>Math.round((Date.now()-started)/100)/10;
   if(isolate&&browser){await browser.close().catch(()=>{});browser=null;}
   if(!browser?.isConnected()){
    try{browser=await launchBrowser(options,deadline);}
    catch(error){browser=null;await done({unit,status:'inconclusive',started:true,seconds:seconds(),reason:error?.expired===true||Date.now()>=deadline?'deadline':'browser',detail:String(error?.message??error).slice(0,300)});continue;}
   }
   const signals=[],common={...options,browser,cache,signals,perception,observe:undefined,profiles:undefined,timeout:Math.max(1,deadline-Date.now())};
   let result,escaped=null;
   try{
    if(unit.kind==='control'){
     const audit=await runControlAudit(origin,{...common,profiles:[profile]});
     const entry=audit.profiles[0];
     // An unavailable control render is a complete result (it excuses nothing)
     // unless its cause is infrastructure.
     if(!entry.available&&!signals.length&&classifyInfrastructure({message:entry.reason,expired:Date.now()>=deadline}))signals.push({message:entry.reason,expired:Date.now()>=deadline,serverErrors:[]});
     result={id:profile.id,available:entry.available,...(entry.reason?{reason:entry.reason}:{}),issues:entry.issues};
    }else if(unit.kind==='scenario-matrix'){
     const records=[],single={...contract,scenarios:[contract.scenarios[unit.scenario]]};
     const [check]=await runScenarios(single,origin,{...common,excused:controlExcuses(known[unit.profile]),control:false,profile,observe:record=>records.push(record)});
     if(!check)throw Error('Target page, context or browser has been closed before the scenario reported');
     result={check,record:records[0]?{...records[0],index:unit.scenario}:null};
    }else{
     const [capture]=await runScenarios(contract,origin,{...common,excused:controlExcuses(known[unit.profile]),control:false,visualProfile:profile});
     if(!capture)throw Error('Target page, context or browser has been closed before the capture reported');
     result=capture;
    }
   }catch(error){escaped={message:String(error?.message??error),expired:error?.expired===true||Date.now()>=deadline};}
   const infrastructure=firstInfrastructure(signals)??(escaped?{reason:classifyInfrastructure(escaped)??'browser',detail:String(escaped.message).slice(0,300)}:null);
   if(infrastructure){await done({unit,status:'inconclusive',started:true,seconds:seconds(),...infrastructure});continue;}
   if(unit.kind==='control')known[unit.profile]=result;
   await done({unit,status:'complete',seconds:seconds(),result});
  }
 }finally{await browser?.close().catch(()=>{});}
 return results;
}
