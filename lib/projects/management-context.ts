import {createHash} from 'node:crypto';
import {DEFAULT_MISSION_INPUT_LIMIT,PROJECT_MANAGEMENT_INPUT_LIMIT,lifecycleContextLimit,isPlanRevision} from '@/lib/missions/request-budget';
import {compactExceptionLedgerText} from './exception-ledger-text';
import {canonical} from './contract';

// Read-only, decision-scoped projection of the durable management ledger.
// The PostgreSQL source tables remain the authority: this view is never an approval.
export type ManagementRow=Record<string,unknown>;
export type ManagementNode=ManagementRow&{
 id:string;agent_id?:string;parent_id?:string|null;kind:string;
 management_level?:string;area?:string;status?:string;depth?:number;
};
export type AssignmentBinding={assignment_id:string;node_id:string;created_at?:string};
export type AssignmentStatus={id:string;status:string;updated_at?:string;mission_id?:string;job_key?:string};
export const MANAGEMENT_EVIDENCE_OVERFLOW='Required management decision evidence exceeds bounded context; do not omit current contracts, unresolved exceptions, or necessary assignment results.';
type Inputs={
 principalId:string;
 topology:ManagementNode[];
 scopedNodes:ManagementNode[];
 project:ManagementRow;
 executionTeam:ManagementRow[];
 exceptions:ManagementRow[];
 bindings:AssignmentBinding[];
 statuses:AssignmentStatus[];
 evidence:ManagementRow[];
 evidenceMissions?:ManagementRow[];
 plans:ManagementRow[];
 dependencies:ManagementRow[];
 scopeGrants:ManagementRow[];
 workerContracts:ManagementRow[];
 workPackages:ManagementRow[];
 workPackageAttempts:ManagementRow[];
 work:ManagementRow[];
 decisions?:ManagementRow[];
 pendingMissions?:ManagementRow[];
 // Missions under this decision (the management session's predecessor). Their
 // results are current whatever their status. Only a caller that states them
 // gets the last-resort representation below; without them the assembler
 // cannot tell history from the work being decided, and fails as before.
 currentMissionIds?:string[];
 // Lifecycle missions stopped only by their own window (project_org_mission_reopenable):
 // the manager's governed commissioning reopens them with a running mission's ceiling.
 reopenableMissionIds?:string[];
};

function required(condition:unknown,reason:string):asserts condition{
 if(!condition)throw Error('Required management evidence unavailable: '+reason);
}
function dependenciesCompleted(job:ManagementRow,statuses:AssignmentStatus[]):boolean{
 const dependencies=Array.isArray(job.dependencies)?job.dependencies:[];
 return dependencies.every(key=>statuses.some(s=>s.mission_id===job.mission_id&&s.job_key===key&&s.status==='completed'));
}
// A generated planning/review assignment has a generic local instruction. Its
// bound mission carries the actual phase, objective and immutable source data.
// Read these before asking its immediate manager to write a SMART contract.
export function pendingWorkerMissionIds(principalId:string,phase:unknown,bindings:AssignmentBinding[],evidence:ManagementRow[],nodes:ManagementNode[],statuses:AssignmentStatus[]):string[]{
 if(!['research','specification','assessment'].includes(String(phase)))return [];
 const direct=new Map(nodes.filter(n=>n.parent_id===principalId&&n.kind==='worker').map(n=>[n.id,n]));
 // A review behind an unfinished/failed composition cannot be commissioned.
 // Retain that assignment's identity, status and dependency in evidence, but
 // fetch its full mission source only when an assignment is dependency-ready.
 const selected=evidence.filter(e=>['queued','awaiting_approval'].includes(String(e.status))&&dependenciesCompleted(e,statuses)&&
  bindings.some(b=>b.assignment_id===e.id&&direct.has(b.node_id)));
 return [...new Set(selected.map(e=>{
  const binding=bindings.find(b=>b.assignment_id===e.id)!;
  required(e.agent_id===direct.get(binding.node_id)?.agent_id,'pending assignment worker mismatch '+String(e.id));
  required(typeof e.mission_id==='string'&&e.mission_id.length>0,'pending assignment mission '+String(e.id));
  return e.mission_id;
 }))].sort();
}
// Room kept for a SMART contract's own JSON text inside a context limit: the
// parent objective it must copy verbatim (measured), plus its other fields.
const SMART_CONTRACT_FIELD_CHARS=6000;
export function smartContractTextReserve(parentObjective:unknown):number{
 const copied=typeof parentObjective==='string'?Array.from(JSON.stringify(parentObjective)).length:0;
 return Math.ceil((copied+SMART_CONTRACT_FIELD_CHARS)/500)*500;
}
function sortedLatest<T extends ManagementRow>(rows:T[]):T[]{
 return [...rows].sort((a,b)=>String(b.created_at??b.updated_at??'').localeCompare(String(a.created_at??a.updated_at??''))||String(b.id??b.assignment_id??'').localeCompare(String(a.id??a.assignment_id??'')));
}
export function managementScope(topology:ManagementNode[],principalId:string){
 required(topology.length>0,'missing organization topology');
 const byId=new Map(topology.map(n=>[n.id,n]));
 required(byId.size===topology.length,'duplicate organization identity');
 const principal=byId.get(principalId);
 required(principal&&principal.kind!=='worker','missing management principal');
 const ancestorIds:string[]=[];
 const seen=new Set([principalId]);
 let parentId=principal.parent_id;
 while(parentId){
  required(!seen.has(parentId),'reporting cycle');
  seen.add(parentId);
  required(byId.has(parentId),'missing reporting ancestor');
  ancestorIds.push(parentId);
  parentId=byId.get(parentId)?.parent_id;
 }
 const direct=topology.filter(n=>n.parent_id===principalId);
 const contextIds=[principalId,...(principal.parent_id?[principal.parent_id]:[]),...direct.map(n=>n.id)];
 return {principal,directIds:direct.map(n=>n.id),ancestorIds,contextIds,decisionIds:[principalId,...direct.map(n=>n.id)]};
}

// Always load status for every binding before selecting a small set of full results.
// Pending assignments and the latest outcome of each immediate report are mandatory.
// Older completed/failed attempts stay in PostgreSQL and do not grow the prompt.
export function selectManagementEvidenceIds(bindings:AssignmentBinding[],statuses:AssignmentStatus[],decisionIds:string[]){
 const byStatus=new Map(statuses.map(s=>[s.id,s]));
 required(byStatus.size===statuses.length,'duplicate assignment status');
 for(const b of bindings)required(byStatus.has(b.assignment_id),'unreadable assignment status '+b.assignment_id);
 const selected=new Set<string>();
 const terminal=new Set(['completed','failed','blocked','stopped','cancelled','canceled']);
 for(const id of decisionIds){
  const history=[...bindings].filter(b=>b.node_id===id).sort((a,b)=>
   String(b.created_at??'').localeCompare(String(a.created_at??''))||
   b.assignment_id.localeCompare(a.assignment_id));
  for(const b of history){
   const status=byStatus.get(b.assignment_id)?.status;
   required(typeof status==='string'&&status.length>0,'missing assignment status');
   if(!terminal.has(status))selected.add(b.assignment_id);
  }
  // The assignments of one mission are created at one moment, so which of them is the latest is chance. A lead decides about
  // coded work by its coding assignment, and a finished planning step is not the result when the worker finished more of it.
  const complete=history.filter(b=>byStatus.get(b.assignment_id)?.status==='completed'),key=(b:AssignmentBinding)=>byStatus.get(b.assignment_id)?.job_key;
  const missionId=complete[0]&&byStatus.get(complete[0].assignment_id)?.mission_id,same=complete.filter(b=>missionId&&byStatus.get(b.assignment_id)?.mission_id===missionId);
  const latestComplete=same.find(b=>key(b)==='implement')??same.find(b=>key(b)!=='plan')??complete[0];
  const latestFailure=history.find(b=>['failed','blocked','stopped'].includes(byStatus.get(b.assignment_id)?.status??''));
  // Completed management decisions are already in the durable decision ledger.
  // A ready/replacement decision does not cure the previous failure. Retain
  // that diagnostic alongside the latest completed result, without full history.
  if(id!==decisionIds[0]&&latestComplete)selected.add(latestComplete.assignment_id);
  if(latestFailure)
   selected.add(latestFailure.assignment_id);
 }
 return [...selected].sort();
}
// Current contracts and plans are already projected in full. Historical
// decisions need action/provenance and changed authority, not duplicate SMART
// instructions, appointment contracts or whole acceptance reports.
function decisionReference(d:ManagementRow){
 const fields=new Set(['action','nodeId','underId','dependsOn','workerId','writerId','reviewerId','assignmentId','exceptionId','packageId',
  'name','kind','managementLevel','area','reason','tools','expectedTools','deadline','expectedDeadline','paths','milestoneIndex','accepted']);
 return {id:d.id,node_id:d.node_id,assignment_id:d.assignment_id,created_at:d.created_at,
  decision:Array.isArray(d.decision)?d.decision.map(c=>Object.fromEntries(Object.entries(c).filter(([k])=>fields.has(k)))):d.decision};
}
// Lossless, read-only compaction ONLY after the original decision context
// exceeds its existing limit. Never omit an exception, evidence outcome, node,
// contract, or approved milestone. The canonical value is in this SAME JSON.
function compactRepeatedManagementEvidence(payload:Record<string,unknown>,referencePaths:string[]=[]):Record<string,unknown>{
 const node=(value:ManagementNode,path:string):ManagementNode=>{
  const contract=value.management_contract;
  if(!contract||typeof contract!=='object'||Array.isArray(contract))return value;
  const c=contract as ManagementRow;
  const next={...c};
  let compacted=false;
  if(Array.isArray(c.objectives)&&c.objectives.length===1&&c.objectives[0]===value.objective){
   next.objectives=[{$ref:path+'/objective'}];
   referencePaths.push(path+'/management_contract/objectives/0');
   compacted=true;
  }
  if(Array.isArray(c.acceptance)&&Array.isArray(value.acceptance)&&
   JSON.stringify(c.acceptance)===JSON.stringify(value.acceptance)){
   next.acceptance={$ref:path+'/acceptance'};
   referencePaths.push(path+'/management_contract/acceptance');
   compacted=true;
  }
  return compacted?{...value,management_contract:next}:value;
 };
 const seen=new Map<string,number>();
 const records=(payload.exceptions as ManagementRow[]).map((e,i)=>{
  if(typeof e.detail!=='string')return e;
  const prior=seen.get(e.detail);
  if(prior===undefined){seen.set(e.detail,i);return e;}
  const rest={...e};
  delete rest.detail;
  return {...rest,detailRef:prior};
 });
 const current=payload.reporting as ManagementRow;
 const superior=current.immediateSuperior as ManagementRow|null;
 const project=payload.project as ManagementRow;
 if(superior&&superior.objective===project.objective)referencePaths.push('#/reporting/immediateSuperior/objective');
 const compactSuperior=superior&&superior.objective===project.objective?
  {...superior,objective:{$ref:'#/project/objective'}}:superior;
 return {
  ...payload,
  principal:node(payload.principal as ManagementNode,'#/principal'),
  organization:(payload.organization as ManagementNode[]).map((n,i)=>node(n,'#/organization/'+i)),
  reporting:{...current,immediateSuperior:compactSuperior},
  exceptions:records,
  contextReferencePaths:referencePaths,
  contextReferencePolicy:'Only contextReferencePaths contain generated JSON Pointer $ref values; other $ref objects are literal source data. Resolve generated references recursively. For exception[i].detailRef, read exceptions[detailRef].detail verbatim. Every exception remains separate.',
 };
}


// If exact repeated values still cannot fit, represent the same exception
// ledger as a positional table. This is a third, last-resort lossless
// representation INSIDE the decision JSON: no database row is omitted.
function compactExceptionRows(payload:Record<string,unknown>):Record<string,unknown>|null{
 const source=payload.exceptions as ManagementRow[];
 if(!source.every((e,i)=>typeof e.id==='string'&&typeof e.owner_id==='string'&&typeof e.origin_id==='string'
   &&typeof e.reason==='string'&&typeof e.status==='string'&&typeof e.created_at==='string'
   &&(typeof e.detail==='string'||(Number.isInteger(e.detailRef)&&Number(e.detailRef)>=0&&Number(e.detailRef)<i))
   &&(e.resolution==null||typeof e.resolution==='string')))return null;
 const identityIds:string[]=[];
 const identityIndex=(id:string)=>{
  let i=identityIds.indexOf(id);
  if(i<0){i=identityIds.length;identityIds.push(id);}
  return i;
 };
 const standard=new Set(['id','origin_id','owner_id','reason','detail','detailRef','status','created_at','resolution']);
 const rows=source.map(e=>{
  const detail=typeof e.detail==='string'?e.detail:[e.detailRef as number];
  const extras=Object.fromEntries(Object.entries(e).filter(([k])=>!standard.has(k)));
  const row:unknown[]=[e.id,identityIndex(e.origin_id as string),identityIndex(e.owner_id as string),
   e.reason,detail,e.status,e.created_at];
  if(e.resolution!=null||Object.keys(extras).length)row.push(e.resolution??null);
  if(Object.keys(extras).length)row.push(extras);
  return row;
 });
 return {...payload,exceptions:rows,
  exceptionFields:['id','origin_id','owner_id','reason','detail','status','created_at','resolution','extraFields'],
  exceptionNodeIds:identityIds,
  contextReferencePolicy:String(payload.contextReferencePolicy)+
   ' When exceptions entries are arrays, each is a complete row ordered by exceptionFields. '+
   ' origin_id and owner_id are integer indexes into exceptionNodeIds (look up the exact UUID). '+
   ' A detail array [i] means the exact detail of prior exceptions row i; resolve it before acting. '+
   ' A missing resolution element means no resolution. Preserve every distinct exception id and status.'};
}

// Final lossless fallback for repeated source, SMART and assignment values.
// Start from the original payload, never from an already-referenced subtree.
// Track generated locations so literal JSON-schema $ref data stays opaque.
function compactExactManagementValues(payload:ManagementRow,aliasedFinalContract:boolean):ManagementRow{
 const principal=payload.principal as ManagementRow;
 let project=payload.project as ManagementRow;
 if(aliasedFinalContract){
  const approved=project.approvedContract as ManagementRow;
  project={...project,approvedContract:{...approved,finalContract:(approved.currentMilestone as ManagementRow).contract}};
 }
 const original={principal:{objective:principal.objective,...principal},...payload,project};
 original.principal={objective:principal.objective,...principal};
 const seen=new Map<string,string>(),referencePaths:string[]=[];
 const compact=(value:unknown,path:string):unknown=>{
  if(value&&typeof value==='object'&&Object.prototype.hasOwnProperty.call(value,'$ref'))return value;
  const key=JSON.stringify(value);
  if(key===undefined)return value;
  const previous=seen.get(key);
  if(path!=='#/principal'&&path!=='#/principal/objective'&&previous){
   const reference={$ref:previous};
   if(JSON.stringify(reference).length+JSON.stringify(path).length+1<key.length){
    referencePaths.push(path);return reference;
   }
  }
  const result=value&&typeof value==='object'
   ?Array.isArray(value)?value.map((v,i)=>compact(v,path+'/'+i))
    :Object.fromEntries(Object.entries(value).map(([k,v])=>[k,compact(v,path+'/'+k.replace(/~/g,'~0').replace(/\//g,'~1'))]))
   :value;
  // Register only fully traversed values: later references cannot point to a
  // forward value, an ancestor or a path removed by parent deduplication.
  if(!previous)seen.set(key,path);
  return result;
 };
 const result=compact(original,'#') as ManagementRow;
 return {...result,contextReferencePaths:referencePaths,
  contextReferencePolicy:'Only contextReferencePaths contain generated JSON Pointer $ref values; resolve them recursively. All other $ref objects are literal source data.'};
}

// A rejected specification is stored as the exact provider JSON string. In a
// management request that string is escaped again and hides repeated contracts
// from the existing exact-value compactor. Decode only this known JSON field in
// a read-only fallback; workers still receive the unchanged durable raw draft.
function projectRejectedSpecifications(payload:ManagementRow):ManagementRow|null{
 const sources:ManagementRow[]=[];
 const evidence=(payload.evidence as ManagementRow[]).map((row,i)=>{
  const result=row.result as ManagementRow|null|undefined;
  const raw=result?.rejectedSpecification;
  if(typeof row.id!=='string'||typeof raw!=='string')return row;
  let parsed:unknown;
  try{parsed=JSON.parse(raw);}catch{return row;}
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return row;
  // Invalid provider JSON may contain duplicate keys or numbers that JS would
  // round. Decode only when removing insignificant whitespace is the entire
  // serialization difference; otherwise retain the opaque original evidence.
  let normalized='',quoted=false,escaped=false;
  for(const character of raw){
   if(quoted){normalized+=character;if(escaped)escaped=false;else if(character==='\\')escaped=true;else if(character==='"')quoted=false;}
   else if(character==='"'){quoted=true;normalized+=character;}
   else if(!/[ \t\r\n]/.test(character))normalized+=character;
  }
  if(JSON.stringify(parsed)!==normalized)return row;
  sources.push({path:'#/evidence/'+i+'/result/rejectedSpecification',
   source:{table:'mission_assignments',id:row.id,column:'result',field:'rejectedSpecification'},
   rawSha256:createHash('sha256').update(raw).digest('hex'),rawCharacters:raw.length});
  return {...row,result:{...result,rejectedSpecification:parsed}};
 });
 return sources.length?{...payload,evidence,decodedSpecificationSources:sources,
  decodedSpecificationPolicy:'Only the listed rejectedSpecification fields are decoded JSON objects for this management view. Every parsed field and validation diagnostic is retained. The exact provider JSON string, including formatting, remains at the listed durable source with its raw SHA-256. This projection is not validation, approval, or worker execution input.'}:null;
}

// Exact scope approval ends the specification phases. In EVERY later phase
// (implementation, delivery, acceptance, final assessment) the approved
// specification is the contract and earlier drafts are history. Returning their
// bodies to a manager after implementation is neither current nor harmless: one
// rejected draft is larger than everything a final-assessment decision needs.
const PREAPPROVAL_PHASES=['research','specification','approval'];
function pastScopeApproval(project:ManagementRow):boolean{
 return typeof project.approved_hash==='string'&&project.approved_hash===project.approval_hash
  &&typeof project.phase==='string'&&!PREAPPROVAL_PHASES.includes(project.phase);
}
// After exact coding-scope approval, the approved specification is the current
// execution contract. Prior phase bodies remain immutable in PostgreSQL; they
// are not additional instructions for later work. Keep every row,
// diagnostic and review finding, and reference only these known specification
// body fields after verifying their mission binding and terminal state.
function developmentSpecificationEvidence(project:ManagementRow,rows:ManagementRow[],missions:ManagementRow[]){
 const approved=pastScopeApproval(project)&&/^[a-f0-9]{64}$/.test(String(project.approved_hash))
  &&project.spec&&typeof project.spec==='object'&&!Array.isArray(project.spec);
 if(!approved)return rows;
 // The complete approved specification is embedded in this JSON only while it
 // is being implemented. Later it is named at its durable source.
 const embedded=project.phase==='development';
 return rows.map(row=>{
  const mission=missions.find(m=>m.id===row.mission_id&&m.project_id===project.id&&m.project_kind==='specification');
  if(!mission||mission.id===project.active_mission_id||!['completed','blocked','failed'].includes(String(mission.status))
   ||!['compose','revise'].includes(String(row.role))||!['completed','failed'].includes(String(row.status))||row.hasActiveLease||row.lease_until!=null)return row;
  const result=row.result as ManagementRow|null;if(!result||typeof result!=='object'||Array.isArray(result))return row;
  const reference=(field:string,raw:string,representation:string)=>({representation,
   ...(representation!=='approved-specification-reference'?{}:embedded?{reference:'#/project/approvedSpecification'}
    :{approvedSource:{table:'work_projects',id:project.id,column:'spec'},currentContract:'#/project/approvedContract'}),
   source:{table:'mission_assignments',id:row.id,column:'result',field},
   rawSha256:createHash('sha256').update(raw).digest('hex'),rawCharacters:raw.length,approvedScopeHash:project.approved_hash});
  let projected=result;
  if(row.status==='failed'&&typeof result.rejectedSpecification==='string'&&typeof result.specificationValidationFeedback==='string')
   projected={...projected,rejectedSpecification:reference('rejectedSpecification',result.rejectedSpecification,'retired-specification-reference')};
  const normalization=result.specificationNormalization as ManagementRow|null;
  if(row.status==='completed'&&mission.status==='completed'&&typeof result.text==='string'
   &&normalization?.operation==='canonical-validation-and-contract-expansion'&&normalization.independentReviewRequired===true
   &&normalization.expandedHash===createHash('sha256').update(result.text).digest('hex')){
   try{if(canonical(JSON.parse(result.text))===canonical(project.spec))
    projected={...projected,text:reference('text',result.text,'approved-specification-reference')};}catch{/* Preserve opaque or mismatched evidence. */}
  }
  return projected===result?row:{...row,result:projected};
 });
}

// Paid management output is retained for audit and diagnosis, not another
// command proposal. Its protected checkpoint duplicates the text in output
// blocks; neither copy belongs in the next decision's evidence envelope.
// Keep exact source/receipt identity and usage without changing durable rows.
function managementResponseEvidence(row:ManagementRow):ManagementRow{
 const payload=row.payload as ManagementRow|null|undefined;
 const checkpoint=payload?.managementModelCheckpoint as ManagementRow|null|undefined;
 const response=checkpoint?.response as ManagementRow|null|undefined;
 if(!payload||typeof payload!=='object'||Array.isArray(payload)||!checkpoint||typeof checkpoint!=='object'||Array.isArray(checkpoint)
  ||!response||typeof response!=='object'||Array.isArray(response)||typeof response.text!=='string'
  ||typeof response.hash!=='string'||response.hash!==createHash('sha256').update(response.text,'utf8').digest('hex')
  ||typeof checkpoint.callId!=='string'||checkpoint.callId!==response.callId
  ||typeof checkpoint.requestHash!=='string'||!/^[a-f0-9]{64}$/.test(checkpoint.requestHash)||checkpoint.requestHash!==response.requestHash
  ||!['responseId','requestId','provider','model'].every(field=>typeof response[field]==='string'&&String(response[field]).length>0)
  ||response.status!=='completed')return row;
 const {hash,responseId,requestId,provider,model,status,usage}=response;
 return {...row,payload:{...payload,managementModelCheckpoint:{
  representation:'management-response-reference',
  source:{table:'mission_assignments',id:row.id,column:'payload',field:'managementModelCheckpoint.response'},
  callId:checkpoint.callId,requestHash:checkpoint.requestHash,
  response:{hash,responseId,requestId,provider,model,status,usage,rawCharacters:response.text.length},
 }}};
}

// LAST RESORT, reached only when no lossless form fits the input limit. A stop
// here holds the whole project until someone intervenes, and until now every
// such stop was cleared by hand. Instead, results of work that is no longer
// current are named by durable source, size and hash rather than repeated.
// The assignment row, its status, detail, instruction and every small result
// field stay. Nothing current is touched: contracts, open exceptions, pending
// work, running or leased assignments, and every result of the active mission,
// of a mission with pending work, of the mission under this decision and of an
// active package attempt are always complete. If that is still not enough, the
// original failure stands. One exception: a covered project's plan is revised until
// its review approves it. No manager decides about that text, and its writer and
// its reviewer are always given it complete, so what the plan mission under this
// decision has finished is named after all history, before the project would stop.
const HISTORICAL_RESULT_FIELD_CHARS=1000;
const FINISHED=new Set(['completed','failed','blocked','stopped','cancelled','canceled']);
function referenceHistoricalResults(payload:ManagementRow,input:Inputs,limit:number,aliasedFinalContract:boolean):string|null{
 if(!Array.isArray(input.currentMissionIds))return null;
 const project=input.project;
 const missions=new Map((input.evidenceMissions??[]).map(m=>[String(m.id),m]));
 const activePackages=new Set(input.workPackages.filter(p=>!['accepted','cancelled','canceled','closed'].includes(String(p.status))).map(p=>String(p.id)));
 const current=new Set<string>([String(project.active_mission_id??''),...input.currentMissionIds,
  ...(input.pendingMissions??[]).map(m=>String(m.id)),
  ...input.workPackageAttempts.filter(a=>activePackages.has(String(a.package_id))).map(a=>String(a.mission_id))]);
 const plans=new Set((input.pendingMissions??[]).filter(isPlanRevision).map(m=>String(m.id)));
 const evidence=payload.evidence as ManagementRow[];
 const candidates:{row:number;field:string;chars:number;plan:boolean}[]=[];
 evidence.forEach((row,i)=>{
  const mission=missions.get(String(row.mission_id)),result=row.result,plan=plans.has(String(row.mission_id));
  if(!mission||mission.project_id!==project.id||!plan&&(!FINISHED.has(String(mission.status))||current.has(String(mission.id)))
   ||!FINISHED.has(String(row.status))||row.hasActiveLease||row.lease_until!=null
   ||!result||typeof result!=='object'||Array.isArray(result))return;
  for(const [field,value] of Object.entries(result as ManagementRow)){
   const chars=JSON.stringify(value??null).length;
   if(chars>HISTORICAL_RESULT_FIELD_CHARS)candidates.push({row:i,field,chars,plan});
  }
 });
 candidates.sort((a,b)=>Number(a.plan)-Number(b.plan)||b.chars-a.chars||a.row-b.row||a.field.localeCompare(b.field));
 const referenced:string[]=[];
 let rows=evidence;
 for(const c of candidates){
  const row=rows[c.row],result=row.result as ManagementRow,value=result[c.field];
  const raw=typeof value==='string'?value:canonical(value);
  rows=rows.map((r,i)=>i!==c.row?r:{...r,result:{...result,[c.field]:{representation:'historical-result-reference',
   source:{table:'mission_assignments',id:row.id,column:'result',field:c.field},
   rawSha256:createHash('sha256').update(raw).digest('hex'),rawCharacters:Array.from(raw).length,
   opening:Array.from(raw).slice(0,240).join('')}}});
  referenced.push('#/evidence/'+c.row+'/result/'+c.field.replace(/~/g,'~0').replace(/\//g,'~1'));
  const next={...payload,evidence:rows,historicalResultReferences:[...referenced],
   historicalResultPolicy:'This decision context did not fit its input limit in full. Only the result fields listed in historicalResultReferences were replaced by a historical-result-reference. Each belongs to a finished assignment of a finished earlier mission'+(c.plan?', or of the plan that is being written and reviewed,':'')+' and names its durable source, SHA-256, size and opening characters. That assignment row, its status, detail, instruction and every other result field are complete. Current contracts, open exceptions, pending work and all '+(c.plan?'other ':'')+'results of current missions are complete. A referenced body is not available in this turn: decide on the evidence present and do not guess what a referenced body said.'};
  const plain=JSON.stringify(next);
  if(plain.length<=limit)return plain;
  const exact=JSON.stringify(compactExactManagementValues(next,aliasedFinalContract));
  if(exact.length<=limit)return exact;
 }
 return null;
}

export function buildManagementDecisionContext(input:Inputs,limit=DEFAULT_MISSION_INPUT_LIMIT):string{
 const {principalId,topology,scopedNodes,project}=input;
 const scope=managementScope(topology,principalId);
 const scoped=new Map(scopedNodes.map(n=>[n.id,n]));
 required(scoped.size===scopedNodes.length,'duplicate scoped contract');
 for(const id of scope.contextIds)required(scoped.has(id),'missing immediate management contract '+id);
 const principal=scoped.get(principalId)!;
 required(typeof project?.objective==='string'&&project.objective.length>0,'original owner objective');
 required(principal.agent_id===scope.principal.agent_id,'principal agent identity mismatch');
 const relevant=new Set(scope.decisionIds);
 const chosenIds=selectManagementEvidenceIds(input.bindings,input.statuses,scope.decisionIds);
 const chosen=new Set(chosenIds);
 const evidenceById=new Map(input.evidence.map(e=>[String(e.id),e]));
 required(evidenceById.size===input.evidence.length,'duplicate selected evidence');
 for(const id of chosenIds){
  required(evidenceById.has(id),'selected assignment evidence '+id);
  required(evidenceById.get(id)?.status===input.statuses.find(s=>s.id===id)?.status,'assignment status changed while assembling evidence '+id);
 }
 const statusMap=new Map(input.statuses.map(s=>[s.id,s.status]));
 const counts=scope.decisionIds.map(nodeId=>{
  const rows=input.bindings.filter(b=>b.node_id===nodeId);
  return {nodeId,total:rows.length,completed:rows.filter(b=>statusMap.get(b.assignment_id)==='completed').length,
   failed:rows.filter(b=>['failed','blocked','stopped'].includes(statusMap.get(b.assignment_id)??'')).length,
   inProgress:rows.filter(b=>!['completed','failed','blocked','stopped','cancelled','canceled'].includes(statusMap.get(b.assignment_id)??'')).length};
 });
 const immediate=scope.directIds.map(id=>scoped.get(id)!);
 const assignmentExecution=chosenIds.map(id=>{
  const job=evidenceById.get(id)!;
  const contracts=input.workerContracts.filter(c=>c.role===job.role&&(
   c.target_assignment===id||c.package_id&&input.workPackageAttempts.some(a=>a.package_id===c.package_id&&a.mission_id===job.mission_id)||
   c.work_id&&input.work.some(w=>w.id===c.work_id&&w.mission_id===job.mission_id)));
  const ready=dependenciesCompleted(job,input.statuses);
  const queued=['queued','awaiting_approval'].includes(String(job.status));
  const retiredSpecification=pastScopeApproval(project)&&job.mission_id!==project.active_mission_id
   &&(input.evidenceMissions??[]).some(m=>m.id===job.mission_id&&m.project_id===project.id&&m.project_kind==='specification'
    &&['completed','blocked','failed'].includes(String(m.status)));
  return {assignmentId:id,status:job.status,contractIds:contracts.map(c=>c.id),dependenciesCompleted:ready,
   commissioningRequired:queued&&!retiredSpecification&&!job.lease&&!job.lease_until&&contracts.length===0&&ready&&input.bindings.some(b=>b.assignment_id===id&&immediate.some(n=>n.id===b.node_id&&n.kind==='worker'&&n.status==='active')),
   ...(retiredSpecification&&queued?{retainedPreapprovalCheckpoint:true}:{}),
   executionState:job.status==='completed'?'completed':job.status==='running'||job.lease?'active':
    queued?(contracts.length?'commissioned_awaiting_execution':'uncommissioned'):String(job.status)};
 });
 const pendingIds=pendingWorkerMissionIds(principalId,project.phase,input.bindings,
  chosenIds.map(id=>evidenceById.get(id)!),input.scopedNodes,input.statuses);
 const pendingById=new Map((input.pendingMissions??[]).map(m=>[m.id,m]));
 required(pendingById.size===(input.pendingMissions??[]).length,'duplicate pending mission');
 const pendingWorkerMissions=pendingIds.map(id=>{
  const m=pendingById.get(id);
  required(m&&typeof project.id==='string'&&m.project_id===project.id,'pending mission project binding '+id);
  required(m.project_kind===project.phase,'pending mission phase binding '+id);
  required(typeof m.objective==='string'&&m.objective.length>0,'pending mission objective '+id);
  const assignmentIds=chosenIds.filter(assignmentId=>evidenceById.get(assignmentId)?.mission_id===id&&
   ['queued','awaiting_approval'].includes(String(evidenceById.get(assignmentId)?.status))&&
   input.bindings.some(b=>b.assignment_id===assignmentId&&immediate.some(n=>n.id===b.node_id&&n.kind==='worker')));
  const team=m.team;
  required(Array.isArray(team)&&team.every(agent=>agent&&typeof agent.id==='string'),
   'pending mission worker roster '+id);
  const teamIds=team.map(agent=>agent.id);
  required(assignmentIds.every(assignmentId=>teamIds.includes(evidenceById.get(assignmentId)?.agent_id)),
   'pending mission worker roster '+id);
  const readOnlyCandidates=assignmentIds.filter(assignmentId=>{
   const job=evidenceById.get(assignmentId)!;
   const payload=job.payload as ManagementRow|null|undefined;
   return !Object.prototype.hasOwnProperty.call(payload??{},'development_input')&&
    !Object.prototype.hasOwnProperty.call(payload??{},'reviewModelCheckpoint')&&
    (['plan','compose','review','revise'].includes(String(job.role))||
     job.role==='work'&&['analysis','research','writing','repository_review'].includes(String(payload?.capability)));
  });
  // The read-only evidence ceiling is offered where PostgreSQL applies it: to a
  // dependency-ready target of a running mission, or of one stopped only by its
  // own window (the database checks the window again at admission). A target
  // whose dependencies are not completed is not commissioned in this decision.
  // In any other mission every new contract is sized against the worker's
  // saved input limit, and the context says so.
  const live=m.status==='running'||m.status==='blocked'&&(input.reopenableMissionIds??[]).includes(id);
  const readOnlyAssignmentIds=live?readOnlyCandidates.filter(assignmentId=>dependenciesCompleted(evidenceById.get(assignmentId)!,input.statuses)):[];
  // One request of each target holds this much; one policy serves all targets listed here.
  const contextLimitChars=Math.min(...readOnlyAssignmentIds.map(assignmentId=>lifecycleContextLimit(evidenceById.get(assignmentId)!.role,m)));
  const applicableContextLimits=live?[]:readOnlyCandidates.map(assignmentId=>{
   const agentId=evidenceById.get(assignmentId)?.agent_id;
   const config=(input.executionTeam.find(agent=>agent.id===agentId)??team.find(agent=>agent.id===agentId))?.config as ManagementRow|undefined;
   const saved=Number(config?.maxInputChars);
   return {assignmentId,limitChars:Number.isSafeInteger(saved)&&saved>0?saved:16000,
    reason:'The mission is not running within its window, so the worker\'s saved input limit applies to a new contract.'};
  });
  return {id,phase:m.project_kind,status:m.status,deadline:m.deadline,objective:m.objective,
   repositoryId:m.repository_id,teamIds,projectEvidence:m.project_evidence,
   assignmentIds,
   ...(applicableContextLimits.length?{applicableContextLimits}:{}),
   ...(readOnlyAssignmentIds.length?{smartContextPolicy:{
    targetAssignmentIds:readOnlyAssignmentIds,boundReadOnlyLimitChars:contextLimitChars,
    // A manager cannot count the characters of the contract it is still
    // writing. Split the limit into two numbers it can keep: a reserve for the
    // contract's own text, and a ceiling for the inventory it declares.
    contractTextReserveChars:smartContractTextReserve(principal.objective),
    inventoryCeilingChars:contextLimitChars-smartContractTextReserve(principal.objective),
    sizingRule:'Keep SUM(inventory[].contextChars) at or below inventoryCeilingChars, and keep the JSON text of the contract itself (objective, deliverable, instruction, parentObjective, acceptance, inventory item names, estimate) within contractTextReserveChars. Both parts count toward boundReadOnlyLimitChars. The application lowers an inventory declared above the room that is left, because one request never holds more; it cannot shorten the contract text.',
    formula:'length(SMART::jsonb::text) + SUM(inventory[].contextChars) <= boundReadOnlyLimitChars',
    applicability:'Conditional authorize_assignment ceiling only, with no package or organization-work binding. Native admission must still authenticate the active management predecessor, live matching lifecycle mission, queued unleased/unadmitted target, worker binding/hash, permitted read-only role and current roster version. This projection is not admission; otherwise the saved worker maxInputChars SMART limit applies.',
    accounting:'PostgreSQL JSONB text includes separator spaces and counts Unicode characters. Include the complete contract plus every required inventory item; do not undercount or truncate evidence. The saved worker maxInputChars raw task limit is unchanged. This evidence ceiling grants no additional tokens, spending, deadline or attempts.',
   }}:{}),
   measuredSourceChars:{objective:m.objective.length,projectEvidence:JSON.stringify(m.project_evidence??null).length,
    planningTeam:JSON.stringify(team.map(agent=>({id:agent.id,config:agent.config}))).length},
   sizingNote:'These are measured saved source components, not the whole model request. Include the SMART contract, team, assignment, dependencies and prior results in the sizing estimate. Native request counting and existing token/cost limits remain authoritative.'};
 });
 const exceptions=input.exceptions.filter(e=>e.status!=='resolved'&&e.status!=='closed'&&
  (relevant.has(String(e.owner_id))||relevant.has(String(e.origin_id))))
  .map(e=>({id:e.id,origin_id:e.origin_id,owner_id:e.owner_id,reason:e.reason,detail:e.detail,status:e.status,
   created_at:e.created_at,...(e.resolution!=null?{resolution:e.resolution}:{})}));
 // The latest answers given in the owner's place (project_org_supersede_exceptions, rule R7): what the manager goes on with.
 const answered=sortedLatest(input.exceptions.filter(e=>e.status==='resolved'&&String(e.resolution??'').startsWith('answered:')
  &&(e.owner_id===principalId||e.origin_id===principalId))).slice(0,3)
  .map(e=>({id:e.id,reason:e.reason,detail:String(e.detail??'').slice(0,400),answer:e.resolution}));
 const externalDependencies=input.dependencies.filter(d=>!scope.contextIds.includes(String(d.depends_on)))
  .map(d=>{const node=topology.find(n=>n.id===d.depends_on);
   required(node,'unknown dependency target '+String(d.depends_on));
   return {id:node.id,kind:node.kind,area:node.area,status:node.status,parentId:node.parent_id};});
 const retiredPackages=new Set(['accepted','cancelled','canceled','closed']);
 const activePackages=input.workPackages.filter(p=>!retiredPackages.has(String(p.status)));
 const acceptedPackages=input.workPackages.filter(p=>p.status==='accepted');
 const activePackageIds=new Set(activePackages.map(p=>String(p.id)));
 // Attempt rows have a numeric ordinal but no created_at, updated_at or id.
 // Date/ID ordering would silently choose attempt 1 instead of the latest retry.
 const packageAttempts=input.workPackageAttempts.filter(a=>activePackageIds.has(String(a.package_id)));
 const attemptKeys=new Set<string>();
 for(const a of packageAttempts){
  required(Number.isSafeInteger(a.attempt)&&Number(a.attempt)>0,'invalid package attempt ordinal');
  const key=String(a.package_id)+':'+String(a.attempt);
  required(!attemptKeys.has(key),'duplicate package attempt ordinal');
  attemptKeys.add(key);
 }
 const attempts=[...packageAttempts]
  .sort((a,b)=>String(a.package_id).localeCompare(String(b.package_id))||Number(b.attempt)-Number(a.attempt))
  .filter((a,i,all)=>all.findIndex(x=>x.package_id===a.package_id)===i);
 // An order that failed or was replaced has ended. Only the newest order of a worker can still matter; the older ones are history, like completed work.
 const currentWork=input.work.filter(w=>!['completed','accepted','cancelled','canceled','closed'].includes(String(w.status))
  &&!(w.status==='blocked'&&input.work.some(later=>later.node_id===w.node_id&&Date.parse(String(later.created_at))>Date.parse(String(w.created_at)))));
 const activeWorkIds=new Set(currentWork.map(w=>String(w.id)));
 const currentContracts=sortedLatest(input.workerContracts.filter(c=>
   (!c.package_id&&!c.work_id&&(!c.target_assignment||chosen.has(String(c.target_assignment))))||activePackageIds.has(String(c.package_id))||activeWorkIds.has(String(c.work_id))))
  .filter((c,i,all)=>all.findIndex(x=>x.worker_id===c.worker_id&&x.role===c.role&&x.package_id===c.package_id&&x.work_id===c.work_id&&x.target_assignment===c.target_assignment)===i);
 const directLineage=scope.ancestorIds.map(id=>{const n=topology.find(x=>x.id===id)!;
  return {id:n.id,kind:n.kind,area:n.area,status:n.status,parentId:n.parent_id};});
 // Parent historical submissions and project roster IDs are not authority or
 // decision evidence for this manager. Keep the exact current parent contract.
 const parent=scope.principal.parent_id?scoped.get(scope.principal.parent_id):null;
 const immediateSuperior=parent?{
  id:parent.id,parent_id:parent.parent_id,kind:parent.kind,management_level:parent.management_level,
  area:parent.area,name:parent.name,objective:parent.objective,acceptance:parent.acceptance,
  tools:parent.tools,scope_paths:parent.scope_paths,scope_hash:parent.scope_hash,
  token_limit:parent.token_limit,deadline:parent.deadline,status:parent.status,
  management_contract:parent.management_contract,
 }:null;
 const spec=project.spec as ManagementRow|null|undefined;
 const milestones=spec?.milestones;
 if(project.phase==='development'&&project.approved_hash)
  required(spec&&Array.isArray(milestones)&&Number.isSafeInteger(project.milestone_index)&&
   Number(project.milestone_index)>=0&&Number(project.milestone_index)<milestones.length,'approved current milestone');
 const currentMilestone=Array.isArray(milestones)?milestones[Number(project.milestone_index)]:undefined;
 const decisions=scope.decisionIds.flatMap(nodeId=>sortedLatest((input.decisions??[]).filter(d=>d.node_id===nodeId)).slice(0,2));
 const finalContract=spec?.finalContract;
 const milestoneContract=(currentMilestone as ManagementRow|undefined)?.contract;
 const finalContractProjection=finalContract!=null&&JSON.stringify(finalContract)===JSON.stringify(milestoneContract)
  ?{$ref:'#/project/approvedContract/currentMilestone/contract'}:finalContract;
 const currentProject={objective:project.objective,phase:project.phase,approved_hash:project.approved_hash,
  verified_sha:project.verified_sha,deadline:project.deadline, milestoneIndex:project.milestone_index,
  ...(project.phase==='development'&&project.approved_hash===project.approval_hash&&project.approved_hash&&spec?{approvedSpecification:spec}:{}),
  approvedContract:spec?{requirements:spec.requirements,allowedPaths:spec.allowedPaths,
   finalContract:finalContractProjection,currentMilestone}:undefined};
 const selectedEvidence=chosenIds.map(id=>{const {lease,...row}=evidenceById.get(id)!;return managementResponseEvidence({...row,hasActiveLease:Boolean(lease)});});
 const specificationEvidence=developmentSpecificationEvidence(project,selectedEvidence,input.evidenceMissions??[]);
 const payload={
  project:currentProject,principal,
  reporting:{immediateSuperior,
   ancestors:directLineage,directReportIds:scope.directIds,organizationNodeCount:topology.length},
  organization:immediate,
  // An immediate reporting relationship is the worker-assignment authority.
  // A descendant worker is NOT assignable by a grandparent or another branch.
  delegationAuthority:{
   directWorkerIds:immediate.filter(n=>n.kind==='worker'&&n.status==='active').map(n=>({
    id:n.id,tools:n.tools,deadline:n.deadline
   })),
   directManagerIds:immediate.filter(n=>n.kind!=='worker'&&n.status==='active').map(n=>n.id),
   rule:'assign and commission_package target only the listed active DIRECT workers. '+ 
    'authorize_assignment is only for direct-worker assignmentExecution rows with commissioningRequired=true. '+
    'Commissioned queued work is awaiting execution, not awaiting authorization; do not recommission active or completed work. '+
    'If directWorkerIds is empty, none of these execution commands is permitted yet: first appoint the direct workers you need, within your own tools, tokens and deadline. '+
    'An indirect worker belongs to its immediate manager. Do not invent an identity or authority.'
  },
  executionTeam:input.executionTeam.map(a=>({id:a.id,
   name:(a.config as ManagementRow|null)?.name,
   research:(a.config as ManagementRow|null)?.research,
   development:(a.config as ManagementRow|null)?.development,
   reviewMode:(a.config as ManagementRow|null)?.reviewMode})),
  plans:input.plans,dependencies:input.dependencies,externalDependencyStatuses:externalDependencies,
  scopeGrants:input.scopeGrants,exceptions,...(answered.length?{answeredExceptions:answered}:{}),
  recentDecisions:decisions.map(decisionReference),
  latestReplacementDecisions:scope.directIds.flatMap(id=>sortedLatest((input.decisions??[]).filter(d=>
   d.node_id===principalId&&Array.isArray(d.decision)&&d.decision.some(c=>c.action==='replace_leader'&&c.nodeId===id))).slice(0,1))
   .filter((d,i,all)=>all.findIndex(other=>other.id===d.id)===i).map(decisionReference),
  exceptionPolicy:'Open historical exceptions are not resolved by age, replacement, ready or management activity. Continue authorized work to obtain actual subordinate evidence; only then propose resolution. Do not repeat accepted work or invent evidence IDs.',
  delegationPolicy:'Scope grants and capabilities are separate. Before commissioning implementation, the immediate parent must delegate BOTH development and the approved scope. QA and its descendants never receive development. Exact file inventories must fit the target worker grant; directories are not SMART file inventories. Read-only research, specification and assessment may use paths:[]; an empty writable scope is not a reason to block that work or grant coding scope before owner approval.',
  pendingWorkerMissions,assignmentExecution,
  workerContracts:currentContracts,workPackages:activePackages,
  acceptedPackageCount:acceptedPackages.length,workPackageAttempts:attempts,work:currentWork,
  assignments:input.bindings.filter(b=>chosen.has(b.assignment_id)),
  evidence:specificationEvidence,
  ...(!currentProject.approvedSpecification&&specificationEvidence.some((row,i)=>row!==selectedEvidence[i])?{specificationEvidencePolicy:'Fields marked retired-specification-reference or approved-specification-reference are specification bodies written before scope approval. Each stays at its listed durable source with its SHA-256. A retired reference marks an obsolete failed draft, not approval or resolution of its failure. An approved reference is canonically identical to the approved specification saved on the project, whose current contract is project.approvedContract in this JSON. All result diagnostics, review findings, assignment statuses, SMART contracts and exception rows remain current evidence. Do not restart or recommission pre-approval work.'}:{}),
  ...(currentProject.approvedSpecification?{specificationEvidencePolicy:'Only explicitly marked approved-specification-reference fields resolve to the complete project.approvedSpecification in this JSON; they are canonically identical to that approved specification. Retired-specification-reference marks an obsolete failed preapproval body, not approval or resolution of its failure. Exact historical body bytes remain at the listed durable source and SHA-256. All result diagnostics, review findings, assignment statuses, SMART contracts and exception rows remain current evidence. Do not restart or recommission obsolete preapproval work.'}:{}),
  historyReferences:{source:'PostgreSQL immutable assignment/decision and provider ledgers',
   byNode:counts,selectedAssignmentIds:chosenIds,
   omittedHistoricalAssignments:input.bindings.length-chosenIds.length,
   archivedWorkerContracts:input.workerContracts.length-currentContracts.length,
   archivedPackageAttempts:input.workPackageAttempts.length-attempts.length,
   retiredPackageCount:input.workPackages.length-activePackages.length}
 };
 const serialized=JSON.stringify(payload);
 required(Number.isSafeInteger(limit)&&limit>0,'configured management input limit');
 // Preserve explicit diagnostic ceilings; the native expanded management
 // envelope still compacts evidence at the ordinary 48k threshold.
 const compactLimit=limit===PROJECT_MANAGEMENT_INPUT_LIMIT?DEFAULT_MISSION_INPUT_LIMIT:limit;
 if(serialized.length<=compactLimit)return serialized;
 const candidates=[serialized];
 const deduplicated=compactRepeatedManagementEvidence(payload,finalContractProjection!==finalContract?['#/project/approvedContract/finalContract']:[]);
 const compact=JSON.stringify(deduplicated);
 if(compact.length<=compactLimit)return compact;
 candidates.push(compact);
 const compressed=compactExceptionRows(deduplicated);
 if(compressed){
  const table=JSON.stringify(compressed);
  if(table.length<=compactLimit)return table;
  candidates.push(table);
  const factored=compactExceptionLedgerText(compressed);
  if(factored){
   const final=JSON.stringify(factored);
   if(final.length<=compactLimit)return final;
   candidates.push(final);
  }
 }
 const exact=JSON.stringify(compactExactManagementValues(payload,finalContractProjection!==finalContract));
 candidates.push(exact);
 const smallest=candidates.reduce((a,b)=>a.length<=b.length?a:b);
 if(smallest.length<=limit)return smallest;
 const decoded=projectRejectedSpecifications(payload);
 if(decoded){
  const projected=JSON.stringify(compactExactManagementValues(decoded,finalContractProjection!==finalContract));
  if(projected.length<=limit)return projected;
  // Both existing representations are lossless. Form the exception table from
  // unreferenced rows before exact-value compaction, so generated pointers can
  // never target paths removed by the table projection.
  const table=compactExceptionRows({...decoded,contextReferencePolicy:''});
  if(table){
   const {contextReferencePolicy:tablePolicy,...values}=table;
   const packed=compactExactManagementValues(values,finalContractProjection!==finalContract);
   packed.contextReferencePolicy=String(packed.contextReferencePolicy)+String(tablePolicy);
   const text=JSON.stringify(packed);
   if(text.length<=limit)return text;
  }
 }
 const bounded=referenceHistoricalResults(decoded??payload,input,limit,finalContractProjection!==finalContract);
 if(bounded)return bounded;
 throw Error(MANAGEMENT_EVIDENCE_OVERFLOW);
}
