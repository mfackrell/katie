import {createHash} from 'node:crypto';
import {RESEARCH_TOOL_TOKENS_PER_CALL,DEFAULT_WORK_OUTPUT_TOKENS} from '@/lib/missions/types';
import {canonical} from './contract';
import {MAX_CONTRACT_TOKENS,positive,smartJsonbChars} from './smart-diagnostics';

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
// A coding run names at most this many files (validateProjectContext).
const RUN_FILES=12;
// What a package keeps for its composition and review, whatever their contracts say (project_org_initial_native_package_limits).
const PACKAGE_COMPLETION_TOKENS=60_000;
// Each role of a package and the field of the command that names its worker.
const PACKAGE_WORKERS=[['development','workerId'],['compose','writerId'],['review','reviewerId']] as const;
const READ_ONLY_CAPABILITIES=['analysis','research','writing','repository_review'];
/** Whether one of these paths is the file or a directory that holds it. */
const holds=(scope:readonly unknown[],file:string)=>scope.some(path=>path===file||typeof path==='string'&&path.endsWith('/')&&file.startsWith(path));

/** One saved assignment a lead may commission, as the project's records describe it. */
export type SmartTarget={role:unknown;capability:unknown;worker:Row|undefined;contextChars:number;contract:Row|undefined;
 /** Whether it is work that a lead ordered directly (assign) and that has ended. */
 endedOrder?:boolean};
export type SmartFacts={
 principal:Row|undefined;
 projectDeadline:unknown;
 workers:Row[];
 target:(assignmentId:unknown)=>SmartTarget|null;
 /** What one request of directly assigned work holds, where usage is only recorded: a declared size refuses no such work there. */
 assignedContextChars?:(worker:Row)=>number;
 /** What the project permits one coding package, whoever leads it and whatever milestone it is for. */
 packages:{
  maxAttempts:unknown;providerControlled:boolean;contextChars:(role:PackageRole,worker:Row,milestoneIndex:unknown)=>number;
  /** Whether usage is only recorded (project_usage_metered): then a lead's lower number of attempts bounds nothing. */
  metered?:boolean;
  /** The recorded ceiling a package without one of its own is written down with, where usage is only recorded. */
  ceilingMicrousd?:unknown;
  /** The files in which the approved plan places the rules of its game and its computer player. */
  registeredFiles?:readonly string[];
  /** The direct reports that code or lead coding, and the approved scope of the lead from which they get theirs. */
  coders?:readonly unknown[];scope?:readonly unknown[];
 };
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
export function fittedInventory<T extends Row>(contract:T,contextChars:number):T{
 const sizes=inventoryChars(contract.inventory),declared=sum(sizes);
 let text:number;try{text=smartJsonbChars(contract);}catch{return contract;}
 const room=contextChars-text;
 if(!sizes.length||!Number.isFinite(declared)||declared<=room||room<0)return contract;
 return {...contract,inventory:(contract.inventory as Row[]).map((item,i)=>({...item,contextChars:Math.floor(sizes[i]*room/declared)}))} as T;
}
type Known={
 parentObjective:unknown;deadline:string|null;capability?:string;readOnly:boolean;
 /** Exactly this many assignments, or at most this many of the lead's own number. */
 assignments:{exactly:number}|{atMost:number};
 /** What one request of this work holds; absent where a longer list goes back to the lead to be split. */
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
 // A package contract without a number of its own runs once; every repair raises it within the package's attempts.
 if('exactly' in known.assignments)contract.maxAssignments=known.assignments.exactly;
 else if(Number.isFinite(asked))contract.maxAssignments=Math.min(asked,known.assignments.atMost);
 else if(known.readOnly||contract.maxAssignments===undefined||contract.maxAssignments===null)contract.maxAssignments=1;
 if(object(contract.estimate)){
  const estimate:Row={...contract.estimate,basis:'declared_inventory'};
  if(contract.capability==='research'&&!(positive(estimate.tokens)>=researchTokens(contract)))estimate.tokens=researchTokens(contract);
  contract.estimate=estimate;
  const needed=positive(estimate.tokens)*positive(contract.maxAssignments);
  if(Number.isSafeInteger(needed)&&needed<=MAX_CONTRACT_TOKENS)
   contract.tokens=positive(contract.tokens)>=needed?Math.min(positive(contract.tokens),MAX_CONTRACT_TOKENS):needed;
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
function completedPackage(given:Row,facts:SmartFacts,now:number):Row{
 const {maxAttempts,providerControlled,contextChars,ceilingMicrousd,metered}=facts.packages;
 // The worker that codes a Project Director's own package also writes its report: PostgreSQL accepts no other writer there.
 const command=metered&&facts.principal?.kind==='project_director'?{...given,writerId:given.workerId}:given;
 const allowed=positive(maxAttempts),named=positive(command.maxAttempts);
 // Where usage is a limit, fewer attempts than the project permits are the lead's own bound on this package.
 const attempts=!metered&&named<allowed?named:allowed;
 const workers=PACKAGE_WORKERS.map(([,field])=>facts.workers.find(w=>w.id===command[field]));
 const deadline=latestDeadline([...workers.map(w=>w?.deadline),facts.principal?.deadline,facts.projectDeadline],now);
 if(!object(command.tasks)||!deadline||!Number.isFinite(attempts))return command;
 const tasks:Row={...command.tasks};
 // Where the rules of a game and its computer player stand is decided by the approved plan, and no run of it starts without
 // these files. The other files of the coding worker are the lead's decision; composition and review write nothing.
 const files=object(tasks.development)&&Array.isArray(tasks.development.paths)?tasks.development.paths as unknown[]:[];
 const missing=(facts.packages.registeredFiles??[]).filter(file=>!files.includes(file)),added=files.length>0&&files.length+missing.length<=RUN_FILES?missing:[];
 if(added.length)tasks.development={...tasks.development as Row,paths:[...files,...added]};
 PACKAGE_WORKERS.forEach(([role],i)=>{tasks[role]=completedContract(tasks[role],{parentObjective:facts.principal?.objective,deadline,
  readOnly:role!=='development',assignments:{atMost:attempts},contextChars:contextChars(role,workers[i]!,command.milestoneIndex)});});
 const completed:Row={...command,tasks,deadline,maxAttempts:attempts};
 const scope=Array.isArray(command.paths)?command.paths.map(String):[],outside=added.filter(file=>!holds(scope,file));
 if(scope.length&&outside.length)completed.paths=[...command.paths as unknown[],...outside];
 if(providerControlled)return completed;
 if(metered){
  // A file or a directory that is named twice is one.
  const once=(paths:unknown)=>Array.isArray(paths)?{paths:[...new Set(paths)]}:{};
  Object.assign(completed,once(completed.paths));
  if(object(tasks.development))tasks.development={...tasks.development,...once(tasks.development.paths)};
 }
 const [development,compose,review]=PACKAGE_WORKERS.map(([role])=>object(tasks[role])?positive((tasks[role] as Row).tokens):NaN);
 const needed=development+Math.max(PACKAGE_COMPLETION_TOKENS,compose+review);
 if(Number.isSafeInteger(needed)&&!(positive(command.tokens)>=needed))completed.tokens=needed;
 if(!(Number(command.ceilingMicrousd)>0)&&Number(ceilingMicrousd)>0)completed.ceilingMicrousd=ceilingMicrousd;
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
  if(command.action==='commission_package')return completedPackage(command,facts,now);
  if(command.action==='grant_scope'){
   // A scope is granted once and never grows: without the registered files its coder could never start a run of the game.
   const {registeredFiles=[],coders=[],scope=[]}=facts.packages,paths=Array.isArray(command.paths)?command.paths as unknown[]:[];
   const missing=paths.length&&coders.includes(command.nodeId)?registeredFiles.filter(file=>holds(scope,file)&&!holds(paths,file)):[];
   return missing.length?{...command,paths:[...paths,...missing]}:command;
  }
  if(command.action==='assign'){
   const worker=facts.workers.find(w=>w.id===command.nodeId);
   if(!worker||!object(command.smart))return command;
   // Whether assigned work needs research is the lead's own decision: two different capabilities are refused, a missing
   // one repeats the command's.
   return {...command,smart:completedContract(command.smart,{parentObjective:facts.principal?.objective,
    deadline:latestDeadline([worker.deadline,own,facts.projectDeadline],now),readOnly:true,assignments:{exactly:1},
    ...(facts.assignedContextChars?{contextChars:facts.assignedContextChars(worker)}:{}),
    ...(command.smart.capability==null&&READ_ONLY_CAPABILITIES.includes(String(command.capability))?{capability:String(command.capability)}:{})})};
  }
  if(command.action!=='authorize_assignment')return command;
  const target=facts.target(command.assignmentId);
  if(!target?.worker)return command;
  if(target.endedOrder){
   // An order that has ended cannot be authorized once more. The lead wants this work done again: a new order for its worker,
   // with the saved contract and what the lead changed in it.
   const given=object(command.smart)?command.smart:{},saved=object(target.contract)?target.contract:{};
   const smart:Row={...saved,...given,...(object(saved.estimate)&&object(given.estimate)?{estimate:{...saved.estimate,...given.estimate}}:{})};
   const capability=READ_ONLY_CAPABILITIES.includes(String(smart.capability))?smart.capability:target.capability;
   return completeSmartCommands([{action:'assign',nodeId:target.worker.id,capability,smart:{...smart,capability}}],facts,now)[0];
  }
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
