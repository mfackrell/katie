import {VISUAL_PROFILES,visualHash,type VisualManifest} from '../../scripts/project-visual-check.mjs';
import {advanceDeployedVisual,PreviewAccessUnavailable} from './preview';
import {memoryAcceptanceStore,type AcceptanceStore} from './deployed-acceptance';
import {digest} from './contract';
import type {Project} from './store';

const object=(value:unknown):Record<string,unknown>|null=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
const hash=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);

// Native captures and deployed captures have distinct provenance. This checks
// the trusted workflow receipt's candidate binding, not equality with later
// deployed screenshot bytes. The native host authenticated every image hash
// against the actual counted, transmitted and settled review request.
export function boundVisualReview(p:Project,value:unknown):boolean{
 const review=object(value),profiles=review?.profiles;
 if(!p.spec||!p.verified_sha||!review||review.version!==1||review.passed!==true||review.projectId!==p.id||review.headSha!==p.verified_sha||review.contractHash!==digest(p.spec.finalContract)||!hash(review.manifestHash)||!Array.isArray(profiles)||profiles.length!==6)return false;
 const previous=review.previousHeadSha;
 if(previous!==undefined&&(typeof previous!=='string'||!/^[a-f0-9]{40}$/.test(previous)||previous===p.verified_sha))return false;
 return profiles.every((value,index)=>{const profile=object(value),comparison=object(profile?.comparison);return profile?.id===VISUAL_PROFILES[index].id&&profile.passed===true&&hash(profile.screenshotSha256)&&hash(profile.reviewImageSha256)&&typeof profile.findings==='string'&&profile.findings.trim().length>0&&profile.findings.length<=1200&&(previous?hash(profile.previousScreenshotSha256)&&comparison?.regression===false&&typeof comparison.findings==='string'&&comparison.findings.trim().length>0&&comparison.findings.length<=1200:profile.comparison===null&&profile.previousScreenshotSha256===undefined);});
}

export function boundDeployedVisual(p:Project,value:unknown):value is VisualManifest{
 const manifest=object(value),preview=p.preview,profiles=manifest?.profiles;
 if(!p.spec||!preview||!p.verified_sha||preview.headSha!==p.verified_sha||!manifest||manifest.version!==1||manifest.projectId!==p.id||manifest.headSha!==p.verified_sha||manifest.contractHash!==digest(p.spec.finalContract)||manifest.deploymentId!==preview.deploymentId||manifest.statusId!==preview.statusId||manifest.url!==preview.url||manifest.independentReviewRequired!==true||typeof manifest.passed!=='boolean'||typeof manifest.checkedAt!=='string'||!Number.isFinite(Date.parse(manifest.checkedAt))||!Array.isArray(profiles)||profiles.length!==6)return false;
 try{if(new URL(preview.url).href!==new URL(p.spec.finalContract.path,preview.url).href)return false;}catch{return false;}
 const valid=profiles.every((value,index)=>{const profile=object(value),shot=object(profile?.screenshot),expected=VISUAL_PROFILES[index];return profile&&Object.entries(expected).every(([key,v])=>profile[key]===v)&&typeof profile.passed==='boolean'&&Array.isArray(profile.issues)&&profile.issues.every(value=>{const issue=object(value);return issue&&['code','element','detail'].every(k=>typeof issue[k]==='string');})&&(!profile.passed||profile.issues.length===0)&&Number.isSafeInteger(profile.controlsInspected)&&Number(profile.controlsInspected)>=0&&Number(profile.controlsInspected)<=250&&shot?.file===expected.id+'.jpg'&&shot.mimeType==='image/jpeg'&&Number.isSafeInteger(shot.bytes)&&Number(shot.bytes)>0&&Number(shot.bytes)<=250000&&hash(shot.sha256);});
 return Boolean(valid)&&manifest.passed===profiles.every(value=>object(value)?.passed===true);
}

export type AcceptedAssessmentVisualContext={authorizationId:string;checkpointAuthorizationId:string;projectId:string;packageId:string;scopeHash:string;candidateSha:string;cutoff:string;preview:NonNullable<Project['preview']>;contract:NonNullable<Project['spec']>['finalContract']};
export type AssessmentVisualInput={authorizationId:string;manifest:VisualManifest;images:Array<{profile:string;sha256:string;bytes:number;mimeType:'image/jpeg';data:Buffer}>};
export type AssessmentVisualReceipt={authorizationId:string;projectId:string;assignmentId:string;requestHash:string;providerReceipt:string;manifestHash:string;imageHashes:string[]};

export function acceptedAssessmentVisualProject(p:Project,context:AcceptedAssessmentVisualContext|null):boolean{
 return Boolean(context&&context.projectId===p.id&&context.candidateSha===p.verified_sha&&context.scopeHash===p.approved_hash&&p.spec&&digest(context.contract)===digest(p.spec.finalContract)&&digest(context.preview)===digest(p.preview)&&Date.parse(context.cutoff)>Date.now());
}

// This validates the actual transient bytes before building provider input. No
// screenshot URL or model-authored evidence is accepted at this boundary.
export function assessmentVisualContent(context:AcceptedAssessmentVisualContext,visual:AssessmentVisualInput){
 const p={id:context.projectId,verified_sha:context.candidateSha,spec:{finalContract:context.contract},preview:context.preview} as Project;
 if(visual.authorizationId!==context.authorizationId||!(Date.parse(context.cutoff)>Date.now())||!boundDeployedVisual(p,visual.manifest)||!visual.manifest.passed||visual.images.length!==6)throw Error('Accepted assessment screenshot authority or manifest is invalid');
 const content=visual.images.flatMap((image,index)=>{const capture=visual.manifest.profiles[index],bytes=image.data;
  if(image.profile!==capture.id||image.mimeType!=='image/jpeg'||!Buffer.isBuffer(bytes)||bytes.length!==image.bytes||bytes.length!==capture.screenshot.bytes||bytes.length>250000||bytes[0]!==255||bytes[1]!==216||visualHash(bytes)!==image.sha256||image.sha256!==capture.screenshot.sha256)throw Error('Accepted assessment screenshot integrity failure');
  return [{type:'input_text',text:'Verified deployed screenshot '+image.profile+'; SHA-256 '+image.sha256},{type:'input_image',image_url:'data:image/jpeg;base64,'+bytes.toString('base64'),detail:'high'}];
 });
 return {content,manifestHash:digest(visual.manifest),imageHashes:visual.images.map(image=>image.sha256)};
}

// A source-bound provider receipt is enforced again by native project closure.
// Here require every hash/profile to describe the same actually reviewed capture.
export function boundAssessmentVisualReview(p:Project,context:AcceptedAssessmentVisualContext,result:unknown,assignmentId:string):boolean{
 const row=object(result),receipt=object(row?.visualReviewReceipt),review=object(row?.visualReview),manifest=row?.visualAcceptance;
 if(!acceptedAssessmentVisualProject(p,context)||!boundDeployedVisual(p,manifest)||!manifest.passed||!boundVisualReview(p,review)||!receipt||receipt.authorizationId!==context.authorizationId||receipt.projectId!==p.id||receipt.assignmentId!==assignmentId||!hash(receipt.requestHash)||typeof receipt.providerReceipt!=='string'||!receipt.providerReceipt.trim()||receipt.manifestHash!==digest(manifest)||review?.manifestHash!==receipt.manifestHash||!Array.isArray(receipt.imageHashes)||receipt.imageHashes.length!==6)return false;
 return manifest.profiles.every((profile,index)=>{const reviewed=object((review.profiles as unknown[])[index]);return (receipt.imageHashes as unknown[])[index]===profile.screenshot.sha256&&reviewed?.screenshotSha256===profile.screenshot.sha256&&reviewed.reviewImageSha256===profile.screenshot.sha256;});
}

// `store` keeps the incremental capture progress between ticks. `waiting`: the
// capture is still running (or retrying an infrastructure fault); the caller
// waits. `infrastructure`: the capture stayed infrastructure-faulty beyond its
// policy bound; never a product (visual) failure.
export async function projectVisualAcceptance(p:Project,verification:unknown,context:AcceptedAssessmentVisualContext|null=null,store?:AcceptanceStore){
 const failed=(detail:string,visualAcceptance:VisualManifest|null=null,pendingAssessmentReview=false,extra:{waiting?:boolean;infrastructure?:{kind:string;reason:string}}={})=>({passed:false,detail,visualAcceptance,pendingAssessmentReview,...extra});
 if(!p.spec||!p.preview||!p.verified_sha||p.preview.headSha!==p.verified_sha)return failed('Current head-bound Preview evidence is unavailable for visual acceptance.');
 const browser=object(p.preview.browserAcceptance),saved=browser?.visualAcceptance;
 let manifest:VisualManifest;
 if(boundDeployedVisual(p,saved))manifest=saved;
 else{
  try{
   const progress=await advanceDeployedVisual(p.preview,p.spec.finalContract,p.id,{store:store??memoryAcceptanceStore()});
   if(progress.state==='pending')return failed('Capturing current deployed visual evidence in bounded steps. '+progress.detail,null,false,{waiting:true});
   if(progress.state==='unavailable')return failed(`Deployed visual acceptance infrastructure unavailable (${progress.reason}): ${progress.detail}. Final assessment is withheld; no visual failure was found.`.slice(0,1800),null,false,{infrastructure:{kind:'deployed_acceptance_infrastructure',reason:progress.reason}});
   const captured=progress.result;
   if(!boundDeployedVisual(p,captured.manifest))return failed('Current deployed visual evidence does not match the exact project, candidate, contract and deployment.');
   manifest=captured.manifest;
  }catch(error){
   // Capture/access failures are missing acceptance evidence, not coordinator
   // failures. Do not echo transport errors, which can contain credentials.
   return failed(error instanceof PreviewAccessUnavailable?'Current deployed visual evidence is unavailable: the protected Preview requires its authenticated acceptance connection. Final assessment is withheld.':'Current deployed visual evidence could not be captured. Final assessment is withheld; restore Preview access or resolve the browser capture failure before resuming.');
  }
 }
 if(!manifest.passed){const findings=manifest.profiles.flatMap(profile=>profile.issues.map(issue=>profile.id+' '+issue.element+': '+issue.detail));return failed('Actual deployed visual acceptance failed: '+findings.slice(0,8).join('; '),manifest);}
 if(!boundVisualReview(p,object(verification)?.visualReview)){
  if(acceptedAssessmentVisualProject(p,context))return failed('Deployed visual measurements passed. Independent inspection of all six screenshots is pending in the authorized first assessment review; no visual PASS is asserted.',manifest,true);
  return failed('The deployed visual checks passed, but this exact candidate lacks an authenticated independent screenshot review for all six mobile/desktop light/dark profiles. Saved interaction and technical review evidence remain intact; final assessment is withheld.',manifest);
 }
 return{passed:true,detail:'Current deployed visual checks and source-bound independent screenshot review passed.',visualAcceptance:manifest,pendingAssessmentReview:false};
}
