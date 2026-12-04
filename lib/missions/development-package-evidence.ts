import {createHash} from 'node:crypto';
import {browserContract,digest,gameSpecificationView,type ProjectPlan} from '@/lib/projects/contract';

const PACKAGE_MARKER='\nDIRECTOR WORK PACKAGE (within approved milestone):\n';
const row=(value:unknown):Record<string,unknown>|null=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;

// Native package objectives append PostgreSQL's jsonb text representation. Keep
// its original key order and spacing so this transport can restore every byte.
export function nativePackageJsonText(value:unknown):string{
 if(Array.isArray(value))return '['+value.map(nativePackageJsonText).join(', ')+']';
 if(value&&typeof value==='object')return '{'+Object.entries(value).map(([key,item])=>JSON.stringify(key)+': '+nativePackageJsonText(item)).join(', ')+'}';
 return JSON.stringify(value);
}

/** Unpack the native JSON string once and reference only identical browser
 * steps. The complete model contract, current receipts and unique findings stay
 * intact. Saved objectives/evidence are never changed by this request view. */
export function encodeDevelopmentPackageEvidence<T extends Record<string,unknown>>(input:T,phase:string|null|undefined):T|Record<string,unknown>{
 if(phase!=='development'||typeof input.objective!=='string'||Object.hasOwn(input,'developmentEvidenceEncoding'))return input;
 const objective=input.objective,at=objective.lastIndexOf(PACKAGE_MARKER);
 const evidence=row(input.projectEvidence),game=row(evidence?.gameContract),milestone=row(evidence?.approvedMilestone);
 if(at<0||!evidence||!game||!milestone||typeof evidence.approvedScopeHash!=='string')return input;
 const sourceText=objective.slice(0,at+PACKAGE_MARKER.length),raw=objective.slice(sourceText.length);
 let workPackage:Record<string,unknown>,contract:ProjectPlan['finalContract'];
 try{
  const parsed=row(JSON.parse(raw));
  if(!parsed||nativePackageJsonText(parsed)!==raw)return input;
  workPackage=parsed;
  contract=browserContract.parse(row(workPackage.milestone)?.contract);
  if(digest(contract)!==milestone.browserContractHash)return input;
 }catch{return input;}
 const acceptance=row(game.acceptance);
 if(!Array.isArray(acceptance?.scenarios))return input;
 const originalScenarios=acceptance.scenarios;
 if(originalScenarios.some(s=>{const scenario=row(s);return scenario&&Object.hasOwn(scenario,'stepsRef');}))return input;
 // Reuse the approved specification's exact-equality rule. Only the browser
 // anchor location differs; all model steps and unmatched browser steps remain.
 let projectedGame:ProjectPlan['game'];
 try{projectedGame=gameSpecificationView({game,finalContract:contract,milestones:[]} as unknown as ProjectPlan).game;}
 catch{return input;}
 if(!projectedGame)return input;
 const scenarios=projectedGame.acceptance.scenarios.map((scenario:Record<string,unknown>,index:number)=>{
  const original=row(originalScenarios[index]);
  return original&&Array.isArray(original.steps)&&typeof scenario.stepsRef==='string'&&!Object.hasOwn(scenario,'steps')
   ?{...scenario,stepsRef:`objective.workPackage.milestone.contract.scenarios[${contract.scenarios.findIndex(source=>source.name===scenario.id)}].steps`}
   :scenario;
 });
 const encoded={...input,
  objective:{sourceText,workPackage,sourceSha256:createHash('sha256').update(objective).digest('hex')},
  projectEvidence:{...evidence,gameContract:{...projectedGame,acceptance:{...projectedGame.acceptance,scenarios}}},
  developmentEvidenceEncoding:'Lossless: objective = sourceText + JSON(workPackage) with shown key order and comma-space/colon-space separators; verify sourceSha256. Browser stepsRef resolves identical steps in objective.workPackage.milestone.contract.',
 };
 return JSON.stringify(encoded).length<JSON.stringify(input).length?encoded:input;
}
