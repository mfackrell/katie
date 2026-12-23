// The first screen of a contract on real pages. A page in which everything listed is visible without scrolling passes, a
// page in which something is not fails, and either way it gets the same verdict and the same text on every run, whatever
// moves on it, however long it takes to load and whatever else the machine is doing. The page does not notice the look.
import test,{after,before} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {chromium as playwright} from 'playwright-core';
import chromium from '@sparticuz/chromium';
import {runScenarios,runScenarioMatrixReport,runVisualChecks} from '../scripts/project-browser-engine.mjs';
import {MATRIX_PROFILES} from '../scripts/project-visual-check.mjs';
import {REMEDIES,firstScreenFacts,keepPaused,measureFirstScreen,judgeFirstScreen} from '../scripts/project-perception.mjs';

// Every fixture is synthetic. Every size that an expected text names is set in the fixture, so no font decides a number.
const squares=(count,size)=>Array.from({length:count},(_,i)=>`<button aria-label="Square ${i+1}" style="width:${size}px;height:${size}px"></button>`).join('');
const grid=(size=44,style='')=>`<div id="board" style="grid-template-columns:repeat(8,${size}px);grid-template-rows:repeat(8,${size}px);${style}">${squares(64,size)}</div>`;
const doc=(body,{css='',script=''}={})=>`<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Fixture</title><style>
html,body{margin:0;height:100%;font:16px/24px sans-serif;background:#fff;color:#111}p{margin:0}
#board{display:grid;flex:none;width:max-content}#board button{box-sizing:border-box;padding:0;border:1px solid #333;background:#eee}
.c{display:block;box-sizing:border-box;width:120px;height:44px;font:inherit;background:#fff;color:#000;border:2px solid #063}
.row{display:flex;gap:12px;padding:8px}.side{display:grid;gap:12px;align-content:start}${css}</style></head><body>${body}${script?`<script>${script}</script>`:''}</body></html>`;
const STATUS='<p id="status">Ready</p>',GO='<button id="go" class="c">Move</button>',NEW='<button id="new-game" class="c">New Game</button>';
const beside=(inner,board=grid())=>`<div class="row">${board}<div id="side" class="side">${inner}</div></div>`;
const framed=inner=>`<header style="height:56px;flex:none">Shell</header><main id="main-content" style="flex:1;min-height:0;overflow:auto">${inner}</main>`;
const FRAME_CSS='body{display:flex;flex-direction:column;height:100vh;overflow:hidden}';
// A click pushes the last control out of the window behind a banner. `settle` says when the page goes on.
const transient=settle=>doc(beside('<div id="slot" style="display:contents"></div>'+STATUS+GO+NEW),{script:`
 const side=document.getElementById('side'),slot=document.getElementById('slot');
 document.getElementById('go').onclick=()=>{slot.innerHTML='<p id="banner" style="height:120px">Thinking</p>';side.style.paddingTop='180px';
  const settle=()=>{slot.innerHTML='';side.style.paddingTop='0';document.getElementById('status').textContent='Moved';};${settle}};`});
const settling=ms=>transient(`setTimeout(settle,${ms});`);
const LIST=[{selector:'#board',cells:[8,8]},{selector:'#status'},{selector:'#new-game'}];
const LOOK=[{action:'expectVisible',selector:'#board'}];
const AFTER=[{action:'expectVisible',selector:'#board'},{action:'click',selector:'#go'},{action:'expectText',selector:'#status',value:'Moved'}];
const DURING=[{action:'click',selector:'#go'},{action:'expectVisible',selector:'#banner'},{action:'expectText',selector:'#status',value:'Moved'}];
const outside=(selector,beyond,area,by='')=>`${selector}: Not entirely on the first screen: bottom edge ${beyond} px outside the visible area of ${area} px${by&&` (limited by ${by})`}.`;
const MISSING='#new-game: Not displayed when the page opens.';
// Per page: its markup, what a scenario does on it, and the expected findings on a phone held sideways (844x390) and on
// a desktop (1280x900). `still`: nothing on the page moves or takes time. `correct`: nothing at all is wrong with the
// page, so the whole scenario has to pass. Three pages without a finding are not marked: the audit of controls looks at them
// while they still move, and it is not the subject.
const TALL='<p style="height:700px">History</p>',AWAY='@keyframes away{from{transform:none}to{transform:translateY(420px)}}';
// Lower than every other font, so that the page fits only when it is there.
const OWN_FONT='@font-face{font-family:Late;src:url(/late.woff2);font-display:swap;ascent-override:60%;descent-override:20%;line-gap-override:0%}#status{font:100px Late,serif;margin-bottom:230px}';
const PAGES={
 // A change of the page that ends before the next assertion is not judged; one that an assertion accepts is.
 'a click settles at once':{html:transient('settle();'),steps:AFTER,correct:true},
 'a click settles after 60 ms':{html:settling(60),steps:AFTER,correct:true},
 'a click settles after 400 ms':{html:settling(400),steps:AFTER,correct:true},
 // Its time begins when the page is looked at (`window.look`, see below), however long the click and the assertion took.
 'an assertion passes while a control is pushed out':{html:transient('window.look=()=>{window.look=null;setTimeout(settle,2000);};'),steps:DURING,phone:[outside('#new-game',66,'844x390')]},
 'the last click pushes a control out for a while':{html:settling(2000),steps:AFTER.slice(0,2),correct:true},
 'a control is added 300 ms after loading':{html:doc(beside(STATUS),{script:`setTimeout(()=>{document.getElementById('side').insertAdjacentHTML('beforeend','${NEW}');},300);`}),correct:true},
 'a script that comes later fits the board to the window':{html:doc('<script async src="/fit.js"></script>'+beside(STATUS+NEW,grid(60))),correct:true},
 'a page that fits only in its own font':{html:doc(beside(STATUS+NEW),{css:OWN_FONT}),correct:true},
 'a control is never displayed':{html:doc(beside(STATUS+NEW.replace('class','hidden class').replace('<button','<button style="display:none"'))),phone:[MISSING],desktop:[MISSING]},
 'everything in one column':{still:true,html:doc(`<div class="side" style="padding:8px">${grid()+STATUS+GO+NEW}</div>`,{css:'#status{background:#eee}'}),phone:[outside('#status',6,'844x390'),outside('#new-game',118,'844x390')]},
 'inside a frame with a header':{still:true,html:doc(framed(beside(STATUS+GO+NEW)),{css:FRAME_CSS}),phone:[outside('#board',26,'844x334','main#main-content')]},
 'a container that the page scrolled while loading':{html:doc(`<main id="main-content" style="height:100vh;overflow:auto">${beside(STATUS+GO+NEW)}<div style="height:900px"></div></main>`,{script:`document.getElementById('main-content').scrollTop=300;`}),correct:true},
 'cells smaller than a finger':{still:true,html:doc(beside(STATUS+NEW,grid(30))),phone:['#board: Too small for 8x8 cells of 44 px: 240x240 px, needs 352x352 px.']},
 // What clips an element and what does not.
 'a control anchored outside a clipping strip around it':{still:true,html:doc(beside(`${STATUS}<div id="strip" style="overflow:hidden;height:40px;width:200px">Strip<button id="new-game" class="c" style="position:absolute;right:8px;bottom:8px">New Game</button></div>`)),correct:true},
 'a fixed control inside a scrolling list':{still:true,html:doc(beside(`${STATUS}<div id="log" style="overflow:auto;height:120px;width:200px">Moves<div style="position:fixed;right:8px;bottom:8px">${NEW}</div></div>`)),correct:true},
 'a transparent control':{still:true,html:doc(beside(STATUS+NEW.replace('class','style="opacity:0" class'))),phone:[MISSING],desktop:[MISSING]},
 // Two defects that this measurement does not see: what covers an element is found when a step asserts that element, and
 // small cells are found by the audit of controls.
 'a panel over the status':{still:true,html:doc(beside(`<div style="position:relative">${STATUS}<div style="position:absolute;inset:0;background:#fff"></div></div>${NEW}`))},
 'small cells in a padded board':{still:true,html:doc(beside(STATUS+NEW,grid(40,'padding:16px;background:#ddd')))},
 // Movement: judged where it comes to rest.
 'nothing moves':{still:true,html:doc(beside(STATUS+NEW)),correct:true},
 'the status pulses inside the window':{html:doc(beside(STATUS+NEW),{css:'@keyframes pulse{from{transform:scale(1)}to{transform:scale(1.08)}}#status{animation:pulse .37s infinite alternate}'}),correct:true},
 'the panel slides in from outside':{html:doc(beside(STATUS+NEW),{css:'@keyframes in{from{transform:translateY(420px)}to{transform:none}}#side{animation:in .9s ease-out both}'})},
 'the panel fades in':{html:doc(beside(STATUS+NEW),{css:'@keyframes fade{from{opacity:0}to{opacity:1}}#side{animation:fade .9s linear both}'})},
 'a control slides in by a transition':{html:doc(beside(STATUS+NEW),{css:'#new-game{transform:translateY(500px);transition:transform .7s linear}#new-game.in{transform:none}',script:"setTimeout(()=>document.getElementById('new-game').classList.add('in'),30);"})},
 'a control slides out and stays there':{html:doc(beside(STATUS+NEW),{css:'@keyframes out{from{transform:none}to{transform:translateY(420px)}}#new-game{animation:out .9s linear forwards}'}),phone:[outside('#new-game',118,'844x390')]},
 // What the page has paused stands where the page put it, also after the pictures of the check, and still starts at a click.
 'paused movements would carry the controls away':{still:true,html:doc(beside(STATUS+'<div id="host"></div>'),{css:AWAY+'#status{animation:away 1s both paused}',script:`document.getElementById('host').attachShadow({mode:'open'}).innerHTML='<style>@keyframes stay{from,to{transform:none}}button{width:120px;height:44px;background:#fff;color:#000;border:2px solid #063;transform:translateY(420px);animation:stay 1s infinite paused}</style><button id="new-game">New Game</button>';`}),correct:true},
 'a click sets a paused movement going':{still:true,html:doc(beside(STATUS+GO+NEW),{css:AWAY+'#new-game{animation:away .3s linear both paused}',script:"document.getElementById('go').onclick=()=>{document.getElementById('new-game').style.animationPlayState='running';document.getElementById('status').textContent='Moved';};"}),steps:AFTER,phone:[outside('#new-game',174,'844x390')]},
 'a script moves the status inside the window':{html:doc(beside(STATUS+NEW),{script:"let t=0;(function step(){document.getElementById('status').style.transform='translateX('+8*Math.sin(++t/5)+'px)';requestAnimationFrame(step)})();"}),correct:true},
 'a control below the window':{still:true,html:doc(beside(`<div style="height:330px"></div>${STATUS+NEW}`)),phone:[outside('#new-game',40,'844x390')]},
 // Known limit: an endless movement is judged at its start, whatever it does later.
 'a control swings out of the window without end':{html:doc(beside(STATUS+NEW),{css:'@keyframes swing{from{transform:none}to{transform:translateY(400px)}}#new-game{animation:swing .37s infinite alternate}'})},
 'a control blinks without end':{html:doc(beside(STATUS+NEW),{css:'@keyframes blink{from{opacity:0}to{opacity:1}}#new-game{animation:blink .6s infinite alternate}'})},
 // A row stretches its items to the longest one. A board that paints no box of its own is not cut off by that.
 'a long list beside the board':{still:true,html:doc(beside(STATUS+NEW+TALL)),correct:true},
 'a long list beside a board whose rows are not boxes':{still:true,html:doc(beside(STATUS+NEW+TALL,grid().replace('">','"><div style="display:contents">').replace(/<\/div>$/,'</div></div>'))),correct:true},
 'a long list beside a board under an invisible layer':{still:true,html:doc(beside(STATUS+NEW+TALL,grid(44,'position:relative').replace('</div>','<div style="position:absolute;inset:0;opacity:0;background:#fff;pointer-events:none"></div><p style="position:absolute;bottom:0;visibility:hidden;background:#000">Hidden</p></div>'))),correct:true},
 'a long list beside a board with a background':{still:true,html:doc(beside(STATUS+NEW+TALL,grid(44,'background:#ddd'))),phone:[outside('#board',410,'844x390')]}
};
// Pages with a part to play in one test each. `window.look` is called before every measurement, `window.shoot` before every picture.
const moving=still=>doc(beside(STATUS+NEW),{script:`let n=0;window.look=()=>{document.getElementById('new-game').style.transform=++n<${still}?'translateY('+(500+37*n)+'px)':'none';};`});
const MORE={
 'takes its own font later':doc(beside(STATUS+NEW),{css:OWN_FONT.replace('#status','#status.own')}),
 'goes on loading':doc(beside(STATUS+NEW),{script:"setInterval(()=>fetch('/part'),100);"}),
 'an answer that appears slowly':doc(beside(STATUS+GO+NEW),{css:'@keyframes fade{from{opacity:.3}to{opacity:1}}.new{animation:fade 20s linear both}',script:"document.getElementById('go').onclick=()=>{const status=document.getElementById('status');status.textContent='Moved';status.className='new';};"}),
 'a paused movement that tells its end':doc(beside(STATUS+NEW),{css:AWAY+'#new-game{animation:away 1s both paused}',script:"document.getElementById('new-game').onanimationend=()=>{document.getElementById('status').textContent='Ended';};"}),
 'goes on when the first picture is taken':transient("window.shoot=()=>{side.style.paddingTop='0';document.getElementById('status').textContent='Moved';};"),
 'rests just in time':moving(4),'rests one look too late':moving(5),
 // One look finds everything displayed, two more agree on the page as opened, and one confirms the only assertion.
 'loses a control after the last assertion':doc(beside(STATUS+NEW),{script:"let n=0;window.look=()=>{if(++n===5)document.getElementById('new-game').style.marginTop='400px';};"}),
 // Two looks agree that it is missing long before the sixth one, unless the opening waits for it.
 'a script adds a control at the sixth look':doc(beside(STATUS+NEW),{script:"let n=0;const late=document.getElementById('new-game');late.hidden=true;window.look=()=>{if(++n===6)late.hidden=false;};",css:'[hidden]{display:none!important}'}),
 'a late position lacks a control':doc(beside(STATUS+NEW),{script:"if(location.search)document.getElementById('new-game').hidden=true;",css:'[hidden]{display:none!important}'}),
 'another page, without a control and with a long text':doc(beside(STATUS.replace('id="status"','id="status" style="background:#eee;height:500px"'))),
 'opens itself again':doc(beside(STATUS+NEW),{script:"if(!location.search)document.getElementById('status').hidden=true;",css:'[hidden]{display:none!important}'}),
 'a list of one':doc(STATUS+'<button id="tiny" class="c" style="width:30px;height:30px">x</button>')
};
// What a page asks for while it loads comes this much later: see the server.
const PARTS={'/fit.js':['text/javascript',`document.getElementById('board').outerHTML=${JSON.stringify(grid())};`],'/late.woff2':['font/woff2',readFileSync('node_modules/katex/dist/fonts/KaTeX_Main-Regular.woff2')]};
const PHONE=MATRIX_PROFILES.find(p=>p.id==='mobile-390-light-landscape'),DESKTOP=MATRIX_PROFILES.find(p=>p.id==='desktop-light');
const names=[...Object.keys(PAGES),...Object.keys(MORE)],path=name=>'/'+names.indexOf(name);
let shared,server,origin;
before(async()=>{
 server=createServer((request,response)=>{
  const part=PARTS[request.url],name=names[Number(request.url.slice(1).split('?')[0])],answer=(status,type,body)=>{response.writeHead(status,{'content-type':type,'cache-control':'no-store'});response.end(body);};
  if(part)setTimeout(()=>answer(200,...part),300);else answer(name?200:404,'text/html; charset=utf-8',PAGES[name]?.html??MORE[name]??'<!doctype html><title>404</title>');
 });
 await new Promise(done=>server.listen(0,'127.0.0.1',done));origin='http://127.0.0.1:'+server.address().port;
 shared=await playwright.launch({executablePath:await chromium.executablePath(),args:chromium.args.filter(arg=>arg!=='--single-process'),headless:true});
});
after(async()=>{await shared?.close();server?.closeAllConnections();await new Promise(done=>server.close(done));});
// The engine opens a local page when the network is idle and a deployed one as soon as its document is parsed. This gives
// both ways of opening on the local pages, and counts and announces the measurements of the first screen of each page.
const opened=(waitUntil,{looks=[],times=[],broken=()=>null,change=()=>{}}={})=>({newContext:async options=>{
 const context=await shared.newContext(options),newPage=context.newPage.bind(context);
 context.newPage=async()=>{
  const page=await newPage(),goto=page.goto.bind(page),evaluate=page.evaluate.bind(page),screenshot=page.screenshot.bind(page),own=looks.push(0)-1;
  page.goto=(url,settings)=>goto(url,{...settings,waitUntil});
  page.evaluate=async(run,argument)=>{
   if(run!==firstScreenFacts)return evaluate(run,argument);
   times.push(Date.now());
   const error=broken(++looks[own]);if(error)throw Error(error);
   await evaluate(()=>window.look?.());return evaluate(run,argument);
  };
  page.screenshot=async settings=>{await evaluate(()=>window.shoot?.());return screenshot(settings);};
  change(page);return page;
 };
 return context;
}});
// Runs one page `runs` times in a fresh context each and returns what every run found.
async function look(name,{profile=PHONE,waitUntil='networkidle',runs=1,firstscreen=LIST,steps=PAGES[name]?.steps??LOOK,looks,times,broken,change,...options}={}){
 const contract={path:path(name),scenarios:Array.from({length:runs},(_,i)=>({name:'Run '+(i+1),steps})),...(firstscreen?{firstscreen}:{})},records=[];
 const checks=await runScenarios(contract,origin,{browser:opened(waitUntil,{looks,times,broken,change}),profile,timeout:300_000,observe:record=>records.push(record),...options});
 assert.deepEqual(checks.map(check=>check.name),contract.scenarios.map(scenario=>scenario.name),'one check per scenario');
 return records.map(({passed,detail,failure,issues})=>({passed,detail,failure,screen:issues.filter(issue=>issue.code==='first-screen').map(issue=>issue.element+': '+issue.detail),other:issues.filter(issue=>issue.code!=='first-screen')}));
}
async function every(list,run,at=6){const left=[...list];await Promise.all(Array.from({length:at},async()=>{for(let next;(next=left.shift())!==undefined;)await run(next);}));}

test('every page gets its verdict and its text on every run, sideways on a phone and on a desktop, however it was opened',{timeout:900_000},async()=>{
 // A page on which something moves or takes time runs ten times: twice as the isolated check runs it, the rest without the
 // pixel measurement, as the deployed check does. A page on which nothing does runs once in each of three ways.
 const ways=[{runs:2},{runs:3,perception:false},{runs:3,perception:false,waitUntil:'domcontentloaded'},{runs:1,perception:false,profile:DESKTOP},{runs:1,perception:false,profile:DESKTOP,waitUntil:'domcontentloaded'}];
 const once=[{runs:1},{runs:1,perception:false,waitUntil:'domcontentloaded'},{runs:1,perception:false,profile:DESKTOP}],wrong=[];
 await every(Object.entries(PAGES).flatMap(([name,{still}])=>(still?once:ways).map(way=>({name,way}))),async({name,way})=>{
  const {correct,[way.profile===DESKTOP?'desktop':'phone']:expected=[]}=PAGES[name];
  for(const run of await look(name,way))if(JSON.stringify(run.screen)!==JSON.stringify(expected)||correct&&!run.passed)wrong.push({name,way:{...way,profile:way.profile?.id},...run});
 });
 assert.deepEqual(wrong,[]);
});

test('what covers a listed element fails the scenario that asserts it',async()=>{
 const [run]=await look('a panel over the status',{steps:[...LOOK,{action:'expectVisible',selector:'#status'}]});
 assert.deepEqual([run.passed,run.screen],[false,[]]);
 assert.match(run.detail,/#status: Contract target cannot be made out|#status: .*(?:covered|not discernible|legible|perceiv|rendered)/i);
});

test('the state that satisfied an assertion is judged, also when the page goes on while its pixels are measured',async()=>{
 const [run]=await look('goes on when the first picture is taken',{steps:DURING});
 assert.deepEqual(run.screen,[outside('#new-game',66,'844x390')],JSON.stringify(run));
 // What the page shows between two actions is not: it may be on its way to the next state.
 const [between]=await look('the last click pushes a control out for a while',{steps:[...AFTER.slice(0,2),{action:'click',selector:'#board'},AFTER[2]],perception:false});
 assert.deepEqual([between.passed,between.screen],[true,[]],JSON.stringify(between));
});

test('the end of a scenario is judged once more, as long as its last step was not an action',async()=>{
 const name='loses a control after the last assertion',[run]=await look(name,{perception:false}),[acted]=await look(name,{perception:false,steps:[...LOOK,{action:'click',selector:'#new-game'}]});
 assert.deepEqual([run.screen,acted.screen],[[outside('#new-game',98,'844x390')],[]]);
});

test('a page counts as at rest when two looks agree, and is reported when none do',async()=>{
 // One look finds everything displayed, the first judgement takes at most four more.
 assert.deepEqual((await look('rests just in time',{perception:false})).map(run=>[run.passed,run.screen]),[[true,[]]]);
 const [run]=await look('rests one look too late',{perception:false});
 assert.deepEqual([run.passed,run.screen],[false,['#new-game: Its place on the first screen kept changing while the page was idle.']]);
 // The two looks that agree, the second and the third, are apart in time: a movement shows between them.
 const times=[];await look('nothing moves',{perception:false,times});assert.ok(times[2]-times[1]>=99,times.join());
});

test('a finding is the failure of the page, also when the time is up right after it was made',async t=>{
 // The clock jumps to the end at the look that confirms the only assertion.
 const real=Date.now.bind(Date),signals=[];let ahead=0;t.mock.method(Date,'now',()=>real()+ahead);
 const [run]=await look('a control below the window',{perception:false,signals,broken:look=>{if(look===4)ahead=600_000;return null;}});
 assert.ok(run.detail.startsWith('Rendered visual acceptance failed: #new-game: Not entirely on the first screen'),run.detail);assert.deepEqual([run.passed,signals[0].expired],[false,false]);
});

test('the page of the contract is judged as opened each time a step opens it, and another page is not',async()=>{
 const board=path('a late position lacks a control'),steps=to=>[{action:'goto',path:to},...LOOK];
 const screens=async to=>(await look('a late position lacks a control',{steps:steps(to),perception:false})).map(run=>run.screen);
 assert.deepEqual(await screens(board+'?position=late'),[[MISSING]]);
 assert.deepEqual(await screens(board),[[]]);
 // What another page does not show is not missing there. What it does show has to be on its first screen.
 assert.deepEqual(await screens(path('another page, without a control and with a long text')),[[outside('#status',118,'844x390')]]);
});

test('an element that does not appear is waited for once, not again in every scenario, and one that a script adds is found',async()=>{
 const [late]=await look('a script adds a control at the sixth look',{perception:false});
 assert.deepEqual([late.passed,late.screen],[true,[]]);
 const looks=[],runs=await look('a control is never displayed',{runs:3,perception:false,looks});
 assert.deepEqual(runs.map(run=>run.screen),[[MISSING],[MISSING],[MISSING]],'every scenario reports it');
 assert.equal(looks[1],looks[2]);assert.ok(looks[0]>looks[1],looks.join());
});

test('a font that a script asks for after the page had loaded is waited for, too',async()=>{
 const change=page=>{const idle=page.waitForLoadState.bind(page);page.waitForLoadState=async(...args)=>{await idle(...args);await page.evaluate(()=>{document.getElementById('status').className='own';});};};
 const [run]=await look('takes its own font later',{perception:false,change});
 assert.deepEqual([run.passed,run.screen],[true,[]]);
});

test('a page that goes on loading is judged as well, when the time of one step is over',async()=>{
 const times=[],began=Date.now(),[run]=await look('goes on loading',{perception:false,waitUntil:'domcontentloaded',times});
 assert.deepEqual([run.passed,run.detail,times[0]-began>=10_000],[true,'1 rendered application assertion(s) passed',true]);
});

test('a page that navigates in the middle of a look is looked at again; any other error ends the scenario',async()=>{
 const reload='page.evaluate: Execution context was destroyed, most likely because of a navigation';
 const [run]=await look('nothing moves',{perception:false,broken:look=>[1,2,4].includes(look)?reload:null});
 assert.deepEqual([run.passed,run.screen],[true,[]]);
 const [failed]=await look('nothing moves',{perception:false,broken:()=>'page.evaluate: Protocol error'});
 assert.equal(failed.detail,'page.evaluate: Protocol error');
});

test('a page that opens itself again between two parts of one look is looked at again',async()=>{
 // The elements that the first part collects belong to the page before. The new page is complete when they are asked for.
 const name='opens itself again';let again=0;
 const [run]=await look(name,{perception:false,change:page=>{const handle=page.evaluateHandle.bind(page);page.evaluateHandle=async(...args)=>{const result=await handle(...args);if(!again++){const loaded=page.waitForEvent('load');await page.evaluate(to=>{location.replace(to);},path(name)+'?ready');await loaded;}return result;};}});
 assert.deepEqual([run.passed,run.detail,again>0],[true,'1 rendered application assertion(s) passed',true]);
});

test('an element that did not appear before the time of the run was up is not called missing, also when the browser is slow to close',async()=>{
 const contract={path:path('a control is never displayed'),firstscreen:LIST,scenarios:[{name:'Opens',steps:LOOK}]};
 const change=page=>{const context=page.context(),close=context.close.bind(context);context.close=async()=>{await new Promise(done=>setTimeout(done,1500));return close();};};
 const {checks:[check],issues}=await runScenarioMatrixReport(contract,origin,{browser:opened('networkidle',{change}),profiles:[PHONE],perception:false,timeout:5000});
 assert.match(check.detail,/budget-exceeded: .* while the first screen was loading/);assert.deepEqual(issues,[]);
});

test('the report names the profiles, the element and the remedy, and keeps one check per scenario',async()=>{
 const name='a control below the window',contract={path:path(name),scenarios:[{name:'First',steps:LOOK},{name:'Second',steps:LOOK}],firstscreen:LIST};
 const report=await runScenarioMatrixReport(contract,origin,{browser:opened('networkidle'),profiles:[PHONE,DESKTOP],perception:false});
 const detail='Not entirely on the first screen: bottom edge 40 px outside the visible area of 844x390 px.';
 assert.deepEqual(report.issues,[{code:'first-screen',element:'#new-game',detail,profiles:[PHONE.id],attribution:'project',source:'target',scenarios:['First','Second']}]);
 assert.deepEqual(report.failures,[],'nothing failed to work');
 assert.deepEqual(report.checks.map(check=>[check.name,check.passed]),[['First',false],['Second',false]]);
 for(const check of report.checks)assert.ok(check.detail.includes('#new-game')&&check.detail.includes(detail)&&check.detail.includes(REMEDIES['first-screen']),check.detail);
});

test('a contract without a first screen is never looked at, and its report is the one it always got',async()=>{
 const looks=[],browser=opened('networkidle',{looks}),name='a list of one',contract={path:path(name),scenarios:[{name:'Shown',steps:[{action:'expectVisible',selector:'#tiny'}]}]};
 const report=async listed=>{const {seconds,...rest}=await runScenarioMatrixReport({...contract,...listed},origin,{browser,profiles:[PHONE,DESKTOP],perception:false,timeout:60_000});return rest;};
 // As the engine gave it before contracts could name a first screen.
 const detail='Control is 30×30px; 44px minimum for this viewport.',before={
  checks:[{name:'Shown',passed:false,detail:'Rendered visual acceptance failed: mobile-390-light-landscape: #tiny: '+detail+' Remedy: enlarge the hit area (padding or minimum width and height) to at least the stated size.'}],
  profiles:['mobile-390-light-landscape','desktop-light'],failures:[],
  issues:[{code:'control-size',element:'#tiny',detail,profiles:['mobile-390-light-landscape'],attribution:'project',source:'audit',scenarios:['Shown']}],
  platformFindings:[],budgetMs:60000};
 assert.deepEqual(await report({}),before);assert.ok(looks.every(count=>count===0));
 // Its pictures end every animation of the page, as they always did: an answer that is still appearing is read, and what the page
 // has paused is ended too. With a first screen the paused ones stay as they are.
 const shows=async(name,value,firstscreen)=>(await look(name,{firstscreen,steps:[{action:'click',selector:name.startsWith('an answer')?'#go':'#board'},{action:'expectVisible',selector:'#board'},{action:'expectText',selector:'#status',value}]}))[0].passed;
 for(const listed of [null,LIST])assert.deepEqual([await shows('an answer that appears slowly','Moved',listed),await shows('a paused movement that tells its end','Ended',listed)],[true,!listed]);
 // The key adds findings and changes nothing else.
 assert.deepEqual(await report({firstscreen:[{selector:'#status'}]}),before);assert.ok(looks.some(count=>count>0));
 // The six captures show the page; they do not judge it a second time.
 looks.length=0;await runVisualChecks({...contract,firstscreen:LIST},origin,{browser});
 assert.deepEqual(looks,[0,0,0,0,0,0]);
});

// The measurement itself, on a page of its own.
async function on(html,run,{width,height}=PHONE){const page=await shared.newPage({viewport:{width,height}});try{await page.setContent(html);return await run(page);}finally{await page.close();}}
const judged=async(page,selectors,options={})=>judgeFirstScreen(selectors.map(selector=>({selector})),await measureFirstScreen(page,selectors),{minimum:44,opening:true,...options}).findings.map(issue=>issue.element+': '+issue.detail);
const inPage=(selectors,around)=>`(${around})(()=>(${firstScreenFacts})(${JSON.stringify({selectors})}))`;

test('the page gets no animation event from a look, and its animations and transitions go on where they were',async()=>{
 const css='@keyframes in{from{transform:translateY(420px)}to{transform:none}}@keyframes spin{from{opacity:.4}to{opacity:1}}#side{animation:in 60s linear both}#status{animation:spin 50s infinite alternate}#board{animation:in 40s linear reverse both}#new-game{transition:transform 60s linear}#new-game.on{transform:translateY(300px)}';
 const script=`window.events=[];for(const type of ['animationstart','animationiteration','animationend','animationcancel','transitionrun','transitionstart','transitionend','transitioncancel'])addEventListener(type,event=>events.push(type+' '+event.target.id),true);`;
 await on(doc(beside(STATUS+NEW),{css,script}),async page=>{
  await page.evaluate(()=>{document.getElementById('new-game').classList.add('on');});
  await page.waitForFunction(()=>document.getAnimations().length===4&&document.getAnimations().every(animation=>animation.currentTime>50&&!animation.pending));
  const seen=await page.evaluate(inPage(['#board','#status','#new-game'],async facts=>{
   const all=document.getAnimations(),told=[...events],times=()=>all.map(animation=>animation.currentTime);
   for(const animation of all){animation.onfinish=()=>events.push('finish');animation.oncancel=()=>events.push('cancel');void animation.finished.then(()=>events.push('finished'));}
   const before=times(),found=facts(),after=times();
   await new Promise(done=>setTimeout(done,150));
   return{before,after,later:times(),states:all.map(animation=>animation.playState),events:events.slice(told.length),bottoms:found.map(fact=>fact.box.bottom)};
  }));
  assert.deepEqual(seen.after,seen.before);
  assert.ok(seen.later.every((time,i)=>time>seen.before[i]),'every animation goes on');
  assert.deepEqual(seen.states,['running','running','running','running']);assert.deepEqual(seen.events,[]);
  // At rest: the board, which runs backwards, at its first keyframe; the panel in place; the control where it is going.
  assert.deepEqual(seen.bottoms.map(Math.round),[8+352+420,8+24,8+24+12+44+300]);
 });
});

test('a picture is taken also when the page cannot be asked for its animations, before it or after it',async()=>{
 const gone=async()=>{throw Error('page.evaluate: Execution context was destroyed, most likely because of a navigation');},shoot=async()=>'the picture';
 assert.equal(await keepPaused({evaluateHandle:gone},shoot),'the picture');
 assert.equal(await keepPaused({evaluateHandle:async()=>({evaluate:gone,dispose:gone})},shoot),'the picture');
 // A picture that fails is the business of the one who asked for it.
 await assert.rejects(keepPaused({evaluateHandle:gone},async()=>{throw Error('no picture');}),/^Error: no picture$/);
});

test('an animation inside a shadow tree rests like any other, and one played backwards rests where it began',async()=>{
 const script=`document.getElementById('host').attachShadow({mode:'open'}).innerHTML='<style>@keyframes in{from{transform:translateY(420px)}to{transform:none}}p{margin:0;width:100px;height:20px;background:#ddd;animation:in 60s linear both}</style><p class="inner">Inside</p>';`;
 await on(doc('<div id="host"></div>',{script}),async page=>{
  const play=(time,rate)=>page.evaluate(async({time,rate})=>{const [animation]=document.getElementById('host').shadowRoot.getAnimations();await animation.ready;animation.currentTime=time;animation.playbackRate=rate;return animation.playState;},{time,rate});
  assert.equal(await play(100,1),'running');assert.deepEqual(await judged(page,['#host .inner']),[]);
  assert.equal(await play(50_000,-1),'running');assert.deepEqual(await judged(page,['#host .inner']),['#host .inner: Not entirely on the first screen: bottom edge 50 px outside the visible area of 844x390 px.']);
 });
});

test('an animation that does not run is judged where it stands, and one that scrolling drives at the beginning of the page',async()=>{
 const board='<div id="box" style="width:300px;height:300px;background:#ddd"></div>',far=['#box: Not entirely on the first screen: bottom edge 330 px outside the visible area of 844x390 px.'];
 for(const [css,expected] of [['animation:away 1s both paused',[]],['animation:away 1s reverse both paused',far]])await on(doc(board,{css:AWAY+`#box{${css}}`}),async page=>assert.deepEqual(await judged(page,['#box']),expected,css));
 await on(doc(board,{css:AWAY+'#box{animation:away 60s both}'}),async page=>{
  assert.equal(await page.evaluate(async()=>{const [animation]=document.getAnimations();await animation.ready;animation.playbackRate=0;await animation.ready;return animation.playState;}),'running');
  assert.deepEqual(await judged(page,['#box']),[],'at rate 0 it stands still');
 });
 await on(doc(board+'<div style="height:1500px"></div>',{css:AWAY+'#box{animation:away linear both;animation-timeline:scroll(root)}'}),async page=>assert.deepEqual(await judged(page,['#box']),[]));
});

test('a look scrolls nothing on an unscrolled page, and leaves a scrolled page where it was',async()=>{
 const script=`window.events=[];for(const [name,target] of [['window',document],...['log','other'].map(id=>[id,document.getElementById(id)])])target.addEventListener('scroll',()=>events.push(name));`;
 const html=doc(`<header style="position:sticky;top:0;height:40px">Bar</header><div id="log" style="height:120px;overflow:auto"><div style="height:600px">${STATUS}</div></div><div id="other" style="height:60px;overflow:auto"><div style="height:600px"></div></div><div style="height:2400px"></div>`,{script});
 await on(html,async page=>{
  const shown=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>{done({positions:[scrollY,document.getElementById('log').scrollTop,document.getElementById('other').scrollTop],events:events.splice(0)});}))));
  await shown();
  assert.deepEqual(await judged(page,['#status']),[]);
  assert.deepEqual(await shown(),{positions:[0,0,0],events:[]});
  await page.evaluate(()=>{scrollTo(0,700);document.getElementById('log').scrollTop=300;document.getElementById('other').scrollTop=200;});
  assert.deepEqual((await shown()).events.sort(),['log','other','window']);
  // The status is far above the window now, and is still found where the page begins. What does not hold it stays untouched.
  assert.deepEqual(await judged(page,['#status']),[]);
  const {positions,events}=await shown();
  assert.deepEqual(positions,[700,300,200]);assert.deepEqual(events.sort(),['log','window']);
 });
});

test('what was scrolled sideways, and what glides when it scrolls, is measured from its beginning at once and put back',async()=>{
 for(const [style,wide,left,top,text] of [
  ['overflow-x:auto',true,844,0,'right edge 300 px outside the visible area of 844x300 px'],
  ['overflow-y:auto;scroll-behavior:smooth;height:300px',false,0,300,'bottom edge 300 px outside the visible area of 844x300 px']])
 await on(doc(`<div id="strip" style="width:844px;${style}"><div style="${wide?'display:flex;width:1688px':''}"><div style="width:844px;height:300px;flex:none">First</div><div id="box" style="width:300px;height:300px;background:#ddd"></div></div></div>`),async page=>{
  await page.evaluate(({left,top})=>document.getElementById('strip').scrollTo({left,top,behavior:'instant'}),{left,top});
  assert.deepEqual(await judged(page,['#box']),[`#box: Not entirely on the first screen: ${text} (limited by div#strip).`]);
  assert.deepEqual(await page.evaluate(()=>{const {scrollLeft,scrollTop}=document.getElementById('strip');return[scrollLeft,scrollTop];}),[left,top]);
 });
 // A page that is long only while an animation runs keeps its place, too: at rest it is too short for it.
 await on(doc(STATUS+'<div id="more"></div>',{css:'html,body{height:auto}@keyframes shrink{from{height:3000px}to{height:0}}#more{animation:shrink 600s linear both}'}),async page=>{
  await page.evaluate(()=>scrollTo(0,900));
  assert.deepEqual(await judged(page,['#status']),[]);assert.equal(await page.evaluate(()=>scrollY),900);
 });
});

test('selectors of every kind are found, and what clips an element is found through shadow trees',async()=>{
 const script=`const root=document.getElementById('host').attachShadow({mode:'open'});root.innerHTML='<div style="height:60px;overflow:hidden"><p class="inner" style="margin:0;height:80px;background:#ddd">Inside</p></div><div id="cut" style="width:100px;overflow:auto"><slot></slot></div>';`;
 await on(doc('<div id="host"><p id="slotted" style="width:160px;background:#ccc">Slotted</p></div>'+NEW,{script}),async page=>{
  for(const selector of ['text=New Game','role=button[name="New Game"]','button:has-text("New Game")','xpath=//button','#new-game'])assert.deepEqual(await judged(page,[selector]),[],selector);
  assert.deepEqual(await judged(page,['#host .inner','#slotted','text=Nowhere']),[
   '#host .inner: Not entirely on the first screen: bottom edge 20 px outside the visible area of 844x60 px (limited by div).',
   '#slotted: Not entirely on the first screen: right edge 60 px outside the visible area of 100x24 px (limited by div#cut).',
   'text=Nowhere: Not displayed when the page opens.']);
  // What stands around the host clips what is inside its shadow tree.
  await page.evaluate(()=>{document.getElementById('host').style.cssText='height:50px;overflow:hidden';});
  assert.deepEqual(await judged(page,['#host .inner']),['#host .inner: Not entirely on the first screen: bottom edge 30 px outside the visible area of 844x50 px (limited by div#host).']);
 });
});

test('an element is displayed when it and everything around it lets it be seen',async()=>{
 await on(doc('<div id="around"><p class="status" id="status">Ready</p></div>'),async page=>{
  const judge=async(around,own)=>{await page.evaluate(({around,own})=>{document.getElementById('around').style.cssText=around;document.getElementById('status').style.cssText=own;},{around,own});return judged(page,['#status']);};
  const missing=['#status: Not displayed when the page opens.'];
  for(const [around,own] of [['','display:none'],['','visibility:hidden'],['','opacity:0'],['','width:0;height:0;overflow:hidden'],['display:none',''],['visibility:hidden',''],['opacity:0','']])assert.deepEqual(await judge(around,own),missing,around+'|'+own);
  for(const [around,own] of [['',''],['opacity:.6','opacity:.6'],['visibility:hidden','visibility:visible'],['height:0','']])assert.deepEqual(await judge(around,own),[],around+'|'+own);
  // Of several matches the first one that is displayed counts.
  await page.evaluate(()=>{document.getElementById('around').insertAdjacentHTML('afterend','<p class="status" id="second" style="margin-top:400px;height:20px">Ready</p>');});
  await judge('','visibility:hidden');assert.deepEqual(await judged(page,['.status']),['.status: Not entirely on the first screen: bottom edge 54 px outside the visible area of 844x390 px.']);
  await judge('','');assert.deepEqual(await judged(page,['.status']),[]);
 });
});

test('the text names what limits the visible area: not a wrapper of the same size, and every side that is cut',async()=>{
 const inner='<div id="wrap" style="height:100%;overflow:hidden"><p id="status" style="width:400px;height:250px;background:#eee">Ready</p></div>';
 await on(doc(`<main id="frame" style="width:300px;height:200px;overflow:hidden">${inner}</main>`),async page=>{
  assert.deepEqual(await judged(page,['#status']),['#status: Not entirely on the first screen: right edge 100 px, bottom edge 50 px outside the visible area of 300x200 px (limited by main#frame).']);
  await page.evaluate(()=>{document.getElementById('wrap').style.height='180px';});
  assert.deepEqual(await judged(page,['#status']),['#status: Not entirely on the first screen: right edge 100 px, bottom edge 70 px outside the visible area of 300x180 px (limited by main#frame, div#wrap).']);
  // Pulled out at the top and to the left. The first match that is displayed counts.
  await page.evaluate(()=>{const status=document.getElementById('status');status.style.cssText='position:fixed;left:-30px;top:-20px;width:100px;height:100px;background:#eee';status.insertAdjacentHTML('beforebegin','<p class="both" hidden></p>');status.className='both';});
  for(const selector of ['#status','.both'])assert.deepEqual(await judged(page,[selector]),[selector+': Not entirely on the first screen: top edge 20 px, left edge 30 px outside the visible area of 844x390 px.']);
 });
});

test('a stretched element counts with its whole box when anything draws that box, and with its contents when nothing does',async()=>{
 const whole=[outside('#box',110,'844x390')],draws=['background:#ddd','background:linear-gradient(#ddd,#ddd)','box-shadow:0 0 2px #000','box-shadow:0 0 #0000,inset 0 0 0 1px rgb(0 0 0 / .5)','outline:1px solid #000','border-bottom:1px solid #000'];
 const nothing=['','background:rgb(20 20 20 / 0)','background:oklch(50% .1 20 / 0)','box-shadow:0 0 #0000,0 0 #0000','outline:2px solid transparent;outline-offset:2px','border:1px solid transparent','border:0 solid #000'];
 await on(doc('<style id="more"></style><div id="box" style="box-sizing:border-box;width:200px;height:500px"><p>Contents</p></div>'),async page=>{
  const judge=async(style,more='')=>{await page.evaluate(({style,more})=>{const box=document.getElementById('box');box.style.cssText='box-sizing:border-box;width:200px;height:500px;'+style;document.getElementById('more').textContent=more;},{style,more});return judged(page,['#box']);};
  for(const style of draws)assert.deepEqual(await judge(style),whole,style);
  for(const style of nothing)assert.deepEqual(await judge(style),[],style);
  for(const part of ['content:"Label"','content:"";background:#ddd'])assert.deepEqual(await judge('','#box::after{'+part+'}'),whole,part);
  for(const part of ['content:"";display:table','content:"Label";display:none'])assert.deepEqual(await judge('','#box::before{'+part+'}'),[],part);
  // Contents that stick out of the box, such as an open menu, are not the element.
  await page.evaluate(()=>{document.querySelector('#box p').style.cssText='position:relative;top:100px;height:900px;background:#ddd';});assert.deepEqual(await judge('height:200px'),[]);assert.deepEqual(await judge(''),whole);
  // Without any contents there is only the box.
  await page.evaluate(()=>{document.getElementById('box').replaceChildren();});assert.deepEqual(await judge(''),whole);
 });
});

test('the contents of a stretched element are found in a shadow tree and in a slot; what has no size and what stands beside the element does not count',async()=>{
 const contents='<p style="height:100px;background:#ddd">Inside</p>',tree=html=>`document.getElementById('host').attachShadow({mode:'open'}).innerHTML=${JSON.stringify(html)};`;
 for(const [selector,html,script] of [
  ['#host','<div id="host" style="height:900px"></div>',tree(contents)],
  ['#host .box',`<div id="host">${contents}</div>`,tree('<div class="box" style="height:900px"><slot></slot></div>')],
  ['#box',`<div id="box" style="height:900px">${contents}<i style="display:block;width:0;height:0;margin-top:700px"></i></div>`]])await on(doc(html,{script}),async page=>assert.deepEqual(await judged(page,[selector]),[],selector));
 // Nothing visible lies inside this box: it counts as a whole.
 await on(doc('<div id="box" style="position:relative;width:200px;height:900px"><p style="position:absolute;left:300px;top:0;width:100px;height:100px;background:#ddd">Beside</p></div>'),async page=>assert.deepEqual(await judged(page,['#box']),[outside('#box',510,'844x390')]));
});

test('each side is limited by the inside of what clips it, and by the page itself only where the window does not take over',async()=>{
 const strip=style=>`<div id="strip" style="position:relative;margin:10px;border:5px solid #333;width:300px;height:100px;${style}"><p id="status" style="width:300px;height:100px;background:#eee">Ready</p></div>`;
 const place=(page,style)=>page.evaluate(style=>{document.getElementById('status').style.cssText+=style;},style);
 // Inside the border there are 300x100 px. A strip that cuts one direction leaves the other to the window.
 await on(doc(strip('overflow:hidden')),async page=>{
  assert.deepEqual(await judged(page,['#status']),[]);
  await place(page,';margin:-4px 0 0 -3px');
  assert.deepEqual(await judged(page,['#status']),['#status: Not entirely on the first screen: top edge 4 px, left edge 3 px outside the visible area of 300x100 px (limited by div#strip).']);
 });
 for(const [style,cut] of [['overflow-x:clip','right edge 40 px outside the visible area of 300x390 px'],['overflow-y:clip','bottom edge 20 px outside the visible area of 844x100 px']])await on(doc(strip(style)),async page=>{
  await place(page,';width:340px;height:120px');
  assert.deepEqual(await judged(page,['#status']),[`#status: Not entirely on the first screen: ${cut} (limited by div#strip).`]);
 });
 // A body that is shorter than the window, with a control below it. Its overflow belongs to the window, unless the root has
 // one of its own: then the body clips like any other element.
 const css='html,body{height:auto}body{overflow:hidden;height:200px}#new-game{position:absolute;top:300px}body.around{position:relative}';
 await on(doc(STATUS+NEW,{css}),async page=>{
  await page.evaluate(()=>{document.body.className='around';});assert.deepEqual(await judged(page,['#new-game']),[]);
  await page.evaluate(()=>{document.documentElement.style.overflow='auto';});
  assert.deepEqual(await judged(page,['#new-game']),[outside('#new-game',144,'844x200','body')]);
 });
 // The overflow of the root is always the window's: what stands in the margin of the root is seen.
 await on(doc(STATUS,{css:'html{height:auto;margin-top:20px;overflow:hidden}#status{margin-top:-20px;background:#eee}'}),async page=>{
  assert.equal(await page.evaluate(()=>document.getElementById('status').getBoundingClientRect().top),0);assert.deepEqual(await judged(page,['#status']),[]);
 });
});

test('an element may lie outside by the tolerance and no further, and a missing one is a finding only at an opening',()=>{
 const area={left:0,top:0,right:844,bottom:390},fact=(bottom,width=352,height=352)=>({displayed:true,width,height,box:{left:0,top:0,right:width,bottom},area,by:{}}),one=[{selector:'#a',cells:[8,8]}];
 const said=(facts,options={})=>judgeFirstScreen(one,[facts],{minimum:44,...options}).findings.map(issue=>issue.detail);
 for(const bottom of [390,390.4,391])assert.deepEqual(said(fact(bottom)),[],String(bottom));
 assert.deepEqual(said(fact(391.1)),['Not entirely on the first screen: bottom edge 1 px outside the visible area of 844x390 px.']);
 assert.deepEqual(said(fact(424)),['Not entirely on the first screen: bottom edge 34 px outside the visible area of 844x390 px.']);
 // The same tolerance for the cells: 8 x 44 = 352.
 assert.deepEqual(said(fact(351,352,351)),[]);
 assert.deepEqual(said(fact(350,352,350.5)),['Too small for 8x8 cells of 44 px: 352x351 px, needs 352x352 px.']);
 assert.deepEqual(said(fact(350,300,352)),['Too small for 8x8 cells of 44 px: 300x352 px, needs 352x352 px.']);
 assert.deepEqual(said(fact(300,240,240),{minimum:24}),[],'a mouse needs less than a finger');
 assert.deepEqual(said({displayed:false}),[]);assert.deepEqual(said({displayed:false},{opening:true}),['Not displayed when the page opens.']);
 // A record holds what the verdict needs and nothing that changes on a page at rest.
 assert.deepEqual(judgeFirstScreen(one,[fact(380.123)],{minimum:44}).records,judgeFirstScreen(one,[fact(371.9)],{minimum:44}).records);
});
