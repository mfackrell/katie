import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,lstatSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';

export const VISUAL_PROFILES=Object.freeze([
 {id:'mobile-390-light',width:390,height:844,colorScheme:'light',isMobile:true},
 {id:'mobile-390-dark',width:390,height:844,colorScheme:'dark',isMobile:true},
 {id:'mobile-430-light',width:430,height:932,colorScheme:'light',isMobile:true},
 {id:'mobile-430-dark',width:430,height:932,colorScheme:'dark',isMobile:true},
 {id:'desktop-light',width:1280,height:900,colorScheme:'light',isMobile:false},
 {id:'desktop-dark',width:1280,height:900,colorScheme:'dark',isMobile:false}
].map(Object.freeze));
export const visualHash=value=>createHash('sha256').update(value).digest('hex');

// These rendered checks supplement independent screenshot review. A heuristic
// pass alone is deliberately not an attestation of visual quality.
export async function inspectVisualPage(page,profile){
 return page.evaluate(async({mobile,expectedWidth})=>{
  const issues=[],limit=32;
  const add=(code,element,detail)=>{if(issues.length<limit)issues.push({code,element,detail});};
  const rgba=value=>{const v=String(value).match(/[\d.]+/g)?.map(Number);return v&&v.length>=3?[v[0],v[1],v[2],v[3]??1]:[0,0,0,0];};
  const composite=(fg,bg)=>[0,1,2].map(i=>fg[i]*fg[3]+bg[i]*(1-fg[3]));
  const luminance=c=>c.map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
  const contrast=(a,b)=>{const x=luminance(a),y=luminance(b);return(Math.max(x,y)+.05)/(Math.min(x,y)+.05);};
  const background=element=>{const chain=[];for(let e=element;e;e=e.parentElement)chain.unshift(getComputedStyle(e));let color=[255,255,255],complex=false;for(const s of chain){color=composite(rgba(s.backgroundColor),color);if(s.backgroundImage!=='none')complex=true;}return{color,complex};};
  const shown=e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return s.display!=='none'&&s.visibility!=='hidden'&&s.visibility!=='collapse'&&r.width>0&&r.height>0;};
  const identify=e=>e.id?'#'+e.id:(e.tagName.toLowerCase()+' '+(e.getAttribute('aria-label')||e.textContent||'').trim().slice(0,70));
  const hasPaint=e=>{const s=getComputedStyle(e);if(rgba(s.backgroundColor)[3]>.05||s.backgroundImage!=='none'||s.boxShadow!=='none')return true;return ['Top','Right','Bottom','Left'].some(side=>parseFloat(s['border'+side+'Width'])>=1&&rgba(s['border'+side+'Color'])[3]>.05&&!['none','hidden'].includes(s['border'+side+'Style']));};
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
   if(!text&&!icon&&!pseudo&&!hasPaint(e)&&!['INPUT','SELECT','TEXTAREA'].includes(e.tagName))add('undiscernible-control',id,'Empty interactive control has no visible fill, border, icon or text.');
   const bg=background(e),fg=rgba(s.color);
   if(text&&!bg.complex){const ratio=contrast(composite(fg,bg.color),bg.color),large=parseFloat(s.fontSize)>=24||(parseFloat(s.fontSize)>=18.66&&Number(s.fontWeight)>=700),minimum=large?3:4.5;if(ratio+.01<minimum)add('text-contrast',id,`Rendered control text contrast ${ratio.toFixed(2)}:1 is below ${minimum}:1.`);}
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
   if(!bg.complex){const ratio=contrast(composite(rgba(s.color),bg.color),bg.color),large=parseFloat(s.fontSize)>=24||(parseFloat(s.fontSize)>=18.66&&Number(s.fontWeight)>=700),minimum=large?3:4.5;if(ratio+.01<minimum)add('text-contrast',id,`Rendered application text contrast ${ratio.toFixed(2)}:1 is below ${minimum}:1.`);}
  }
  return{issues,controlsInspected:Math.min(controls.length,250),documentWidth:document.documentElement.scrollWidth,viewportWidth:innerWidth};
 },{mobile:profile.isMobile,expectedWidth:profile.width});
}
export function visualManifest(identity,profiles){
 if(!identity||!/^[a-f0-9]{40}$/.test(identity.headSha)||!/^[a-f0-9]{64}$/.test(identity.contractHash)||typeof identity.projectId!=='string')throw Error('Visual evidence identity required');
 const captures=profiles.map((p,i)=>{const expected=VISUAL_PROFILES[i];if(!expected||p.id!==expected.id)throw Error('Visual profile order mismatch');const bytes=p.image;if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>250000)throw Error('Visual screenshot missing or too large');return{...expected,passed:p.passed,issues:p.issues,controlsInspected:p.controlsInspected??0,screenshot:{file:expected.id+'.jpg',mimeType:'image/jpeg',bytes:bytes.length,sha256:visualHash(bytes)}};});
 if(captures.length!==VISUAL_PROFILES.length)throw Error('Complete mobile/desktop light/dark visual matrix required');
 return{version:1,...identity,checkedAt:new Date().toISOString(),passed:captures.every(p=>p.passed),independentReviewRequired:true,profiles:captures};
}
export function saveVisualEvidence(directory,manifest,profiles){
 mkdirSync(directory,{recursive:true});
 for(const [i,p]of manifest.profiles.entries())writeFileSync(join(directory,p.screenshot.file),profiles[i].image,{mode:0o600});
 writeFileSync(join(directory,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{mode:0o600});
}
export function readVisualEvidence(directory,identity){
 const root=realpathSync(directory),manifest=JSON.parse(readFileSync(join(root,'manifest.json'),'utf8'));
 if(manifest.version!==1||manifest.headSha!==identity.headSha||manifest.contractHash!==identity.contractHash||manifest.projectId!==identity.projectId||manifest.independentReviewRequired!==true||manifest.profiles?.length!==6)throw Error('Visual evidence candidate mismatch');
 const image=(record,file)=>{if(record?.file!==file||record.mimeType!=='image/jpeg')throw Error('Visual evidence profile mismatch');const path=join(root,file);if(lstatSync(path).isSymbolicLink()||realpathSync(path)!==resolve(root,file))throw Error('Visual screenshot path invalid');const bytes=readFileSync(path);if(bytes.length!==record.bytes||bytes.length>250000||visualHash(bytes)!==record.sha256||bytes[0]!==255||bytes[1]!==216)throw Error('Visual screenshot integrity failure');return{path,sha256:record.sha256,bytes:bytes.length};};
 const images=manifest.profiles.map((p,i)=>{const expected=VISUAL_PROFILES[i];if(Object.entries(expected).some(([k,v])=>p[k]!==v))throw Error('Visual evidence profile mismatch');const current=image(p.screenshot,expected.id+'.jpg');if(!manifest.previousHeadSha){if(p.reviewScreenshot||p.previousScreenshot)throw Error('Visual comparison baseline missing');return current;}if(!/^[a-f0-9]{40}$/.test(manifest.previousHeadSha)||manifest.previousHeadSha===manifest.headSha)throw Error('Visual comparison candidate invalid');image(p.previousScreenshot,'previous-'+expected.id+'.jpg');return image(p.reviewScreenshot,'review-'+expected.id+'.jpg');});
 return{manifest,images,manifestHash:visualHash(JSON.stringify(manifest))};
}
export async function createVisualComparison(directory,previousDirectory){
 const current=JSON.parse(readFileSync(join(directory,'manifest.json'),'utf8')),prior=JSON.parse(readFileSync(join(previousDirectory,'manifest.json'),'utf8'));
 readVisualEvidence(directory,current);readVisualEvidence(previousDirectory,{...current,headSha:prior.headSha});
 if(current.headSha===prior.headSha)throw Error('Visual comparison requires distinct candidates');
 const {default:sharp}=await import('sharp');
 current.previousHeadSha=prior.headSha;
 for(let i=0;i<current.profiles.length;i++){
  const p=current.profiles[i],old=prior.profiles[i],before=readFileSync(join(previousDirectory,old.screenshot.file)),after=readFileSync(join(directory,p.screenshot.file));
  const previousFile='previous-'+p.id+'.jpg';writeFileSync(join(directory,previousFile),before,{mode:0o600});p.previousScreenshot={...old.screenshot,file:previousFile};
  const label=text=>Buffer.from(`<svg width="${p.width}" height="28"><rect width="100%" height="100%" fill="white"/><text x="8" y="19" font-size="14" fill="black">${text}</text></svg>`);
  const comparison=sharp({create:{width:p.width,height:p.height*2+56,channels:3,background:'#fff'}}).composite([{input:label('PRIOR '+prior.headSha.slice(0,12)+' / '+p.id),top:0,left:0},{input:before,top:28,left:0},{input:label('CURRENT '+current.headSha.slice(0,12)+' / '+p.id),top:p.height+28,left:0},{input:after,top:p.height+56,left:0}]);
  let bytes=await comparison.clone().jpeg({quality:75}).toBuffer();if(bytes.length>250000)bytes=await comparison.clone().jpeg({quality:55}).toBuffer();if(bytes.length>250000)throw Error('Visual comparison exceeds bounded review image size');
  const file='review-'+p.id+'.jpg';writeFileSync(join(directory,file),bytes,{mode:0o600});p.reviewScreenshot={file,mimeType:'image/jpeg',bytes:bytes.length,sha256:visualHash(bytes)};
 }
 writeFileSync(join(directory,'manifest.json'),JSON.stringify(current,null,2)+'\n',{mode:0o600});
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
