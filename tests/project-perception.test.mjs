import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {chromium as playwright} from 'playwright-core';
import chromium from '@sparticuz/chromium';
import {PERCEPTION,MEASURE_ATTEMPTS,PixelProbe,contrastRatio,textMetrics,edgeMetrics,boundaryVisible,paintMetrics,judgeTarget,measureTarget} from '../scripts/project-perception.mjs';
import {MATRIX_PROFILES,inspectVisualPage,gatherVisualPage} from '../scripts/project-visual-check.mjs';
import {settleNetwork} from '../scripts/project-browser-engine.mjs';

// Every fixture below is synthetic: generic pages built inside this file.
const profile=id=>MATRIX_PROFILES.find(p=>p.id===id);
const PORTRAIT=profile('mobile-390-dark'),LANDSCAPE=profile('mobile-390-dark-landscape'),DESKTOP=profile('desktop-dark');
let shared;
const browser=async()=>shared??=await playwright.launch({executablePath:await chromium.executablePath(),args:chromium.args.filter(arg=>arg!=='--single-process'),headless:true});
after(async()=>{await shared?.close();});
async function withPage(view,html,run){
 const context=await(await browser()).newContext({viewport:{width:view.width,height:view.height},screen:{width:view.width,height:view.height},colorScheme:view.colorScheme,isMobile:view.isMobile,hasTouch:view.isMobile,deviceScaleFactor:1});
 try{const page=await context.newPage();await page.setContent(html,{waitUntil:'load'});return await run(page);}
 finally{await context.close();}
}
const measure=(page,selector,action,expected,view=PORTRAIT,cache)=>measureTarget(page,page.locator(selector),{action,expected,selector,mobile:view.isMobile,cache,deadline:Date.now()+20_000});
const codes=result=>result.issues.map(issue=>issue.code);

// ---- pure measurements on synthetic pictures ----
const picture=(width,height,colour)=>{const data=Buffer.alloc(width*height*3);for(let p=0;p<data.length;p+=3){data[p]=colour[0];data[p+1]=colour[1];data[p+2]=colour[2];}return{data,width,height};};
const paint=(image,x,y,width,height,colour)=>{for(let row=y;row<y+height;row++)for(let column=x;column<x+width;column++){const p=(row*image.width+column)*3;image.data[p]=colour[0];image.data[p+1]=colour[1];image.data[p+2]=colour[2];}return image;};
const copy=image=>({data:Buffer.from(image.data),width:image.width,height:image.height});
const whole=image=>({x0:0,y0:0,x1:image.width,y1:image.height});
const DARK=[11,11,13],LIGHT=[244,244,245],GREY=[170,170,170],MAGENTA=[255,0,255];

test('thresholds are the WCAG 2.x values and contrast follows the WCAG formula',()=>{
 assert.equal(PERCEPTION.textContrast,4.5);assert.equal(PERCEPTION.largeTextContrast,3);assert.equal(PERCEPTION.nonTextContrast,3);
 assert.equal(PERCEPTION.largeTextPx,24);assert.equal(PERCEPTION.largeBoldTextPx,18.66);assert.deepEqual({...PERCEPTION.targetSize},{mobile:44,desktop:24});
 assert.ok(Object.isFrozen(PERCEPTION)&&Object.isFrozen(PERCEPTION.targetSize));
 assert.equal(contrastRatio([0,0,0],[255,255,255]),21);assert.equal(contrastRatio([255,255,255],[0,0,0]),21);assert.equal(contrastRatio([90,90,90],[90,90,90]),1);
 // #777 on white is the classic near miss (4.48:1); #767676 is the first grey that passes.
 assert.ok(contrastRatio([119,119,119],[255,255,255])<4.5);assert.ok(contrastRatio([118,118,118],[255,255,255])>=4.5);
});

test('a boundary needs a 3:1 step along every edge of the border box',()=>{
 const box={x:20,y:20,width:60,height:40},bordered=picture(100,80,DARK);
 paint(bordered,20,20,60,2,GREY);paint(bordered,20,58,60,2,GREY);paint(bordered,20,20,2,40,GREY);paint(bordered,78,20,2,40,GREY);
 const drawn=edgeMetrics(bordered,box,whole(bordered));
 assert.deepEqual(drawn,{top:1,bottom:1,left:1,right:1});assert.equal(boundaryVisible(drawn),true);
 // A fill that differs from the backdrop outlines the box as well as a border does.
 assert.equal(boundaryVisible(edgeMetrics(paint(picture(100,80,DARK),20,20,60,40,GREY),box,whole(bordered))),true);
 // The colour of the backdrop, or a step below 3:1, outlines nothing.
 assert.equal(boundaryVisible(edgeMetrics(picture(100,80,DARK),box,whole(bordered))),false);
 assert.ok(contrastRatio([40,40,44],DARK)<3);
 assert.equal(boundaryVisible(edgeMetrics(paint(picture(100,80,DARK),20,20,60,40,[40,40,44]),box,whole(bordered))),false);
 // Three drawn edges are not an outline.
 const open=picture(100,80,DARK);paint(open,20,20,60,2,GREY);paint(open,20,20,2,40,GREY);paint(open,78,20,2,40,GREY);
 const three=edgeMetrics(open,box,whole(open));assert.equal(three.bottom,0);assert.equal(boundaryVisible(three),false);
 // An edge that is cut off for good never counts, whatever is painted there.
 assert.equal(edgeMetrics(bordered,box,whole(bordered),{bottom:12}).bottom,0);
});

test('paint counts only pixels at 3:1 against what is rendered without the element, on a minimum area',()=>{
 const hidden=picture(200,100,DARK),region=whole(hidden);
 const minimum=Math.max(PERCEPTION.paintFloor,Math.ceil(200*100*PERCEPTION.paintShare));assert.equal(minimum,100);
 const speck=paintMetrics(paint(copy(hidden),10,10,3,3,LIGHT),hidden,region);
 assert.deepEqual({pixels:speck.pixels,minimum:speck.minimum},{pixels:9,minimum});assert.ok(speck.pixels<speck.minimum);
 const marked=paintMetrics(paint(copy(hidden),10,10,20,10,LIGHT),hidden,region);
 assert.equal(marked.pixels,200);assert.ok(marked.pixels>=marked.minimum);assert.ok(marked.strongest>=17);
 // A large faint fill is a lot of paint and still nothing a person can see.
 const faint=paintMetrics(paint(copy(hidden),0,0,200,100,[26,26,28]),hidden,region);
 assert.equal(faint.pixels,0);assert.ok(faint.strongest<1.5);
 // A tiny region still needs the floor.
 assert.equal(paintMetrics(picture(10,10,DARK),picture(10,10,DARK),whole(picture(10,10,DARK))).minimum,PERCEPTION.paintFloor);
 assert.equal(paintMetrics(picture(10,10,DARK),picture(12,10,DARK),whole(picture(10,10,DARK))).mismatch,true);
});

test('text contrast is measured at the glyph pixels against the picture without the glyphs',()=>{
 const backdrop=picture(120,40,DARK),region=whole(backdrop),glyph=(image,colour)=>paint(paint(copy(image),10,10,4,20,colour),20,10,12,4,colour);
 const forced=glyph(backdrop,MAGENTA);
 const legible=textMetrics(glyph(backdrop,LIGHT),backdrop,forced,region,MAGENTA);
 assert.equal(legible.pixels,4*20+12*4);assert.equal(legible.mode,'solid');
 assert.ok(Math.abs(legible.contrast-contrastRatio(LIGHT,DARK))<.01);
 // A mark painted in the colour of its backdrop is found by the forced fill and measures 1:1.
 const invisible=textMetrics(copy(backdrop),backdrop,forced,region,MAGENTA);
 assert.equal(invisible.pixels,legible.pixels);assert.equal(invisible.contrast,1);
 // Thin anti-aliased strokes (no fully covered pixel) are de-blended to the styled contrast.
 const blend=(colour,share)=>colour.map((value,i)=>Math.round(DARK[i]+(value-DARK[i])*share));
 const thin=textMetrics(glyph(backdrop,blend(LIGHT,.8)),backdrop,glyph(backdrop,blend(MAGENTA,.8)),region,MAGENTA);
 assert.equal(thin.mode,'unblended');assert.ok(Math.abs(thin.contrast-contrastRatio(LIGHT,DARK))<1,String(thin.contrast));
 // The backdrop is whatever is really behind each glyph pixel, for example a gradient.
 const gradient=picture(120,40,DARK);for(let x=0;x<120;x++)paint(gradient,x,0,1,40,[x,x,x]);
 const overGradient=textMetrics(glyph(gradient,[20,20,20]),gradient,glyph(gradient,MAGENTA),region,MAGENTA);
 assert.ok(overGradient.contrast<1.5,String(overGradient.contrast));
 // Fewer pixels than a full stop is not rendered text; pictures of different sizes are never compared.
 assert.equal(textMetrics(copy(backdrop),backdrop,paint(copy(backdrop),5,5,1,3,MAGENTA),region,MAGENTA).contrast,null);
 assert.equal(textMetrics(backdrop,picture(121,40,DARK),forced,region,MAGENTA).mismatch,true);
});

test('one specified fill decides text contrast only when the picture confirms it',()=>{
 const backdrop=picture(120,40,DARK),region=whole(backdrop),glyph=(image,colour)=>paint(paint(copy(image),10,10,4,20,colour),20,10,12,4,colour);
 const blend=(colour,share,under=DARK)=>colour.map((value,i)=>Math.round(under[i]+(value-under[i])*share));
 const ink=(colour,alpha=1,opacity=1)=>({colour,alpha,opacity}),styled=contrastRatio(LIGHT,DARK);
 // Whatever coverage a rasterizer gives the strokes, the contrast is the specified one.
 for(const share of [1,.8,.45,.2]){
  const thin=textMetrics(glyph(backdrop,blend(LIGHT,share)),backdrop,glyph(backdrop,blend(MAGENTA,share)),region,MAGENTA,1,ink(LIGHT));
  assert.equal(thin.mode,'styled',String(share));assert.ok(Math.abs(thin.contrast-styled)<1e-9,`${share}: ${thin.contrast}`);
 }
 // A translucent fill and a veiled group are composited over the rendered backdrop.
 const half=textMetrics(glyph(backdrop,blend(LIGHT,.5)),backdrop,glyph(backdrop,MAGENTA),region,MAGENTA,1,ink(LIGHT,.5));
 assert.equal(half.mode,'styled');assert.ok(Math.abs(half.contrast-contrastRatio(blend(LIGHT,.5),DARK))<.05,String(half.contrast));
 const veiled=textMetrics(glyph(backdrop,blend(LIGHT,.4)),backdrop,glyph(backdrop,blend(MAGENTA,.4)),region,MAGENTA,.4,ink(LIGHT,1,.4));
 assert.equal(veiled.mode,'styled');assert.ok(Math.abs(veiled.contrast-contrastRatio(blend(LIGHT,.4),DARK))<.05,String(veiled.contrast));
 // The backdrop stays what is really rendered behind each glyph pixel.
 const gradient=picture(120,40,DARK);for(let x=0;x<120;x++)paint(gradient,x,0,1,40,[x,x,x]);
 const overGradient=textMetrics(glyph(gradient,[20,20,20]),gradient,glyph(gradient,MAGENTA),region,MAGENTA,1,ink([20,20,20]));
 assert.equal(overGradient.mode,'styled');assert.ok(overGradient.contrast<1.5,String(overGradient.contrast));
 // A specified fill the picture contradicts is never believed: the pixels decide.
 const painted=[60,60,60],claimed=textMetrics(glyph(backdrop,painted),backdrop,glyph(backdrop,MAGENTA),region,MAGENTA,1,ink(LIGHT));
 assert.equal(claimed.mode,'solid');assert.ok(Math.abs(claimed.contrast-contrastRatio(painted,DARK))<.01,String(claimed.contrast));
 const absent=textMetrics(copy(backdrop),backdrop,glyph(backdrop,MAGENTA),region,MAGENTA,1,ink(LIGHT));
 assert.equal(absent.mode,'solid');assert.equal(absent.contrast,1);
 const stronger=textMetrics(glyph(backdrop,LIGHT),backdrop,glyph(backdrop,MAGENTA),region,MAGENTA,1,ink([70,70,72]));
 assert.equal(stronger.mode,'solid');assert.ok(Math.abs(stronger.contrast-styled)<.01,String(stronger.contrast));
 // A fill that paints nothing, or malformed values, fall back to the pixels as well.
 for(const bad of [ink(LIGHT,0),ink(LIGHT,1,0),ink([NaN,0,0]),ink(LIGHT,Number.NaN)])assert.notEqual(textMetrics(glyph(backdrop,LIGHT),backdrop,glyph(backdrop,MAGENTA),region,MAGENTA,1,bad).mode,'styled');
});

const facts=(overrides={})=>({descriptor:'#target',action:'expectVisible',expectsText:false,rect:{x:10,y:10,width:120,height:48},cut:{top:0,right:0,bottom:0,left:0},covered:false,disabled:false,textual:false,direct:false,large:false,opacity:1,...overrides});
const metrics=(overrides={})=>({edges:{top:0,right:0,bottom:0,left:0},boundary:false,text:null,paint:null,blocked:false,...overrides});
const verdict=(f,m,options)=>judgeTarget(f,m,options).map(issue=>issue.code);

test('a contract target is perceivable by legible text, a visible boundary or minimum paint, and by nothing else',()=>{
 assert.deepEqual(verdict(facts(),metrics({boundary:true})),[]);
 assert.deepEqual(verdict(facts(),metrics({paint:{pixels:400,minimum:100,strongest:8.4}})),[]);
 assert.deepEqual(verdict(facts({textual:true,direct:true}),metrics({text:{pixels:200,contrast:12.6}})),[]);
 const nothing=judgeTarget(facts(),metrics({paint:{pixels:3,minimum:100,strongest:1.1}}));
 assert.deepEqual(nothing,[{code:'imperceptible-target',element:'#target',detail:'Contract target is not perceivable: no legible text, no boundary with a 3:1 step and no 3:1 paint against its rendered backdrop (boundary drawn along 0% of its weakest edge, 60% required; 3 px painted at 3:1, 100 px required, strongest measured 1.1:1).'}]);
 // Text is judged at 4.5:1, large-scale text at 3:1 (WCAG 1.4.3).
 const dim={text:{pixels:200,contrast:3.4}};
 assert.deepEqual(judgeTarget(facts({action:'expectText',expectsText:true,textual:true,direct:true}),metrics({boundary:true,...dim})),[{code:'illegible-text',element:'#target',detail:'Contract target text contrast 3.4:1 against its rendered backdrop is below 4.5:1.'}]);
 assert.deepEqual(verdict(facts({action:'expectText',expectsText:true,textual:true,direct:true,large:true}),metrics({boundary:true,...dim})),[]);
 assert.deepEqual(verdict(facts({action:'click',textual:true,direct:true}),metrics({boundary:true,...dim})),['illegible-text']);
 // A container's own outline is enough; text deeper inside is the page audit's business.
 assert.deepEqual(verdict(facts({textual:true,direct:false}),metrics({boundary:true,...dim})),[]);
 // The label of an inactive component has no contrast requirement, but text a contract asserts must be legible.
 assert.deepEqual(verdict(facts({textual:true,direct:true,disabled:true}),metrics({boundary:true,...dim})),[]);
 assert.deepEqual(verdict(facts({action:'expectText',expectsText:true,textual:true,direct:true,disabled:true}),metrics({boundary:true,...dim})),['illegible-text']);
 // Asserted text that leaves no glyph pixel where a person can see it is not presented at all.
 assert.deepEqual(judgeTarget(facts({action:'expectText',expectsText:true,textual:true,direct:true}),metrics({boundary:true,text:{pixels:0,contrast:null}})),[{code:'illegible-text',element:'#target',detail:'Contract target text is rendered but not painted where a person can see it.'}]);
 // Asserting that nothing is written asks for nothing to be seen.
 assert.deepEqual(verdict(facts({action:'expectText',expectsText:false}),metrics({paint:{pixels:0,minimum:100,strongest:1}})),[]);
});

test('operated targets must be large enough, uncovered and fully reachable; what cannot be measured fails',()=>{
 const small=facts({action:'click',rect:{x:0,y:0,width:30,height:30}});
 assert.deepEqual(judgeTarget(small,metrics({boundary:true}),{mobile:true}),[{code:'control-size',element:'#target',detail:'Control is 30×30px; 44px minimum for this viewport.'}]);
 assert.deepEqual(verdict(small,metrics({boundary:true}),{mobile:false}),[]);
 assert.deepEqual(verdict(facts({action:'fill',rect:{x:0,y:0,width:20,height:20}}),metrics({boundary:true}),{mobile:false}),['control-size']);
 assert.deepEqual(verdict(facts({rect:{x:0,y:0,width:20,height:20}}),metrics({boundary:true}),{mobile:true}),[],'an asserted target is not a control');
 assert.deepEqual(verdict(facts({action:'click',covered:true}),metrics({boundary:true})),['covered-control']);
 assert.deepEqual(judgeTarget(facts({cut:{top:0,right:0,bottom:40.2,left:12}}),metrics({boundary:true})),[{code:'unreachable-target',element:'#target',detail:'Contract target cannot be brought fully into view: bottom 40px, left 12px cut off by an area a person cannot scroll.'}]);
 assert.deepEqual(verdict(facts({cut:{top:0,right:0,bottom:1,left:0}}),metrics({boundary:true})),[],'sub-pixel rounding is not a cut');
 assert.deepEqual(judgeTarget(facts(),null),[{code:'unreachable-target',element:'#target',detail:'Contract target lies outside the area a person can scroll into view.'}]);
 assert.deepEqual(verdict(facts(),metrics({boundary:true,blocked:true})),['unmeasurable-target']);
});

// ---- the synthetic perceivability corpus, cases A-L ----
const cells=(tag,attributes='')=>Array.from({length:9},(_,i)=>`<${tag} ${attributes} data-cell="${i}" aria-label="Cell ${i}" onclick="this.textContent=this.textContent||'X'"></${tag}>`).join('');
const board=(css,body)=>`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}html,body{margin:0}body{padding:24px;font:16px sans-serif;background:#0b0b0d;color:#f4f4f5}button{font:inherit;color:inherit;border:0;background:transparent;padding:0}#board{display:grid;grid-template-columns:repeat(3,72px);gap:8px;width:232px}#board>*{width:72px;height:72px;display:block}#reset{margin-top:20px;min-width:120px;height:48px;border:2px solid #aaa;background:#333;color:#fff}${css}</style></head><body><h1>Grid</h1><p id="status">Ready to play</p><div id="board">${body}</div><button id="reset">Start over</button></body></html>`;
const VISIBLE='#board button{border:2px solid #aaa;background:#333}',GRADIENT='body{background:linear-gradient(180deg,#09090b,#05060a)}';
const HIDDEN='imperceptible-target',UNREADABLE='illegible-text';
// [name, page, expected issue codes for: board asserted, cell operated, status text, reset operated, mark text]
const corpus=[
 ['A faint 6% fill on a dark page',board('#board button{background:rgba(255,255,255,.06)}',cells('button')),[HIDDEN,HIDDEN,'','','']],
 ['B fill equal to the backdrop',board('#board button{background:#0b0b0d}',cells('button')),[HIDDEN,HIDDEN,'','','']],
 ['C non-interactive cells without paint',board('',cells('div','role="gridcell"')),[HIDDEN,HIDDEN,'','','']],
 ['D low-contrast status text on a gradient page',board(GRADIENT+'#status{color:#141416}'+VISIBLE,cells('button')),['','',UNREADABLE,'','']],
 ['E blank canvas',board('#board{display:block;height:232px}','<canvas data-cell="0" width="232" height="232" style="width:232px;height:232px"></canvas>'),[HIDDEN,HIDDEN,'','',null]],
 ['F border equal to the backdrop',board('#board button{border:2px solid #0b0b0d}',cells('button')),[HIDDEN,HIDDEN,'','','']],
 ['G visible reference',board(VISIBLE,cells('button')),['','','','','']],
 ['H mark in the colour of its solid cell',board(VISIBLE+'#board button{color:#333}',cells('button')),['','','','',UNREADABLE]],
 ['I mark in the colour of its cell on a gradient page',board(GRADIENT+VISIBLE+'#board button{color:#333}',cells('button')),['','','','',UNREADABLE]],
 ['J grid lines drawn by the parent',board('#board{background:#aaa;gap:4px;width:224px;padding:0}#board button{background:#0b0b0d}',cells('button')),['','','','','']],
 ['K text-only button',board(VISIBLE+'#reset{border:0;background:transparent;color:#f4f4f5}',cells('button')),['','','','','']],
 ['L good text on a gradient page',board(GRADIENT+VISIBLE,cells('button')),['','','','','']]
];
for(const view of [PORTRAIT,LANDSCAPE]){
 test(`perceivability corpus A-L in ${view.id} (${view.width}x${view.height})`,{timeout:120_000},async()=>{
  for(const [name,html,expected] of corpus){
   await withPage(view,html,async page=>{
    const cache=new Map(),seen=[];
    seen.push(codes(await measure(page,'#board','expectVisible',undefined,view,cache)).join());
    seen.push(codes(await measure(page,'[data-cell="0"]','click',undefined,view,cache)).join());
    seen.push(codes(await measure(page,'#status','expectText','Ready to play',view,cache)).join());
    seen.push(codes(await measure(page,'#reset','click',undefined,view,cache)).join());
    if(expected[4]===null)seen.push(null);
    else{await page.locator('[data-cell="0"]').click();seen.push(codes(await measure(page,'[data-cell="0"]','expectText','X',view,cache)).join());}
    assert.deepEqual(seen,expected,`${name} in ${view.id}`);
   });
  }
 });
}

test('measured contrast equals the styled contrast, on plain and on painted backdrops',{timeout:60_000},async()=>{
 await withPage(DESKTOP,board(VISIBLE,cells('button')),async page=>{
  const status=await measure(page,'#status','expectText','Ready to play',DESKTOP);
  assert.ok(Math.abs(status.metrics.text.contrast-contrastRatio([244,244,245],[11,11,13]))<PERCEPTION.contrastTolerance,String(status.metrics.text.contrast));
  const reset=await measure(page,'#reset','click',undefined,DESKTOP);
  assert.ok(Math.abs(reset.metrics.text.contrast-contrastRatio([255,255,255],[51,51,51]))<PERCEPTION.contrastTolerance,String(reset.metrics.text.contrast));
 });
 const page=(colour,size)=>`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:24px;background:#fff;font:${size} sans-serif}p{color:${colour};margin:0}</style><p id="note">Measured words on a page</p>`;
 // #8a8a8a on white is 3.45:1: too little for body text, enough for large-scale text.
 await withPage(PORTRAIT,page('#8a8a8a','16px'),async p=>{const result=await measure(p,'#note','expectVisible');assert.deepEqual(codes(result),['illegible-text']);assert.match(result.issues[0].detail,/^Contract target text contrast 3\.[45]:1 against its rendered backdrop is below 4\.5:1\.$/);});
 await withPage(PORTRAIT,page('#8a8a8a','24px'),async p=>assert.deepEqual(codes(await measure(p,'#note','expectVisible')),[]));
 await withPage(PORTRAIT,page('#8a8a8a','bold 19px'),async p=>assert.deepEqual(codes(await measure(p,'#note','expectVisible')),[]));
 await withPage(PORTRAIT,page('#8a8a8a','bold 18px'),async p=>assert.deepEqual(codes(await measure(p,'#note','expectVisible')),['illegible-text']));
});

test('text contrast does not depend on how a font is rasterized, and a specified colour is believed only when it is what is painted',{timeout:120_000},async()=>{
 const page=(font,body,css='')=>`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:24px;background:#fff;font:${font}}p{margin:0 0 12px}${css}</style>${body}`;
 const exact=contrastRatio([118,118,118],[255,255,255]);
 // #767676 on white is 4.54:1, just enough: small, light and unusual faces must measure exactly that.
 for(const font of ['11px sans-serif','300 12px sans-serif','13px serif','italic 12px serif','11px monospace','100 12px system-ui','12px cursive','16px sans-serif']){
  await withPage(PORTRAIT,page(font,'<p id="note" style="color:#767676">Measured words on a page</p>'),async p=>{
   const result=await measure(p,'#note','expectText','Measured words on a page');
   assert.equal(result.metrics.text.mode,'styled',font);
   assert.ok(Math.abs(result.metrics.text.contrast-exact)<1e-6,`${font}: ${result.metrics.text.contrast}`);
   assert.deepEqual(codes(result),[],font);
  });
 }
 // One step paler is too little in every face.
 for(const font of ['11px sans-serif','13px serif','11px monospace'])await withPage(PORTRAIT,page(font,'<p id="note" style="color:#787878">Measured words on a page</p>'),async p=>assert.deepEqual(codes(await measure(p,'#note','expectText','Measured words on a page')),['illegible-text'],font));
 await withPage(PORTRAIT,page('16px sans-serif',`<p id="veiled" style="color:#000;opacity:.4">Veiled words</p><p id="faint" style="color:rgba(0,0,0,.4)">Faint words</p>
  <p id="flipped" style="color:#000;filter:invert(1)">Painted white on white</p><p id="rescued" style="color:#fff;filter:invert(1)">Painted black on white</p>
  <p id="mixed" style="color:#111">Dark words <span style="color:#fdfdfd">and invisible words that are much longer than the dark ones</span></p>
  <p id="marked" style="color:#111">Plain words</p><p id="moving" class="moving">Words changing colour</p>`,
  '#marked::before{content:"Generated ";color:#222}.moving{color:#fff;transition:color 30s linear}.moving.done{color:#000}'),async p=>{
  // A veiled group and a translucent fill are 40% black on white: 2.85:1.
  for(const id of ['#veiled','#faint']){const result=await measure(p,id,'expectVisible');assert.deepEqual(codes(result),['illegible-text'],id);assert.match(result.issues[0].detail,/contrast 2\.[89]:1 against/);}
  // A filter repaints the text: the specified colour says nothing, the pixels decide either way.
  const flipped=await measure(p,'#flipped','expectVisible');
  assert.notEqual(flipped.metrics.text?.mode,'styled');assert.deepEqual(codes(flipped),['illegible-text']);
  const rescued=await measure(p,'#rescued','expectVisible');
  assert.notEqual(rescued.metrics.text?.mode,'styled');assert.deepEqual(codes(rescued),[]);
  // Several fills, or generated content, are measured from the pixels as before.
  assert.notEqual((await measure(p,'#mixed','expectVisible')).metrics.text.mode,'styled');
  assert.notEqual((await measure(p,'#marked','expectVisible')).metrics.text.mode,'styled');
  // The fill is read in the state the pictures show, not in the middle of a transition.
  await p.evaluate(()=>{document.querySelector('#moving').classList.add('done');});
  const moving=await measure(p,'#moving','expectText','Words changing colour');
  assert.deepEqual(codes(moving),[]);assert.ok(moving.metrics.text.contrast>20,String(moving.metrics.text.contrast));
 });
 // The page audit measures text over a painted backdrop the same way.
 for(const font of ['300 12px sans-serif','11px serif','11px monospace'])await withPage(PORTRAIT,page(font,'<p id="edge" style="color:#767676">Readable words over a gradient</p><p id="pale" style="color:#8a8a8a">Pale words over a gradient</p>','body{background:linear-gradient(180deg,#fff,#fefefe)}'),async p=>{
  assert.deepEqual((await inspectVisualPage(p,PORTRAIT)).issues.map(issue=>[issue.code,issue.element]),[['text-contrast','#pale']],font);
 });
});

test('text is judged against what is really painted behind it: images, clipped gradients and translucent layers',{timeout:60_000},async()=>{
 const stripes=encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#101014"/><rect width="4" height="8" fill="#15151a"/></svg>');
 const page=body=>`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:24px;font:16px sans-serif;background:#0b0b0d url("data:image/svg+xml,${stripes}");color:#f4f4f5}p{margin:0 0 16px}</style>${body}`;
 await withPage(PORTRAIT,page('<p id="dim" style="color:#1c1c22">Hidden in the picture</p><p id="clear">Clear on the picture</p><p id="shine" style="background:linear-gradient(#fff,#ddd);-webkit-background-clip:text;background-clip:text;color:transparent">Painted by a clipped gradient</p><p id="murk" style="background:linear-gradient(#111116,#16161c);-webkit-background-clip:text;background-clip:text;color:transparent">Clipped gradient without contrast</p><div style="opacity:.3"><p id="veiled" style="color:#fff;background:#000">Behind a veil</p></div><div style="opacity:.95"><p id="bright" style="color:#fff;background:#000">Almost opaque</p></div>'),async p=>{
  const dim=await measure(p,'#dim','expectText','Hidden in the picture');
  assert.deepEqual(codes(dim),['illegible-text']);assert.match(dim.issues[0].detail,/contrast 1\.\d:1 against its rendered backdrop/);
  assert.deepEqual(codes(await measure(p,'#clear','expectText','Clear on the picture')),[]);
  assert.deepEqual(codes(await measure(p,'#shine','expectText','Painted by a clipped gradient')),[]);
  assert.deepEqual(codes(await measure(p,'#murk','expectText','Clipped gradient without contrast')),['illegible-text']);
  // White on black at 30% over a dark page is about 2.6:1 on screen, whatever the styles say.
  const veiled=await measure(p,'#veiled','expectText','Behind a veil');
  assert.deepEqual(codes(veiled),['illegible-text']);assert.ok(veiled.metrics.text.contrast>1.5&&veiled.metrics.text.contrast<4,String(veiled.metrics.text.contrast));
  assert.deepEqual(codes(await measure(p,'#bright','expectText','Almost opaque')),[]);
 });
});

test('containers: visible content outlines a bare wrapper, imperceptible content does not',{timeout:60_000},async()=>{
 const page=inner=>`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0;padding:24px;background:#0b0b0d;color:#f4f4f5;font:16px sans-serif}#wrap{width:320px;height:240px}button{font:inherit;color:inherit;border:0;background:transparent;width:72px;height:72px}</style><div id="wrap">${inner}</div>`;
 const expectWrap=async(inner,expected,message)=>withPage(PORTRAIT,page(inner),async p=>assert.deepEqual(codes(await measure(p,'#wrap','expectVisible')),expected,message));
 // No false failure: the wrapper paints nothing itself and is mostly empty space.
 await expectWrap('<button style="border:2px solid #aaa;background:#333" aria-label="One"></button>',[],'one clearly visible child');
 await expectWrap('<p style="margin:0">Only a line of readable words</p>',[],'only legible text');
 await expectWrap('<svg width="120" height="120" aria-hidden="true"><circle cx="60" cy="60" r="50" fill="none" stroke="#ddd" stroke-width="4"/></svg>',[],'only a drawing');
 // No false pass: children exist, are displayed and sized, and none can be seen.
 await expectWrap(Array.from({length:9},(_,i)=>`<button style="background:rgba(255,255,255,.05)" aria-label="Cell ${i}"></button>`).join(''),['imperceptible-target'],'faint children');
 await expectWrap('<p style="margin:0;color:#0e0e11">Words nobody can read</p>',['imperceptible-target'],'unreadable text only');
 await expectWrap('<span style="display:block;width:3px;height:3px;background:#fff"></span>',['imperceptible-target'],'a speck below the minimum area');
 await expectWrap('',['imperceptible-target'],'empty');
 // An own outline is enough even when empty.
 await withPage(PORTRAIT,page('').replace('#wrap{','#wrap{border:1px solid #888;'),async p=>assert.deepEqual(codes(await measure(p,'#wrap','expectVisible')),[]));
});

test('reachability: a person can scroll, but cannot reach what a fixed clip cuts off, in portrait or landscape',{timeout:60_000},async()=>{
 const page=(css,body)=>`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}html,body{margin:0}body{background:#fff;color:#111;font:16px sans-serif}.t{width:160px;height:60px;border:2px solid #222;background:#eee}${css}</style></head><body>${body}</body></html>`;
 // Below the fold of a page that scrolls: measured there, and an assertion leaves the page where it was.
 await withPage(PORTRAIT,page('','<div style="height:2000px"></div><div id="deep" class="t">Deep</div><div style="height:400px"></div>'),async p=>{
  assert.deepEqual(codes(await measure(p,'#deep','expectVisible')),[]);assert.equal(await p.evaluate(()=>scrollY),0);
  assert.deepEqual(codes(await measure(p,'#deep','click')),[]);assert.ok(await p.evaluate(()=>scrollY)>1000,'operating a target leaves it in view');
 });
 // Inside a container a person can scroll.
 await withPage(PORTRAIT,page('#scroller{height:200px;overflow:auto;border:1px solid #222}','<div id="scroller"><div style="height:600px"></div><div id="inner" class="t">Inner</div></div>'),async p=>{
  assert.deepEqual(codes(await measure(p,'#inner','expectVisible')),[]);assert.equal(await p.evaluate(()=>document.querySelector('#scroller').scrollTop),0);
 });
 // Cut off by a clip nobody can scroll.
 await withPage(PORTRAIT,page('#clip{position:relative;width:200px;height:100px;overflow:hidden}#cut{position:absolute;left:10px;top:80px}','<div id="clip"><div id="cut" class="t">Cut</div></div>'),async p=>{
  const cut=await measure(p,'#cut','expectVisible');
  assert.deepEqual(cut.issues,[{code:'unreachable-target',element:'#cut',detail:'Contract target cannot be brought fully into view: bottom 40px cut off by an area a person cannot scroll.'}]);
 });
 await withPage(PORTRAIT,page('#gone{position:relative;width:200px;height:100px;overflow:hidden}#lost{position:absolute;left:10px;top:300px}','<div id="gone"><div id="lost" class="t">Lost</div></div>'),async p=>{
  assert.deepEqual((await measure(p,'#lost','click')).issues.map(issue=>issue.detail),['Contract target lies outside the area a person can scroll into view.']);
 });
 await withPage(PORTRAIT,page('#stuck{position:fixed;left:-30px;top:100px}','<div id="stuck" class="t">Stuck</div>'),async p=>{
  assert.match((await measure(p,'#stuck','click')).issues[0].detail,/left 30px cut off/);
 });
 // The same page fits a phone held upright and is cut off when the phone is turned.
 const locked=page('html,body{height:100%;overflow:hidden}#low{position:absolute;left:20px;top:500px}','<div id="low" class="t">Low</div>');
 await withPage(PORTRAIT,locked,async p=>assert.deepEqual(codes(await measure(p,'#low','click',undefined,PORTRAIT)),[]));
 await withPage(LANDSCAPE,locked,async p=>assert.deepEqual(codes(await measure(p,'#low','click',undefined,LANDSCAPE)),['unreachable-target']));
 // Wider than a viewport that cannot scroll sideways.
 await withPage(PORTRAIT,page('html,body{overflow-x:hidden}#wide{width:600px}','<div id="wide" class="t">Wide</div>'),async p=>{
  assert.match((await measure(p,'#wide','expectVisible')).issues[0].detail,/right \d+px cut off/);
 });
});

test('operated targets: minimum size per viewport and nothing covering the centre',{timeout:60_000},async()=>{
 const html='<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0;padding:24px;background:#fff}div[id]{border:2px solid #222;background:#eee;margin-bottom:12px}#tiny{width:20px;height:20px}#medium{width:30px;height:30px}#large{width:48px;height:48px}#under{width:120px;height:48px}#veil{position:absolute;left:0;top:0;width:100%;height:60px}</style><div id="tiny"></div><div id="medium"></div><div id="large"></div><div style="position:relative"><div id="under"></div><span id="veil"></span></div>';
 await withPage(PORTRAIT,html,async p=>{
  assert.deepEqual((await measure(p,'#tiny','click')).issues,[{code:'control-size',element:'#tiny',detail:'Control is 20×20px; 44px minimum for this viewport.'}]);
  assert.deepEqual(codes(await measure(p,'#medium','click')),['control-size']);
  assert.deepEqual(codes(await measure(p,'#large','click')),[]);
  assert.deepEqual(codes(await measure(p,'#tiny','expectVisible')),[],'an asserted element is not held to control size');
  assert.deepEqual((await measure(p,'#under','click')).issues,[{code:'covered-control',element:'#under',detail:'Another rendered element covers the control centre.'}]);
  assert.deepEqual(codes(await measure(p,'#under','expectVisible')),[]);
 });
 await withPage(DESKTOP,html,async p=>{
  assert.deepEqual((await measure(p,'#tiny','click',undefined,DESKTOP)).issues.map(issue=>issue.detail),['Control is 20×20px; 24px minimum for this viewport.']);
  assert.deepEqual(codes(await measure(p,'#medium','click',undefined,DESKTOP)),[]);
 });
});

test('measuring changes nothing a page can observe, also under a strict content security policy',{timeout:60_000},async()=>{
 // No inline style without the nonce is allowed here, so injected style elements would be blocked.
 const html=`<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-fixture'; script-src 'nonce-fixture'"><meta name="viewport" content="width=device-width,initial-scale=1"><style nonce="fixture">body{margin:0;padding:24px;background:linear-gradient(#0b0b0d,#101014);color:#f4f4f5;font:16px sans-serif}p,button{transition:all 3s}#faint{color:#18181c}#plain{font:inherit;color:#fff;background:transparent;border:0;height:48px;min-width:120px}</style></head><body><p id="clear">Readable words</p><p id="faint">Unreadable words</p><button id="plain">Plain</button><script nonce="fixture">window.events=[];for(const type of ['transitionrun','transitionstart','transitionend','transitioncancel'])document.addEventListener(type,event=>window.events.push(type+':'+event.propertyName));window.mutations=0;new MutationObserver(list=>{window.mutations+=list.length;}).observe(document.documentElement,{subtree:true,childList:true,attributes:true,characterData:true});</script></body></html>`;
 await withPage(PORTRAIT,html,async p=>{
  const violations=[];p.on('console',message=>{if(/Content Security Policy/i.test(message.text()))violations.push(message.text());});
  const before=await p.evaluate(()=>[...document.querySelectorAll('p,button')].map(e=>{const s=getComputedStyle(e);return[s.color,s.webkitTextFillColor,s.visibility,s.backgroundColor];}));
  assert.deepEqual(codes(await measure(p,'#clear','expectText','Readable words')),[]);
  assert.deepEqual(codes(await measure(p,'#faint','expectText','Unreadable words')),['illegible-text']);
  assert.deepEqual(codes(await measure(p,'#plain','click')),[]);
  const state=await p.evaluate(()=>({events:window.events,mutations:window.mutations,sheets:document.adoptedStyleSheets.length,styles:[...document.querySelectorAll('p,button')].map(e=>{const s=getComputedStyle(e);return[s.color,s.webkitTextFillColor,s.visibility,s.backgroundColor];})}));
  assert.deepEqual(state,{events:[],mutations:0,sheets:0,styles:before});assert.deepEqual(violations,[]);
  // Control: the policy is in force, an injected style element changes nothing here.
  assert.equal(await p.evaluate(()=>{const style=document.createElement('style');style.textContent='#clear{color:rgb(1, 2, 3)!important}';document.head.append(style);return getComputedStyle(document.querySelector('#clear')).color;}),before[0][0]);
  assert.equal(violations.length,1);
 });
});

test('what cannot be measured is an explicit failure, never an assumed pass',{timeout:60_000},async()=>{
 const page=body=>`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:24px;background:#0b0b0d;color:#f4f4f5;font:16px sans-serif}</style>${body}`;
 // The page pins the very property the trusted measurement has to change.
 await withPage(PORTRAIT,page('<p id="pinned" style="-webkit-text-fill-color:#0e0e11!important">Pinned fill</p>'),async p=>{
  assert.deepEqual((await measure(p,'#pinned','expectText','Pinned fill')).issues,[{code:'unmeasurable-target',element:'#pinned',detail:'Contract target perceivability could not be measured: the page overrides the styles the trusted measurement applies.'}]);
 });
 await withPage(PORTRAIT,page('<div id="held" style="width:120px;height:60px;visibility:visible!important"></div>'),async p=>{
  assert.deepEqual(codes(await measure(p,'#held','expectVisible')),['unmeasurable-target']);
 });
 // The target repaints faster than any set of pictures can be taken.
 await withPage(PORTRAIT,page('<p id="racing">0</p><script>let n=0;setInterval(()=>{document.querySelector("#racing").textContent=String(++n).padStart(8,"0")},5)</script>'),async p=>{
  const shots=[],original=p.screenshot.bind(p);p.screenshot=options=>{shots.push(1);return original(options);};
  assert.deepEqual((await measure(p,'#racing','expectVisible')).issues,[{code:'unmeasurable-target',element:'#racing',detail:'Contract target perceivability could not be measured: its rendered area kept changing during the measurement.'}]);
  assert.equal(shots.length,MEASURE_ATTEMPTS*4,'each attempt takes the plain picture, two text pictures and the closing picture');
 });
 // A deadline is never a reason to assume a pass either.
 await withPage(PORTRAIT,page('<p id="late">Too late</p>'),async p=>{
  await assert.rejects(measureTarget(p,p.locator('#late'),{action:'expectText',expected:'Too late',mobile:true,deadline:Date.now()-1}),/budget-exceeded|Timeout/);
 });
});

test('a visible boundary alone settles an asserted container without further pictures',{timeout:60_000},async()=>{
 await withPage(PORTRAIT,'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:24px;background:#0b0b0d;color:#f4f4f5}#box{width:200px;height:120px;border:2px solid #aaa}</style><div id="box"><span id="tick">0</span></div><script>let n=0;setInterval(()=>{document.querySelector("#tick").textContent=String(++n)},5)</script>',async p=>{
  const probe=new PixelProbe(p),{gatherTarget}=await import('../scripts/project-perception.mjs');
  const gathered=await gatherTarget(probe,p.locator('#box'),{action:'expectVisible',mobile:true,selector:'#box'});
  const result=gathered.conclude(await probe.settle());
  assert.deepEqual([result.unstable,result.issues,probe.shots],[false,[],1],'content that keeps changing inside does not matter to the outline');
 });
});

test('the options of an open list, whose text the browser draws itself, are measured like any other text',{timeout:60_000},async()=>{
 const list=(style='',option='color:#111;background:#fff',after='')=>`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:24px;background:#fff;color:#111}select{font-size:18px;min-height:96px;width:240px;${style}}option{${option}}</style><select size="2"><option selected>Small (default)</option><option>Large</option></select>${after}`;
 const both=async(p,view)=>[codes(await measure(p,'option:checked','expectText','Small (default)',view)),codes(await measure(p,'option:not(:checked)','expectText','Large',view))];
 for(const view of [PORTRAIT,DESKTOP])await withPage(view,list(),async p=>{
  assert.deepEqual(await both(p,view),[[],[]]);
  assert.ok((await measure(p,'option:checked','expectText','Small (default)',view)).metrics.text.contrast>15,'its own contrast is measured');
 });
 for(const [name,html] of [['too pale',list('','color:#bbb;background:#fff')],['faded',list('opacity:.1')],['in the colour of the list',list('','color:#fff;background:#fff')],['covered',list('',undefined,'<div style="position:fixed;inset:0;background:#fff"></div>')]])
  await withPage(PORTRAIT,html,async p=>{for(const found of await both(p))assert.notDeepEqual(found,[],name);});
});

// ---- the rendered page audit ----
const audit=(page,view,options)=>inspectVisualPage(page,view,options);
test('page audit: empty controls are judged by what is painted, not by declared styles',{timeout:60_000},async()=>{
 const html=`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0;padding:24px;background:#0b0b0d;color:#f4f4f5;font:16px sans-serif}button{width:72px;height:72px;border:0;padding:0;margin:4px}</style>
 <button id="faint" style="background:rgba(255,255,255,.06)" aria-label="Faint"></button><button id="same" style="border:2px solid #0b0b0d;background:transparent" aria-label="Same"></button><button id="shadow" style="background:transparent;box-shadow:0 0 0 1px #0c0c0e" aria-label="Shadow"></button>
 <button id="solid" style="background:#333;border:2px solid #aaa" aria-label="Solid"></button><button id="ring" style="background:transparent;box-shadow:0 0 0 2px #ddd" aria-label="Ring"></button><button id="picture" style="background:linear-gradient(#ddd,#bbb)" aria-label="Picture"></button><button id="none" style="background:transparent" aria-label="None"></button>`;
 await withPage(PORTRAIT,html,async p=>{
  const found=(await audit(p,PORTRAIT)).issues;
  assert.deepEqual(found.map(issue=>[issue.code,issue.element]),[['undiscernible-control','#faint'],['undiscernible-control','#same'],['undiscernible-control','#shadow'],['undiscernible-control','#none']]);
  assert.ok(found.every(issue=>issue.detail==='Empty interactive control has no visible fill, border, icon or text.'));
  // Computed styles alone accept every control that declares any paint at all.
  assert.deepEqual((await audit(p,PORTRAIT,{pixels:false})).issues.map(issue=>issue.element),['#none']);
 });
});

test('page audit: text contrast over images and gradients is measured instead of skipped',{timeout:60_000},async()=>{
 const html=`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0;padding:24px;background:linear-gradient(180deg,#09090b,#05060a);color:#f4f4f5;font:16px sans-serif}button{font:inherit;height:48px;min-width:140px;border:2px solid #aaa}</style>
 <p id="good">Readable words on a gradient</p><p id="bad" style="color:#1a1a1f">Unreadable words on a gradient</p><p id="huge" style="font-size:28px;color:#6f6f78">Large words</p>
 <button id="dull" style="background:linear-gradient(#444,#555);color:#666">Dull label</button><button id="fine" style="background:linear-gradient(#444,#555);color:#fff">Fine label</button><button id="off" disabled style="background:linear-gradient(#444,#555);color:#666">Inactive label</button>
 <div style="background:#fff;padding:12px"><p id="card" style="color:#777;margin:0">Words on an opaque card</p></div>`;
 await withPage(PORTRAIT,html,async p=>{
  const found=(await audit(p,PORTRAIT)).issues;
  assert.deepEqual(found.map(issue=>[issue.code,issue.element]),[['text-contrast','#dull'],['text-contrast','#bad'],['text-contrast','#card']]);
  assert.match(found[0].detail,/^Rendered control text contrast [12]\.\d:1 is below 4\.5:1\.$/);
  assert.match(found[1].detail,/^Rendered application text contrast 1\.\d:1 is below 4\.5:1\.$/);
  // An opaque plain colour in front of the gradient is decided exactly as before, without pictures.
  assert.equal(found[2].detail,'Rendered application text contrast 4.48:1 is below 4.5:1.');
  // Without pictures the old blind spot is back: only the plain-colour finding remains.
  assert.deepEqual((await audit(p,PORTRAIT,{pixels:false})).issues.map(issue=>issue.element),['#card']);
 });
 // Plain pages never need a picture and keep their exact wording.
 await withPage(PORTRAIT,'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:24px;background:#fff;font:16px sans-serif}</style><p id="grey" style="color:#777">Grey words</p><button id="b" style="height:48px;min-width:120px;background:#fff;color:#eee;border:2px solid #333">Pale</button>',async p=>{
  const probe=new PixelProbe(p),gathered=await gatherVisualPage(p,PORTRAIT,{probe});
  const result=gathered.conclude(await probe.settle());
  assert.equal(probe.shots,0);
  assert.deepEqual(result.issues,[{code:'text-contrast',element:'#b',detail:'Rendered control text contrast 1.16:1 is below 4.5:1.'},{code:'text-contrast',element:'#grey',detail:'Rendered application text contrast 4.48:1 is below 4.5:1.'}]);
 });
});

test('page audit: what cannot be measured is reported, the result shape is unchanged and never silently capped',{timeout:60_000},async()=>{
 const gradient='<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:24px;background:linear-gradient(#0b0b0d,#101014);color:#f4f4f5;font:16px sans-serif}</style>';
 await withPage(PORTRAIT,gradient+'<p id="pinned" style="-webkit-text-fill-color:#111!important">Pinned</p><p id="free">Free</p>',async p=>{
  assert.deepEqual((await audit(p,PORTRAIT)).issues,[{code:'unmeasurable-text',element:'#pinned',detail:'Rendered application text contrast could not be measured: the page overrides the styles the trusted measurement applies.'}]);
 });
 await withPage(PORTRAIT,gradient+'<p id="racing">00000000</p><script>let n=0;setInterval(()=>{document.querySelector("#racing").textContent=String(++n).padStart(8,"0")},5)</script>',async p=>{
  assert.deepEqual((await audit(p,PORTRAIT)).issues,[{code:'unmeasurable-text',element:'#racing',detail:'Rendered application text contrast could not be measured: its rendered area kept changing during the measurement.'}]);
 });
 await withPage(PORTRAIT,gradient+Array.from({length:40},(_,i)=>`<p id="p${i}" style="color:#17171b;margin:0">Row ${i}</p>`).join(''),async p=>{
  const capped=await audit(p,PORTRAIT);
  assert.deepEqual(Object.keys(capped).sort(),['controlsInspected','documentWidth','issues','viewportWidth']);
  assert.equal(capped.issues.length,32);assert.equal(capped.viewportWidth,PORTRAIT.width);
  const complete=await audit(p,PORTRAIT,{complete:true});
  assert.equal(complete.allIssues.length,40);assert.deepEqual(complete.issues,complete.allIssues.slice(0,32));
 });
});

test('sub-pixel anti-aliasing, which covers the colour channels of an edge pixel unequally, does not change the contrast of a specified fill',()=>{
 const backdrop=picture(120,40,DARK),region=whole(backdrop),styled=contrastRatio(LIGHT,DARK),ink={colour:LIGHT,alpha:1,opacity:1};
 const per=(colour,shares)=>colour.map((value,i)=>Math.round(DARK[i]+(value-DARK[i])*shares[i]));
 // Stems with a solid core and edges whose channels are covered unequally, as an LCD rasterizer paints them.
 const stems=colour=>{const image=copy(backdrop);for(let x=0;x<6;x++){paint(image,10+x*8,8,1,24,per(colour,[.25,.5,.75]));paint(image,11+x*8,8,2,24,colour);paint(image,13+x*8,8,1,24,per(colour,[.75,.5,.25]));}return image;};
 const lcd=textMetrics(stems(LIGHT),backdrop,stems(MAGENTA),region,MAGENTA,1,ink);
 assert.equal(lcd.mode,'styled');assert.ok(Math.abs(lcd.contrast-styled)<1e-9,String(lcd.contrast));
 // Without a specified fill, or with one the picture contradicts, the pixels decide as before.
 assert.notEqual(textMetrics(stems(LIGHT),backdrop,stems(MAGENTA),region,MAGENTA,1,null).mode,'styled');
 const painted=[90,90,90],contradicted=textMetrics(stems(painted),backdrop,stems(MAGENTA),region,MAGENTA,1,ink);
 assert.notEqual(contradicted.mode,'styled');assert.ok(contradicted.contrast<=contrastRatio(painted,DARK)+.01,String(contradicted.contrast));
 // A channel the forced fill cannot reveal still has to lie between the backdrop and the fill.
 const tinted=stems(LIGHT);for(let x=0;x<6;x++)paint(tinted,11+x*8,8,2,24,[LIGHT[0],DARK[1],LIGHT[2]]);
 assert.notEqual(textMetrics(tinted,backdrop,stems(MAGENTA),region,MAGENTA,1,{colour:[LIGHT[0],255,LIGHT[2]],alpha:1,opacity:1}).mode,'styled');
});

test('page audit: what a closed details holds is not judged until it is open',{timeout:60_000},async()=>{
 const html=open=>`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="background:#0b0b0d;color:#f4f4f5;font:16px sans-serif"><details${open}><summary style="min-height:44px">Sign in</summary><input id="small" aria-label="Email" style="box-sizing:border-box;height:20px"></details><p style="min-height:900px">Below</p>`;
 for(const [open,expected] of [['',[]],[' open',['control-size']]])for(const view of [PORTRAIT,DESKTOP])await withPage(view,html(open),async p=>{
  assert.deepEqual(codes(await audit(p,view)).filter(code=>/control/.test(code)),expected,view.id+open);
 });
});

test('a deployed page that never falls silent is pictured once it has loaded; one that never loads is not',{timeout:60_000},async()=>{
 const waiting=[],server=createServer((request,response)=>{
  if(request.url==='/open'||request.url==='/hang.css'){waiting.push(response);return;}
  response.setHeader('content-type','text/html');
  response.end(request.url==='/never'?'<!doctype html><link rel="stylesheet" href="/hang.css"><p>x':'<!doctype html><p>x</p><script>fetch("/open").catch(()=>{})</script>');
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port,context=await(await browser()).newContext();
 try{
  const page=await context.newPage();
  await page.goto(origin+'/streams',{waitUntil:'domcontentloaded'});
  await settleNetwork(page,{deployed:true,timeout:15_000});
  await assert.rejects(settleNetwork(page,{deployed:false,timeout:1_000}),/Timeout/);
  await page.goto(origin+'/never',{waitUntil:'commit'});
  await assert.rejects(settleNetwork(page,{deployed:true,timeout:1_000}),/Timeout/);
 }finally{await context.close();for(const response of waiting)response.destroy();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
