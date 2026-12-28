import {createHash} from 'node:crypto';
import {browserContract,digest,specificationView,type ProjectPlan} from '@/lib/projects/contract';
import {citedGame} from '@/lib/projects/game-evidence';

// How much of a change its reviewer sees in the saved evidence, code and tests together.
export const PATCH_EVIDENCE_BYTES=24_000;

const PACKAGE_MARKER='\nDIRECTOR WORK PACKAGE (within approved milestone):\n';
const row=(value:unknown):Record<string,unknown>|null=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;

// The durable SMART instruction stays byte-for-byte identical to SQL. Move
// repeated findings only in the inference view, and only on an exact match.
export function gameRevisionRequest(instruction:string,reviews:ReadonlyArray<{findings?:unknown}>){
 const findings=reviews.length===1?reviews[0].findings:null;
 return Array.isArray(findings)&&findings.length&&findings.every(x=>typeof x==='string')&&
  instruction==='Resolve these substantive independent findings: '+findings.join('\n')
  ?'Resolve every substantive independent finding in priorReviewFindings. Preserve the original requirements and evidence.'
  :instruction;
}

// Keep the full findings array. An exact "id: evidence" string already
// includes that check's evidence. Any distinct correction remains verbatim.
export function gameFailedChecks(checks:unknown,findings:unknown){
 if(!Array.isArray(checks))return [];
 return checks.filter(c=>c.passed===false).map(({id,evidence})=>{
  const index=Array.isArray(findings)&&typeof id==='string'&&typeof evidence==='string'?findings.indexOf(id+': '+evidence):-1;
  return index<0?{id,evidence}:{id,evidenceRef:`findings[${index}] after id+": "`};
 });
}

// Both the authenticated receipt and repository verification carry complete
// browser and visual results. Reference only exact copies for the same head.
function verifiedPackageRows(items:unknown,contractHash:string,verified:Set<number>){
 if(!Array.isArray(items))return items;
 return items.map((item,index)=>{
  const result=row(row(item)?.result),external=row(result?.external),receipt=row(external?.receipt),proof=row(result?.verification);
  const head=proof?.observedHeadSha;
  if(!result||!external||!receipt||!proof||receipt.outcome!=='READY'||proof.draft!==true||
   typeof head!=='string'||!/^[a-f0-9]{40}$/.test(head)||proof.testedHeadSha!==head||proof.reviewedHeadSha!==head||
   receipt.tested_head_sha!==head||receipt.reviewed_head_sha!==head||typeof proof.pullRequest!=='string'||
   receipt.pr_url!==proof.pullRequest||external.prUrl!==proof.pullRequest)return item;
  const copy={...receipt};
  for(const key of ['projectAcceptance','visualReview']){
   const value=row(proof[key]);
   if(!value||!row(receipt[key])||value.passed!==true||value.headSha!==head||value.contractHash!==contractHash||
    Object.hasOwn(receipt,key+'Ref')||digest(value)!==digest(receipt[key]))continue;
   delete copy[key];
   copy[key+'Ref']=`evidence[${index}].result.verification.${key}`;
  }
  if(receipt.projectAcceptance&&!copy.projectAcceptance&&!copy.visualReview&&
    !Object.hasOwn(receipt,'visualReviewRef')&&!Object.hasOwn(receipt,'projectAcceptanceRef')&&
    Boolean(proof.visualReview)===Boolean(receipt.visualReview))verified.add(index);
  return {...item,result:{...result,external:{...external,receipt:copy}}};
 });
}

// The development writer summarizes a verified PR. Only its optional source
// excerpts may move to immutable file references. The original saved job and
// independent review always retain the full patch strings, even on overflow.
function writerEvidence(input:Record<string,unknown>,limit:number,verified:Set<number>){
 let remaining=JSON.stringify(input).length-limit;
 if(remaining<=0||input.projectPhase!=='development'||!Array.isArray(input.evidence))return input;
 const evidence=input.evidence.map((item,index)=>{
  const result=row(row(item)?.result),proof=row(result?.verification);
  if(!verified.has(index)||!result||!proof||!Array.isArray(proof.changedFiles)||proof.changedFiles.length>100)return item;
  const files=proof.changedFiles.slice();
  const excerpts=files.flatMap((file,i)=>typeof file?.patch==='string'&&typeof file.path==='string'&&
    !Object.hasOwn(file,'patchRef')?[{i,patch:file.patch as string}]:[]);
  if(excerpts.reduce((bytes,x)=>bytes+Buffer.byteLength(x.patch),0)>PATCH_EVIDENCE_BYTES)return item;
  for(const {i,patch} of excerpts.sort((a,b)=>b.patch.length-a.patch.length)){
   if(remaining<=0)break;
   const replacement={...files[i],patchRef:{pullRequest:proof.pullRequest,headSha:proof.testedHeadSha,path:files[i].path,
    sha256:createHash('sha256').update(patch).digest('hex'),bytes:Buffer.byteLength(patch)}};
   delete replacement.patch;
   const saved=JSON.stringify(files[i]).length-JSON.stringify(replacement).length;
   if(saved>0){files[i]=replacement;remaining-=saved;}
  }
  return {...item,result:{...result,verification:{...proof,changedFiles:files}}};
 });
 const result={...input,evidence};
 if(remaining<=0)return result;
 // A long revision can still exceed the writer limit. Share only the
 // repeated field names of identically shaped model steps. The exact action,
 // ordered state values, browser contract and every finding stay inline.
 if(!verified.size||!Array.isArray(input.priorReviewFindings))return input;
 const project=row(input.projectEvidence),game=row(project?.gameContract),acceptance=row(game?.acceptance);
 if(!acceptance||!Array.isArray(acceptance.scenarios)||Object.hasOwn(acceptance,'modelStepColumns')||
    Object.hasOwn(acceptance,'expectedStateColumns'))return input;
 const models=acceptance.scenarios.filter(s=>s?.kind==='model');
 const state=row(models[0]?.steps?.[0]?.expectedState);
 if(!state)return input;
 const keys=Object.keys(state);
 for(const model of models){
  if(!Array.isArray(model.steps)||!model.steps.every((s:Record<string,unknown>)=>row(s)&&row(s.expectedState)&&
    JSON.stringify(Object.keys(s))==='["action","expectedState"]'&&
    JSON.stringify(Object.keys(s.expectedState as object))===JSON.stringify(keys)))return input;
 }
 const scenarios=acceptance.scenarios.map(s=>s.kind!=='model'?s:{...s,steps:s.steps.map((step:{action:unknown;expectedState:object})=>[step.action,Object.values(step.expectedState)])});
 const compact={...result,projectEvidence:{...project,gameContract:{...game,acceptance:{...acceptance,scenarios,
   modelStepColumns:['action','expectedState'],expectedStateColumns:keys}}}};
 return JSON.stringify(compact).length<=limit?compact:input;
}

// Native package objectives append PostgreSQL's jsonb text representation. Keep
// its original key order and spacing so this transport can restore every byte.
export function nativePackageJsonText(value:unknown):string{
 if(Array.isArray(value))return '['+value.map(nativePackageJsonText).join(', ')+']';
 if(value&&typeof value==='object')return '{'+Object.entries(value).map(([key,item])=>JSON.stringify(key)+': '+nativePackageJsonText(item)).join(', ')+'}';
 return JSON.stringify(value);
}

// A package can name its approved milestone by the hash of its browser contract
// instead of repeating it. Then the objective and the complete game contract
// stay verbatim, and only records the evidence holds twice are referenced.
function namedMilestoneEvidence<T extends Record<string,unknown>>(input:T,named:Record<string,unknown>,approved:Record<string,unknown>,writerLimit?:number):T|Record<string,unknown>{
 const contractHash=named.contractHash;
 if(typeof contractHash!=='string'||contractHash!==approved.browserContractHash||approved.index!==undefined&&named.index!==approved.index)return input;
 const verified=new Set<number>();
 const encoded={...input,evidence:verifiedPackageRows(input.evidence,contractHash,verified),
  developmentEvidenceEncoding:'A receipt field that ends in Ref stands for the identical record at that place of this evidence. The milestone of the director work package is projectEvidence.approvedMilestone; its contractHash is the SHA-256 of the canonical browser contract of that milestone.',
 };
 const view=writerLimit===undefined?encoded:writerEvidence(encoded,writerLimit,verified);
 return JSON.stringify(view).length<JSON.stringify(input).length?view:input;
}

// A large plan can exceed the request for the report on its own. Only then that request shows the game without the steps of
// its engine scenarios, where that does not fit without those of its browser scenarios as well, and at last only its
// citation. A project without a game leaves out the steps of its browser contract. The independent review always shows the
// complete plan.
const SHORTER_GAME='This request has no room for the complete approved game, so gameContract leaves out steps of its scenarios, or everything but its hash. The receipts in evidence state what was executed and verified against the complete game, and the independent reviewer reads all of it.';
const SHORTER_CONTRACT='This request has no room for the complete browser contract, so it leaves out the steps of its scenarios. The receipts in evidence state what was executed and verified against the complete contract, and the independent reviewer reads all of it.';
export const stepsNotShown=<T extends {steps:unknown[]}>(scenario:T)=>({...scenario,steps:scenario.steps.length+' steps, not shown'});
const withSteps=(scenarios:unknown):scenarios is Array<{kind?:string;steps:unknown[]}>=>Array.isArray(scenarios)&&scenarios.every(scenario=>Array.isArray(row(scenario)?.steps));
function shorterPlans(project:Record<string,unknown>|null):Record<string,unknown>[]{
 const milestone=row(project?.approvedMilestone),contract=row(milestone?.browserContract);
 if(contract&&withSteps(contract.scenarios))return [{...project,approvedMilestone:{...milestone,browserContract:{...contract,scenarios:contract.scenarios.map(stepsNotShown)},browserContractNote:SHORTER_CONTRACT}}];
 const game=row(project?.gameContract),acceptance=row(game?.acceptance),scenarios=acceptance?.scenarios;
 if(!withSteps(scenarios))return [];
 const without=(kinds:string[])=>({...game,acceptance:{...acceptance,scenarios:scenarios.map(scenario=>kinds.includes(String(scenario.kind))?stepsNotShown(scenario):scenario)}});
 return [without(['model']),without(['model','browser']),citedGame(game)].map(gameContract=>({...project,gameContract,gameContractNote:SHORTER_GAME}));
}
// A request reads the saved visual review of the finished work beside receipts that may be measured without it. The request
// for the final report then leaves out, one after the other, the source excerpts, the steps of the browser contract and what
// the review says about each screen. The independent review always shows the complete receipts.
const SHORTER_RECEIPTS='This request has no room for the complete receipts, so it leaves out the source excerpts of the changed files, or the steps of the browser contract as well, or also the texts of the visual review. The receipts state what was executed, verified and reviewed, and the independent reviewer reads all of it.';
function shorterReceipts(project:Record<string,unknown>|null):Record<string,unknown>[]{
 const final=row(project?.finalIntegratedEvidence),proof=row(final?.verification),review=row(proof?.visualReview),contract=row(project?.approvedFinalContract);
 if(!Array.isArray(proof?.changedFiles))return [];
 const without=(verification:Record<string,unknown>,rest:Record<string,unknown>={})=>({...project,...rest,finalIntegratedEvidence:{...final,verification:{...proof,...verification}},receiptsNote:SHORTER_RECEIPTS});
 const changedFiles=proof.changedFiles.map(({patch,...file}:Record<string,unknown>)=>patch===undefined?file:{...file,patchUnavailable:true});
 const steps=contract&&withSteps(contract.scenarios)?{approvedFinalContract:{...contract,scenarios:contract.scenarios.map(stepsNotShown)}}:{};
 const visualReview=Array.isArray(review?.profiles)?{...review,profiles:review.profiles.map((screen:Record<string,unknown>)=>Object.fromEntries(Object.entries(screen).filter(([key])=>!['findings','comparison'].includes(key))))}:review;
 return [without({changedFiles}),without({changedFiles},steps),...(visualReview?[without({changedFiles,visualReview},steps)]:[])];
}
/** The evidence of a development or assessment request. A writer's request that does not fit its limit is built again shorter. */
export function encodeDevelopmentPackageEvidence<T extends Record<string,unknown>>(input:T,phase:string|null|undefined,writerLimit?:number):T|Record<string,unknown>{
 const fits=(view:unknown)=>writerLimit===undefined||JSON.stringify(view).length<=writerLimit,complete=packageEvidenceView(input,phase,writerLimit);
 const shorterEvidence=phase==='development'?shorterPlans:phase==='assessment'?shorterReceipts:()=>[];
 if(!fits(complete))for(const projectEvidence of shorterEvidence(row(input.projectEvidence))){
  const shorter=packageEvidenceView({...input,projectEvidence},phase,writerLimit);
  if(fits(shorter))return shorter;
 }
 return complete;
}

/** Unpack the native JSON string once and reference only identical browser
 * steps. The complete model contract, current receipts and unique findings stay
 * intact. Saved objectives/evidence are never changed by this request view.
 * A project without a game has no steps in its evidence but those of the milestone. */
function packageEvidenceView<T extends Record<string,unknown>>(input:T,phase:string|null|undefined,writerLimit?:number):T|Record<string,unknown>{
 if(phase!=='development'||typeof input.objective!=='string'||Object.hasOwn(input,'developmentEvidenceEncoding'))return input;
 const objective=input.objective,at=objective.lastIndexOf(PACKAGE_MARKER);
 const evidence=row(input.projectEvidence),game=row(evidence?.gameContract),milestone=row(evidence?.approvedMilestone);
 if(at<0||!evidence||!milestone||typeof evidence.approvedScopeHash!=='string')return input;
 const sourceText=objective.slice(0,at+PACKAGE_MARKER.length),raw=objective.slice(sourceText.length);
 let workPackage:Record<string,unknown>,contract:ProjectPlan['finalContract'];
 try{
  const parsed=row(JSON.parse(raw));
  if(!parsed||nativePackageJsonText(parsed)!==raw)return input;
  workPackage=parsed;
  const named=row(workPackage.milestone);
  if(named&&!Object.hasOwn(named,'contract'))return namedMilestoneEvidence(input,named,milestone,writerLimit);
  contract=browserContract.parse(named?.contract);
  if(digest(contract)!==milestone.browserContractHash)return input;
 }catch{return input;}
 const acceptance=row(game?.acceptance);
 if(!game||!Array.isArray(acceptance?.scenarios))return input;
 const originalScenarios=acceptance.scenarios;
 if(originalScenarios.some(s=>{const scenario=row(s);return scenario&&Object.hasOwn(scenario,'stepsRef');}))return input;
 // Reuse the approved specification's exact-equality rule. Only the browser
 // anchor location differs; all model steps and unmatched browser steps remain.
 let projectedGame:ProjectPlan['game'];
 try{projectedGame=specificationView({game,finalContract:contract,milestones:[]} as unknown as ProjectPlan).game;}
 catch{return input;}
 if(!projectedGame)return input;
 const scenarios=projectedGame.acceptance.scenarios.map((scenario:Record<string,unknown>,index:number)=>{
  const original=row(originalScenarios[index]);
  return original&&Array.isArray(original.steps)&&typeof scenario.stepsRef==='string'&&!Object.hasOwn(scenario,'steps')
   ?{...scenario,stepsRef:`objective.workPackage.milestone.contract.scenarios[${contract.scenarios.findIndex(source=>source.name===scenario.id)}].steps`}
   :scenario;
 });
 const verified=new Set<number>();
 const encoded={...input,
  ...(Array.isArray(input.evidence)?{evidence:verifiedPackageRows(input.evidence,digest(contract),verified)}:{}),
  objective:{sourceText,workPackage,sourceSha256:createHash('sha256').update(objective).digest('hex')},
  projectEvidence:{...evidence,gameContract:{...projectedGame,acceptance:{...projectedGame.acceptance,scenarios}}},
  developmentEvidenceEncoding:'Lossless: objective = sourceText + JSON(workPackage) with shown key order and comma-space/colon-space separators; verify sourceSha256. Browser stepsRef resolves identical steps in objective.workPackage.milestone.contract.',
 };
 if(JSON.stringify(encoded).length>=JSON.stringify(input).length)return input;
 return writerLimit===undefined?encoded:writerEvidence(encoded,writerLimit,verified);
}
