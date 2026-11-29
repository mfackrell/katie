import {VISUAL_PROFILES,type VisualManifest} from '../../scripts/project-visual-check.mjs';
import {verifyDeployedVisual,PreviewAccessUnavailable} from './preview';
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

export async function projectVisualAcceptance(p:Project,verification:unknown){
 const failed=(detail:string,visualAcceptance:VisualManifest|null=null)=>({passed:false,detail,visualAcceptance});
 if(!p.spec||!p.preview||!p.verified_sha||p.preview.headSha!==p.verified_sha)return failed('Current head-bound Preview evidence is unavailable for visual acceptance.');
 const browser=object(p.preview.browserAcceptance),saved=browser?.visualAcceptance;
 let manifest:VisualManifest;
 if(boundDeployedVisual(p,saved))manifest=saved;
 else{
  try{
   const captured=await verifyDeployedVisual(p.preview,p.spec.finalContract,p.id);
   if(!boundDeployedVisual(p,captured.manifest))return failed('Current deployed visual evidence does not match the exact project, candidate, contract and deployment.');
   manifest=captured.manifest;
  }catch(error){
   // Capture/access failures are missing acceptance evidence, not coordinator
   // failures. Do not echo transport errors, which can contain credentials.
   return failed(error instanceof PreviewAccessUnavailable?'Current deployed visual evidence is unavailable: the protected Preview requires its authenticated acceptance connection. Final assessment is withheld.':'Current deployed visual evidence could not be captured. Final assessment is withheld; restore Preview access or resolve the browser capture failure before resuming.');
  }
 }
 if(!manifest.passed){const findings=manifest.profiles.flatMap(profile=>profile.issues.map(issue=>profile.id+' '+issue.element+': '+issue.detail));return failed('Actual deployed visual acceptance failed: '+findings.slice(0,8).join('; '),manifest);}
 if(!boundVisualReview(p,object(verification)?.visualReview))return failed('The deployed visual checks passed, but this exact candidate lacks an authenticated independent screenshot review for all six mobile/desktop light/dark profiles. Saved interaction and technical review evidence remain intact; final assessment is withheld.',manifest);
 return{passed:true,detail:'Current deployed visual checks and source-bound independent screenshot review passed.',visualAcceptance:manifest};
}
