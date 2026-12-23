// The pictures the independent reviewer gets beside each capture: the last screen of a scenario and, for a phone, the phone
// held sideways. From the scenario matrix, which takes them, through the composition in the trusted browser. What the check of
// a whole checkout makes of them is in project-review-evidence-browser.test.mjs.
import test,{after,before} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sharp from 'sharp';
import {chromium as playwright} from 'playwright-core';
import chromium from '@sparticuz/chromium';
import {composeReviewSheets,runScenarioMatrixReport} from '../scripts/project-browser-engine.mjs';
import {skippedSheetNotes} from '../scripts/project-browser-check.mjs';
import {MATRIX_PROFILES,SHEET,VISUAL_PROFILES,sheetLayout} from '../scripts/project-visual-check.mjs';

const pick=(...ids)=>ids.map(id=>MATRIX_PROFILES.find(profile=>profile.id===id));
const RED=[200,30,30],GREEN=[30,150,60],BLUE=[40,60,200],GOLD=[190,150,20],PURPLE=[140,40,160],GREY=[90,90,90];
const css=([r,g,b])=>`rgb(${r},${g},${b})`,near=(a,b)=>a.every((value,i)=>Math.abs(value-b[i])<14);
async function pixels(image){const {data,info}=await sharp(image).raw().toBuffer({resolveWithObject:true});return{size:[info.width,info.height],at:(x,y)=>[0,1,2].map(i=>data[(Math.round(y)*info.width+Math.round(x))*info.channels+i])};}
const nameOf=colour=>Object.entries({RED,GREEN,BLUE,GOLD,PURPLE,GREY,WHITE:[255,255,255]}).find(([,rgb])=>near(rgb,colour))?.[0]??String(colour);

// A red band at the very top, a block whose colour is the state of the page, a log and a control far below the window.
const PAGE=`<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Fixture</title><style>
html,body{margin:0;background:#fff;color:#111;font:16px sans-serif}button{width:120px;height:48px;border:2px solid #333;background:#eee;color:#111;font:inherit}
@keyframes blink{from{background:${css(GOLD)}}to{background:${css(PURPLE)}}}</style></head><body>
<div style="height:20px;background:${css(RED)}"></div><div id="block" style="width:160px;height:100px;background:${css(GREY)}"></div><p id="state">Open</p>
<div id="log" style="width:160px;height:60px;overflow:auto"><div style="height:400px;background:${css(GOLD)}"></div><div style="height:60px;background:${css(BLUE)}"></div></div>
<div id="pulse" style="width:160px;height:40px;background:${css(GREEN)};animation:blink .4s infinite alternate"></div>
<button id="green">Green</button><button id="outside">Outside</button><div style="height:1500px"></div><button id="purple">Purple</button><script>
const set=(colour,text)=>{document.getElementById('block').style.background=colour;document.getElementById('state').textContent=text;};
document.getElementById('green').onclick=()=>set('${css(GREEN)}','Green');document.getElementById('purple').onclick=()=>{set('${css(PURPLE)}','Purple');document.getElementById('log').scrollTop=400;};
document.getElementById('outside').onclick=()=>{new Image().src='https://outside.invalid/x.png';};
const position=new URLSearchParams(location.search).get('position');if(position==='blue')set('${css(BLUE)}','Blue');if(position==='log'){set('${css(GOLD)}','Log');document.getElementById('log').scrollTop=400;}</script></body></html>`;
// A bar that takes ten minutes. The page is told when it is through.
const BAR=`<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Fixture</title><style>#bar{width:100px;height:10px;background:#111;transition:width 600s linear}#bar.on{width:0}</style></head><body>
<div id="bar"></div><p id="state">Running</p><script>const bar=document.getElementById('bar');bar.getBoundingClientRect();bar.className='on';bar.addEventListener('transitionend',()=>{document.getElementById('state').textContent='Time is up';});</script></body></html>`;
let server,origin,executablePath;
before(async()=>{
 server=createServer((request,response)=>{response.setHeader('content-type','text/html');response.end(request.url==='/bar'?BAR:PAGE);});await new Promise(done=>server.listen(0,'127.0.0.1',done));origin='http://127.0.0.1:'+server.address().port;
 executablePath=await chromium.executablePath();
});
after(async()=>{server.closeAllConnections();await new Promise(done=>server.close(done));});

test('the matrix hands over the page as opened and the last screens of at most six scenarios, late positions first',{timeout:240_000},async()=>{
 const state=(text,...before)=>[...before,{action:'expectText',selector:'#state',value:text}],press=selector=>({action:'click',selector}),open=query=>({action:'goto',path:'/'+query});
 const contract={path:'/',scenarios:[
  {name:'Opens',steps:state('Open')},{name:'Green',steps:state('Green',press('#green'))},
  {name:'Asks another server',steps:state('Open',press('#outside'))},{name:'Purple, from far below',steps:state('Purple',press('#purple'))},
  {name:'No room',steps:state('Open')},{name:'Goes elsewhere first',steps:state('Blue',open('?view=board'),open('?position=blue'))},
  {name:'Late, blue',steps:state('Blue',open('?position=blue'))},{name:'Late, at the end of the log',steps:state('Log',open('?position=log'))}]};
 const profiles=pick('mobile-390-dark-landscape','desktop-light'),report=await runScenarioMatrixReport(contract,origin,{executablePath,profiles,perception:false,frames:true,timeout:200_000});
 assert.deepEqual(report.checks.map(check=>check.passed),[true,true,false,true,true,true,true,true],JSON.stringify(report.failures));
 assert.deepEqual(report.frames.map(frame=>frame.profile),profiles.map(profile=>profile.id));
 for(const [i,{scenarios,opening,ends}] of report.frames.entries()){
  assert.deepEqual(scenarios,[6,7,0,1,2,3]);
  // A failed scenario has no last screen to show: its findings speak for it.
  assert.deepEqual(ends.map(({scenario,name})=>[scenario,name]),[6,7,0,1,3].map(n=>[n,contract.scenarios[n].name]));
  const {width,height}=profiles[i],states=[];
  for(const image of [opening,...ends.map(end=>end.image)]){
   const {size,at}=await pixels(image);assert.deepEqual(size,[width,height]);
   // The window from the top of the page, also after a control far below was pressed; animations at rest.
   states.push(nameOf(at(80,70)));assert.equal(nameOf(at(width-20,10)),'RED');
   if(image!==opening)assert.equal(nameOf(at(80,20+100+52+60+20)),'GREEN','the endless animation is not in the picture');
  }
  assert.deepEqual(states,['GREY','BLUE','GOLD','GREY','GREEN','PURPLE']);
  // What the page scrolled by itself is part of its last screen, with a control pressed far below or without one.
  const logs=[];for(const image of [opening,ends[1].image,ends[4].image])logs.push(nameOf((await pixels(image)).at(80,20+100+52+40)));
  assert.deepEqual(logs,['GOLD','BLUE','BLUE']);
 }
 // Pictures are taken only when asked for.
 const plain=await runScenarioMatrixReport({...contract,scenarios:contract.scenarios.slice(0,1)},origin,{executablePath,profiles:pick('desktop-light'),perception:false});
 assert.equal('frames' in plain,false);
});

test('a profile in which the browser breaks off shows no last screens, because none of its scenarios counts as passed',{timeout:60_000},async()=>{
 const contract={path:'/',scenarios:['First','Second'].map(name=>({name,steps:[{action:'click',selector:'#green'},{action:'expectText',selector:'#state',value:'Green'}]}))};
 const browser=await playwright.launch({executablePath,args:chromium.args.filter(arg=>arg!=='--single-process'),headless:true});
 try{
  let contexts=0;const breaking={newContext:options=>++contexts===2?Promise.reject(Error('browser.newContext: Target page, context or browser has been closed')):browser.newContext(options)};
  const report=await runScenarioMatrixReport(contract,origin,{browser:breaking,profiles:pick('desktop-light'),perception:false,frames:true});
  assert.deepEqual(report.checks.map(check=>check.passed),[false,false]);
  assert.deepEqual([Boolean(report.frames[0].opening),report.frames[0].ends],[true,[]]);
 }finally{await browser.close();}
});

test('a picture for the reviewer changes nothing for the page and decides nothing',{timeout:120_000},async()=>{
 const browser=await playwright.launch({executablePath,args:chromium.args.filter(arg=>arg!=='--single-process'),headless:true});
 const report=(contract,{change=()=>{},frames=true}={})=>runScenarioMatrixReport(contract,origin,{profiles:pick('desktop-light'),perception:false,frames,browser:{newContext:async options=>{
  const context=await browser.newContext(options),newPage=context.newPage.bind(context);context.newPage=async()=>{const page=await newPage();change(page);return page;};return context;}}});
 try{
  // A picture with the animations at rest would end the bar, and the page would go on to its next state.
  const bar={path:'/bar',scenarios:[{name:'Runs',steps:[{action:'expectText',selector:'#state',value:'Running'}]}]},{checks}=await report(bar);
  assert.deepEqual([checks,checks[0].passed],[(await report(bar,{frames:undefined})).checks,true],checks[0].detail);
  // The page as opened is taken once, the last screen once for each scenario. What cannot be taken is left out.
  const two={path:'/',scenarios:['First','Second'].map(name=>({name,steps:[{action:'click',selector:'#purple'},{action:'expectText',selector:'#state',value:'Purple'}]}))};let shots=0;
  const counted=broken=>report(two,{change:page=>{const shoot=page.screenshot.bind(page);page.screenshot=async options=>{shots++;if(broken)throw Error('page.screenshot: Timeout');return shoot(options);};}});
  const good=await counted(false);assert.deepEqual([good.checks.map(check=>check.passed),shots,Boolean(good.frames[0].opening),good.frames[0].ends.length],[[true,true],3,true,2]);
  const bad=await counted(true);assert.deepEqual([bad.checks,bad.frames[0].opening,bad.frames[0].ends],[good.checks,null,[]]);
  // A page that goes elsewhere while it is scrolled back for its last screen keeps its verdict.
  const left=await report(two,{change:page=>{const locator=page.locator.bind(page);page.locator=(...args)=>{const found=locator(...args),all=found.evaluateAll.bind(found);found.evaluateAll=(run,...rest)=>String(run).includes('scrollTo')?Promise.reject(Error('Execution context was destroyed')):all(run,...rest);return found;};}});
  assert.deepEqual([left.checks,left.frames[0].ends.length],[good.checks,2]);
 }finally{await browser.close();}
});

// Frames and captures as plain colours. `noise` makes a picture large without changing what it stands for.
const paint=(width,height,colour,noise=0)=>sharp({create:noise?{width,height,channels:3,background:'#fff',noise:{type:'gaussian',mean:128,sigma:noise}}:{width,height,channels:3,background:css(colour)}}).jpeg({quality:75}).toBuffer();
const ENDS=[BLUE,GREEN,GOLD,PURPLE,GREY,[20,170,170]];
async function pictures({ends=ENDS,names=ends.map((_,i)=>'Scenario '+i),noise={},without=[]}={}){
 const captures=await Promise.all(VISUAL_PROFILES.map(async p=>({...p,passed:true,issues:[],image:await paint(p.width,p.height,RED,noise.capture)})));
 const frames=await Promise.all(MATRIX_PROFILES.filter(p=>!without.includes(p.id)).map(async p=>{const turned=p.id.endsWith('-landscape');return{profile:p.id,scenarios:ends.map((_,i)=>i),
  opening:await paint(p.width,p.height,RED,turned?noise.turned:0),ends:await Promise.all(ends.map(async(colour,scenario)=>({scenario,name:names[scenario],image:await paint(p.width,p.height,colour,turned?noise.turnedEnd:noise.end)})))};}));
 return{captures,frames};
}
const rows=(profile,panels)=>sheetLayout(profile,[{width:profile.width,height:profile.height},...panels]);
async function shown(profile,sheet){const {size,at}=await pixels(sheet.image),layout=rows(profile,sheet.panels);assert.deepEqual(size,[layout.width,layout.height]);assert.ok(sheet.image.length<=SHEET.maxBytes);return layout.panels.map(p=>at(p.left+p.width/2,p.top+p.height/2));}

test('the six sheets show the six scenarios once, each panel in its place and under its label',{timeout:120_000},async()=>{
 const {captures,frames}=await pictures(),{sheets,skipped}=await composeReviewSheets(executablePath,frames,captures);
 assert.deepEqual(skipped,[]);
 for(const [i,profile] of VISUAL_PROFILES.entries()){
  const scenario=[0,3,1,4,2,5][i],colours=await shown(profile,sheets[i]),expected=profile.isMobile?[RED,ENDS[scenario],RED,ENDS[scenario]]:[RED,ENDS[scenario]];
  assert.ok(colours.every((colour,n)=>near(colour,expected[n])),profile.id+' '+colours.join(' | '));
  const last=`last screen of "Scenario ${scenario}"`;
  assert.deepEqual(sheets[i].panels.map(panel=>panel.label),profile.isMobile?[last,'landscape, as opened','landscape, '+last]:[last]);
  assert.deepEqual(sheets[i].panels.map(panel=>[panel.width,panel.height]),profile.isMobile?[[profile.width,profile.height],[profile.height,profile.width],[profile.height,profile.width]]:[[profile.width,profile.height]]);
  // Each panel is the very picture the matrix took.
  assert.equal(sheets[i].panels[0].image,frames.find(frame=>frame.profile===profile.id).ends[scenario].image);
  // The label strip is white with dark letters on its left.
  const {data,info}=await sharp(sheets[i].image).extract({left:0,top:0,width:200,height:SHEET.label}).greyscale().raw().toBuffer({resolveWithObject:true});
  assert.ok(data[info.width-1]>240&&data.some(value=>value<90),profile.id);
 }
});

test('fewer scenarios are shown more than once, one that ends where it began not at all, and without any only the phone gets a sheet',{timeout:120_000},async()=>{
 const seen=async(ends,without)=>{const {captures,frames}=await pictures({ends,without}),{sheets,skipped}=await composeReviewSheets(executablePath,frames,captures);assert.deepEqual(skipped,[]);return sheets.map(sheet=>sheet&&sheet.panels.map(panel=>panel.label.replace('last screen of "Scenario ','').replace('"','')).join('; '));};
 // The first of three ends like the opening: the other two are the candidates.
 assert.deepEqual(await seen([RED,GREEN,BLUE]),['1; landscape, as opened; landscape, 1','2; landscape, as opened; landscape, 2','2; landscape, as opened; landscape, 2','1; landscape, as opened; landscape, 1','1','2']);
 assert.deepEqual(await seen([RED]),[...Array(4).fill('landscape, as opened'),null,null]);
 // A profile the matrix never reached has no pictures.
 assert.deepEqual(await seen([RED],['mobile-390-light-landscape']),[null,...Array(3).fill('landscape, as opened'),null,null]);
});

test('scenario names are shown as text, bounded and without control characters',{timeout:60_000},async()=>{
 const name='</p><i style="position:fixed;inset:0;z-index:9;background:#fff"></i> & "quoted"\u0000\u202e '+'\u{1F3C1}'.repeat(150);
 const {captures,frames}=await pictures({ends:[GREEN],names:[name]}),{sheets,skipped}=await composeReviewSheets(executablePath,frames,captures);
 assert.deepEqual(skipped,[]);
 const label=sheets[0].panels[0].label;assert.ok(label.startsWith('last screen of "</p><i style=')&&!/\p{C}/u.test(label));assert.equal([...label].length,'last screen of ""'.length+120);
 for(const [i,profile] of VISUAL_PROFILES.entries())assert.ok(near((await shown(profile,sheets[i]))[1],GREEN),profile.id);
});

test('the first label of a sheet names its profile',{timeout:60_000},async()=>{
 const {captures:[capture],frames}=await pictures({ends:[GREEN]}),frame=frames.find(({profile})=>profile===capture.id),ids=['first','second'];
 const {sheets}=await composeReviewSheets(executablePath,ids.map(profile=>({...frame,profile})),ids.map(id=>({...capture,id})));
 const [one,other]=await Promise.all(sheets.map(({image,panels})=>Promise.all(rows(capture,panels).panels.map(({left,labelTop,width})=>sharp(image).extract({left,top:labelTop,width,height:SHEET.label}).raw().toBuffer()))));
 assert.deepEqual(one.map((strip,i)=>strip.equals(other[i])),[false,true]);
});

test('a sheet that is too large is made smaller step by step, and is given up only at the end',{timeout:240_000},async()=>{
 const phone=VISUAL_PROFILES[0];
 const composed=async(noise,change=()=>{})=>{
  const {captures,frames}=await pictures({ends:[GREEN],noise});await change(frames);
  const {sheets:[sheet],skipped}=await composeReviewSheets(executablePath,frames,captures.slice(0,1));if(sheet)await shown(phone,sheet);
  return{labels:sheet?.panels.map(panel=>panel.label.replace(' of "Scenario 0"',''))??null,skipped};
 };
 const all=['last screen','landscape, as opened','landscape, last screen'],HEAVY=64;
 // Two pictures that fit at the lower quality only. Then two that never fit together: the upright end leaves first, then
 // the end sideways, then the page sideways, until the capture alone is left.
 assert.deepEqual(await composed({capture:32,end:32}),{labels:all,skipped:[]});
 assert.deepEqual(await composed({capture:HEAVY,end:HEAVY}),{labels:all.slice(1),skipped:[]});
 assert.deepEqual(await composed({capture:HEAVY,end:HEAVY,turnedEnd:HEAVY}),{labels:all.slice(1,2),skipped:[]});
 assert.deepEqual(await composed({capture:HEAVY,end:HEAVY,turnedEnd:HEAVY,turned:HEAVY}),{labels:null,skipped:[{profile:phone.id,reason:'larger than 200000 bytes'}]});
 // A panel is evidence of its own and keeps the limit of every other picture.
 const large=await composed({},async frames=>{frames.find(frame=>frame.profile===phone.id).ends[0].image=await sharp({create:{width:phone.width,height:phone.height,channels:3,background:'#fff',noise:{type:'gaussian',mean:128,sigma:127}}}).jpeg({quality:97}).toBuffer();});
 assert.deepEqual(large,{labels:all.slice(1),skipped:[{profile:phone.id,reason:'a panel is larger than 250000 bytes'}]});
});

test('composing never fails the check: no time, no browser and no pictures each leave the captures alone',async()=>{
 const {captures,frames}=await pictures({ends:[GREEN]}),ids=VISUAL_PROFILES.map(profile=>profile.id);
 const late=await composeReviewSheets(executablePath,frames,captures,{deadline:Date.now()-1});
 assert.deepEqual(late,{sheets:Array(6).fill(null),skipped:ids.map(profile=>({profile,reason:'the time allowed for the sheets ran out'}))});
 const missing=await composeReviewSheets('/nonexistent/browser',frames,captures);
 assert.deepEqual(missing.sheets,Array(6).fill(null));assert.deepEqual(missing.skipped.map(entry=>entry.profile),ids);assert.match(missing.skipped[0].reason,/browserType\.launch/);
 // Nothing to compose: nothing is reported and no browser is started. This stand-in for one leaves a file when it is.
 const folder=mkdtempSync(join(tmpdir(),'review-sheets-')),standIn=join(folder,'browser'),started=join(folder,'started');writeFileSync(standIn,`#!/bin/sh\n: > '${started}'\n`,{mode:0o755});
 try{
  for(const nothing of [[[],captures],[frames,captures.map(({image,...capture})=>capture)]])assert.deepEqual(await composeReviewSheets(standIn,...nothing),{sheets:Array(6).fill(null),skipped:[]});
  assert.equal(existsSync(started),false);await composeReviewSheets(standIn,frames,captures);assert.equal(existsSync(started),true);
 }finally{rmSync(folder,{recursive:true,force:true});}
 assert.deepEqual(skippedSheetNotes(late.skipped.slice(0,2)),['review-sheets-skipped: the time allowed for the sheets ran out (mobile-390-light, mobile-390-dark)']);
 assert.deepEqual(skippedSheetNotes([{profile:'a',reason:'x'},{profile:'b',reason:'y'},{profile:'a',reason:'x'}]),['review-sheets-skipped: x (a)','review-sheets-skipped: y (b)']);assert.deepEqual(skippedSheetNotes([]),[]);
});
