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
// Fields of one verifier failure that are kept, in the order they are printed.
const FAILURE_FIELDS=['scenario','step','action','selector','file','line','column','code','task','element','profiles','attribution','message','detail'];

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

// ---- The underlying causes of a failure, and how often each was repaired in vain ----
// A cause is what is wrong with what: the element (or file) and the kind of defect. How many profiles, cells or pixels
// report it, in which words and in which stage, says nothing about the cause, so none of that is part of it. `size` is how
// much of the product it breaks: the scenarios of a page, otherwise the places that report it.
export const plainWords=value=>String(value??'').toLowerCase().replace(/[0-9a-f]{7,64}/g,'#').replace(/\d+/g,'#').replace(/\s+/g,' ').trim();
const UNREACHED=new Set(['covered-control','unreachable-target','clipped-control','horizontal-overflow']);
function pageCause(failure){
 const selector=String(failure.selector??''),element=String(failure.element??'');
 const subject=/#[A-Za-z][\w-]*/.exec(selector)?.[0]??/^#[A-Za-z][\w-]*/.exec(element)?.[0]??plainWords(element||selector||(failure.action??'')+' '+(failure.message??'')).slice(0,100);
 const code=String(failure.code??'');
 return [subject,UNREACHED.has(code)?'cannot be reached':code==='control-size'?'is too small':/-limit$/.test(code)?code:'cannot be seen or used'];
}
// The first error that a log without a list of failures names; npm and the bundler print warnings before it.
const loggedError=text=>/(?:[\w./-]+\.\w+\s+\d+:\d+\s+)?\bError\b:?[^\n]{0,100}/.exec(String(text??''))?.[0]??String(text??'').slice(-120);
const causeOf=(subject,defect,said)=>{const key=subject+' '+defect;return {id:sha256(key).slice(0,16),subject:plainWords(subject),label:key.slice(0,120),said:String(said??'').replace(/\s+/g,' ').trim().slice(0,200),size:1};};
function failureCause(stage,failure){
 const said=failure.detail||failure.message||'';
 if(failure.selector||failure.element||failure.profiles||['browser','visual'].includes(stage.id))return causeOf(...pageCause(failure),said);
 const at=failure.file??failure.scenario??stage.id;
 return causeOf(String(at),[failure.code,failure.task,plainWords(failure.message??failure.detail).slice(0,80)].filter(Boolean).join(' ')||'fails',said);
}
const rejected=said=>causeOf('the independent review','rejects the work',said),REJECTED=rejected('').id;
// What is wrong with a candidate: [{id,label,said,size}], each cause once. `review` is the review of the same candidate.
export function candidateCauses(verification,review=null){
 const causes=new Map(),places=new Map();
 const add=(cause,failure)=>{
  if(!causes.has(cause.id)){causes.set(cause.id,cause);places.set(cause.id,new Set());}
  const known=places.get(cause.id);
  for(const place of failure?.scenario?String(failure.scenario).split(', '):failure?.file?[failure.file+':'+failure.line+':'+failure.column]:[])known.add(place);
  causes.get(cause.id).size=Math.max(1,known.size);
 };
 if(verification&&!verification.passed){
  const structured=structuredOf(verification);
  if(!structured)add(causeOf('verification',plainWords(loggedError(verification.detail)),verification.detail));
  else for(const stage of failedStagesOf(structured)){
   for(const failure of stage.failures??[])add(failureCause(stage,failure),failure);
   if(!stage.failures?.length)add(causeOf(stage.id,plainWords(loggedError(stage.reason))||'fails',stage.reason));
  }
 }else if(review&&review.verdict!=='pass'){
  // Only the reviewer can tell whether a finding is the earlier one. It says so (STILL OPEN); other words alone do not.
  const open=String(review.findings??'').split('\n').find(line=>/\bSTILL OPEN:/.test(line));
  add({...rejected(open??review.findings),...(open?{}:{repeated:false})});
 }
 return [...causes.values()];
}
const skippedStages=verification=>(structuredOf(verification)?.stages??[]).some(stage=>stage.status==='skipped'||stage.status==='inconclusive');
// How often each cause was repaired in vain, from the recorded repairs of the project in their order. The record is the
// only memory: a new run, plan, assignment or mission reads it and can neither shorten nor restart it. A cause counts
// when the repair was told of it and it is still there, or when it returns after a repair had removed it. A repair after
// which it breaks less than ever before was not in vain. What a verification did not look at (a stage that could not run)
// counts neither way. A review that passes has settled every finding before it: the next one starts anew.
export function repairsInVain(iterations){
 const known=new Map();let last=null;
 // A review that names no earlier finding as still open found something else: the first such answer
 // counts as no failure, every further one does, because a review that always finds something new must end as well.
 for(const entry of Array.isArray(iterations)?iterations:[]){
  const after=entry.causes??candidateCauses(entry.verification,entry.review);
  const told=new Map((entry.before?.causes??last??[]).map(({id,size})=>[id,size??1])),found=new Map(after.map(cause=>[cause.id,cause]));
  for(const [id,size] of told)if(!known.has(id))known.set(id,{failed:0,gone:false,others:0,least:size,attempts:[]});
  for(const [id,cause] of known){
   const now=found.get(id);
   if(!now){if(!skippedStages(entry.verification))cause.gone=true;continue;}
   if(!told.has(id)&&!cause.gone)continue;
   const returned=cause.gone,less=(now.size??1)<cause.least;
   cause.gone=false;cause.least=Math.min(cause.least,now.size??1);
   if(less&&!returned)continue;
   if(now.repeated===false&&!cause.others++)continue;
   cause.failed++;
   cause.attempts.push({head:entry.candidateHead??null,approach:String(entry.approach??''),change:String(entry.change??'')});
  }
  if(entry.review?.verdict==='pass')known.delete(REJECTED);
  last=after;
 }
 return known;
}
// What the next repair is told about the repairs that did not solve one of its problems.
export function earlierRepairsText(causes,known,policy=NATIVE_RUN_POLICY){
 const open=causes.filter(cause=>known.get(cause.id)?.failed);
 if(!open.length)return '';
 const attempts=new Map();
 for(const cause of open)for(const attempt of known.get(cause.id).attempts){
  const entry=attempts.get(attempt.head)??{...attempt,causes:[]};entry.causes.push(cause.label);attempts.set(attempt.head,entry);
 }
 const room=Math.floor(policy.earlierRepairsLimit/attempts.size);
 return clip(['PROBLEMS THAT AN EARLIER REPAIR DID NOT SOLVE. This is the last repair of them. First find out why the earlier one failed, then take a materially different approach, not a variation of it:',
  ...[...attempts.values()].map(({head,approach,change,causes:unsolved})=>clip(' - Repair '+(head?head.slice(0,12):'(unknown)')+' did not solve: '+unsolved.slice(0,8).join('; ')+'.'
   +(approach?'\n   Its report: '+approach:'')+(change?'\n   Its change:\n'+change:''),room))].join('\n'),policy.earlierRepairsLimit);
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
 return ' - '+(parts.join(' — ')||'failure in stage '+stage.id);
}
// The same visual issue on several capture profiles is one finding.
function grouped(failures){
 const groups=new Map();
 for(const failure of failures){
  const {profiles,...rest}=failure,key=canonical(rest);
  const group=groups.get(key)??{...rest,profiles:[]};
  for(const profile of profiles??[])if(!group.profiles.includes(profile))group.profiles.push(profile);
  groups.set(key,group);
 }
 return [...groups.values()];
}
const platformLines=findings=>grouped(findings).map(finding=>' - ['+finding.code+'] '+finding.element+' — '+finding.detail+(finding.profiles?.length?' (profiles: '+finding.profiles.join(', ')+')':''));
const stageList=structured=>structured.stages.map(stage=>stage.id+' '+stage.status).join(', ');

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
 const blocks=failedStagesOf(structured).map(stage=>Object.assign([
  'Stage '+stage.id+' FAILED'+(stage.reason?': '+stage.reason:stage.failures.length?'':' (the verifier gave no detail for this stage)')+(stage.failureCount>stage.failures.length&&stage.failures.length?' ('+stage.failureCount+' failures, first '+stage.failures.length+' listed)':''),
  ...grouped(stage.failures).map(failure=>failureLine(stage,failure))],{stage:stage.id})),others=[];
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

// Bounded verification part of a typed stop.
export function verificationStopSummary(verification,policy=NATIVE_RUN_POLICY){
 if(!verification||typeof verification.passed!=='boolean'||verification.pending===true)return undefined;
 const structured=structuredOf(verification),facts=structured?verificationFacts(structured):{};
 const summary=structured?(structured.summary||'Stages: '+stageList(structured)):String(verification.detail??'').slice(-policy.stopSummaryLimit);
 return {head:verification.head??null,passed:verification.passed,failedStages:facts.failedStages??verification.failedStages??[],
  failures:facts.failures??verification.failures??0,summary};
}

// End of the verifier's own summary for the job log.
export function verificationLogTail(verification,policy=NATIVE_RUN_POLICY){
 const text=verificationRepairText(verification,{...policy,repairFindingsLimit:Math.max(policy.repairFindingsLimit,policy.verificationLogTailLimit)});
 return text.length>policy.verificationLogTailLimit?text.slice(-policy.verificationLogTailLimit):text;
}
