import {digest,type ProjectPlan} from './contract';
import type {Project,Run} from './store';

// Match jsonb::text separators, without charging pretty-print indentation.
// JS UTF-16 length conservatively overcounts astral Unicode versus PostgreSQL.
export function jsonbTextSize(value:unknown):number{
 const normalized=JSON.parse(JSON.stringify(value));
 const count=(v:unknown):number=>{
  if(Array.isArray(v))return 2+v.reduce((n,x)=>n+count(x),0)+Math.max(0,v.length-1)*2;
  if(v&&typeof v==='object'){const entries=Object.entries(v);return 2+entries.reduce((n,[k,x])=>n+JSON.stringify(k).length+2+count(x),0)+Math.max(0,entries.length-1)*2;}
  const text=JSON.stringify(v);
  if(typeof v==='number'&&/e/i.test(text)){
   const [mantissa,exponent]=text.toLowerCase().split('e'),negative=mantissa.startsWith('-'),digits=mantissa.replace('-','').replace('.',''),point=(mantissa.replace('-','').split('.')[0].length)+Number(exponent);
   return (negative?1:0)+(point<=0?2-point+digits.length:point>=digits.length?point:digits.length+1);
  }
  return text.length;
 };
 return count(normalized);
}
const size=jsonbTextSize;
// The receipts a plan is admitted with, and the whole evidence of the finished work. Its receipts may need more than the
// plan could foresee, one for each check and one for each run; the room is taken from the source excerpts then.
const ASSESSMENT_BASE_LIMIT=24000,ASSESSMENT_LIMIT=29000;
type ReviewRef={projectId:string;taskId:string;head:string;scopeHash:string;reviewSha256:string};

// Only the independent review is already saved verbatim on this development
// run. Resolve that exact version for every assessment writer and reviewer.
export async function assessmentRequestEvidence(input:unknown,projectId:string|null|undefined,read:(id:string)=>Promise<Run[]>){
 const evidence=input as Record<string,unknown>|null;
 const ref=evidence?.visualReviewRef as ReviewRef|undefined;
 if(!evidence||ref===undefined)return input;
 const final=evidence.finalIntegratedEvidence as Record<string,unknown>|undefined;
 const proof=final?.verification as Record<string,unknown>|undefined;
 if(!ref||!projectId||ref.projectId!==projectId||ref.scopeHash!==evidence.approvedScopeHash||
    !proof||Object.hasOwn(proof,'visualReview')||ref.taskId!==final?.taskId||ref.head!==final?.head||
    ref.head!==proof.observedHeadSha||ref.head!==proof.testedHeadSha||ref.head!==proof.reviewedHeadSha)
  throw Error('Final assessment review reference is not bound to this candidate');
 const matches=(await read(projectId)).filter(r=>r.kind==='development'&&r.binding?.projectId===projectId&&
  r.binding.scopeHash===ref.scopeHash&&r.binding.contractHash===digest(evidence.approvedFinalContract)&&
  r.outcome?.taskId===ref.taskId&&r.outcome?.head===ref.head);
 const saved=matches.length===1?matches[0].outcome?.verification as Record<string,unknown>|undefined:undefined;
 const review=saved?.visualReview as Record<string,unknown>|undefined;
 if(!review||review.projectId!==projectId||review.headSha!==ref.head||review.contractHash!==matches[0].binding?.contractHash||
    digest(review)!==ref.reviewSha256)throw Error('Saved independent visual review is missing, ambiguous or changed');
 const restored={...evidence,finalIntegratedEvidence:{...final,verification:{...proof,visualReview:review}}};
 delete (restored as Record<string,unknown>).visualReviewRef;
 return restored;
}
// The start of a development repeats the approved game while that copy fits, as it always did. A larger game is cited from
// the approved specification of its project, like the browser contract of its milestone. The database takes 30,000
// characters; the difference is for the keys that the project worker and the database add to a composed start.
export const GAME_COPY_LIMIT=29000;
export const citedGame=(game:unknown)=>({source:'server-owned work_projects.spec.game',sha256:digest(game)});
export function storedGameEvidence<T extends {gameContract?:unknown}>(evidence:T){
 return !evidence.gameContract||size(evidence)<=GAME_COPY_LIMIT?evidence:{...evidence,gameContract:citedGame(evidence.gameContract)};
}
// Every request is built from the approved plan itself. A copy of a game has all parts of a registered game and passes
// unchanged. Whatever else is stored has to be the citation of the approved game, or it stops the request. A project
// without a game gets the browser contract its milestone cites in the same way; a game repeats those steps in its scenarios.
export async function developmentRequestEvidence(input:unknown,projectId:string|null|undefined,read:(id:string)=>Promise<ProjectPlan|null>){
 const evidence=input as {gameContract?:unknown;approvedMilestone?:{index?:unknown;browserContractHash?:unknown}}|null,stored=evidence?.gameContract,milestone=evidence?.approvedMilestone;
 if(!stored){
  if(typeof milestone?.browserContractHash!=='string')return input;
  const contract=(projectId?await read(projectId):null)?.milestones[Number(milestone.index)]?.contract;
  if(!contract||digest(contract)!==milestone.browserContractHash)throw Error('The browser contract cited by this development is not its approved one');
  return {...evidence,approvedMilestone:{...milestone,browserContract:contract}};
 }
 if(['acceptance','enginePath','rules'].every(part=>Object.hasOwn(stored,part)))return input;
 const game=(projectId?await read(projectId):null)?.game;
 if(!game||digest(stored)!==digest(citedGame(game)))throw Error('The game contract cited by this development is not its approved one');
 return {...evidence,gameContract:game};
}
export function gameAssessmentCapacity(plan:ProjectPlan){
 if(!plan.game)return null;
 const checks=plan.finalContract.scenarios.map(s=>({name:s.name,passed:true,detail:'x'.repeat(100)}));
 // Mirror the durable assessment's actual single-copy game rules and final
 // browser contract. Browser check results are represented once in the preview;
 // the previous estimator duplicated them and rejected otherwise valid plans.
 // Keep a 5 KB allowance for preview metadata, immutable receipts, milestone
 // history, identifiers and verification. Source patches are separately bounded
 // by projectAssessmentEvidence and are not needed for the SQL 24 KB base envelope.
 const fixed={gameRules:plan.game.rules,approvedFinalContract:plan.finalContract,preview:{checks},approvedScopeHash:'x'.repeat(64)};
 return {requiredCharacters:size(fixed)+5000,maximumCharacters:ASSESSMENT_BASE_LIMIT};
}
export function validateGameAssessmentCapacity(plan:ProjectPlan){
 const capacity=gameAssessmentCapacity(plan);
 if(capacity&&capacity.requiredCharacters>capacity.maximumCharacters)throw Error(`Game specification exceeds the final assessment evidence capacity: ${capacity.requiredCharacters} characters required, maximum ${capacity.maximumCharacters}. Compact rule descriptions and consolidate repeated browser setup before scope approval; preserve every original requirement.`);
}
export function projectAssessmentEvidence(p:Project,history:Array<{phase:string;index:number;status:string;head?:unknown}>,outcome:Record<string,unknown>|null,visualAcceptance?:unknown){
 if(!p.spec)throw Error('Approved project specification is unavailable for assessment');
 if(p.spec.game&&!p.spec.game.rules)throw Error('Saved game contract is missing its approved rules');
 const v=outcome?.verification as Record<string,unknown>|undefined;
 const files=(Array.isArray(v?.changedFiles)?v.changedFiles:[]) as Array<Record<string,unknown>>;
 const proof=v?{
  head:outcome?.head,taskId:outcome?.taskId,
  verification:{pullRequest:v.pullRequest,observedHeadSha:v.observedHeadSha,testedHeadSha:v.testedHeadSha,reviewedHeadSha:v.reviewedHeadSha,baseSha:v.baseSha,
   ...(v.reviewSettlement?{reviewSettlement:v.reviewSettlement,sourceTreeSha:v.sourceTreeSha,validation:v.validation}:{}),
   projectAcceptance:v.projectAcceptance,...(v.visualReview?{visualReview:v.visualReview}:{}),changedFileCount:files.length,changedFiles:[] as Record<string,unknown>[],omittedFileCount:0,
   sourceNote:v.reviewSettlement
    ?'Bounded actual source excerpts. The immutable candidate identifies the complete Git diff; the authenticated review settlement and original failed workflow receipt are recorded with the saved task. The settlement accepts the technical review without representing the failed workflow as successful. Missing excerpts are not missing implementation.'
    :'Bounded actual source excerpts; the complete independently reviewed diff and original receipts remain on the saved PR/task. Missing excerpts are not missing implementation.'}
 }:null;
 const result={milestones:history,approvedFinalContract:p.spec.finalContract,approvedScopeHash:p.approved_hash,finalIntegratedEvidence:proof,preview:p.preview,...(visualAcceptance?{visualAcceptance}:{}),...(p.spec.game?{gameRules:p.spec.game.rules}:{})};
 const review=v?.visualReview as Record<string,unknown>|undefined;
 if(size(result)>ASSESSMENT_BASE_LIMIT&&p.approved_hash&&p.verified_sha&&proof&&typeof proof.taskId==='string'&&
    proof.head===p.verified_sha&&review?.projectId===p.id&&review.headSha===proof.head&&review.contractHash===digest(p.spec.finalContract)&&
    review.passed===true&&Array.isArray(review.profiles)&&review.profiles.length===6){
  const visualReviewRef:ReviewRef={projectId:p.id,scopeHash:p.approved_hash,taskId:proof.taskId,head:p.verified_sha,reviewSha256:digest(review)};
  delete proof.verification.visualReview;
  Object.assign(result,{visualReviewRef});
 }
 // After many runs, the newest one of each phase and milestone stands for the earlier ones. They stay saved.
 if(size(result)>ASSESSMENT_BASE_LIMIT){
  const newest=history.filter((run,index)=>!history.slice(index+1).some(later=>later.phase===run.phase&&later.index===run.index));
  if(newest.length<history.length)Object.assign(result,{milestones:newest,earlierRunsNotShown:history.length-newest.length});
 }
 // The deployed page passed the checks of the pull request again. Without room for both lists, the one of the page stands for
 // both. The database compares the receipt of a retained review settlement, so that one stays whole.
 type Checks={checks?:Array<{name:string;passed:boolean}>}|undefined;
 const tested=v?.projectAcceptance as Checks,deployed=(p.preview?.browserAcceptance as Checks)?.checks;
 const once=`All ${tested?.checks?.length} checks of approvedFinalContract passed on the pull request. preview.browserAcceptance.checks names each of them as it passed again on the deployed page; the list of the pull request stays saved with its task.`;
 if(size(result)>ASSESSMENT_LIMIT&&proof&&!v?.reviewSettlement&&tested?.checks&&size(tested.checks)>size(once)&&
    tested.checks.every((check,index)=>check.passed&&deployed?.[index]?.passed&&check.name===deployed[index].name))
  proof.verification.projectAcceptance={...tested,checks:once};
 // The stop that follows states both numbers.
 const chars=size(result);
 if(chars>ASSESSMENT_LIMIT)throw Object.assign(Error('Saved project receipts exceed the pre-approved assessment envelope; preserve them for diagnosis rather than truncate rules or browser evidence'),{chars,limit:ASSESSMENT_LIMIT});
 if(proof)for(const file of files){
  const compact={path:file.path,status:file.status,additions:file.additions,deletions:file.deletions,...(typeof file.patch==='string'?{patch:file.patch}:{patchUnavailable:true})};
  proof.verification.changedFiles.push(compact);
  if(size(result)>ASSESSMENT_LIMIT){
   proof.verification.changedFiles.pop();
   proof.verification.changedFiles.push({path:file.path,status:file.status,patchUnavailable:true});
   if(size(result)>ASSESSMENT_LIMIT){proof.verification.changedFiles.pop();proof.verification.omittedFileCount++;}
  }
 }
 return result;
}
