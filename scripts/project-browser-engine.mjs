import {chromium as playwright} from 'playwright-core';
import chromium from '@sparticuz/chromium';
import {accessSync,constants} from 'node:fs';
import {VISUAL_PROFILES,inspectVisualPage} from './project-visual-check.mjs';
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

// Chromium can exit before opening any context (observed during the isolated
// visual-capture matrix). Retry only that startup failure, within the original
// deadline and with identical launch options. Never replay a rendered assertion,
// navigation, click, screenshot or a deployed application's browser session.
export async function launchLocalChromium(launch,deadline){
 const remaining=()=>Math.min(20_000,Math.max(1,deadline-Date.now()));
 try{return await launch(remaining());}
 catch(error){
  if(!/^browserType\.launch: Target page, context or browser has been closed(?:\n|$)/.test(String(error?.message??''))||deadline-Date.now()<1500)throw error;
  console.warn('Local Chromium exited during startup; one bounded fresh launch');
  await new Promise(resolve=>setTimeout(resolve,250));
  if(deadline-Date.now()<1000)throw error;
  return launch(remaining());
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
export async function runScenarios(contract, origin, { executablePath, timeout = TOTAL_MS - 15_000, deployed = false, cookies = [], proxy, visualProfile,profile } = {}) {
  validateContract(contract);
  const parsed = new URL(origin);
  if ((!deployed && (parsed.hostname !== '127.0.0.1' || parsed.protocol !== 'http:')) || (deployed && (parsed.protocol!=='https:' || !/^[a-z0-9-]+\.vercel\.app$/i.test(parsed.hostname))) || parsed.pathname !== '/' || parsed.search || parsed.hash || parsed.username || parsed.password) throw Error('Local browser origin required');
  let browser, timer;
  const checks = [];
  const deadline = Date.now() + timeout;
  try {
    // Keep the multi-process browser for isolated local CI. The Lambda-tuned
    // Chromium executable needs its packaged --single-process argument when
    // running inside Vercel. In that mode use a fresh browser per scenario:
    // recycling its contexts can terminate the entire serverless browser.
    const launch = async (launchTimeout=Math.min(20_000, Math.max(1,deadline-Date.now()))) => playwright.launch({
      executablePath: executablePath ?? await chromium.executablePath(),
      args: deployed ? chromium.args : chromium.args.filter(arg=>arg!=='--single-process'),
      ...(proxy?{proxy}:{}), headless: true,
      timeout: launchTimeout
    });
    if (!deployed) browser = await launchLocalChromium(launch,deadline);
    timer = setTimeout(() => { void browser?.close().catch(() => {}); }, Math.max(1, deadline - Date.now()));
    for (const scenario of visualProfile?[{name:'Rendered visual inspection',steps:[]}]:contract.scenarios) {
    if(deployed) browser = await launch();
    // Scenarios are independent test cases. Navigation within a scenario keeps
    // its storage, so reload persistence is tested without contaminating peers.
    const viewportProfile=visualProfile??profile;
    const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false,...(viewportProfile?{viewport:{width:viewportProfile.width,height:viewportProfile.height},screen:{width:viewportProfile.width,height:viewportProfile.height},colorScheme:viewportProfile.colorScheme,isMobile:viewportProfile.isMobile,hasTouch:viewportProfile.isMobile,deviceScaleFactor:1}:{}),...(deployed?{extraHTTPHeaders:{'x-vercel-skip-toolbar':'1'}}:{}) });
    if(deployed && (cookies.length!==1||cookies[0]?.url!==origin+'/'))throw Error('Exact-origin Preview authorization required');
    let denied = [];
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
        try {
          const response = await route.fetch({ ...(deployed?{headers:protectedPreviewHeaders(request.url(),origin,request.headers(),cookies)}:{}),maxRedirects: 0, timeout: Math.max(1, Math.min(deployed?20_000:10_000, deadline - Date.now())) });
          const location = response.headers().location;
          if (location && response.status() >= 300 && response.status() < 400 &&
              !localRequestAllowed(new URL(location, request.url()).href, origin, request.method())) {
            denied.push('External redirect blocked');
            await route.abort('blockedbyclient');
          } else await route.fulfill({ response });
        } catch {
          denied.push('Local request failed');
          await route.abort('failed').catch(() => {});
        }
      }
    });
    // WebSockets are unnecessary for acceptance and could bypass HTTP routing.
    await context.routeWebSocket('**/*', socket => { denied.push('WebSocket blocked'); socket.close(); });
      const page = await context.newPage();
      page.on('popup', popup => { denied.push('Unexpected popup blocked'); void popup.close(); });
      page.on('download', download => { denied.push('Unexpected download blocked'); void download.cancel(); });
      const stepTimeout = () => Math.max(1, Math.min(deployed?20_000:10_000, deadline - Date.now()));
      let assertions = 0;
      const stateIssues=[];
      const audit=async()=>{if(!profile)return;const observed=await inspectVisualPage(page,profile);for(const issue of observed.issues)if(stateIssues.length<24&&!stateIssues.some(old=>JSON.stringify(old)===JSON.stringify(issue)))stateIssues.push(issue);};
      try {
        // DOMContentLoaded is not proof that Next.js has hydrated its client
        // event handlers. Under CI load a visible button can be clicked before
        // React attaches onClick, yielding a false functional failure. Wait for
        // same-origin subresources to settle; never retry a click or relax any
        // rendered-state assertion. Bound this by the existing scenario deadline.
        const navigationReady = deployed ? 'domcontentloaded' : 'networkidle';
        await page.goto(origin + contract.path, { waitUntil: navigationReady, timeout: stepTimeout() });
        if(visualProfile){
          await page.waitForLoadState('networkidle',{timeout:stepTimeout()});
          await page.evaluate(()=>document.fonts.ready);
          const observed=await inspectVisualPage(page,visualProfile);
          if(denied.length)observed.issues.push({code:'browser-policy',element:'page',detail:denied[0]});
          const image=await page.screenshot({type:'jpeg',quality:75,timeout:stepTimeout()});
          checks.push({...visualProfile,...observed,passed:observed.issues.length===0,image});
          continue;
        }
        await audit();
        for (const step of scenario.steps) {
          if (Date.now() >= deadline) throw Error('Total browser deadline exceeded');
          if (step.action === 'goto') await page.goto(origin + step.path, { waitUntil: navigationReady, timeout: stepTimeout() });
          else {
            const target = page.locator(step.selector);
            if (step.action === 'click') await target.click({ timeout: stepTimeout() });
            if (step.action === 'fill') await target.fill(step.value, { timeout: stepTimeout() });
            if (step.action === 'expectVisible' || step.action === 'expectText') {
              await target.waitFor({ state: 'visible', timeout: stepTimeout() });
              if (step.action === 'expectText') {
                // Retry actual rendered text without executing model-supplied JS.
                const until = Date.now() + stepTimeout();
                while ((await target.innerText({ timeout: stepTimeout() })).trim() !== step.value && Date.now() < until) await new Promise(r => setTimeout(r, 50));
                if ((await target.innerText({ timeout: stepTimeout() })).trim() !== step.value) throw Error('Rendered text does not equal approved expected value');
              }
              assertions++;
            }
          }
          if (!localRequestAllowed(page.url(), origin)) throw Error('Navigation escaped local origin');
          await audit();
        }
        if (!assertions || denied.length) throw Error(denied[0] ?? 'No assertions executed');
        if(stateIssues.length)throw Error('Rendered visual acceptance failed: '+stateIssues.map(i=>i.element+': '+i.detail).join('; '));
        checks.push({ name: scenario.name, passed: true, detail: `${assertions} rendered application assertion(s) passed` });
      } catch (error) {
        if(visualProfile){let image;try{image=await page.screenshot({type:'jpeg',quality:75,timeout:stepTimeout()});}catch{}checks.push({...visualProfile,passed:false,issues:[{code:'browser-visual-check',element:'page',detail:String(error.message).slice(0,600)}],controlsInspected:0,image});}
        else checks.push({ name: scenario.name, passed: false, detail: String(error.message).slice(0, 600) });
      }
      finally {
        await context.close().catch(() => {});
        if(deployed) { await browser?.close().catch(()=>{}); browser=undefined; }
      }
    }
  } finally {
    clearTimeout(timer);
    await browser?.close().catch(() => {});
  }
  return checks;
}

// A retained candidate can be inspected without repeating accepted interactions.
export async function runVisualChecks(contract,origin,options={}){
 const deadline=Date.now()+(options.timeout??75000),profiles=[];
 for(const profile of VISUAL_PROFILES){
  const captures=await runScenarios(contract,origin,{...options,timeout:Math.max(1,deadline-Date.now()),visualProfile:profile});
  profiles.push(captures[0]);
 }
 return profiles;
}
// Fresh acceptance runs every approved scenario at every actual viewport/theme.
// Preserve the historical ordered scenario receipt shape while requiring all6.
export async function runScenarioMatrix(contract,origin,options={}){
 validateContract(contract);const deadline=Date.now()+(options.timeout??150000),results=[];
 for(const profile of VISUAL_PROFILES){
  let checks;
  try{if(Date.now()>=deadline)throw Error('Total browser matrix deadline exceeded');checks=await runScenarios(contract,origin,{...options,timeout:Math.max(1,deadline-Date.now()),profile});}
  catch(error){checks=contract.scenarios.map(s=>({name:s.name,passed:false,detail:String(error.message).slice(0,600)}));}
  results.push({profile,checks});
 }
 return contract.scenarios.map((scenario,index)=>{const failed=results.filter(r=>r.checks[index]?.name!==scenario.name||!r.checks[index]?.passed);return{name:scenario.name,passed:failed.length===0,detail:failed.length?failed.map(r=>r.profile.id+': '+(r.checks[index]?.detail??'Missing actual profile result')).join('; ').slice(0,1900):'Approved rendered application assertions passed in all6 mobile/desktop light/dark profiles'};});
}
