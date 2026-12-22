import {createHash} from 'node:crypto';
import {RESEARCH_TOOL_TOKENS_PER_CALL,DEFAULT_WORK_OUTPUT_TOKENS} from '@/lib/missions/types';
import {canonical} from './contract';
import {positive,smartJsonbChars,type CommissioningSmartCapacity} from './smart-diagnostics';

// What a SMART contract states and the application already knows.
//
// A lead decides what its workers do: the objective, deliverable, instruction, acceptance, work list and reasons are
// its own and are never changed here. Who delegates, which capability the saved work needs, until when the work may
// run, how much one request can hold and what a research call reserves are facts of the project. The lead cannot
// count or look up most of them, and a wrong guess used to refuse the whole decision. The application states them
// instead, and PostgreSQL admission checks the completed contract exactly as before. The model's own answer stays in
// the session's checkpoint; the decision record holds the completed commands.
type Row=Record<string,unknown>;
type PackageRole='development'|'compose'|'review';
const object=(v:unknown):v is Row=>v!==null&&typeof v==='object'&&!Array.isArray(v);
// The contract's number format: at most nine digits.
const MAX_CONTRACT_TOKENS=999_999_999;
// What a package keeps for its composition and review, whatever their contracts say (project_org_initial_native_package_limits).
const PACKAGE_COMPLETION_TOKENS=60_000;
const READ_ONLY_CAPABILITIES=['analysis','research','writing','repository_review'];

/** One saved assignment a lead may commission, as the project's records describe it. */
export type SmartTarget={role:unknown;capability:unknown;worker:Row|undefined;contextChars:number;contract:Row|undefined};
export type SmartFacts={
 principal:Row|undefined;
 projectDeadline:unknown;
 workers:Row[];
 target:(assignmentId:unknown)=>SmartTarget|null;
 packageCapacity:CommissioningSmartCapacity|null;
};

/** The earliest of the deadlines that bound the work, or null when one is unknown or it has passed. */
export function latestDeadline(deadlines:unknown[],now=Date.now()):string|null{
 const times=deadlines.map(v=>typeof v==='string'?Date.parse(v):NaN);
 if(!times.length||times.some(t=>!Number.isFinite(t)))return null;
 const end=Math.min(...times);
 return end>now?new Date(end).toISOString():null;
}
function inventoryChars(inventory:unknown):number[]{
 return Array.isArray(inventory)?inventory.map(x=>object(x)&&/^[0-9]{1,7}$/.test(String(x.contextChars))?Number(x.contextChars):NaN):[];
}
const sum=(values:number[])=>values.reduce((total,n)=>total+n,0);
/** The least one research assignment needs: one reserved search call, its answer and what it reads. */
function researchTokens(contract:Row):number{
 const declared=sum(inventoryChars(contract.inventory));
 return RESEARCH_TOOL_TOKENS_PER_CALL+DEFAULT_WORK_OUTPUT_TOKENS+Math.max(1,Math.ceil((Number.isFinite(declared)?declared:0)/4));
}
/** Lowers a declared inventory to the room the contract's own text leaves in one request, each item in proportion. */
function fittedInventory(contract:Row,contextChars:number):Row{
 const sizes=inventoryChars(contract.inventory),declared=sum(sizes);
 let text:number;try{text=smartJsonbChars(contract);}catch{return contract;}
 const room=contextChars-text;
 if(!sizes.length||!Number.isFinite(declared)||declared<=room||room<0)return contract;
 return {...contract,inventory:(contract.inventory as Row[]).map((item,i)=>({...item,contextChars:Math.floor(sizes[i]*room/declared)}))};
}
type Known={
 parentObjective:unknown;deadline:string|null;capability?:string;readOnly:boolean;
 /** Exactly this many assignments, or at most this many of the lead's own number. */
 assignments:{exactly:number}|{atMost:number};
 /** What one request of this work holds; absent where the lead itself can choose smaller work. */
 contextChars?:number;
};
function completedContract(given:unknown,known:Known):unknown{
 if(!object(given))return given;
 let contract:Row={...given};
 if(typeof known.parentObjective==='string')contract.parentObjective=known.parentObjective;
 if(known.capability)contract.capability=known.capability;
 if(known.deadline)contract.deadline=known.deadline;
 if(known.readOnly)contract.paths=[];
 const asked=positive(contract.maxAssignments);
 contract.maxAssignments='exactly' in known.assignments?known.assignments.exactly:Number.isFinite(asked)?Math.min(asked,known.assignments.atMost):contract.maxAssignments;
 if(object(contract.estimate)){
  const estimate:Row={...contract.estimate,basis:'declared_inventory'};
  if(contract.capability==='research'&&!(positive(estimate.tokens)>=researchTokens(contract)))estimate.tokens=researchTokens(contract);
  contract.estimate=estimate;
  const needed=positive(estimate.tokens)*positive(contract.maxAssignments);
  if(Number.isSafeInteger(needed)&&needed<=MAX_CONTRACT_TOKENS&&!(positive(contract.tokens)>=needed))contract.tokens=needed;
 }
 if(known.contextChars!==undefined)contract=fittedInventory(contract,known.contextChars);
 return contract;
}
/**
 * A resource correction changes only tokens, estimate.tokens and the deadline of the exact saved contract. The saved
 * fields are copied here, never the lead's transcript of them, and a proposed number holds where admission can use it.
 */
function completedCorrection(command:Row,saved:Row,latest:string|null):Row{
 const given=object(command.smart)?command.smart:{},proposed=object(given.estimate)?given.estimate:{};
 const estimate=object(saved.estimate)?saved.estimate:{};
 const assignments=positive(saved.maxAssignments),savedTokens=positive(saved.tokens);
 let estimated=positive(proposed.tokens);
 if(!Number.isFinite(estimated))estimated=positive(estimate.tokens);
 if(saved.capability==='research')estimated=Math.max(estimated,researchTokens(saved));
 const needed=estimated*assignments;
 if(!Number.isSafeInteger(needed)||needed>MAX_CONTRACT_TOKENS||!Number.isFinite(savedTokens))return command;
 const wanted=positive(given.tokens);
 const deadline=latest&&!(Date.parse(String(saved.deadline))>=Date.parse(latest))?latest:saved.deadline;
 return {...command,smart:{...saved,estimate:{...estimate,tokens:estimated},
  tokens:Math.max(savedTokens,needed,Number.isFinite(wanted)&&wanted<=MAX_CONTRACT_TOKENS?wanted:0),deadline}};
}
function completedPackage(command:Row,capacity:CommissioningSmartCapacity,parentObjective:unknown):Row{
 if(!object(command.tasks))return command;
 const tasks:Row={...command.tasks};
 for(const role of ['development','compose','review'] as PackageRole[]){
  const worker=capacity.workers.find(w=>w.roles.includes(role));
  // The coding worker's exact files are the lead's decision; composition and review write nothing.
  tasks[role]=completedContract(tasks[role],{parentObjective,deadline:capacity.deadline,readOnly:role!=='development',
   assignments:{atMost:capacity.maxAttempts},contextChars:worker?.roleContextChars[role]??worker?.contextChars});
 }
 const completed:Row={...command,tasks,deadline:capacity.deadline,maxAttempts:capacity.maxAttempts};
 if(capacity.providerControlled)return completed;
 const [development,compose,review]=(['development','compose','review'] as PackageRole[]).map(role=>object(tasks[role])?positive((tasks[role] as Row).tokens):NaN);
 const needed=development+Math.max(PACKAGE_COMPLETION_TOKENS,compose+review);
 if(Number.isSafeInteger(needed)&&!(positive(command.tokens)>=needed))completed.tokens=needed;
 return completed;
}

/**
 * The commands of one management decision with the contract facts the application knows. A command that needs none, or
 * whose assignment or worker is not on record, is returned as the same object: admission decides about it.
 */
export function completeSmartCommands(batch:Row[],facts:SmartFacts,now=Date.now()):Row[]{
 const own=facts.principal?.deadline;
 return batch.map(command=>{
  if(command.action==='appoint'){
   // An appointment lives as long as the project allows: a worker's deadline can never be extended afterwards.
   const deadline=latestDeadline([own,facts.projectDeadline],now);
   return deadline?{...command,deadline}:command;
  }
  if(command.action==='commission_package')
   return facts.packageCapacity?completedPackage(command,facts.packageCapacity,facts.principal?.objective):command;
  if(command.action==='assign'){
   const worker=facts.workers.find(w=>w.id===command.nodeId);
   if(!worker||!object(command.smart))return command;
   // Assigned work is the lead's own to size: a list above one request's room goes back to be split.
   return {...command,smart:completedContract(command.smart,{parentObjective:facts.principal?.objective,
    deadline:latestDeadline([worker.deadline,own,facts.projectDeadline],now),readOnly:true,assignments:{exactly:1},
    ...(READ_ONLY_CAPABILITIES.includes(String(command.capability))?{capability:String(command.capability)}:{})})};
  }
  if(command.action!=='authorize_assignment')return command;
  const target=facts.target(command.assignmentId);
  if(!target?.worker)return command;
  const latest=latestDeadline([target.worker.deadline,own,facts.projectDeadline],now);
  if(command.expectedContractHash!==undefined){
   const saved=target.contract;
   return saved&&createHash('sha256').update(canonical(saved)).digest('hex')===command.expectedContractHash
    ?completedCorrection(command,saved,latest):command;
  }
  if(!object(command.smart))return command;
  const capability=['plan','compose','review','revise'].includes(String(target.role))?'analysis'
   :target.role==='work'&&READ_ONLY_CAPABILITIES.includes(String(target.capability))?String(target.capability):undefined;
  // The saved assignment has one request envelope and cannot be split by its lead.
  return {...command,smart:completedContract(command.smart,{parentObjective:facts.principal?.objective,deadline:latest,
   readOnly:true,assignments:{exactly:1},contextChars:target.contextChars,...(capability?{capability}:{})})};
 });
}
