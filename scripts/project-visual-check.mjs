import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,rmSync,lstatSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {PERCEPTION,MEASURE_ATTEMPTS,PixelProbe,gatherRegions,regionTextContrast,regionDiscernible} from './project-perception.mjs';

export const VISUAL_PROFILES=Object.freeze([
 {id:'mobile-390-light',width:390,height:844,colorScheme:'light',isMobile:true},
 {id:'mobile-390-dark',width:390,height:844,colorScheme:'dark',isMobile:true},
 {id:'mobile-430-light',width:430,height:932,colorScheme:'light',isMobile:true},
 {id:'mobile-430-dark',width:430,height:932,colorScheme:'dark',isMobile:true},
 {id:'desktop-light',width:1280,height:900,colorScheme:'light',isMobile:false},
 {id:'desktop-dark',width:1280,height:900,colorScheme:'dark',isMobile:false}
].map(Object.freeze));
export const visualHash=value=>createHash('sha256').update(value).digest('hex');

// The scenario matrix exercises every capture profile and, in addition, every
// phone profile turned sideways. The capture list above stays the reviewed set.
export const MATRIX_PROFILES=Object.freeze([...VISUAL_PROFILES,...VISUAL_PROFILES.filter(p=>p.isMobile&&p.height>p.width).map(p=>Object.freeze({...p,id:p.id+'-landscape',width:p.height,height:p.width}))]);
// What Katie's application shell (components/application-shell.tsx) leaves to a route: a header above the page in a narrow
// window, a sidebar beside it in a wide one, and the whole window under the frame-free prefix. A test compares these
// numbers with the rendered shell in every matrix profile.
const FRAME=Object.freeze({wideFrom:1024,header:56,sidebar:240,freePrefix:'/project-pilots'});
export function firstScreenArea(path,profile){
 const {width,height}=profile;
 if(path.startsWith(FRAME.freePrefix))return{width,height};
 return width<FRAME.wideFrom?{width,height:height-FRAME.header}:{width:width-FRAME.sidebar,height};
}
// The listed elements whose grid cannot fit the first screen in some matrix profile, whatever the layout, each with the
// numbers of the profile it misses by most. `frameFreeFits` says whether the same grid fits every profile on a route
// without the frame. This is a necessary condition: a grid that is not named here can still fail in the browser.
export function firstScreenFeasibility(contract){
 const missing=(needed,area)=>Math.max(needed.width-area.width,needed.height-area.height);
 return(contract.firstscreen??[]).filter(entry=>entry.cells).flatMap(({selector,cells:[columns,rows]})=>{
  const profiles=MATRIX_PROFILES.map(profile=>{
   const side=PERCEPTION.targetSize[profile.isMobile?'mobile':'desktop'],needed={width:columns*side,height:rows*side};
   return{profile,needed,available:firstScreenArea(contract.path,profile)};
  });
  const worst=profiles.reduce((a,b)=>missing(b.needed,b.available)>=missing(a.needed,a.available)?b:a);
  if(missing(worst.needed,worst.available)<=0)return[];
  const {id,width,height}=worst.profile;
  return[{selector,cells:[columns,rows],profile:id,viewport:{width,height},needed:worst.needed,available:worst.available,
   frameFreeFits:profiles.every(({profile,needed})=>missing(needed,firstScreenArea(FRAME.freePrefix,profile))<=0)}];
 });
}
// Limits of one review sheet. The reviewing model takes pictures of at most 2,048 px a side and 2,500 blocks of 32 px. Six
// sheets travel in one request body of 2,000,000 bytes as base64, which leaves each of them 200,000 bytes. A panel is kept
// as a file of its own, under the limit of every other picture of the evidence.
export const SHEET=Object.freeze({label:28,block:32,maxSide:2048,maxBlocks:2500,maxBytes:200_000,maxPanelBytes:250_000,qualities:Object.freeze([75,55])});
// Places the labelled panels ({label,width,height}) of a review sheet: upright phone pictures side by side in the first row,
// every wider picture in a row of its own, and above each row a strip for the labels.
export function sheetLayout(profile,panels){
 const upright=panel=>profile.isMobile&&panel.width===profile.width&&panel.height===profile.height;
 const rows=[panels.filter(upright),...panels.filter(panel=>!upright(panel)).map(panel=>[panel])].filter(row=>row.length),placed=[];
 let width=0,height=0;
 for(const row of rows){
  let left=0;
  for(const panel of row){placed.push({...panel,left,top:height+SHEET.label,labelTop:height});left+=panel.width;}
  width=Math.max(width,left);height+=SHEET.label+Math.max(...row.map(panel=>panel.height));
 }
 return{width,height,blocks:Math.ceil(width/SHEET.block)*Math.ceil(height/SHEET.block),panels:placed};
}
// Label text for the markup of a sheet. It holds scenario names, which are plan text: control characters would make the
// markup invalid and end the comparison.
export const sheetLabel=text=>text.replace(/\p{C}/gu,' ').replace(/[&<>"']/g,character=>'&#'+character.charCodeAt(0)+';');
// Chromium cannot capture a taller picture; a longer page cannot be inspected completely.
const PAGE_HEIGHT_LIMIT=16384;

// The in-page half of the rendered audit. Computed styles decide only what
// they can decide without doubt: text over a chain of plain colours, and an
// empty control whose plain fill or border clearly differs from a plain
// backdrop. Everything else that paint can hide (text over gradients or
// images, faint fills, borders the colour of the page) is returned as
// `pending` and judged from rendered pixels by the trusted process.
async function auditPage({mobile,expectedWidth,pixels}){
  const entries=[],pending=[];
  const add=(code,element,detail)=>{entries.push({code,element,detail});};
  const defer=item=>{entries.push(pending.push(item)-1);};
  const rgba=value=>{const v=String(value).match(/[\d.]+/g)?.map(Number);return v&&v.length>=3?[v[0],v[1],v[2],v[3]??1]:[0,0,0,0];};
  const composite=(fg,bg)=>[0,1,2].map(i=>fg[i]*fg[3]+bg[i]*(1-fg[3]));
  // The one fill specified for the text of `element` (and of the elements in
  // `within` that also carry its text): null unless it is a single plain
  // colour that nothing recolours or veils on the way to the screen. The
  // trusted process uses it only when the rendered pixels confirm it.
  const inkOf=(element,opacity,within=[])=>{
   const own=getComputedStyle(element),fill=own.webkitTextFillColor;
   if(!/^rgba?\(/.test(fill)||element.namespaceURI!=='http://www.w3.org/1999/xhtml')return null;
   const plain=s=>s.filter==='none'&&s.mixBlendMode==='normal'&&(s.maskImage||'none')==='none'&&(s.webkitMaskImage||'none')==='none'&&s.webkitBackgroundClip!=='text'&&s.backgroundClip!=='text';
   for(let a=element;a;a=a.parentElement)if(!plain(getComputedStyle(a)))return null;
   if(within.length>60)return null;
   for(const e of [element,...within]){
    const s=getComputedStyle(e);
    if(e!==element&&(s.webkitTextFillColor!==fill||Number(s.opacity)!==1||!plain(s)||e.namespaceURI!==element.namespaceURI))return null;
    if(['::before','::after'].some(pseudo=>!['none','normal','""',"''"].includes(getComputedStyle(e,pseudo).content)))return null;
   }
   const v=rgba(fill);
   return v.every(Number.isFinite)?{colour:v.slice(0,3),alpha:v[3],opacity}:null;
  };
  const luminance=c=>c.map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
  const contrast=(a,b)=>{const x=luminance(a),y=luminance(b);return(Math.max(x,y)+.05)/(Math.min(x,y)+.05);};
  // Plain colours composite exactly. A background image makes the backdrop a
  // matter of pixels unless an opaque plain colour that contains the element
  // lies in front of it.
  const background=element=>{
   const layers=[];let opaque=null,image=false,imageInFront=false;
   for(let e=element;e;e=e.parentElement){
    const s=getComputedStyle(e);
    if(s.backgroundImage!=='none'){image=true;if(!opaque)imageInFront=true;}
    if(!opaque){const c=rgba(s.backgroundColor);layers.push(c);if(c[3]>=.999)opaque=e;}
   }
   let color=[255,255,255];for(const c of layers.reverse())color=composite(c,color);
   if(!image)return{color,complex:false};
   if(imageInFront||!opaque)return{color,complex:true};
   const inner=element.getBoundingClientRect(),outer=opaque.getBoundingClientRect();
   return{color,complex:!(inner.left>=outer.left-.5&&inner.top>=outer.top-.5&&inner.right<=outer.right+.5&&inner.bottom<=outer.bottom+.5)};
  };
  const shown=e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return s.display!=='none'&&s.visibility!=='hidden'&&s.visibility!=='collapse'&&r.width>0&&r.height>0;};
  const identify=e=>e.id?'#'+e.id:(e.tagName.toLowerCase()+' '+(e.getAttribute('aria-label')||e.textContent||'').trim().slice(0,70));
  const hasPaint=e=>{const s=getComputedStyle(e);if(rgba(s.backgroundColor)[3]>.05||s.backgroundImage!=='none'||s.boxShadow!=='none')return true;return ['Top','Right','Bottom','Left'].some(side=>parseFloat(s['border'+side+'Width'])>=1&&rgba(s['border'+side+'Color'])[3]>.05&&!['none','hidden'].includes(s['border'+side+'Style']));};
  // Unambiguous by computed style alone: an opaque plain fill, or a full plain
  // border, at non-text contrast against a plain backdrop.
  const plainlyPainted=(e,opacity)=>{
   const s=getComputedStyle(e);if(opacity<.999||s.backgroundImage!=='none'||!e.parentElement)return false;
   const behind=background(e.parentElement);if(behind.complex)return false;
   const fill=rgba(s.backgroundColor);if(fill[3]>.05&&contrast(composite(fill,behind.color),behind.color)>=3)return true;
   return ['Top','Right','Bottom','Left'].every(side=>parseFloat(s['border'+side+'Width'])>=1&&!['none','hidden'].includes(s['border'+side+'Style'])&&contrast(composite(rgba(s['border'+side+'Color']),behind.color),behind.color)>=3);
  };
  // The part of a client rectangle that ancestors' overflow leaves visible.
  const visibleRect=(element,r)=>{
   let left=r.left,top=r.top,right=r.right,bottom=r.bottom,position=getComputedStyle(element).position;
   for(let a=element.parentElement;a&&position!=='fixed';a=a.parentElement){
    const s=getComputedStyle(a);
    if(position==='absolute'&&s.position==='static')continue;
    if(a!==document.documentElement&&a!==document.body&&(s.overflowX!=='visible'||s.overflowY!=='visible')){
     const b=a.getBoundingClientRect(),x=b.left+a.clientLeft,y=b.top+a.clientTop;
     if(s.overflowX!=='visible'){left=Math.max(left,x);right=Math.min(right,x+a.clientWidth);}
     if(s.overflowY!=='visible'){top=Math.max(top,y);bottom=Math.min(bottom,y+a.clientHeight);}
    }
    position=s.position;
   }
   return right-left>=1&&bottom-top>=1?{x:left,y:top,width:right-left,height:bottom-top}:null;
  };
  const pathOf=node=>{
   const parts=[];
   for(let n=node;;){
    const parent=n.parentNode;if(!parent||parent.nodeType===11)return null;
    if(parent.nodeType===9){parts.unshift(':root');break;}
    let index=1;for(let s=n.previousElementSibling;s;s=s.previousElementSibling)index++;
    parts.unshift(':nth-child('+index+')');n=parent;
   }
   return parts.join(' > ');
  };
  const controls=[...document.querySelectorAll('button,a[href],input:not([type="hidden"]),select,textarea,[role="button"],[role="link"],[role="checkbox"],[role="radio"],[role="switch"],[role="tab"],[role="slider"]')].filter(shown);
  if(Math.abs(innerWidth-expectedWidth)>1)add('layout-viewport','page',`Layout viewport ${innerWidth}px does not match the actual ${expectedWidth}px device viewport.`);
  if(controls.length>250)add('control-limit','page','More than 250 rendered controls; complete inspection could not be bounded.');
  if(document.documentElement.scrollWidth>innerWidth+2)add('horizontal-overflow','page',`Rendered page width ${document.documentElement.scrollWidth}px exceeds viewport ${innerWidth}px.`);
  for(const e of controls.slice(0,250)){
   // A CSS-clipped in-page skip link is intentionally hidden until keyboard
   // focus. Inspect its actual revealed state; no button or generic offscreen
   // control receives this exception. A link that stays clipped still fails.
   const hiddenStyle=getComputedStyle(e),hiddenRect=e.getBoundingClientRect();
   const destination=e.getAttribute('href');
   const focusOnlyLink=e.tagName==='A'&&destination?.startsWith('#')&&destination.length>1&&document.getElementById(destination.slice(1))&&
    ['absolute','fixed'].includes(hiddenStyle.position)&&hiddenRect.width<=1&&hiddenRect.height<=1&&hiddenStyle.overflow==='hidden'&&
    (hiddenStyle.clip==='rect(0px, 0px, 0px, 0px)'||/^inset\(50%(?:\s+50%){0,3}\)$/.test(hiddenStyle.clipPath));
   const previousFocus=document.activeElement;
   if(focusOnlyLink){e.focus({preventScroll:true});await new Promise(requestAnimationFrame);}
   const s=getComputedStyle(e),r=e.getBoundingClientRect(),id=identify(e);
   if(focusOnlyLink&&(document.activeElement!==e||!shown(e)||s.clip!=='auto'||s.clipPath!=='none'||r.top<0||r.left<0||r.bottom>innerHeight||r.right>innerWidth))add('focus-reveal',id,'Keyboard skip link does not reveal an unclipped, visible control inside the viewport when focused.');
   const label=(e.getAttribute('aria-label')||[...(e.getAttribute('aria-labelledby')||'').split(/\s+/)].map(id=>document.getElementById(id)?.textContent||'').join(' ')||e.labels&&[...e.labels].map(l=>l.textContent).join(' ')||e.textContent||e.getAttribute('alt')||e.getAttribute('title')||(['button','submit','reset'].includes(e.type)?e.value:'')||'').trim();
   if(!label)add('accessible-name',id,'Interactive control has no accessible name.');
   let opacity=1;for(let parent=e;parent;parent=parent.parentElement)opacity*=Number(getComputedStyle(parent).opacity);
   if(opacity<.1)add('invisible-control',id,'Interactive control is transparent.');
   if(r.left<-.5||r.right>innerWidth+.5)add('clipped-control',id,`Control spans x=${Math.round(r.left)}..${Math.round(r.right)} outside viewport ${innerWidth}px.`);
   const minimum=mobile?44:24;
   if(r.width<minimum||r.height<minimum)add('control-size',id,`Control is ${Math.round(r.width)}×${Math.round(r.height)}px; ${minimum}px minimum for this viewport.`);
   const text=(e.innerText||(['button','submit','reset'].includes(e.type)?e.value:'')||'').trim();
   const icon=[...e.querySelectorAll('svg,img,canvas,video')].some(shown);
   const pseudo=['::before','::after'].some(p=>{const x=getComputedStyle(e,p);return !['none','normal','""',"''"].includes(x.content)&&x.display!=='none'&&Number(x.opacity)>.1;});
   // The live state of a focus-only link exists only while it is focused, so it is never deferred to pixels.
   const measurable=pixels&&!focusOnlyLink&&opacity>=.1,area=measurable?visibleRect(e,r):null;
   if(!text&&!icon&&!pseudo&&!['INPUT','SELECT','TEXTAREA'].includes(e.tagName)){
    const detail='Empty interactive control has no visible fill, border, icon or text.';
    if(!hasPaint(e))add('undiscernible-control',id,detail);
    else if(area&&!plainlyPainted(e,opacity)){const path=pathOf(e);if(path)defer({kind:'paint',rect:{x:r.left,y:r.top,width:r.width,height:r.height},visible:area,path,code:'undiscernible-control',element:id,detail,signature:[s.backgroundColor,s.backgroundImage,s.borderTopColor,s.borderRightColor,s.borderBottomColor,s.borderLeftColor,s.borderTopWidth,s.boxShadow,opacity].join('|')});}
   }
   const bg=background(e),fg=rgba(s.color);
   if(text){
    const large=parseFloat(s.fontSize)>=24||(parseFloat(s.fontSize)>=18.66&&Number(s.fontWeight)>=700),minimum=large?3:4.5;
    if(!bg.complex){const ratio=contrast(composite(fg,bg.color),bg.color);if(ratio+.01<minimum)add('text-contrast',id,`Rendered control text contrast ${ratio.toFixed(2)}:1 is below ${minimum}:1.`);}
    // WCAG 1.4.3 has no contrast requirement for inactive components.
    else if(area&&!e.matches(':disabled')&&!e.closest('[aria-disabled="true"]')){const ink=['INPUT','SELECT','TEXTAREA'].includes(e.tagName)?null:inkOf(e,opacity,[...e.querySelectorAll('*')]);defer({kind:'text',rect:area,opacity,ink,minimum,subject:'control',element:id,signature:['control',minimum,opacity,s.color,JSON.stringify(ink),s.fontSize,s.fontWeight,text.slice(0,200)].join('|')});}
   }
   if(!e.disabled&&e.getAttribute('aria-disabled')!=='true'&&s.pointerEvents!=='none'&&r.top>=0&&r.bottom<=innerHeight){const top=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);if(top&&top!==e&&!e.contains(top))add('covered-control',id,'Another rendered element covers the control centre.');}
   if(focusOnlyLink){e.blur();if(previousFocus&&previousFocus!==document.body&&typeof previousFocus.focus==='function')previousFocus.focus({preventScroll:true});}
  }
  // Outcome/status text is acceptance UI too: white-on-white "Completed"
  // must not pass merely because it is not a button.
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);let node,texts=0;
  while((node=walker.nextNode())){
   const e=node.parentElement;if(!node.textContent.trim()||!e||!shown(e)||controls.some(c=>c===e||c.contains(e)))continue;
   const range=document.createRange();range.selectNodeContents(node);const r=range.getBoundingClientRect();if(!r.width||!r.height)continue;
   if(++texts>500){add('text-limit','page','More than 500 rendered text nodes; complete inspection could not be bounded.');break;}
   const s=getComputedStyle(e),bg=background(e),id=identify(e);let opacity=1;for(let parent=e;parent;parent=parent.parentElement)opacity*=Number(getComputedStyle(parent).opacity);
   if(opacity<.1)add('invisible-text',id,'Rendered application text is transparent.');
   const large=parseFloat(s.fontSize)>=24||(parseFloat(s.fontSize)>=18.66&&Number(s.fontWeight)>=700),minimum=large?3:4.5;
   if(!bg.complex){const ratio=contrast(composite(rgba(s.color),bg.color),bg.color);if(ratio+.01<minimum)add('text-contrast',id,`Rendered application text contrast ${ratio.toFixed(2)}:1 is below ${minimum}:1.`);}
   else if(pixels&&opacity>=.1){const area=visibleRect(e,r);if(area){const ink=inkOf(e,opacity);defer({kind:'text',rect:area,opacity,ink,minimum,subject:'application',element:id,signature:['application',minimum,opacity,s.color,JSON.stringify(ink),s.fontSize,s.fontWeight,node.textContent.trim().slice(0,200)].join('|')});}}
  }
  return{entries,pending,controlsInspected:Math.min(controls.length,250),documentWidth:document.documentElement.scrollWidth,documentHeight:document.documentElement.scrollHeight,viewportWidth:innerWidth,viewportHeight:innerHeight,scroll:{x:scrollX,y:scrollY}};
}
// Inspects the current page state. `probe` shares one set of pictures with
// other measurements of the same state; the caller then settles the probe and
// passes the result to conclude().
export async function gatherVisualPage(page,profile,{probe=null,pixels=true,cache=null,complete=false}={}){
 const first=await page.evaluate(auditPage,{mobile:profile.isMobile,expectedWidth:profile.width,pixels});
 const tooTall=pixels&&first.pending.length>0&&first.documentHeight>PAGE_HEIGHT_LIMIT;
 let regions=null;
 if(pixels&&first.pending.length&&!tooTall){
  if(!probe)throw Error('Pixel inspection requires a probe');
  if(first.documentHeight>first.viewportHeight+1||first.documentWidth>first.viewportWidth+1)probe.requirePage();
  regions=await gatherRegions(probe,first.pending.map(item=>({kind:item.kind,rect:item.kind==='paint'?item.visible:item.rect,box:item.rect,opacity:item.opacity??1,ink:item.ink??null,signature:item.signature,path:item.path})),{scroll:first.scroll,cache});
 }
 return{conclude(settled){
  const verdicts=regions?regions.conclude(settled):[],all=[];let unstable=0;
  if(tooTall)all.push({code:'page-limit',element:'page',detail:`Rendered page is taller than ${PAGE_HEIGHT_LIMIT}px; complete pixel inspection could not be bounded.`});
  for(const entry of first.entries){
   if(typeof entry!=='number'){all.push(entry);continue;}
   const item=first.pending[entry],metrics=verdicts[entry];
   if(!metrics)continue;
   // What cannot be measured is reported, never assumed to be fine.
   if(metrics.unmeasured){
    if(metrics.unmeasured==='unstable')unstable++;
    all.push({code:item.kind==='text'?'unmeasurable-text':'unmeasurable-control',element:item.element,detail:`Rendered ${item.kind==='text'?item.subject+' text contrast':'control paint'} could not be measured: ${metrics.unmeasured==='blocked'?'the page overrides the styles the trusted measurement applies.':'its rendered area kept changing during the measurement.'}`});
    continue;
   }
   if(item.kind==='text'){const measured=regionTextContrast(metrics);if(measured!==null&&measured+PERCEPTION.contrastTolerance<item.minimum)all.push({code:'text-contrast',element:item.element,detail:`Rendered ${item.subject} text contrast ${measured.toFixed(1)}:1 is below ${item.minimum}:1.`});}
   else if(!regionDiscernible(metrics))all.push({code:item.code,element:item.element,detail:item.detail});
  }
  return{issues:all.slice(0,32),controlsInspected:first.controlsInspected,documentWidth:first.documentWidth,viewportWidth:first.viewportWidth,...(complete?{allIssues:all}:{}),unstable};
 }};
}
// These rendered checks supplement independent screenshot review. A heuristic
// pass alone is deliberately not an attestation of visual quality.
// `pixels:false` keeps the computed-style inspection only (no pictures taken).
export async function inspectVisualPage(page,profile,options={}){
 const pixels=options.pixels!==false;
 for(let attempt=1;;attempt++){
  const probe=pixels?new PixelProbe(page,{fullPage:false,deadline:options.deadline}):null;
  let gathered,settled={changed:()=>false};
  try{gathered=await gatherVisualPage(page,profile,{...options,pixels,probe});}
  finally{if(probe)settled=await probe.settle();}
  const {unstable,...observed}=gathered.conclude(settled);
  // Repeated at once when the page changed underneath the measurement.
  if(!unstable||attempt>=MEASURE_ATTEMPTS)return observed;
 }
}
const jpegRecord=(file,bytes)=>({file,mimeType:'image/jpeg',bytes:bytes.length,sha256:visualHash(bytes)});
const panelFile=(id,index)=>'panel-'+id+'-'+(index+1)+'.jpg';
// A capture may carry a review sheet ({image,panels}, composeReviewSheets): the reviewer looks at the sheet instead of the
// plain screenshot, and the panels are kept beside it for the comparison with the next candidate.
export function visualManifest(identity,profiles){
 if(!identity||!/^[a-f0-9]{40}$/.test(identity.headSha)||!/^[a-f0-9]{64}$/.test(identity.contractHash)||typeof identity.projectId!=='string')throw Error('Visual evidence identity required');
 const captures=profiles.map((p,i)=>{const expected=VISUAL_PROFILES[i];if(!expected||p.id!==expected.id)throw Error('Visual profile order mismatch');const bytes=p.image;if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>250000)throw Error('Visual screenshot missing or too large');return{...expected,passed:p.passed,issues:p.issues,controlsInspected:p.controlsInspected??0,screenshot:jpegRecord(expected.id+'.jpg',bytes),...(p.sheet?{reviewScreenshot:jpegRecord('review-'+expected.id+'.jpg',p.sheet.image),panels:p.sheet.panels.map(({label,width,height,image},n)=>({label,width,height,...jpegRecord(panelFile(expected.id,n),image)}))}:{})};});
 if(captures.length!==VISUAL_PROFILES.length)throw Error('Complete mobile/desktop light/dark visual matrix required');
 return{version:1,...identity,checkedAt:new Date().toISOString(),passed:captures.every(p=>p.passed),independentReviewRequired:true,profiles:captures};
}
export function saveVisualEvidence(directory,manifest,profiles){
 mkdirSync(directory,{recursive:true});
 for(const [i,p]of manifest.profiles.entries()){
  writeFileSync(join(directory,p.screenshot.file),profiles[i].image,{mode:0o600});
  if(p.panels){writeFileSync(join(directory,p.reviewScreenshot.file),profiles[i].sheet.image,{mode:0o600});p.panels.forEach((panel,n)=>writeFileSync(join(directory,panel.file),profiles[i].sheet.panels[n].image,{mode:0o600}));}
 }
 writeFileSync(join(directory,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{mode:0o600});
}
export function readVisualEvidence(directory,identity){
 const root=realpathSync(directory),manifest=JSON.parse(readFileSync(join(root,'manifest.json'),'utf8'));
 if(manifest.version!==1||manifest.headSha!==identity.headSha||manifest.contractHash!==identity.contractHash||manifest.projectId!==identity.projectId||manifest.independentReviewRequired!==true||manifest.profiles?.length!==6)throw Error('Visual evidence candidate mismatch');
 const image=(record,file)=>{if(record?.file!==file||record.mimeType!=='image/jpeg')throw Error('Visual evidence profile mismatch');const path=join(root,file);if(lstatSync(path).isSymbolicLink()||realpathSync(path)!==resolve(root,file))throw Error('Visual screenshot path invalid');const bytes=readFileSync(path);if(bytes.length!==record.bytes||bytes.length>250000||visualHash(bytes)!==record.sha256||bytes[0]!==255||bytes[1]!==216)throw Error('Visual screenshot integrity failure');return{path,sha256:record.sha256,bytes:bytes.length};};
 const images=manifest.profiles.map((p,i)=>{const expected=VISUAL_PROFILES[i];if(Object.entries(expected).some(([k,v])=>p[k]!==v))throw Error('Visual evidence profile mismatch');const current=image(p.screenshot,expected.id+'.jpg');
  // Panels make the review image a sheet; each of them is evidence like every other picture.
  if(p.panels!==undefined){
   if(!Array.isArray(p.panels)||p.panels.length<1||p.panels.length>3||!p.reviewScreenshot||p.panels.some(panel=>typeof panel?.label!=='string'||![[p.width,p.height],[p.height,p.width]].some(([width,height])=>panel.width===width&&panel.height===height)))throw Error('Visual review panels invalid');
   p.panels.forEach((panel,n)=>image(panel,panelFile(expected.id,n)));
  }
  if(!manifest.previousHeadSha){if(p.previousScreenshot||p.reviewScreenshot&&!p.panels)throw Error('Visual comparison baseline missing');return p.panels?image(p.reviewScreenshot,'review-'+expected.id+'.jpg'):current;}if(!/^[a-f0-9]{40}$/.test(manifest.previousHeadSha)||manifest.previousHeadSha===manifest.headSha)throw Error('Visual comparison candidate invalid');image(p.previousScreenshot,'previous-'+expected.id+'.jpg');return image(p.reviewScreenshot,'review-'+expected.id+'.jpg');});
 return{manifest,images,manifestHash:visualHash(JSON.stringify(manifest))};
}
export async function createVisualComparison(directory,previousDirectory){
 const current=JSON.parse(readFileSync(join(directory,'manifest.json'),'utf8')),prior=JSON.parse(readFileSync(join(previousDirectory,'manifest.json'),'utf8'));
 readVisualEvidence(directory,current);readVisualEvidence(previousDirectory,{...current,headSha:prior.headSha});
 if(current.headSha===prior.headSha)throw Error('Visual comparison requires distinct candidates');
 const {default:sharp}=await import('sharp');
 const unused=[];
 current.previousHeadSha=prior.headSha;
 for(let i=0;i<current.profiles.length;i++){
  const p=current.profiles[i],old=prior.profiles[i],before=readFileSync(join(previousDirectory,old.screenshot.file)),after=readFileSync(join(directory,p.screenshot.file));
  const previousFile='previous-'+p.id+'.jpg';writeFileSync(join(directory,previousFile),before,{mode:0o600});p.previousScreenshot={...old.screenshot,file:previousFile};
  const label=text=>Buffer.from(`<svg width="${p.width}" height="28"><rect width="100%" height="100%" fill="white"/><text x="8" y="19" font-size="14" fill="black">${text}</text></svg>`);
  // On a phone, when both candidates have panels, the comparison is a sheet as well: the prior candidate as opened beside
  // everything the current one shows. A desktop pair already fills the largest picture the reviewer can take.
  let bytes=null;
  if(p.isMobile&&p.panels&&old.panels){
   const {width,height}=p,shorten=(text,most)=>text.length>most?text.slice(0,most-1)+'…':text;
   const layout=sheetLayout(p,[{label:'PRIOR '+prior.headSha.slice(0,12)+', as opened',width,height,image:before},{label:'CURRENT '+current.headSha.slice(0,12)+', as opened',width,height,image:after},...p.panels.map(panel=>({label:'CURRENT, '+panel.label,width:panel.width,height:panel.height,image:readFileSync(join(directory,panel.file))}))]);
   // A character takes about 8 px at this size. A longer label ends with an ellipsis, so that it is seen to be cut.
   const strip=panel=>Buffer.from(`<svg width="${panel.width}" height="${SHEET.label}"><rect width="100%" height="100%" fill="white"/><text x="8" y="19" font-size="14" fill="black">${sheetLabel(shorten(panel.label,Math.floor(panel.width/8)-2))}</text></svg>`);
   const sheet=sharp({create:{width:layout.width,height:layout.height,channels:3,background:'#fff'}}).composite(layout.panels.flatMap(panel=>[{input:strip(panel),top:panel.labelTop,left:panel.left},{input:panel.image,top:panel.top,left:panel.left}]));
   for(const quality of SHEET.qualities){bytes=await sheet.clone().jpeg({quality}).toBuffer();if(bytes.length<=SHEET.maxBytes)break;bytes=null;}
  }
  // Otherwise the pair as ever. Panels then belong to no picture the reviewer sees and leave the evidence.
  if(!bytes&&p.panels){unused.push(...p.panels.map(panel=>panel.file));delete p.panels;}
  const comparison=bytes?null:sharp({create:{width:p.width,height:p.height*2+56,channels:3,background:'#fff'}}).composite([{input:label('PRIOR '+prior.headSha.slice(0,12)+' / '+p.id),top:0,left:0},{input:before,top:28,left:0},{input:label('CURRENT '+current.headSha.slice(0,12)+' / '+p.id),top:p.height+28,left:0},{input:after,top:p.height+56,left:0}]);
  if(comparison){bytes=await comparison.clone().jpeg({quality:75}).toBuffer();if(bytes.length>250000)bytes=await comparison.clone().jpeg({quality:55}).toBuffer();if(bytes.length>250000)throw Error('Visual comparison exceeds bounded review image size');}
  const file='review-'+p.id+'.jpg';writeFileSync(join(directory,file),bytes,{mode:0o600});p.reviewScreenshot={file,mimeType:'image/jpeg',bytes:bytes.length,sha256:visualHash(bytes)};
 }
 writeFileSync(join(directory,'manifest.json'),JSON.stringify(current,null,2)+'\n',{mode:0o600});
 for(const file of unused)rmSync(join(directory,file),{force:true});
 return readVisualEvidence(directory,current);
}
export function bindVisualReview(evidence,decision,acceptedHashes){
 const {manifest,manifestHash}=evidence,review=decision?.visualReview;
 if(!review||Object.keys(review).sort().join()!=='headSha,profiles'||review.headSha!==manifest.headSha||!Array.isArray(review.profiles)||review.profiles.length!==6)throw Error('NATIVE_VISUAL_REVIEW_MISSING');
 const profiles=manifest.profiles.map((capture,i)=>{
  const p=review.profiles[i];
  if(!p||Object.keys(p).sort().join()!=='comparison,findings,id,passed'||p.id!==capture.id||typeof p.passed!=='boolean'||typeof p.findings!=='string'||!p.findings.trim()||p.findings.length>1200)throw Error('NATIVE_VISUAL_REVIEW_PROFILE_INVALID');
  const reviewImage=capture.reviewScreenshot??capture.screenshot;
  if(!acceptedHashes?.has(reviewImage.sha256))throw Error('NATIVE_VISUAL_REVIEW_IMAGE_NOT_TRANSMITTED');
  if(manifest.previousHeadSha){if(!p.comparison||Object.keys(p.comparison).sort().join()!=='findings,regression'||typeof p.comparison.regression!=='boolean'||typeof p.comparison.findings!=='string'||!p.comparison.findings.trim()||p.comparison.findings.length>1200)throw Error('NATIVE_VISUAL_COMPARISON_MISSING');}else if(p.comparison!==null)throw Error('NATIVE_VISUAL_COMPARISON_BASELINE_MISSING');
  return{id:p.id,screenshotSha256:capture.screenshot.sha256,reviewImageSha256:reviewImage.sha256,passed:p.passed&&p.comparison?.regression!==true,findings:p.findings.trim(),comparison:p.comparison,...(manifest.previousHeadSha?{previousScreenshotSha256:capture.previousScreenshot.sha256}:{})};
 });
 return{version:1,projectId:manifest.projectId,headSha:manifest.headSha,contractHash:manifest.contractHash,manifestHash,...(manifest.previousHeadSha?{previousHeadSha:manifest.previousHeadSha}:{}),passed:decision.verdict==='pass'&&profiles.every(p=>p.passed),profiles};
}
export function assertVisualReviewAvailable(phase,verification,evidence){
 if(['review','final-review'].includes(phase)&&verification?.passed===true&&!evidence)throw Error('NATIVE_VISUAL_CAPTURE_REQUIRED_BEFORE_REVIEW: trusted candidate screenshots are unavailable; no review inference was dispatched');
}
