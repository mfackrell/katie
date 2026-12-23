// Trusted, project-neutral measurements of whether a person can perceive what
// an approved browser contract asserts or operates, taken from rendered pixels,
// plus the attribution primitive that separates findings a candidate can fix
// from findings the unchanged platform already has.
//
// No npm package is imported when this module loads: project-visual-check.mjs
// imports it and is itself loaded by hosts before the verifier's node_modules
// link exists. sharp is resolved lazily from the verified baseline.
import {createHash,randomBytes} from 'node:crypto';

export const PERCEPTION=Object.freeze({
 // WCAG 2.x SC 1.4.3 (AA): text contrast, and what counts as large-scale text.
 textContrast:4.5,largeTextContrast:3,largeTextPx:24,largeBoldTextPx:18.66,boldWeight:700,
 // WCAG 2.x SC 1.4.11 (AA): boundaries and paint needed to identify a component.
 nonTextContrast:3,
 // The minimums the rendered control audit already enforces (SC 2.5.5 / 2.5.8).
 targetSize:Object.freeze({mobile:44,desktop:24}),
 // Derived from the synthetic perceivability corpus (tests/project-perception.test.mjs):
 // a boundary is drawn when every border-box edge shows a non-text-contrast step
 // within edgeReach pixels along at least edgeShare of its length.
 edgeReach:3,edgeShare:.6,cornerSkip:2,
 // Minimum perceivable paint: paintShare of the visible area, never under paintFloor pixels.
 paintFloor:16,paintShare:.005,
 // Fewer glyph pixels than this is not rendered text (a full stop is about four).
 glyphFloor:4,
 // Pixel estimates of nominal contrast stay within this distance of the styled value.
 contrastTolerance:.05,
 // Sub-pixel layout rounding allowed before an edge counts as cut off.
 clipTolerance:1,
 // Summed RGB difference that separates probe-induced change from encoder noise.
 probeDifference:30
});
const P=PERCEPTION;
const LINEAR=Float64Array.from({length:256},(_,value)=>{const v=value/255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;});
const linear=value=>{const v=Math.min(255,Math.max(0,value))/255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;};
const luminanceAt=(data,p)=>.2126*LINEAR[data[p]]+.7152*LINEAR[data[p+1]]+.0722*LINEAR[data[p+2]];
const ratio=(x,y)=>x>y?(x+.05)/(y+.05):(y+.05)/(x+.05);
const median=values=>{const sorted=Float64Array.from(values).sort();return sorted.length%2?sorted[(sorted.length-1)/2]:(sorted[sorted.length/2-1]+sorted[sorted.length/2])/2;};
export function relativeLuminance([r,g,b]){return .2126*linear(r)+.7152*linear(g)+.0722*linear(b);}
export function contrastRatio(first,second){return ratio(relativeLuminance(first),relativeLuminance(second));}

let sharpModule;
export async function decodeImage(png){
 const sharp=(await(sharpModule??=import('sharp'))).default;
 const {data,info}=await sharp(png).removeAlpha().raw().toBuffer({resolveWithObject:true});
 return{data,width:info.width,height:info.height};
}
// Integer pixel bounds of a CSS-pixel rectangle inside an image, or null when
// nothing of it lies inside.
export function imageRegion(image,rect,grow=0){
 const x0=Math.max(0,Math.floor(rect.x)-grow),y0=Math.max(0,Math.floor(rect.y)-grow),x1=Math.min(image.width,Math.ceil(rect.x+rect.width)+grow),y1=Math.min(image.height,Math.ceil(rect.y+rect.height)+grow);
 return x1>x0&&y1>y0?{x0,y0,x1,y1}:null;
}
const grown=(image,region,by)=>({x0:Math.max(0,region.x0-by),y0:Math.max(0,region.y0-by),x1:Math.min(image.width,region.x1+by),y1:Math.min(image.height,region.y1+by)});
const overlaps=(rect,region)=>rect.x<region.x1&&rect.x+rect.width>region.x0&&rect.y<region.y1&&rect.y+rect.height>region.y0;
function regionHash(image,region,label){
 const hash=createHash('sha1').update(`${region.x1-region.x0}x${region.y1-region.y0}|${label}|`);
 for(let y=region.y0;y<region.y1;y++)hash.update(image.data.subarray((y*image.width+region.x0)*3,(y*image.width+region.x1)*3));
 return hash.digest('base64');
}
function differs(first,second,region){
 if(first.width!==second.width||first.height!==second.height)return true;
 let changed=0;
 for(let y=region.y0;y<region.y1;y++)for(let x=region.x0,p=(y*first.width+x)*3;x<region.x1;x++,p+=3){
  if(Math.abs(first.data[p]-second.data[p])+Math.abs(first.data[p+1]-second.data[p+1])+Math.abs(first.data[p+2]-second.data[p+2])>=P.probeDifference&&++changed>2)return true;
 }
 return false;
}
const FORCED=[[255,0,255],[0,255,0]];
function forcedColour(image,regions){
 let r=0,g=0,b=0,n=0;
 for(const region of regions)for(let y=region.y0;y<region.y1;y+=3)for(let x=region.x0;x<region.x1;x+=3){const p=(y*image.width+x)*3;r+=image.data[p];g+=image.data[p+1];b+=image.data[p+2];n++;}
 if(!n)return FORCED[0];
 const distance=c=>(c[0]-r/n)**2+(c[1]-g/n)**2+(c[2]-b/n)**2;
 return distance(FORCED[0])>=distance(FORCED[1])?FORCED[0]:FORCED[1];
}

// WCAG measures text contrast with the colours as specified, not with the
// anti-aliased pixels one font rasterizer happens to produce. `ink` is the one
// fill specified for the measured text: {colour:[r,g,b],alpha,opacity}. It is
// used only when the picture confirms it: in every colour channel in which the
// forced fill reveals how much of a pixel the glyph covers, the best covered
// glyph pixels must be the backdrop moved towards that fill by exactly that
// coverage. Coverage is read per channel, because sub-pixel anti-aliasing
// covers the channels of an edge pixel differently. The contrast is then the
// fill composited over the backdrop actually rendered behind every glyph
// pixel, whatever the font and however it is rasterized. Anything else returns
// null and the pixels themselves are measured.
const INK_SLACK=18,INK_SHARE=.2,INK_FIT=.8,INK_CHANNEL=48,INK_NEIGHBOUR=.5;
function styledContrast(a,c,d,points,force,ink){
 const target=ink.colour,fill=Math.min(1,Number(ink.alpha)),strength=Math.min(1,fill*Number(ink.opacity));
 if(!(fill>0)||!(strength>0)||target?.length!==3||!target.every(Number.isFinite))return null;
 const glyph=[];
 for(const p of points){
  let known=0,cover=0,miss=0,span=0,fits=true,low=1,high=0;
  for(let k=0;k<3;k++){
   const f=force[k]-c[p+k];if(Math.abs(f)<INK_CHANNEL)continue;
   const e=fill*(target[k]-c[p+k]),q=(d[p+k]-c[p+k])/f,share=Math.min(1,Math.max(0,q));
   if(q<-.1||q>1.1)fits=false;
   known++;cover+=share;low=Math.min(low,share);high=Math.max(high,share);miss+=Math.abs(a[p+k]-c[p+k]-share*e);span+=share*Math.abs(e);
  }
  if(!known)continue;
  // A channel the forced fill cannot reveal is covered about as much as the
  // channels beside it, so it lies between those bounds of the same fill.
  for(let k=0;k<3;k++){
   if(Math.abs(force[k]-c[p+k])>=INK_CHANNEL)continue;
   const e=fill*(target[k]-c[p+k]),moved=a[p+k]-c[p+k],from=Math.max(0,low-INK_NEIGHBOUR)*e,to=Math.min(1,high+INK_NEIGHBOUR)*e;
   if(moved<Math.min(from,to)-INK_SLACK/3||moved>Math.max(from,to)+INK_SLACK/3)fits=false;
  }
  glyph.push({p,cover:cover/known,fits:fits&&miss<=INK_SLACK*known/3+INK_SHARE*span});
 }
 const order=glyph.filter(g=>g.cover>0).sort((x,y)=>y.cover-x.cover);
 const sample=order.slice(0,Math.max(4,Math.ceil(order.length/4)));
 if(sample.length<4||sample.filter(g=>g.fits).length<sample.length*INK_FIT)return null;
 return median(order.map(({p})=>ratio(.2126*linear(c[p]+strength*(target[0]-c[p]))+.7152*linear(c[p+1]+strength*(target[1]-c[p+1]))+.0722*linear(c[p+2]+strength*(target[2]-c[p+2])),luminanceAt(c,p))));
}
// Glyph pixels are those the forced text fill changes. Their contrast is the
// rendered picture against the same picture with the glyphs removed, so the
// backdrop is whatever is actually painted behind the text (gradients, images,
// translucent layers). Plain text in one specified fill is judged with that
// fill (see styledContrast). Otherwise thin anti-aliased glyphs are de-blended
// with the fill coverage the forced colour reveals.
export function textMetrics(base,clear,forced,region,force,opacity=1,ink=null){
 if([clear,forced].some(image=>image.width!==base.width||image.height!==base.height))return{pixels:0,contrast:null,mismatch:true};
 const a=base.data,c=clear.data,d=forced.data,points=[],alphas=[],sizes=[];let aligned=0,largest=0;
 for(let y=region.y0;y<region.y1;y++)for(let x=region.x0,p=(y*base.width+x)*3;x<region.x1;x++,p+=3){
  const dr=d[p]-c[p],dg=d[p+1]-c[p+1],db=d[p+2]-c[p+2],size=Math.abs(dr)+Math.abs(dg)+Math.abs(db);
  if(size<P.probeDifference)continue;
  const fr=force[0]-c[p],fg=force[1]-c[p+1],fb=force[2]-c[p+2],norm=fr*fr+fg*fg+fb*fb;
  const alpha=norm?(dr*fr+dg*fg+db*fb)/norm:0;
  // Plain text follows the forced fill exactly; text inside a translucent
  // group, or glyphs that ignore the fill colour, do not.
  const follows=alpha>0&&Math.abs(dr-alpha*fr)+Math.abs(dg-alpha*fg)+Math.abs(db-alpha*fb)<=12+size*.05;
  if(follows)aligned++;
  points.push(p);alphas.push(follows?alpha:-1);sizes.push(size);if(size>largest)largest=size;
 }
 const pixels=points.length;
 if(pixels<P.glyphFloor)return{pixels,contrast:null};
 const raw=p=>ratio(luminanceAt(a,p),luminanceAt(c,p));
 const unblend=(p,coverage)=>ratio(.2126*linear(c[p]+(a[p]-c[p])/coverage)+.7152*linear(c[p+1]+(a[p+1]-c[p+1])/coverage)+.0722*linear(c[p+2]+(a[p+2]-c[p+2])/coverage),luminanceAt(c,p));
 const pick=(weights,floor)=>{const chosen=[];for(let i=0;i<pixels;i++)if(weights[i]>=floor)chosen.push(i);return chosen;};
 const top=weights=>[...weights.keys()].filter(i=>weights[i]>0).sort((x,y)=>weights[y]-weights[x]).slice(0,Math.max(4,Math.ceil(pixels/4)));
 const styled=ink?styledContrast(a,c,d,points,force,ink):null;
 if(styled!==null)return{pixels,contrast:styled,mode:'styled'};
 if(aligned>=pixels*.9){
  const coverage=alphas.map(alpha=>alpha<0?0:Math.min(1,alpha/Math.max(.01,opacity)));
  const solid=pick(coverage,.97);
  if(solid.length>=4)return{pixels,contrast:median(solid.map(i=>raw(points[i]))),mode:'solid'};
  const core=pick(coverage,.75),chosen=core.length>=4?core:top(coverage);
  if(!chosen.length)return{pixels,contrast:null};
  return{pixels,contrast:median(chosen.map(i=>unblend(points[i],coverage[i]))),mode:'unblended'};
 }
 const weights=sizes.map(size=>size/largest),strong=pick(weights,.9),chosen=strong.length>=4?strong:top(weights);
 return{pixels,contrast:median(chosen.map(i=>raw(points[i]))),mode:'composited'};
}
// Share of each border-box edge along which the final picture shows a
// non-text-contrast luminance step, whichever element paints it.
export function edgeMetrics(image,box,region,cut={}){
 const left=Math.round(box.x),top=Math.round(box.y),right=Math.round(box.x+box.width)-1,bottom=Math.round(box.y+box.height)-1;
 const step=(horizontal,line,position)=>{
  let high=-1,low=2;
  for(let offset=-P.edgeReach;offset<=P.edgeReach;offset++){
   const x=horizontal?position:line+offset,y=horizontal?line+offset:position;
   if(x<0||y<0||x>=image.width||y>=image.height)continue;
   const value=luminanceAt(image.data,(y*image.width+x)*3);if(value>high)high=value;if(value<low)low=value;
  }
  return high>=0&&ratio(high,low)>=P.nonTextContrast;
 };
 const side=(horizontal,line,from,to,low,high,shown)=>{
  let seen=0,total=0;
  for(let position=from+P.cornerSkip;position<=to-P.cornerSkip;position++){total++;if(shown&&position>=low&&position<high&&step(horizontal,line,position))seen++;}
  return total?seen/total:0;
 };
 const lost=name=>(cut[name]??0)>P.clipTolerance;
 return{
  top:side(true,top,left,right,region.x0,region.x1,!lost('top')&&top>=region.y0-1&&top<region.y1),
  bottom:side(true,bottom,left,right,region.x0,region.x1,!lost('bottom')&&bottom>=region.y0&&bottom<=region.y1),
  left:side(false,left,top,bottom,region.y0,region.y1,!lost('left')&&left>=region.x0-1&&left<region.x1),
  right:side(false,right,top,bottom,region.y0,region.y1,!lost('right')&&right>=region.x0&&right<=region.x1)
 };
}
export const boundaryVisible=edges=>Math.min(edges.top,edges.right,edges.bottom,edges.left)>=P.edgeShare;
// Pixels an element (with its descendants) contributes at non-text contrast
// against what is rendered when it is hidden.
export function paintMetrics(base,hidden,region){
 const area=(region.x1-region.x0)*(region.y1-region.y0),minimum=Math.max(P.paintFloor,Math.ceil(area*P.paintShare));
 if(hidden.width!==base.width||hidden.height!==base.height)return{pixels:0,minimum,strongest:1,mismatch:true};
 const bins=new Uint32Array(212);let pixels=0;
 for(let y=region.y0;y<region.y1;y++)for(let x=region.x0,p=(y*base.width+x)*3;x<region.x1;x++,p+=3){
  const value=ratio(luminanceAt(base.data,p),luminanceAt(hidden.data,p));if(value>=P.nonTextContrast)pixels++;bins[Math.min(211,Math.floor(value*10))]++;
 }
 // The strongest contrast that at least paintFloor pixels reach, for the message.
 let strongest=1;for(let bin=211,seen=0;bin>=10;bin--){seen+=bins[bin];if(seen>=P.paintFloor){strongest=bin/10;break;}}
 return{pixels,minimum,strongest};
}

// ---- in-page helpers (serialized into the page; must be self-contained) ----

// Describes one contract target and brings it into view the way a person can:
// only containers a person can scroll are scrolled. A second call with
// `restore` puts every scroll position back.
function targetFacts(element,{action,expectsText,selector,restore}){
 const root=document.documentElement,body=document.body,view={width:innerWidth,height:innerHeight};
 const rootStyle=getComputedStyle(root),propagated=Boolean(body)&&rootStyle.overflowX==='visible'&&rootStyle.overflowY==='visible';
 const viewportStyle=propagated?getComputedStyle(body):rootStyle;
 const own=getComputedStyle(element),chain=[];
 let position=own.position,anchored=position==='fixed';
 for(let a=element.parentElement;a&&!anchored;a=a.parentElement){
  const s=getComputedStyle(a);
  // An absolutely positioned box is clipped only from its containing block up.
  if(position==='absolute'&&s.position==='static')continue;
  if(a!==root&&!(a===body&&propagated)&&(s.overflowX!=='visible'||s.overflowY!=='visible'))chain.push({node:a,x:s.overflowX,y:s.overflowY});
  position=s.position;if(position==='fixed')anchored=true;
 }
 if(restore){
  for(const entry of [...restore].reverse()){if(entry.index<0)scrollTo({left:entry.left,top:entry.top,behavior:'instant'});else chain[entry.index]?.node.scrollTo({left:entry.left,top:entry.top,behavior:'instant'});}
  return null;
 }
 const scrolls=value=>value==='auto'||value==='scroll'||value==='overlay';
 const fixed=value=>value==='hidden'||value==='clip';
 const boxOf=a=>{const r=a.getBoundingClientRect();return{left:r.left+a.clientLeft,top:r.top+a.clientTop,right:r.left+a.clientLeft+a.clientWidth,bottom:r.top+a.clientTop+a.clientHeight};};
 const shift=(start,size,low,high)=>start>=low-.5&&start+size<=high+.5?0:size<=high-low?start+size/2-(low+high)/2:start-low;
 const moved=[];
 chain.forEach((c,index)=>{
  const b=boxOf(c.node),r=element.getBoundingClientRect();
  const dx=scrolls(c.x)?shift(r.left,r.width,b.left,b.right):0,dy=scrolls(c.y)?shift(r.top,r.height,b.top,b.bottom):0;
  if(!dx&&!dy)return;
  const left=c.node.scrollLeft,top=c.node.scrollTop;c.node.scrollTo({left:left+dx,top:top+dy,behavior:'instant'});
  if(c.node.scrollLeft!==left||c.node.scrollTop!==top)moved.push({index,left,top});
 });
 const viewportX=!fixed(viewportStyle.overflowX)&&!anchored,viewportY=!fixed(viewportStyle.overflowY)&&!anchored;
 {
  const r=element.getBoundingClientRect(),dx=viewportX?shift(r.left,r.width,0,view.width):0,dy=viewportY?shift(r.top,r.height,0,view.height):0;
  if(dx||dy){const left=scrollX,top=scrollY;scrollTo({left:left+dx,top:top+dy,behavior:'instant'});if(scrollX!==left||scrollY!==top)moved.push({index:-1,left,top});}
 }
 const r=element.getBoundingClientRect(),cut={top:0,right:0,bottom:0,left:0},clip={left:r.left,top:r.top,right:r.right,bottom:r.bottom};
 // A side is cut off for good when the box that clips it cannot be scrolled by
 // a person on that axis, or when the target would fit yet still sticks out.
 const limit=(b,userX,userY,clipsX,clipsY)=>{
  if(clipsX){if(!userX||r.width<=b.right-b.left+.5){cut.left=Math.max(cut.left,b.left-r.left);cut.right=Math.max(cut.right,r.right-b.right);}clip.left=Math.max(clip.left,b.left);clip.right=Math.min(clip.right,b.right);}
  if(clipsY){if(!userY||r.height<=b.bottom-b.top+.5){cut.top=Math.max(cut.top,b.top-r.top);cut.bottom=Math.max(cut.bottom,r.bottom-b.bottom);}clip.top=Math.max(clip.top,b.top);clip.bottom=Math.min(clip.bottom,b.bottom);}
 };
 for(const c of chain)limit(boxOf(c.node),scrolls(c.x),scrolls(c.y),c.x!=='visible',c.y!=='visible');
 // The page itself scrolls for a person unless its overflow is fixed; then the
 // viewport is a hard clip. On an axis the page scrolls, the whole target stays
 // measurable (whole-page pictures) and only a target that would fit yet still
 // sticks out is cut off.
 if(!viewportX||r.width<=view.width+.5){cut.left=Math.max(cut.left,-r.left);cut.right=Math.max(cut.right,r.right-view.width);}
 if(!viewportY||r.height<=view.height+.5){cut.top=Math.max(cut.top,-r.top);cut.bottom=Math.max(cut.bottom,r.bottom-view.height);}
 if(!viewportX){clip.left=Math.max(clip.left,0);clip.right=Math.min(clip.right,view.width);}
 if(!viewportY){clip.top=Math.max(clip.top,0);clip.bottom=Math.min(clip.bottom,view.height);}
 const inViewport=clip.left>=-.5&&clip.top>=-.5&&clip.right<=view.width+.5&&clip.bottom<=view.height+.5;
 const region=clip.right-clip.left>=1&&clip.bottom-clip.top>=1?{x:clip.left,y:clip.top,width:clip.right-clip.left,height:clip.bottom-clip.top}:null;
 const disabled=Boolean(element.matches(':disabled')||element.closest('[aria-disabled="true"]'));
 let covered=false;
 if((action==='click'||action==='fill')&&!disabled&&own.pointerEvents!=='none'&&region){
  const x=(Math.max(0,clip.left)+Math.min(view.width,clip.right))/2,y=(Math.max(0,clip.top)+Math.min(view.height,clip.bottom))/2;
  if(x>=0&&y>=0&&x<=view.width&&y<=view.height){const scope=element.getRootNode(),top=(typeof scope.elementFromPoint==='function'?scope:document).elementFromPoint(x,y);covered=Boolean(top&&top!==element&&!element.contains(top));}
 }
 let runs=0,direct=false,large=true,sample='';
 const isLarge=s=>parseFloat(s.fontSize)>=24||(parseFloat(s.fontSize)>=18.66&&Number(s.fontWeight)>=700);
 const walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT);
 for(let node;runs<200&&(node=walker.nextNode());){
  const parent=node.parentElement;if(!parent||!node.textContent.trim())continue;
  const range=document.createRange();range.selectNodeContents(node);const box=range.getBoundingClientRect();if(!box.width||!box.height)continue;
  const s=getComputedStyle(parent);if(s.visibility!=='visible')continue;
  runs++;if(parent===element)direct=true;if(!isLarge(s))large=false;if(sample.length<200)sample+=node.textContent.trim().slice(0,200)+'|';
 }
 const field=element.matches('input:not([type="hidden"]),textarea,select')||Boolean(element.querySelector('input:not([type="hidden"]),textarea,select'));
 const generated=[element,...[...element.querySelectorAll('*')].slice(0,100)].some(e=>['::before','::after'].some(pseudo=>{const content=getComputedStyle(e,pseudo).content;return !['none','normal','""',"''"].includes(content);}));
 if(!runs){large=isLarge(own);if(field)sample+=String(element.value??'').slice(0,200);}
 let opacity=1;for(let e=element;e;e=e.parentElement)opacity*=Number(getComputedStyle(e).opacity);
 const label=(element.getAttribute('aria-label')||element.textContent||'').trim().slice(0,70);
 const descriptor=element.id?'#'+element.id:element.tagName.toLowerCase()+' '+(label||String(selector??'').slice(0,70));
 const signature=[element.tagName,descriptor,own.color,own.backgroundColor,own.backgroundImage,own.borderTopWidth,own.borderTopColor,own.borderRightColor,own.borderBottomColor,own.borderLeftColor,own.boxShadow,own.outlineColor,own.outlineWidth,opacity,own.fontSize,own.fontWeight,sample,runs,direct,large,field,generated,disabled].join('\u0001');
 return{descriptor,action,expectsText:Boolean(expectsText),rect:{x:r.left,y:r.top,width:r.width,height:r.height},region,inViewport,cut,view,scroll:{x:scrollX,y:scrollY},moved,covered,disabled,textual:runs>0||field||generated,direct:direct||(!runs&&(field||generated)),large,opacity,signature};
}
// The one fill specified for an element's rendered text: null unless every
// rendered text run has the same plain colour and nothing recolours or veils
// it on the way to the screen (filters, blending, masks, clipped backgrounds,
// SVG paint, generated content, form values).
function targetInk(element){
 if(element.matches('input,textarea,select')||element.querySelector('input:not([type="hidden"]),textarea,select'))return null;
 const levels=new Map();
 const level=e=>{
  if(!e)return{opacity:1,plain:true};
  let known=levels.get(e);
  if(!known){const s=getComputedStyle(e),up=level(e.parentElement);known={opacity:up.opacity*Number(s.opacity),plain:up.plain&&s.filter==='none'&&s.mixBlendMode==='normal'&&(s.maskImage||'none')==='none'&&(s.webkitMaskImage||'none')==='none'};levels.set(e,known);}
  return known;
 };
 const inks=new Set(),walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT);let runs=0;
 for(let node;(node=walker.nextNode());){
  const parent=node.parentElement;if(!parent||!node.textContent.trim())continue;
  const range=document.createRange();range.selectNodeContents(node);const box=range.getBoundingClientRect();if(!box.width||!box.height)continue;
  const s=getComputedStyle(parent);if(s.visibility!=='visible')continue;
  if(++runs>200)return null;
  const fill=s.webkitTextFillColor,parts=/^rgba?\(/.test(fill)?(fill.match(/[\d.]+/g)??[]).map(Number):[],veil=level(parent);
  if(parts.length<3||!parts.every(Number.isFinite)||!veil.plain||parent.namespaceURI!=='http://www.w3.org/1999/xhtml'||s.webkitBackgroundClip==='text'||s.backgroundClip==='text')return null;
  inks.add([parts[0],parts[1],parts[2],parts[3]??1,Math.round(veil.opacity*1000)/1000].join(','));
  if(inks.size>1)return null;
 }
 if(inks.size!==1)return null;
 for(const e of [element,...[...element.querySelectorAll('*')].slice(0,100)])for(const pseudo of ['::before','::after']){if(!['none','normal','""',"''"].includes(getComputedStyle(e,pseudo).content))return null;}
 const [r,g,b,alpha,opacity]=[...inks][0].split(',').map(Number);
 return{colour:[r,g,b],alpha,opacity};
}
// Applies one measurement state through a constructed style sheet (script
// created, so a strict style-src policy cannot block it and no DOM node is
// changed). Every state also switches transitions off, so no state starts one
// and no transition event reaches the application.
function applyProbe(first,second){
 const element=second?first:null,{holder,token,kind,colour,expected,paths,verify}=second??first;
 const strong=`:not(#${token}):not(#${token}):not(#${token})`,quiet='*,*::before,*::after{transition:none!important}';
 for(const animation of document.getAnimations()){if(animation.constructor?.name==='CSSTransition'&&animation.playState==='running'){try{animation.finish();}catch{}}}
 const pathOf=node=>{
  const parts=[];
  for(let n=node;;){
   const parent=n.parentNode;if(!parent)return null;
   if(parent.nodeType===9){parts.unshift(':root');break;}
   let index=1;for(let s=n.previousElementSibling;s;s=s.previousElementSibling)index++;
   parts.unshift(':nth-child('+index+')');
   if(parent.nodeType===11){parts.unshift(':host');break;}
   n=parent;
  }
  return parts.join(' > ');
 };
 const sheets=new Map();
 const add=(scope,css)=>sheets.set(scope,(sheets.get(scope)??'')+css);
 const blocked=[];let applied=true;
 if(kind==='text'){
  // Text painted through a clipped background has no fill of its own; without
  // the background it is absent, with the forced fill it is the glyph shape.
  if(!holder.clipped){holder.clipped=[];for(const e of document.querySelectorAll('*')){if(holder.clipped.length>=64)break;const s=getComputedStyle(e);if(s.webkitBackgroundClip==='text'||s.backgroundClip==='text'){const path=pathOf(e);if(path&&path.startsWith(':root'))holder.clipped.push(path+strong);}}}
  add(document,`*${strong},*${strong}::before,*${strong}::after{-webkit-text-fill-color:${colour}!important}svg text${strong},svg tspan${strong},svg textPath${strong}{fill:${colour}!important}`+(holder.clipped.length?holder.clipped.join(',')+'{background-image:none!important;background-color:transparent!important}':''));
 }else{
  const hide=(scope,path)=>add(scope,`${path}${strong},${path}${strong} *{visibility:hidden!important}`);
  for(const path of paths??[])hide(document,path);
  if(element){const path=pathOf(element);if(path)hide(element.getRootNode(),path);else applied=false;}
 }
 for(const [scope,css]of sheets){
  let entry=holder.entries.find(e=>e.scope===scope);
  if(!entry){entry={scope,sheet:new CSSStyleSheet()};holder.entries.push(entry);scope.adoptedStyleSheets=[...scope.adoptedStyleSheets,entry.sheet];}
  entry.sheet.replaceSync(quiet+css);
 }
 for(const entry of holder.entries)if(!sheets.has(entry.scope))entry.sheet.replaceSync(quiet);
 void document.documentElement.offsetWidth;
 if(kind==='text'){
  if(getComputedStyle(document.documentElement).webkitTextFillColor!==expected)applied=false;
  else if(verify){
   const seen=new Set(),walker=document.createTreeWalker(document.body??document.documentElement,NodeFilter.SHOW_TEXT);
   for(let node,count=0;count<4000&&(node=walker.nextNode());){
    const parent=node.parentElement;if(!parent||seen.has(parent)||!node.textContent.trim())continue;
    seen.add(parent);count++;
    if(getComputedStyle(parent).webkitTextFillColor!==expected&&blocked.length<64){const r=parent.getBoundingClientRect();if(r.width&&r.height)blocked.push({x:r.left,y:r.top,width:r.width,height:r.height});}
   }
  }
 }else{
  const shown=e=>getComputedStyle(e).visibility!=='hidden';
  (paths??[]).forEach((path,index)=>{const e=document.querySelector(path);if(!e||shown(e)||[...e.querySelectorAll('*')].slice(0,2000).some(shown))blocked.push(index);});
  if(element&&(shown(element)||[...element.querySelectorAll('*')].slice(0,2000).some(shown)))applied=false;
 }
 return{applied,blocked,scroll:{x:scrollX,y:scrollY}};
}
// Removal is two-phase: first only the transition switch stays, then nothing,
// so restoring a probed property never animates.
function clearProbe({holder}){
 for(const entry of holder.entries)entry.sheet.replaceSync('*,*::before,*::after{transition:none!important}');
 void document.documentElement.offsetWidth;
 for(const entry of holder.entries)entry.scope.adoptedStyleSheets=entry.scope.adoptedStyleSheets.filter(sheet=>sheet!==entry.sheet);
 holder.entries.length=0;
 void document.documentElement.offsetWidth;
}

// One sample of one rendered page state. The plain picture, the pictures with
// text removed / force-filled and with elements hidden are taken at most once
// and shared by everything measured in that state. settle() restores the page
// and proves the state did not change underneath the measurement.
export class PixelProbe{
 #page;#holder=null;#base=null;#text=null;#probed=false;#settled=null;
 constructor(page,{fullPage=false,deadline=Date.now()+30_000}={}){this.#page=page;this.fullPage=fullPage;this.deadline=deadline;this.shots=0;this.token='v'+randomBytes(8).toString('hex');}
 #timeout(){const left=this.deadline-Date.now();if(left<=0)throw Error('budget-exceeded: the time allowed for this rendered measurement ran out');return Math.min(left,15_000);}
 // Whole-page pictures are needed for anything outside the viewport; the choice
 // is fixed by the first picture.
 requirePage(){if(!this.#base)this.fullPage=true;return this.fullPage;}
 locate(rect,scroll){return this.fullPage?{x:rect.x+scroll.x,y:rect.y+scroll.y,width:rect.width,height:rect.height}:rect;}
 async #shot(){this.shots++;return decodeImage(await this.#page.screenshot({type:'png',animations:'disabled',caret:'hide',scale:'css',fullPage:this.fullPage,timeout:this.#timeout()}));}
 async #apply(locator,options){
  this.#holder??=await this.#page.evaluateHandle(()=>({entries:[],clipped:null}));this.#probed=true;
  const argument={holder:this.#holder,token:this.token,...options};
  return locator?locator.evaluate(applyProbe,argument,{timeout:this.#timeout()}):this.#page.evaluate(applyProbe,argument);
 }
 async base(){return this.#base??=await this.#shot();}
 async text(regions=[]){
  if(this.#text)return this.#text;
  const force=forcedColour(await this.base(),regions),colour=`rgb(${force.join(', ')})`;
  await this.#apply(null,{kind:'text',colour:'transparent',expected:'rgba(0, 0, 0, 0)'});
  const clear=await this.#shot();
  const check=await this.#apply(null,{kind:'text',colour,expected:colour,verify:true});
  const forced=await this.#shot();
  return this.#text={clear,forced,force,applied:check.applied,blocked:check.blocked.map(rect=>this.locate(rect,check.scroll))};
 }
 // The specified fill of a target's text, read in the state the pictures
 // show: nothing forced, transitions held off and already finished by the
 // pictures. A target that cannot be read simply has no specified fill.
 async ink(locator){
  if(!locator)return null;
  try{await this.#apply(null,{kind:'hide',paths:[]});return await locator.evaluate(targetInk,undefined,{timeout:this.#timeout()});}
  catch(error){if(/budget-exceeded/.test(String(error?.message)))throw error;return null;}
 }
 async without(locator,paths=[]){const check=await this.#apply(locator,{kind:'hide',paths});return{image:await this.#shot(),applied:check.applied,blocked:check.blocked};}
 async settle(){
  if(this.#settled)return this.#settled;
  let again=null;
  if(this.#holder){
   try{await this.#page.evaluate(clearProbe,{holder:this.#holder});}
   finally{await this.#holder.dispose().catch(()=>{});this.#holder=null;}
  }
  if(this.#probed&&this.#base)again=await this.#shot();
  const base=this.#base;
  return this.#settled={changed:region=>Boolean(again)&&differs(base,again,region)};
 }
}

const round=value=>Math.round(value*2)/2;
// Describes a contract target and scrolls it into view the way a person can.
export function describeTarget(locator,{action,expected='',selector='',deadline=Date.now()+15_000}={}){
 return locator.evaluate(targetFacts,{action,expectsText:action==='expectText'&&expected!=='',selector},{timeout:Math.max(1,Math.min(15_000,deadline-Date.now()))});
}
// Collects everything needed to judge one contract target in the current
// state. conclude() must be called with the probe's settled result.
export async function gatherTarget(probe,locator,{action,expected='',mobile=false,cache=null,selector='',facts=null}={}){
 facts??=await describeTarget(locator,{action,expected,selector,deadline:probe.deadline});
 let metrics=null,key=null,region=null,watch=null,fresh=false;
 if(facts.region){
  if(!facts.inViewport)probe.requirePage();
  const base=await probe.base(),place=rect=>probe.locate(rect,facts.scroll);
  let visible=facts.region;
  if(!probe.fullPage){const x0=Math.max(0,visible.x),y0=Math.max(0,visible.y),x1=Math.min(facts.view.width,visible.x+visible.width),y1=Math.min(facts.view.height,visible.y+visible.height);visible={x:x0,y:y0,width:x1-x0,height:y1-y0};}
  region=visible.width>=1&&visible.height>=1?imageRegion(base,place(visible)):null;
  if(region){
   const box=place(facts.rect);
   watch=grown(base,region,P.edgeReach);
   key=regionHash(base,watch,JSON.stringify(['target',facts.signature,action,facts.expectsText,round(box.x-region.x0),round(box.y-region.y0),round(box.width),round(box.height),Object.values(facts.cut).map(value=>value>P.clipTolerance)]));
   metrics=cache?.get(key)??null;
   if(!metrics){
    fresh=true;
    const edges=edgeMetrics(base,box,region,facts.cut);
    metrics={edges,boundary:boundaryVisible(edges),text:null,paint:null,blocked:false};
    const readText=async()=>{
     const shots=await probe.text([region]),ink=await probe.ink(locator);
     metrics.text=textMetrics(base,shots.clear,shots.forced,region,shots.force,facts.opacity,ink);
     if(!shots.applied||metrics.text.mismatch||shots.blocked.some(rect=>overlaps(rect,region)))metrics.blocked=true;
    };
    // Text that is itself judged is always measured. Otherwise the cheapest
    // sufficient evidence decides: the boundary (no further picture), then
    // paint (one picture), then text as one more way to be perceivable.
    const judged=facts.textual&&judgesText(facts);
    if(judged)await readText();
    if(!metrics.blocked&&!metrics.boundary&&!textLegible(facts,metrics)){
     const hidden=await probe.without(locator);
     metrics.paint=paintMetrics(base,hidden.image,region);
     if(!hidden.applied||metrics.paint.mismatch)metrics.blocked=true;
     else if(metrics.paint.pixels<metrics.paint.minimum&&facts.textual&&!judged)await readText();
    }
   }
  }
 }
 return{
  facts,scrolled:facts.moved.length>0,
  // Operating a target scrolls it into view anyway; an assertion leaves the page where it was.
  async restore(){if(facts.moved.length&&action!=='click'&&action!=='fill')await locator.evaluate(targetFacts,{restore:facts.moved}).catch(()=>{});},
  conclude(settled){
   if(fresh&&region){
    if(settled.changed(watch))return{unstable:true,issues:[],facts};
    if(cache&&key&&!metrics.blocked)cache.set(key,metrics);
   }
   return{unstable:false,issues:judgeTarget(facts,region?metrics:null,{mobile}),facts,metrics};
  }
 };
}
const textMinimum=facts=>facts.large?P.largeTextContrast:P.textContrast;
// Whose text must itself be legible: what a person operates, text a contract
// asserts is presented, and a target's own text. WCAG 1.4.3 has no contrast
// requirement for the label of an inactive component, so only an asserted text
// is judged there.
const judgesText=facts=>facts.action==='click'||facts.action==='fill'||(facts.action==='expectText'&&facts.expectsText)||(facts.direct&&!facts.disabled);
const textPainted=metrics=>Boolean(metrics?.text&&metrics.text.pixels>=P.glyphFloor&&metrics.text.contrast!==null);
const textLegible=(facts,metrics)=>textPainted(metrics)&&metrics.text.contrast+P.contrastTolerance>=textMinimum(facts);
// Pure verdict for one contract target.
export function judgeTarget(facts,metrics,{mobile=false}={}){
 const issues=[],add=(code,detail)=>issues.push({code,element:facts.descriptor,detail});
 const operated=facts.action==='click'||facts.action==='fill';
 const sides=['top','right','bottom','left'].filter(side=>facts.cut[side]>P.clipTolerance);
 if(!metrics)add('unreachable-target','Contract target lies outside the area a person can scroll into view.');
 else if(sides.length)add('unreachable-target',`Contract target cannot be brought fully into view: ${sides.map(side=>`${side} ${Math.round(facts.cut[side])}px`).join(', ')} cut off by an area a person cannot scroll.`);
 if(operated){
  const minimum=mobile?P.targetSize.mobile:P.targetSize.desktop;
  if(facts.rect.width<minimum||facts.rect.height<minimum)add('control-size',`Control is ${Math.round(facts.rect.width)}×${Math.round(facts.rect.height)}px; ${minimum}px minimum for this viewport.`);
  if(facts.covered)add('covered-control','Another rendered element covers the control centre.');
 }
 if(!metrics)return issues;
 if(metrics.blocked){add('unmeasurable-target','Contract target perceivability could not be measured: the page overrides the styles the trusted measurement applies.');return issues;}
 const painted=textPainted(metrics),legible=textLegible(facts,metrics),minimum=textMinimum(facts);
 // An empty expected value asserts that nothing is written there, so there is
 // nothing a person must be able to see.
 if(facts.action==='expectText'&&!facts.expectsText)return issues;
 const perceivable=legible||metrics.boundary||Boolean(metrics.paint&&metrics.paint.pixels>=metrics.paint.minimum);
 if(painted&&!legible&&judgesText(facts))add('illegible-text',`Contract target text contrast ${metrics.text.contrast.toFixed(1)}:1 against its rendered backdrop is below ${minimum}:1.`);
 else if(!perceivable){
  // Measured against required values, so the finding says how far off it is.
  const weakest=metrics.edges?Math.min(metrics.edges.top,metrics.edges.right,metrics.edges.bottom,metrics.edges.left):0;
  const measured=[`boundary drawn along ${Math.round(weakest*100)}% of its weakest edge, ${Math.round(P.edgeShare*100)}% required`];
  if(metrics.paint)measured.push(`${metrics.paint.pixels} px painted at ${P.nonTextContrast}:1, ${metrics.paint.minimum} px required, strongest measured ${metrics.paint.strongest.toFixed(1)}:1`);
  add('imperceptible-target',`Contract target is not perceivable: no legible text, no boundary with a ${P.nonTextContrast}:1 step and no ${P.nonTextContrast}:1 paint against its rendered backdrop (${measured.join('; ')}).`);
 }
 else if(facts.action==='expectText'&&!painted)add('illegible-text','Contract target text is rendered but not painted where a person can see it.');
 return issues;
}
// A measurement is repeated at once when the page changed underneath it (which
// also lines the repeat up behind a periodic change); after MEASURE_ATTEMPTS
// tries the failure is explicit.
export const MEASURE_ATTEMPTS=3;
// Measures one contract target with its own probe.
export async function measureTarget(page,locator,options={}){
 for(let attempt=1;;attempt++){
  const probe=new PixelProbe(page,{deadline:options.deadline});
  let gathered,settled;
  try{gathered=await gatherTarget(probe,locator,options);}finally{settled=await probe.settle();}
  await gathered.restore();
  const result=gathered.conclude(settled);
  if(!result.unstable)return result;
  if(attempt>=MEASURE_ATTEMPTS)return{...result,issues:[unstableTarget(result.facts)]};
 }
}
export const unstableTarget=facts=>({code:'unmeasurable-target',element:facts.descriptor,detail:'Contract target perceivability could not be measured: its rendered area kept changing during the measurement.'});

// ---- the first screen ----

// Runs in the page. Where the first displayed match of every selector stands with nothing scrolled and every running
// animation at rest, and the part of the window its clipping ancestors leave visible. Everything is measured and put back
// in one task, so the page gets no animation event and its animations go on. Something is scrolled only when it was
// scrolled before; for each such container, and for no other, the page gets one scroll event with its position unchanged.
// `found` holds, by position, the matches of the selectors that only Playwright can resolve.
export function firstScreenFacts({selectors,found=[]}){
 const root=document.documentElement,body=document.body,rootStyle=getComputedStyle(root);
 const propagated=Boolean(body)&&rootStyle.overflowX==='visible'&&rootStyle.overflowY==='visible';
 // The ancestor in the rendered tree: slots and shadow hosts included.
 const above=e=>e.assignedSlot??e.parentElement??e.getRootNode().host??null;
 // Style sheets often take an outline or a shadow away by giving it a transparent colour: that draws nothing.
 const clear=colour=>/^rgba\(.*, 0\)$|\/ 0\)$/.test(colour),visibleShadow=s=>s.boxShadow!=='none'&&s.boxShadow.split(/,(?![^(]*\))/).some(layer=>!clear(layer.trim().replace(/ -?[\d.]+px.*$/,'')));
 const drawn=s=>!clear(s.backgroundColor)||s.backgroundImage!=='none'||visibleShadow(s)||s.outlineStyle!=='none'&&!clear(s.outlineColor)||
  ['Top','Right','Bottom','Left'].some(side=>parseFloat(s[`border${side}Width`])>0&&!clear(s[`border${side}Color`]));
 const painted=(e,s)=>drawn(s)||['::before','::after'].some(part=>{const p=getComputedStyle(e,part);return p.content!=='none'&&p.display!=='none'&&(p.content!=='""'||drawn(p));});
 // What a person sees of an element: its whole box when it paints one, else the part of it that its visible contents take.
 // A row stretches its items to the longest of them: a board without a background is not cut off because the list beside
 // it goes on below the window.
 const seenParts=e=>{
  const s=getComputedStyle(e),shown=s.visibility==='visible',box=e.getBoundingClientRect();
  if(Number(s.opacity)===0)return[];
  if(shown&&painted(e,s))return[box];
  const inner=[...e.shadowRoot?.childNodes??(e.assignedNodes?.().length?e.assignedNodes():e.childNodes)].flatMap(child=>{
   if(child.nodeType===Node.ELEMENT_NODE)return seenParts(child);
   if(child.nodeType!==Node.TEXT_NODE||!shown)return[];
   const range=document.createRange();range.selectNodeContents(child);return[...range.getClientRects()];
  }).filter(r=>r.right>r.left&&r.bottom>r.top);
  if(s.display==='contents')return inner;
  if(!inner.length)return shown?[box]:[];
  const edge=(side,pick,limit)=>limit(box[side],pick(...inner.map(r=>r[side])));
  const part={left:edge('left',Math.min,Math.max),top:edge('top',Math.min,Math.max),right:edge('right',Math.max,Math.min),bottom:edge('bottom',Math.max,Math.min)};
  return[part.right>part.left&&part.bottom>part.top?part:box];
 };
 const matches=selectors.map((selector,i)=>{if(found[i])return found[i];try{return[...document.querySelectorAll(selector)];}catch{return[];}});
 // Scroll positions are remembered before anything moves: a page at rest can be shorter, which would cut them.
 const scrolled=new Map(),seen=new Set(),scopes=new Set([document]),animated=[];
 for(const element of matches.flat()){
  for(let a=above(element);a&&!seen.has(a);a=above(a)){seen.add(a);if(a.scrollLeft||a.scrollTop)scrolled.set(a,{left:a.scrollLeft,top:a.scrollTop});}
  for(let scope=element.getRootNode();scope.host;scope=scope.host.getRootNode())scopes.add(scope);
 }
 try{
  // Rest is where the engine's own pictures put an animation: at its end, or, when it is endless, not applied at all,
  // which is the instant before its start.
  for(const scope of scopes)for(const animation of scope.getAnimations()){
   const time=animation.currentTime,rate=animation.playbackRate,end=animation.effect?.getComputedTiming().endTime;
   if(animation.playState!=='running'||!rate||typeof time!=='number'||typeof end!=='number')continue;
   animated.push([animation,time]);animation.currentTime=rate<0?0:Number.isFinite(end)?end:-1;
  }
  const displayed=element=>{
   const r=element.getBoundingClientRect();let opacity=1;
   for(let e=element;e;e=above(e))opacity*=Number(getComputedStyle(e).opacity);
   return r.width>0&&r.height>0&&getComputedStyle(element).visibility==='visible'&&opacity>0;
  };
  const chosen=matches.map(list=>list.find(displayed));
  for(const element of chosen)for(let a=element&&above(element);a;a=above(a))if(scrolled.has(a))a.scrollTo({left:0,top:0,behavior:'instant'});
  return chosen.map(element=>{
   if(!element)return{displayed:false};
   const box=element.getBoundingClientRect(),area={left:0,top:0,right:root.clientWidth,bottom:innerHeight},by={},clips=[];
   // The same chain as in targetFacts: an absolutely positioned box is clipped only from its containing block up, a
   // fixed box only by the window.
   for(let position=getComputedStyle(element).position,a=above(element);a&&position!=='fixed';a=above(a)){
    const s=getComputedStyle(a);
    if(position==='absolute'&&s.position==='static')continue;
    if(a!==root&&!(a===body&&propagated)&&(s.overflowX!=='visible'||s.overflowY!=='visible'))clips.push([a,s]);
    position=s.position;
   }
   // From the outside in, so that a wrapper of the same size is not blamed for the limit of the box around it.
   for(const [a,s] of clips.reverse()){
    const r=a.getBoundingClientRect(),name=a.tagName.toLowerCase()+(a.id?'#'+a.id:''),left=r.left+a.clientLeft,top=r.top+a.clientTop,right=left+a.clientWidth,bottom=top+a.clientHeight;
    if(s.overflowX!=='visible'){if(left>area.left){area.left=left;by.left=name;}if(right<area.right){area.right=right;by.right=name;}}
    if(s.overflowY!=='visible'){if(top>area.top){area.top=top;by.top=name;}if(bottom<area.bottom){area.bottom=bottom;by.bottom=name;}}
   }
   const own=box.left<area.left||box.top<area.top||box.right>area.right||box.bottom>area.bottom?seenParts(element)[0]:box;
   return{displayed:true,width:box.width,height:box.height,box:{left:own.left,top:own.top,right:own.right,bottom:own.bottom},area,by};
  });
 }finally{
  for(const [animation,time] of animated)try{animation.currentTime=time;}catch{}
  for(const [a,{left,top}] of scrolled)if(a.scrollLeft!==left||a.scrollTop!==top)a.scrollTo({left,top,behavior:'instant'});
 }
}
// Playwright rests a page for a picture by ending its animations, for good, and the paused ones with them: the page would
// then be judged in a place it never chose. It leaves an animation of rate 0 alone, so what is paused gets that rate for the
// time of a picture.
export async function keepPaused(page,shoot){
 const held=await page.evaluateHandle(()=>{
  const held=[],roots=[document];
  for(const root of roots){
   for(const element of root.querySelectorAll('*'))if(element.shadowRoot)roots.push(element.shadowRoot);
   for(const animation of root.getAnimations())if(animation.playState==='paused'){held.push([animation,animation.playbackRate]);animation.playbackRate=0;}
  }
  return held;
 }).catch(()=>null);
 try{return await shoot();}
 finally{await held?.evaluate(held=>{for(const [animation,rate] of held)animation.playbackRate=rate;}).catch(()=>{});await held?.dispose().catch(()=>{});}
}
// Selectors of a contract are Playwright selectors. What the page's own selector engine does not find (another selector
// language, an element inside a shadow tree) is looked up by Playwright, and everything is measured again in one task.
export async function measureFirstScreen(page,selectors){
 const facts=await page.evaluate(firstScreenFacts,{selectors});
 if(facts.every(fact=>fact.displayed))return facts;
 const found=await page.evaluateHandle(()=>[]);
 try{
  for(const [i,fact] of facts.entries())if(!fact.displayed)await page.locator(selectors[i]).evaluateAll((elements,{found,i})=>{found[i]=elements;},{found,i});
  return await page.evaluate(firstScreenFacts,{selectors,found});
 }finally{await found.dispose().catch(()=>{});}
}
// Pure verdict over the entries of a contract's first screen. A record holds only what the verdict and its text need, in
// whole pixels, so two measurements of a page at rest give equal records and equal text. An element that is not displayed
// is a finding only when the page has just opened: later a scenario may have replaced it.
export function judgeFirstScreen(list,facts,{minimum,opening=false}){
 const whole=Math.round,size=(width,height)=>`${whole(width)}x${whole(height)}`;
 const records=list.map(({cells:[columns,rows]=[0,0]},i)=>{
  if(!facts[i].displayed)return{displayed:false};
  const {width,height,box,area,by}=facts[i],beyond={top:area.top-box.top,right:box.right-area.right,bottom:box.bottom-area.bottom,left:area.left-box.left};
  const outside=Object.keys(beyond).filter(side=>beyond[side]>P.clipTolerance);
  return{displayed:true,
   ...(outside.length?{outside:outside.map(side=>[side,whole(beyond[side])]),visible:size(Math.max(0,area.right-area.left),Math.max(0,area.bottom-area.top)),by:[...new Set(Object.values(by))]}:{}),
   ...(width+P.clipTolerance<columns*minimum||height+P.clipTolerance<rows*minimum?{small:size(width,height)}:{})};
 });
 const findings=list.flatMap(({selector,cells},i)=>{
  const {displayed,outside,visible,by,small}=records[i],said=[];
  if(!displayed&&opening)said.push('Not displayed when the page opens.');
  if(outside)said.push(`Not entirely on the first screen: ${outside.map(([side,beyond])=>`${side} edge ${beyond} px`).join(', ')} outside the visible area of ${visible} px${by.length?` (limited by ${by.join(', ')})`:''}.`);
  if(small)said.push(`Too small for ${size(...cells)} cells of ${minimum} px: ${small} px, needs ${size(cells[0]*minimum,cells[1]*minimum)} px.`);
  return said.length?[{code:'first-screen',element:selector,detail:said.join(' ')}]:[];
 });
 return{records,findings};
}
export const sameFirstScreen=(first,second)=>JSON.stringify(first)===JSON.stringify(second);
export const unsettledFirstScreen=selector=>({code:'first-screen',element:selector,detail:'Its place on the first screen kept changing while the page was idle.'});

// Pixel measurements for the page audit. Each item is {kind:'text'|'paint',
// rect, opacity, signature, path, ink}; rect is in client coordinates and ink
// is the one specified text fill, when the text has exactly one.
export async function gatherRegions(probe,items,{scroll={x:0,y:0},cache=null}={}){
 if(!items.length)return{conclude:()=>[]};
 const base=await probe.base();
 const states=items.map(item=>{
  const region=imageRegion(base,probe.locate(item.rect,scroll));
  if(!region)return{item,region:null,metrics:null,fresh:false};
  const watch=item.kind==='paint'?grown(base,region,P.edgeReach):region,key=regionHash(base,watch,item.kind+'|'+item.signature);
  return{item,region,watch,key,metrics:cache?.get(key)??null,fresh:false};
 });
 const missing=states.filter(state=>state.region&&!state.metrics);
 const texts=missing.filter(state=>state.item.kind==='text');
 if(texts.length){
  const shots=await probe.text(texts.map(state=>state.region));
  for(const state of texts){
   state.fresh=true;
   const text=textMetrics(base,shots.clear,shots.forced,state.region,shots.force,state.item.opacity,state.item.ink??null);
   state.metrics={text,blocked:!shots.applied||Boolean(text.mismatch)||shots.blocked.some(rect=>overlaps(rect,state.region))};
  }
 }
 const paints=missing.filter(state=>state.item.kind==='paint');
 for(const state of paints){
  state.fresh=true;
  const edges=edgeMetrics(base,probe.locate(state.item.box??state.item.rect,scroll),state.region);
  state.metrics={edges,boundary:boundaryVisible(edges),paint:null,blocked:false};
 }
 const unclear=paints.filter(state=>!state.metrics.boundary);
 if(unclear.length){
  const hidden=await probe.without(null,unclear.map(state=>state.item.path));
  unclear.forEach((state,index)=>{state.metrics.paint=paintMetrics(base,hidden.image,state.region);if(hidden.blocked.includes(index)||state.metrics.paint.mismatch)state.metrics.blocked=true;});
 }
 return{conclude(settled){
  return states.map(state=>{
   if(!state.region||!state.metrics)return null;
   if(state.fresh){
    if(state.metrics.blocked)return{unmeasured:'blocked'};
    if(settled.changed(state.watch))return{unmeasured:'unstable'};
    cache?.set(state.key,state.metrics);
   }
   return state.metrics;
  });
 }};
}
export const regionTextContrast=metrics=>metrics?.text&&metrics.text.pixels>=P.glyphFloor&&metrics.text.contrast!==null?metrics.text.contrast:null;
export const regionDiscernible=metrics=>metrics.boundary||Boolean(metrics.paint&&metrics.paint.pixels>=metrics.paint.minimum);

// ---- attribution: project findings versus platform findings ----
//
// A finding is a platform finding only when the identical finding (same code,
// same element descriptor, same detail text, same profile) was reproduced on a
// control render of the origin under verification that contains no project content.
// Identical findings are counted: a second element that produces the very same
// finding is not covered by a reference that saw it once. Findings on contract
// targets never pass through here, and an inspection that could not be
// completed is never someone else's finding.
export const PLATFORM_FINDINGS_LIMIT=32;
const UNEXCUSABLE=new Set(['control-limit','text-limit','page-limit','browser-policy','browser-visual-check']);
const FINDING_LIMITS=Object.freeze({code:64,element:200,detail:600});
const findingKey=finding=>JSON.stringify([finding.code,finding.element,finding.detail]);
const withinLimits=finding=>Object.entries(FINDING_LIMITS).every(([name,limit])=>typeof finding[name]==='string'&&finding[name].length>0&&finding[name].length<=limit);
export function validatePlatformFindings(value){
 if(value===undefined||value===null)return[];
 const invalid=()=>Error('Invalid platform findings');
 if(!Array.isArray(value)||value.length>PLATFORM_FINDINGS_LIMIT)throw invalid();
 for(const finding of value){
  if(!finding||typeof finding!=='object'||Array.isArray(finding)||Object.keys(finding).sort().join()!=='code,detail,element,profiles'||!withinLimits(finding))throw invalid();
  const profiles=finding.profiles;
  if(!Array.isArray(profiles)||!profiles.length||profiles.length>32||profiles.some(id=>typeof id!=='string'||!/^[a-z0-9-]{1,64}$/.test(id))||new Set(profiles).size!==profiles.length)throw invalid();
 }
 return value;
}
// Splits the findings of ONE inspected page state in ONE profile.
export function attributeIssues(issues,excused,profileId){
 const allowance=new Map();
 for(const finding of excused??[]){
  if(UNEXCUSABLE.has(finding.code)||!finding.profiles.includes(profileId))continue;
  const key=findingKey(finding);allowance.set(key,(allowance.get(key)??0)+1);
 }
 const project=[],platform=[];
 for(const issue of issues){
  const key=findingKey(issue),left=allowance.get(key)??0;
  if(left>0){allowance.set(key,left-1);platform.push(issue);}else project.push(issue);
 }
 return{project,platform};
}
// Builds the reference from control-render audits, [{id, issues}] per profile.
// A finding seen n times in a profile is listed n times for that profile.
export function platformReference(audited){
 const order=[],seen=new Map();
 for(const {id,issues} of audited)for(const issue of issues){
  if(UNEXCUSABLE.has(issue.code)||!withinLimits(issue))continue;
  const key=findingKey(issue);
  if(!seen.has(key)){seen.set(key,{finding:{code:issue.code,element:issue.element,detail:issue.detail},counts:new Map()});order.push(key);}
  const counts=seen.get(key).counts;counts.set(id,(counts.get(id)??0)+1);
 }
 const findings=[];let omitted=0;
 for(const key of order){
  const {finding,counts}=seen.get(key),most=Math.max(...counts.values());
  for(let copy=1;copy<=most;copy++){
   const profiles=[...counts].filter(([,count])=>count>=copy).map(([id])=>id);
   if(findings.length<PLATFORM_FINDINGS_LIMIT)findings.push({...finding,profiles});else omitted++;
  }
 }
 return{findings,omitted};
}
// Text for reviewers: what was found on the platform itself and is therefore
// outside the candidate's scope. Empty when there is nothing to say.
export function formatPlatformFindings(findings,{limit=4000}={}){
 const list=validatePlatformFindings(findings);
 if(!list.length)return'';
 const lines=['Platform findings (reproduced on a control render of the same deployment that contains no project content; outside the candidate\'s scope, not counted against it):'];
 let omitted=0;
 for(const finding of list){
  const line=`- [${finding.code}] ${finding.element}: ${finding.detail} (${finding.profiles.join(', ')})`;
  if(lines.join('\n').length+line.length+40<=limit)lines.push(line);else omitted++;
 }
 if(omitted)lines.push(`- (+${omitted} more)`);
 return lines.join('\n');
}
// Groups [{profile, issue}] into one entry per exact finding (code, element,
// detail) with the profiles it was made in, ordered as in `order`.
export function groupFindings(entries,order=[]){
 const groups=new Map();
 for(const {profile,issue} of entries){
  const key=findingKey(issue);
  let group=groups.get(key);
  if(!group){group={code:issue.code,element:issue.element,detail:issue.detail,profiles:[],source:issue.source??'audit',...(issue.selector?{action:issue.action,selector:issue.selector}:{})};groups.set(key,group);}
  if(!group.profiles.includes(profile))group.profiles.push(profile);
  if(issue.source==='target'&&group.source!=='target')Object.assign(group,{source:'target',action:issue.action,selector:issue.selector});
 }
 const list=[...groups.values()];
 for(const group of list)group.profiles.sort((a,b)=>order.indexOf(a)-order.indexOf(b));
 return list;
}
// Joins text segments within a length limit; what does not fit is counted, not
// silently dropped.
export function boundedJoin(segments,limit,separator='; '){
 let text='',used=0;
 for(const segment of segments){
  const next=text?text+separator+segment:segment,left=segments.length-used-1;
  if(next.length+(left?` (+${left} more)`.length:0)>limit)break;
  text=next;used++;
 }
 if(used===segments.length)return text;
 const rest=` (+${segments.length-used} more)`;
 return text?text+rest:segments[0].slice(0,Math.max(1,limit-rest.length))+(segments.length>1?` (+${segments.length-1} more)`:'');
}
// One readable segment per (profile set, finding text): elements that share the
// same finding in the same profiles are named together.
export function foldFindings(groups,profiles,{elements=4}={}){
 const folded=new Map();
 for(const group of groups){
  const label=profileSetLabel(group.profiles,profiles),key=JSON.stringify([label,group.code,group.detail]);
  if(!folded.has(key))folded.set(key,{label,code:group.code,detail:group.detail,elements:[]});
  // A contract target is named by its approved selector.
  const name=group.source==='target'&&group.selector?group.selector:group.element;
  const entry=folded.get(key);if(!entry.elements.includes(name))entry.elements.push(name);
 }
 return[...folded.values()].map(entry=>`${entry.label}: ${entry.elements.slice(0,elements).join(', ')}${entry.elements.length>elements?` (+${entry.elements.length-elements} more)`:''}: ${entry.detail}${remedyFor(entry.code)?' '+remedyFor(entry.code):''}`);
}
// One sentence per finding code on how to resolve it. Every perceivability
// code a contract target can receive has one.
export const REMEDIES=Object.freeze({
 'imperceptible-target':`Remedy: give the element a fill or border with at least ${P.nonTextContrast}:1 contrast against what is rendered behind it, or legible text.`,
 'invisible-control':`Remedy: give the control a fill, border or legible label with at least ${P.nonTextContrast}:1 contrast against what is rendered behind it.`,
 'undiscernible-control':`Remedy: give the control a fill, border or legible label with at least ${P.nonTextContrast}:1 contrast against what is rendered behind it.`,
 'illegible-text':'Remedy: change the text or backdrop colour until the measured contrast reaches the stated minimum.',
 'text-contrast':'Remedy: change the text or backdrop colour until the measured contrast reaches the stated minimum.',
 'invisible-text':'Remedy: make the text opaque or remove it.',
 'control-size':'Remedy: enlarge the hit area (padding or minimum width and height) to at least the stated size.',
 'covered-control':'Remedy: move or restack the overlapping element so the control centre receives the pointer.',
 'unreachable-target':'Remedy: let the container scroll or size the layout so the whole element fits in this viewport.',
 'clipped-control':'Remedy: let the container scroll or size the layout so the whole control fits in this viewport.',
 'horizontal-overflow':'Remedy: constrain widths so the page fits the viewport without horizontal scrolling.',
 'first-screen':'Remedy: size and arrange the page so that every listed element is entirely visible without scrolling in this viewport; on a phone in landscape place status and controls beside the board; keep listed elements still while the page is idle.',
 'unmeasurable-target':'Remedy: keep the element still while the page is idle and do not override colour or visibility with !important.',
 'unmeasurable-text':'Remedy: keep the text still while the page is idle and do not override colour or visibility with !important.',
 'unmeasurable-control':'Remedy: keep the control still while the page is idle and do not override colour or visibility with !important.'
});
export const remedyFor=code=>REMEDIES[code]??'';
// A short, deterministic name for a set of profile ids within a profile list.
export function profileSetLabel(ids,profiles){
 const chosen=profiles.map(p=>p.id).filter(id=>ids.includes(id));
 if(chosen.length<=1)return chosen[0]??'no profile';
 if(chosen.length===profiles.length)return`all ${profiles.length} profiles`;
 const facets=[['mobile',p=>p.isMobile],['desktop',p=>!p.isMobile],['light',p=>p.colorScheme==='light'],['dark',p=>p.colorScheme==='dark'],['landscape phone',p=>p.isMobile&&p.width>p.height],['portrait phone',p=>p.isMobile&&p.width<=p.height]];
 for(const [name,matches] of facets){
  const members=profiles.filter(matches).map(p=>p.id);
  if(members.length===chosen.length&&members.every(id=>chosen.includes(id)))return`all ${name} profiles`;
 }
 return chosen.join(', ');
}
// Wording for a complete pass, derived from the profile list itself.
export function describeProfiles(profiles){
 if(profiles.length===1)return`the ${profiles[0].id} profile`;
 const unique=values=>[...new Set(values)];
 const phones=profiles.filter(p=>p.isMobile),turned=phones.some(p=>p.width>p.height)&&phones.some(p=>p.width<=p.height);
 return`all ${profiles.length} ${unique(profiles.map(p=>p.isMobile?'mobile':'desktop')).join('/')} ${unique(profiles.map(p=>p.colorScheme)).join('/')}${turned?' portrait/landscape':''} profiles`;
}
