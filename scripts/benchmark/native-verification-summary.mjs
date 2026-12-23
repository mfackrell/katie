// Credential-free reading of the trusted verifier's structured result
// (kind "project-verification") and the bounded texts derived from it for the
// repair worker, the independent reviewer, the typed stop and the job log.
// Nothing here decides whether a candidate passed: the verifier's exit status
// stays authoritative, and an unreadable structured result only removes detail.
import {createHash} from 'node:crypto';
import {readFileSync,statSync} from 'node:fs';
import {NATIVE_RUN_POLICY} from './native-run-policy.mjs';

const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']'
 :value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value??null);
const sha256=text=>createHash('sha256').update(text).digest('hex');
const isObject=value=>Boolean(value)&&typeof value==='object'&&!Array.isArray(value);
const stageId=value=>typeof value==='string'&&/^[a-z][a-z0-9-]{0,39}$/.test(value);
const STATUSES=['passed','failed','inconclusive','skipped','diagnostic'];
// Fields of one verifier failure that are kept, in the order they are printed. `evidence` holds what was measured in this
// run, such as times: it is shown, and it never decides whether two failures are the same one.
const FAILURE_FIELDS=['scenario','step','action','selector','file','line','column','code','task','element','profiles','attribution','message','detail','evidence'];

const accepts=(value,headSha)=>isObject(value)&&value.version===1&&value.kind==='project-verification'&&
 typeof value.passed==='boolean'&&Array.isArray(value.stages)&&(!headSha||value.headSha===headSha);

// The last complete JSON object in `text` that carries the result kind. The
// verifier prints it as one delimited block; the delimiter itself is not relied on.
function lastResultObject(text,headSha){
 const marker='"project-verification"';
 let from=text.length;
 for(let attempt=0;attempt<8;attempt++){
  const at=text.lastIndexOf(marker,from);
  if(at<0)return null;
  // Candidate object starts: every "{" before the marker, nearest first.
  let start=at;
  for(let tries=0;tries<64;tries++){
   start=text.lastIndexOf('{',start-1);
   if(start<0)break;
   const end=objectEnd(text,start);
   if(end>at){
    try{const value=JSON.parse(text.slice(start,end));if(accepts(value,headSha))return value;}catch{/* not this brace */}
   }
  }
  from=at-1;
  if(from<0)return null;
 }
 return null;
}
// Index just past the object that opens at `start`, honouring JSON strings; -1 when it never closes.
function objectEnd(text,start){
 let depth=0,inString=false;
 for(let i=start;i<text.length;i++){
  const c=text[i];
  if(inString){if(c==='\\')i++;else if(c==='"')inString=false;continue;}
  if(c==='"')inString=true;
  else if(c==='{'||c==='[')depth++;
  else if(c==='}'||c===']'){depth--;if(depth===0)return i+1;}
 }
 return -1;
}

// files: candidate result files written by the verifier (first readable and
// valid one wins); output: its standard output as the fallback. headSha binds
// the result to the candidate that was verified. Returns the parsed result or null.
export function readVerificationResult({files=[],output='',headSha=null,policy=NATIVE_RUN_POLICY}={}){
 for(const file of files){
  try{
   if(statSync(file).size>policy.verificationFileBytesLimit)continue;
   const value=JSON.parse(readFileSync(file,'utf8'));
   if(accepts(value,headSha))return value;
  }catch{/* absent or unreadable: try the next source */}
 }
 return typeof output==='string'&&output?lastResultObject(output.slice(-policy.verificationFileBytesLimit),headSha):null;
}

// Bounded copy that is kept in evidence and given to workers. `sanitize`
// removes credentials and control characters from every retained text.
export function boundVerificationResult(result,{sanitize=text=>text,policy=NATIVE_RUN_POLICY}={}){
 if(!accepts(result,null))return null;
 const limit=policy.structuredFailureTextLimit;
 const text=(value,max=limit)=>{
  const raw=typeof value==='string'?value:value===undefined?'':JSON.stringify(value)??'';
  const clean=String(sanitize(raw)??'');
  return clean.length>max?clean.slice(0,Math.max(0,max-1))+'…':clean;
 };
 const failure=value=>{
  if(!isObject(value))return {message:text(value)};
  const kept={};
  for(const field of FAILURE_FIELDS){
   if(value[field]===undefined||value[field]===null)continue;
   if(field==='profiles'){if(Array.isArray(value.profiles))kept.profiles=value.profiles.filter(p=>typeof p==='string').slice(0,12).map(p=>text(p,60));continue;}
   kept[field]=['line','column'].includes(field)&&Number.isSafeInteger(value[field])?value[field]:
    field==='step'&&Number.isSafeInteger(value.step)?value.step:text(value[field]);
  }
  if(isObject(value.difference))kept.difference={path:text(value.difference.path,200),expected:text(value.difference.expected),actual:text(value.difference.actual)};
  return kept;
 };
 const stages=result.stages.filter(stage=>isObject(stage)&&stageId(stage.id)&&STATUSES.includes(stage.status)).slice(0,16).map(stage=>{
  const all=Array.isArray(stage.failures)?stage.failures:[];
  const declared=Number.isSafeInteger(stage.failureCount)&&stage.failureCount>=all.length?stage.failureCount:
   Number.isSafeInteger(stage.total)&&stage.total>=all.length?stage.total:all.length;
  // The verifier states in `detail` why a stage failed, was skipped or stayed inconclusive
  // (`reason` is read the same way). It is the only description some stages have, so it is
  // kept whole: without it a repair is told that a stage failed and nothing else.
  const stated=stage.reason??(stage.status==='passed'?undefined:stage.detail);
  const why=typeof stated==='string'&&stated.trim()?text(stated.trim(),policy.structuredStageDetailLimit):'';
  return {id:stage.id,status:stage.status,...(Number.isFinite(stage.seconds)&&stage.seconds>=0?{seconds:Math.round(stage.seconds)}:{}),
   ...(why?{reason:why}:{}),failureCount:declared,failures:all.slice(0,policy.structuredFailuresPerStage).map(failure)};
 });
 const bounded={version:1,passed:result.passed,headSha:/^[a-f0-9]{40}$/.test(result.headSha??'')?result.headSha:null,stages,
  platformFindings:(Array.isArray(result.platformFindings)?result.platformFindings:[]).filter(isObject).slice(0,policy.structuredPlatformFindingsLimit).map(finding=>({
   code:text(finding.code,120),element:text(finding.element,240),detail:text(finding.detail),
   profiles:(Array.isArray(finding.profiles)?finding.profiles:[]).filter(p=>typeof p==='string').slice(0,12).map(p=>text(p,60))})),
  summary:text(result.summary,policy.structuredSummaryLimit)};
 // Keep the whole document inside its byte bound: the last failures of the
 // longest stage go first, their count stays in failureCount.
 while(Buffer.byteLength(JSON.stringify(bounded))>policy.structuredBytesLimit){
  const longest=bounded.stages.reduce((a,b)=>b.failures.length>(a?.failures.length??0)?b:a,null);
  if(longest?.failures.length)longest.failures.pop();
  else if(bounded.platformFindings.length)bounded.platformFindings.pop();
  else{bounded.summary=bounded.summary.slice(0,Math.floor(bounded.summary.length/2));if(!bounded.summary)break;}
 }
 return bounded;
}

const structuredOf=verification=>isObject(verification?.structured)&&Array.isArray(verification.structured.stages)?verification.structured:null;
const failedStagesOf=structured=>structured.stages.filter(stage=>stage.status==='failed');

const openStagesOf=structured=>structured.stages.filter(stage=>stage.status==='inconclusive');
// True when the verifier could not reach a conclusion about the candidate
// (its own infrastructure failed): a typed stop, never repair input. A stage that
// failed is a conclusion, also beside one that stayed open: it is repaired now, and
// the next verification looks at every stage again. The runs outside a delivery plan
// (`anyOpenStage`) keep the rule they had: one open stage, and nothing is concluded.
export function verificationInconclusive(verification,{anyOpenStage=false}={}){
 if(!verification||typeof verification!=='object')return false;
 const structured=structuredOf(verification);
 return structured?openStagesOf(structured).length>0&&(anyOpenStage||!failedStagesOf(structured).length):verification.inconclusive===true;
}
// Which stages stayed open and why, for the text of that stop.
export function verificationOpenStages(verification){
 const structured=structuredOf(verification);
 return structured?openStagesOf(structured).map(stage=>stage.id+(stage.reason?': '+stage.reason:'')).join('; '):'';
}

// Small facts kept in the checkpoint record itself (the remaining-work
// estimate reads them): which stages failed and how many failures they reported.
export function verificationFacts(structured){
 if(!isObject(structured)||!Array.isArray(structured.stages))return {};
 const failed=failedStagesOf(structured);
 return {failedStages:failed.map(stage=>stage.id).slice(0,NATIVE_RUN_POLICY.stopFailedStagesLimit),
  failures:failed.reduce((sum,stage)=>sum+Math.max(stage.failureCount??0,stage.failures?.length??0,1),0)};
}

// What "the same failure" means for no-progress detection. Structured failures
// are deterministic; a raw log is used only when nothing structured exists.
export function verificationFailureIdentity(verification){
 if(!verification||verification.passed)return null;
 const structured=structuredOf(verification);
 if(!structured)return verification.detail;
 return sha256(canonical(failedStagesOf(structured).map(stage=>({id:stage.id,reason:stage.reason??null,failureCount:stage.failureCount??null,failures:(stage.failures??[]).map(({evidence,...failure})=>failure)}))));
}

const clip=(text,limit)=>text.length>limit?text.slice(0,Math.max(0,limit-40)).trimEnd()+'\n[truncated to the size bound]':text;
const tail=(text,limit)=>text.length>limit?'[earlier output omitted]\n'+text.slice(-(limit-24)):text;
const short=head=>/^[a-f0-9]{40}$/.test(head??'')?' (candidate '+head.slice(0,12)+')':'';

function failureLine(stage,failure){
 const parts=[];
 if(failure.file)parts.push(failure.file+(failure.line!==undefined?':'+failure.line+(failure.column!==undefined?':'+failure.column:''):''));
 if(failure.code)parts.push('['+failure.code+']');
 if(failure.task)parts.push('task '+failure.task);
 if(failure.scenario!==undefined)parts.push('scenario '+JSON.stringify(failure.scenario));
 if(failure.step!==undefined)parts.push('step '+failure.step);
 if(failure.action)parts.push('action '+failure.action);
 if(failure.selector)parts.push('selector '+failure.selector);
 if(failure.element)parts.push('element '+failure.element);
 if(failure.difference)parts.push('at '+(failure.difference.path||'(root)')+' expected '+failure.difference.expected+' but actual '+failure.difference.actual);
 if(failure.message)parts.push(failure.message);
 if(failure.detail)parts.push(failure.detail);
 if(failure.profiles?.length)parts.push('(profiles: '+failure.profiles.join(', ')+')');
 if(failure.evidence)parts.push('evidence: '+failure.evidence);
 return ' - '+(parts.join(' — ')||'failure in stage '+stage.id);
}
// The same visual issue on several capture profiles is one finding.
function grouped(failures){
 const groups=new Map();
 for(const failure of failures){
  const {profiles,evidence,...rest}=failure,key=canonical(rest);
  const group=groups.get(key)??{...rest,...(evidence===undefined?{}:{evidence}),profiles:[]};
  for(const profile of profiles??[])if(!group.profiles.includes(profile))group.profiles.push(profile);
  groups.set(key,group);
 }
 return [...groups.values()];
}
const platformLines=findings=>grouped(findings).map(finding=>' - ['+finding.code+'] '+finding.element+' — '+finding.detail+(finding.profiles?.length?' (profiles: '+finding.profiles.join(', ')+')':''));
const stageList=structured=>structured.stages.map(stage=>stage.id+' '+stage.status).join(', ');
// A failed stage with everything that failed in it.
const stageLines=stage=>['Stage '+stage.id+' FAILED'+(stage.reason?': '+stage.reason:stage.failures.length?'':' (the verifier gave no detail for this stage)')+(stage.failureCount>stage.failures.length&&stage.failures.length?' ('+stage.failureCount+' failures, first '+stage.failures.length+' listed)':''),
 ...grouped(stage.failures).map(failure=>failureLine(stage,failure))];
// The same in the little room of a stop: each failed stage has an equal part of it, so none is left out.
function stopText(structured,limit){
 const stages='Stages: '+stageList(structured)+'.',failed=failedStagesOf(structured),part=Math.floor((limit-stages.length)/failed.length)-1;
 return [stages,...failed.map(stage=>clip(stageLines(stage).join('\n'),part))].join('\n');
}

// Every failed stage has its share of the room, and what one does not need goes to the others: many failures of the suite
// must not hide what the browser has found. The first line of a stage says why it failed; what has no room is counted.
function fitted(blocks,room){
 const size=lines=>lines.reduce((sum,line)=>sum+line.length+1,0),kept=new Map();
 for(const [index,lines] of [...blocks].sort((a,b)=>size(a)-size(b)).entries()){
  const share=Math.floor(room/(blocks.length-index)),own=[...lines];
  if(size(own)>share){
   while(own.length>1&&size(own)>share-80)own.pop();
   own.push(' - and '+(lines.length-own.length)+' more of stage '+lines.stage+' that this text has no room for');
  }
  kept.set(lines,own);room-=size(own);
 }
 return blocks.flatMap(lines=>kept.get(lines));
}

// Whole structured verification for the repair worker, bounded in size.
export function verificationRepairText(verification,policy=NATIVE_RUN_POLICY){
 if(!verification)return 'no result is available';
 const structured=structuredOf(verification),head=short(verification.head);
 if(!structured){
  const detail=String(verification.detail??'');
  return clip((verification.passed?'PASSED':'FAILED')+head+'.'+(detail.trim()?' Verifier output (most recent last):\n'+tail(detail,policy.repairFindingsLimit-200):''),policy.repairFindingsLimit);
 }
 const lines=[(structured.passed?'PASSED':'FAILED')+head+'. Stages: '+stageList(structured)+'.'];
 if(structured.summary)lines.push('Summary (most actionable first):',structured.summary);
 const blocks=failedStagesOf(structured).map(stage=>Object.assign(stageLines(stage),{stage:stage.id})),others=[];
 for(const [status,said] of [['skipped','Stages not run: '],['inconclusive','Stages without a result, for reasons that are not in this candidate: ']]){
  const stages=structured.stages.filter(stage=>stage.status===status);
  if(stages.length)others.push(said+stages.map(stage=>stage.id+(stage.reason?' ('+stage.reason+')':'')).join('; ')+'. They are checked again after the repair.');
 }
 lines.push(...fitted(blocks,policy.repairFindingsLimit-[...lines,...others].reduce((sum,line)=>sum+line.length+1,0)),...others);
 if(structured.platformFindings.length)lines.push('Platform findings — NOT defects of this project and NOT yours to fix; do not change project files because of them:',...platformLines(structured.platformFindings));
 return clip(lines.join('\n'),policy.repairFindingsLimit);
}

// What an independent reviewer is told about the deterministic result,
// including which findings are excused because they belong to the platform.
export function verificationReviewText(verification,policy=NATIVE_RUN_POLICY){
 if(!verification)return 'no result is available';
 const structured=structuredOf(verification),head=short(verification.head);
 if(!structured){
  const detail=String(verification.detail??'');
  return clip((verification.passed?'PASSED':'FAILED')+head+'.'+(detail.trim()?' Verifier output (most recent last):\n'+tail(detail,policy.reviewFindingsLimit-200):''),policy.reviewFindingsLimit);
 }
 const lines=[(structured.passed?'PASSED':'FAILED')+head+'. Stages: '+stageList(structured)+'.'];
 if(!structured.passed&&structured.summary)lines.push('Summary:',structured.summary);
 lines.push(structured.platformFindings.length
  ?'Excused platform findings — they belong to the shared platform or the capture environment, were not caused by this candidate and are NOT a reason to request changes:'
  :'Excused platform findings: none.',...platformLines(structured.platformFindings));
 return clip(lines.join('\n'),policy.reviewFindingsLimit);
}

// Bounded verification part of a typed stop: what the run has shown. It is all that a plan returned for this run is told, so it
// names what failed. When every check passes and the review of this candidate still refuses, it is what the review demands.
export function verificationStopSummary(verification,policy=NATIVE_RUN_POLICY,review=null){
 if(!verification||typeof verification.passed!=='boolean'||verification.pending===true)return undefined;
 const structured=structuredOf(verification),facts=structured?verificationFacts(structured):{};
 const refused=verification.passed&&review?.verdict==='changes_requested'&&review.reviewedHeadSha===verification.head;
 const seen=(review?.visualEvidence?.profiles??[]).filter(profile=>!profile.passed).map(profile=>'Visual '+profile.id+': '+profile.findings);
 const summary=refused?['Independent review: '+review.findings,...seen].join('\n'):structured?structured.summary||stopText(structured,policy.stopSummaryLimit):String(verification.detail??'').slice(-policy.stopSummaryLimit);
 return {head:verification.head??null,passed:verification.passed,failedStages:facts.failedStages??verification.failedStages??[],
  failures:facts.failures??verification.failures??0,summary};
}

// End of the verifier's own summary for the job log.
export function verificationLogTail(verification,policy=NATIVE_RUN_POLICY){
 const text=verificationRepairText(verification,{...policy,repairFindingsLimit:Math.max(policy.repairFindingsLimit,policy.verificationLogTailLimit)});
 return text.length>policy.verificationLogTailLimit?text.slice(-policy.verificationLogTailLimit):text;
}
