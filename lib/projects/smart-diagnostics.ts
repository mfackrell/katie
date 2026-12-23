// Diagnostic preflight only. Lease-bound PostgreSQL admission remains authoritative
// for identity, scope, context sizing, cumulative resources, deadlines and dispatch.
import {RESEARCH_TOOL_TOKENS_PER_CALL,DEFAULT_WORK_OUTPUT_TOKENS} from '@/lib/missions/types';
import {developmentPackageInputLimit} from '@/lib/missions/request-budget';
type Row=Record<string,unknown>;
const text=(v:unknown):string|null=>v==null?null:typeof v==='string'?v:JSON.stringify(v);
const length=(v:unknown)=>Array.from((text(v)??'').replace(/^ +| +$/g,'')).length;
const object=(v:unknown):v is Row=>v!==null&&typeof v==='object'&&!Array.isArray(v);
/** The largest token figure a contract can state: its number format has at most nine digits. */
export const MAX_CONTRACT_TOKENS=999_999_999;

export function smartContractFields(c:unknown, parentObjective:unknown, projectObjective:unknown,
 role:string|undefined, worker:Row|undefined):string[]{
 if(!object(c))return ['contract'];
 const fields:string[]=[];
 const check=(valid:boolean,path:string)=>{if(!valid&&fields.length<32)fields.push(path);};
 check(length(c.objective)>=1&&length(c.objective)<=2000&&text(c.objective)!==parentObjective&&text(c.objective)!==projectObjective,'objective');
 check(length(c.deliverable)>=1&&length(c.deliverable)<=500,'deliverable');
 check(length(c.instruction)>=1&&length(c.instruction)<=5000,'instruction');
 check(text(c.parentObjective)===parentObjective,'parentObjective');
 for(const field of ['acceptance','inventory']){
  const entries=c[field];check(Array.isArray(entries)&&entries.length>0,field);
  if(Array.isArray(entries))entries.forEach((entry,index)=>{
   const value=object(entry)?entry:{};
   if(field==='acceptance')for(const key of ['criterion','evidence'])check(length(value[key])>0,`${field}[${index}].${key}`);
   else {check(length(value.item)>0,`${field}[${index}].item`);check(/^[0-9]{1,7}$/.test(text(value.contextChars)??''),`${field}[${index}].contextChars`);}
  });
 }
 const estimate=object(c.estimate)?c.estimate:{};
 check(estimate.basis==='declared_inventory','estimate.basis');
 for(const key of ['rationale','uncertainty'])check(length(estimate[key])>0,'estimate.'+key);
 check(/^[1-9][0-9]{0,8}$/.test(text(estimate.tokens)??''),'estimate.tokens');
 check(/^[1-9][0-9]{0,6}$/.test(text(estimate.seconds)??''),'estimate.seconds');
 check(/^[1-9][0-9]{0,8}$/.test(text(c.tokens)??''),'tokens');
 check(/^[1-9][0-9]{0,3}$/.test(text(c.maxAssignments)??''),'maxAssignments');
 check(c.deadline!=null,'deadline');
 // Research is dispatched with a fixed search reservation plus output and
 // nonempty input. Reject mathematically impossible contracts before saving
 // them. This is a lower bound, not an estimate or permission to spend.
 if(c.capability==='research'&&(role===undefined||role==='work')){
  const floor=RESEARCH_TOOL_TOKENS_PER_CALL+DEFAULT_WORK_OUTPUT_TOKENS;
  check(Number(c.tokens)>floor,'tokens.researchExecutionFloor');
  check(Number(estimate.tokens)>floor,'estimate.tokens.researchExecutionFloor');
 }
 // authorize_assignment's role/worker are resolved by SQL, never guessed here.
 if(role&&worker){
  const capability=role==='development'?'development':['compose','review','revise'].includes(role)?'analysis':c.capability==='writing'?'analysis':text(c.capability);
  check(capability!=null&&Array.isArray(worker.tools)&&worker.tools.includes(capability),'capability');
 }
 return fields;
}

// Only known definitive admission errors are classified. Transport errors and
// unknown outcomes must not be represented as rolled-back decisions or retried.
export function smartSqlRejection(error:unknown):{code:string;reason:string}|null{
 const message=error instanceof Error?error.message:'';
 const prefix='Mission state operation failed: ';
 if(!message.startsWith(prefix))return null;
 let payload:Row;try{payload=JSON.parse(message.slice(prefix.length));}catch{return null;}
 if(!object(payload)||payload.code!=='P0001'||typeof payload.message!=='string')return null;
 const reasons:Record<string,string>={
  'Ready-only response cannot abandon an owned open exception':'unresolved_management_exception',
  'Specific measurable single-worker SMART contract and traceable sizing estimate required':'smart_contract_fields_sql',
  'SMART estimated workload exceeds single-worker context, resources or execution window; decompose before dispatch':'smart_contract_capacity',
  'Explicit SMART scope required':'smart_contract_scope',
  'SMART requires an explicit bounded file inventory within worker scope':'smart_contract_scope',
  'Resource amendment requires unchanged unexecuted assignment and exact prior contract':'resource_amendment',
  'Resource amendment exceeds existing authority or has execution evidence':'resource_amendment',
  'Package resources exceed delegated authority':'package_resources',
 };
 const code=Object.prototype.hasOwnProperty.call(reasons,payload.message)?reasons[payload.message]:null;if(code)return {code,reason:payload.message};
 // repair_package names the package limit that refused one more bounded repair.
 if(/^Bounded package repair unavailable(: .{1,400})?$/.test(payload.message))return {code:'package_repair_capacity',reason:payload.message};
 return null;
}

/** What one more bounded repair of a package needs, as PostgreSQL measures it (project_org_package_repair_availability). */
export type PackageRepairAvailability={packageId:string;managerId:string;available:boolean;limit:string|null;attempts:number;attemptLimit:number;metered?:boolean;
 contracts:Array<{role:string;contractId:string;contractHash:string;admissions:number;assignmentLimit:number;packageAttemptLimit:number;
  estimateSeconds:number;remainingSeconds:number;deadline:string;latestDeadline:string;deadlineRequired:boolean;
  estimateTokens:number;usedTokens:number;tokenLimit:number}>};
/**
 * Why a package's role contracts cannot admit one more bounded repair, with the numbers of the rule that refused it:
 * the execution window against the estimate (and a requested deadline against its bounds), the cumulative tokens
 * against the contract, and the assignments against the package attempt limit. Deadlines are epoch milliseconds.
 */
export function packageRepairCapacityFields(availability:PackageRepairAvailability|null|undefined,capacity?:unknown,now=Date.now()):SmartCapacityDiagnostic[]{
 const failures:SmartCapacityDiagnostic[]=[];
 const check=(field:string,actual:number,limit:number)=>{
  if(Number.isFinite(actual)&&Number.isFinite(limit)&&actual>limit)failures.push({field,actual:Math.ceil(actual),limit:Math.floor(limit)});
 };
 const requested=object(capacity)?capacity:{};
 for(const c of availability?.contracts??[]){
  const request=object(requested[c.role])?requested[c.role] as Row:null;
  const current=Date.parse(c.deadline),latest=Date.parse(c.latestDeadline),wanted=request?date(request.deadline):NaN;
  if(request){check('capacity.'+c.role+'.deadline',wanted,latest);check('capacity.'+c.role+'.deadline(not earlier)',current,wanted);}
  const end=Math.min(Number.isFinite(wanted)?wanted:current,latest);
  check(c.role+'.estimate.seconds',Number(c.estimateSeconds),(end-now)/1000);
  if(!Number.isFinite(wanted))check(c.role+'.estimate.seconds(latest window)',Number(c.estimateSeconds),(latest-now)/1000);
  if(!availability?.metered)check(c.role+'.usedTokens+estimate.tokens',Number(c.usedTokens)+Number(c.estimateTokens),Number(c.tokenLimit));
  if(Number(c.admissions)>=Number(c.assignmentLimit))check(c.role+'.maxAssignments',Number(c.admissions)+1,Number(c.packageAttemptLimit));
 }
 return failures;
}


// PostgreSQL jsonb::text inserts one space after a colon/comma, uses JSON
// escapes and expands numeric exponents. Ordering of keys cannot affect
// length. Count Unicode code points, as length(text) does in PostgreSQL,
// not UTF-16 units or UTF-8 bytes. The submitted JSON has already been parsed.
export function smartJsonbChars(value:unknown):number{
 if(value===null)return 4;
 if(typeof value==='string'){
  if(value.includes('\u0000')||Array.from(value).some(c=>c.length===1&&/[\uD800-\uDFFF]/.test(c)))throw Error('Invalid PostgreSQL JSON text');
  return Array.from(JSON.stringify(value)).length;
 }
 if(typeof value==='boolean')return value?4:5;
 if(typeof value==='number'){
  if(!Number.isFinite(value))throw Error('Non-finite SMART JSON number');
  const s=JSON.stringify(value);
  const e=s.match(/^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/);
  if(!e)return s.length;
  const [,sign,whole,fraction='',exponent]=e;
  const digits=whole.length+fraction.length,point=whole.length+Number(exponent);
  return sign.length+(point<=0?2-point+digits:point>=digits?point:digits+1);
 }
 if(Array.isArray(value))return 2+value.reduce((sum,x)=>sum+smartJsonbChars(x),0)+Math.max(0,value.length-1)*2;
 if(object(value)){
  const entries=Object.entries(value).filter(([,v])=>v!==undefined);
  return 2+entries.reduce((sum,[k,v])=>sum+smartJsonbChars(k)+2+smartJsonbChars(v),0)+Math.max(0,entries.length-1)*2;
 }
 throw Error('Unsupported SMART JSON value');
}
type PackageRole='development'|'compose'|'review';
type WorkerCapacity={
 nodeId:string;agentId:string;contextChars:number;delegatedTokens:number;alreadyContractedTokens:number;
 remainingSizingTokens:number;deadline:string;roles:PackageRole[];roleContextChars:Partial<Record<PackageRole,number>>;
};
export type CommissioningSmartCapacity={
 workers:WorkerCapacity[];deadline:string;maxAttempts:number;requirementsChars:number;
 browserAcceptanceChars:number;milestoneChars:number;providerControlled:boolean;
 // Usage of this project is recorded and never a limit (project_usage_metered): a worker's share bounds nothing.
 metered?:boolean;
};
export const positive=(v:unknown):number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0?v:
 typeof v==='string'&&/^[1-9][0-9]*$/.test(v)&&Number.isSafeInteger(Number(v))?Number(v):NaN;
/** What one request of a package's role holds. Coding is a raw agent task of its worker; composition and review of an
 * ordinary package assemble the mission's evidence, while a signed or provider-controlled one keeps its original admission.
 * PostgreSQL grants that room to the package of the current milestone; one for another milestone fits its worker's own input. */
export function packageContextChars(role:PackageRole,workerChars:number,project:{profile?:unknown;spec?:unknown;milestone_index?:unknown},
 providerControlled:boolean,milestoneIndex:unknown=project.milestone_index):number{
 return providerControlled||role==='development'||String(milestoneIndex)!==String(project.milestone_index)?workerChars
  :developmentPackageInputLimit(role,project.profile==='game'&&object(project.spec)&&object(project.spec.game));
}
const date=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(v)?Date.parse(v):NaN;
export function commissioningSmartCapacity(
 principal:Row,project:Row,nodes:Row[],team:Row[],contracts:Row[],
 roles:{workerId:string;writerId:string;reviewerId:string},providerControlled:boolean,
 now=Date.now(),metered=false
):CommissioningSmartCapacity{
 const end=Math.min(date(principal.deadline),date(project.deadline));
 const maxAttempts=positive(project.max_cycles);
 if(!Number.isFinite(end)||end<=now||!Number.isFinite(maxAttempts))throw Error('Current commissioning deadline or attempt allowance unavailable');
 const workerIds:Record<PackageRole,string>={development:roles.workerId,compose:roles.writerId,review:roles.reviewerId};
 const workers:WorkerCapacity[]=[];
 const spec=project.spec;
 for(const id of [...new Set(Object.values(workerIds))]){
  const n=nodes.find(n=>n.id===id),a=team.find(a=>a.id===n?.agent_id);
  const cfg=a?.config;
  if(!n||n.parent_id!==principal.id||n.kind!=='worker'||n.status!=='active'||!a||a.archived!==false||!object(cfg)||typeof n.agent_id!=='string')
   throw Error('Current committed worker capacity unavailable');
  const contextChars=positive(cfg.maxInputChars??16000),delegatedTokens=positive(n.token_limit);
  const deadlines=Math.min(end,date(n.deadline));
  const committed=contracts.filter(c=>c.worker_id===id).map(c=>positive(c.token_limit));
  const alreadyContractedTokens=committed.reduce((sum,t)=>sum+t,0);
  // Where usage is only recorded, a lead sizes against the whole project instead of the share it once guessed, and
  // is shown no figure that a contract cannot state.
  const remainingSizingTokens=metered?Math.min(MAX_CONTRACT_TOKENS,Math.max(delegatedTokens,...[positive(principal.token_limit)].filter(Number.isFinite)))
   :delegatedTokens-alreadyContractedTokens;
  if(!Number.isFinite(contextChars)||!Number.isFinite(remainingSizingTokens)||remainingSizingTokens<=0
    ||!Number.isFinite(deadlines)||deadlines<=now)throw Error('No available committed worker sizing capacity');
  const roles=(Object.keys(workerIds) as PackageRole[]).filter(r=>workerIds[r]===id);
  const roleContextChars=Object.fromEntries(roles.map(role=>[role,packageContextChars(role,contextChars,project,providerControlled)]));
  workers.push({nodeId:id,agentId:n.agent_id,contextChars,roleContextChars,delegatedTokens,alreadyContractedTokens,remainingSizingTokens,
   deadline:new Date(deadlines).toISOString(),roles});
 }
 if(!object(spec)||!Array.isArray(spec.requirements)||!Array.isArray(spec.milestones)||!object(spec.milestones[0]))
  throw Error('Approved milestone workload inventory unavailable');
 const milestone=spec.milestones[0];
 // The owner-approved browser contract is data, not proof of execution.
 // Count the actual saved source rather than an invented workload estimate.
 const browser=spec.finalContract??milestone.contract;
 return {workers,deadline:new Date(Math.min(end,...workers.map(w=>Date.parse(w.deadline)))).toISOString(),
  maxAttempts,requirementsChars:smartJsonbChars(spec.requirements),browserAcceptanceChars:browser==null?0:smartJsonbChars(browser),
  milestoneChars:smartJsonbChars(milestone),providerControlled,...(metered?{metered:true}:{})};
}
export function commissioningSmartCapacityInstruction(c:CommissioningSmartCapacity,now=Date.now()):string{
 const available=Math.floor((Date.parse(c.deadline)-now)/1000);
 return '\n'+(c.providerControlled?'SIGNED ':'')+'SMART WORKLOAD CAPACITY — MANDATORY for EACH development, compose and review contract: '+JSON.stringify({...c,remainingExecutionSeconds:available})+
  '. The numbers above are measured saved inputs, existing authorization and maximum limits, NOT a predetermined task estimate. For EACH role the exact PostgreSQL context formula is length(contract::jsonb::text) + SUM(inventory[].contextChars) <= that worker roleContextChars[role]. Coding raw dispatch and read-only assembled evidence are different existing envelopes; a shared coder/writer does not transfer composition capacity to development. JSONB has spaces after separators and counts Unicode characters. Include the entire serialized contract (objectives, instructions, acceptance, inventory, estimates, paths and deadlines); leave real room for it and for all evidence actually needed. Do not confuse token counts or output size with input characters. The review worker receives the bounded implementation/composition evidence, not the whole repo, complete management ledger or unrelated source. Count the actual approved requirements/browser contract where needed, once if identical, plus the planned evidence to be reviewed. '+(c.metered?'Token figures are estimates that are recorded: remainingSizingTokens is only the largest figure one contract can state, and no sum of contracts has to fit a share. '
  :'The development and composition roles share ONE worker token-sizing allocation; review has its separate allocation. Sum the declared contract tokens by worker, including prior contracts, within remainingSizingTokens. These are task-sizing limits, not new financial authority; existing provider and financial admission remains authoritative. ')
  +'estimate.tokens is the estimated tokens PER assignment; estimate.tokens * maxAssignments <= contract.tokens. estimate.seconds is seconds PER assignment; multiply by maxAssignments and fit the remaining execution window and the contract deadline. Each contract deadline <= its worker, manager, project AND package deadline; maxAssignments <= package.maxAttempts <= maxAttempts. Use a real, concise, explicit work inventory, exact approved file paths and evidence sources; explain estimation rationale and uncertainty. Do not lower, truncate, duplicate-count or zero out necessary evidence just to satisfy arithmetic. Scope a single coherent approved milestone into its existing development, technical composition and distinct review tasks. State honest sizes: the application writes parentObjective and the deadlines itself, sets maxAttempts to at most the maxAttempts above, raises tokens to estimate.tokens * maxAssignments, and lowers inventory numbers to the room that the text of the contract leaves within the limit of its role. Only you can shorten that text, so keep it well below the limit. If real work cannot fit its execution window, say so rather than fabricate estimates or expand authorization. '+(c.metered?'This decision appoints nobody and grants no scope: it orders the package, and the application then starts the coding.':'No new appointment, scope grant or coding dispatch.');
}
export type SmartCapacityDiagnostic={field:string;actual:number;limit:number};
export function smartPackageCapacityFields(command:Row,capacity:CommissioningSmartCapacity,now=Date.now()):SmartCapacityDiagnostic[]{
 const failures:SmartCapacityDiagnostic[]=[];
 const check=(field:string,actual:number,limit:number)=>{if(!Number.isFinite(actual)||!Number.isFinite(limit)||actual>limit)failures.push({field,actual:Number.isFinite(actual)?actual:-1,limit:Number.isFinite(limit)?limit:-1});};
 const deadline=date(command.deadline),cutoff=Date.parse(capacity.deadline),maxAttempts=positive(command.maxAttempts);
 check('deadline',deadline,cutoff);check('deadline.remainingSeconds',1,(deadline-now)/1000);
 check('maxAttempts',maxAttempts,capacity.maxAttempts);
 const tasks=object(command.tasks)?command.tasks:{};
 let secondsTotal=0;
 for(const worker of capacity.workers){
  let total=0;
  for(const role of worker.roles){
   const c=tasks[role];const prefix='tasks.'+role;
   if(!object(c)||!object(c.estimate)||!Array.isArray(c.inventory)){check(prefix+'.contract',1,0);continue;}
   const entries=c.inventory.map(x=>object(x)&&/^[0-9]{1,7}$/.test(text(x.contextChars)??'')?Number(x.contextChars):NaN);
   const inventoryChars=entries.reduce((sum,n)=>sum+n,0);
   let contractChars:number;try{contractChars=smartJsonbChars(c);}catch{contractChars=NaN;}
   check(prefix+'.contextChars',contractChars+inventoryChars,worker.roleContextChars?.[role]??worker.contextChars);
   const tokens=positive(c.tokens),attempts=positive(c.maxAssignments),estTokens=positive(c.estimate.tokens),seconds=positive(c.estimate.seconds);
   total+=tokens;
   check(prefix+'.estimate.tokens*maxAssignments',estTokens*attempts,tokens);
   check(prefix+'.maxAssignments',attempts,maxAttempts);
   const taskEnd=date(c.deadline),limit=Math.min(deadline,Date.parse(worker.deadline),cutoff);
   check(prefix+'.deadline',taskEnd,limit);
   check(prefix+'.estimate.seconds*maxAssignments',seconds*attempts,(Math.min(taskEnd,limit)-now)/1000);
   secondsTotal+=seconds*attempts;
  }
  if(!capacity.metered)check('worker.'+worker.nodeId+'.totalContractTokens',total,worker.remainingSizingTokens);
 }
 // Development, composition, and review are sequential dependent work.
 // Their estimated full assignment windows must fit the actual package cutoff.
 check('package.totalEstimatedSeconds',secondsTotal,(Math.min(deadline,cutoff)-now)/1000);
 return failures;
}

/**
 * Why PostgreSQL refused what a package may use beside its contracts, from the numbers of its own rule
 * (project_package_command): the tokens against what the lead's share has left after its other packages, the ceiling,
 * the attempts and the deadline. Where usage is only recorded, tokens and ceiling bound nothing.
 */
export function packageAuthorityFields(command:Row,limits:{remainingTokens:number;ceilingMicrousd?:unknown;maxAttempts:unknown;deadlines:unknown[];metered:boolean}):SmartCapacityDiagnostic[]{
 const failures:SmartCapacityDiagnostic[]=[];
 const check=(field:string,actual:number,limit:number)=>{
  if(Number.isFinite(actual)&&Number.isFinite(limit)&&actual>limit)failures.push({field,actual:Math.ceil(actual),limit:Math.floor(limit)});
 };
 if(!limits.metered){
  check('tokens',positive(command.tokens),Math.max(0,limits.remainingTokens));
  if(limits.ceilingMicrousd!=null)check('ceilingMicrousd',Number(command.ceilingMicrousd),Number(limits.ceilingMicrousd));
 }
 check('maxAttempts',positive(command.maxAttempts),positive(limits.maxAttempts));
 const ends=limits.deadlines.map(date).filter(Number.isFinite);
 if(ends.length)check('deadline',date(command.deadline),Math.min(...ends));
 return failures;
}

/**
 * Why PostgreSQL refused one assign or authorize_assignment contract for capacity, recomputed from the numbers of
 * its own rule: the contract's JSON text plus its declared inventory against the context limit, the estimate
 * against the contract's tokens, these against what the worker's share has left where usage is a limit
 * (remainingTokens), and the estimate and deadline against the time that is left. Only what this
 * server can measure exactly is reported; an empty list leaves the refusal as it was. Admission stays PostgreSQL's.
 */
export function smartAssignmentCapacityFields(smart:unknown,limits:{contextChars?:number;remainingTokens?:number;deadlines:unknown[]},now=Date.now()):SmartCapacityDiagnostic[]{
 const failures:SmartCapacityDiagnostic[]=[];
 if(!object(smart))return failures;
 const check=(field:string,actual:number,limit:number)=>{
  if(Number.isFinite(actual)&&Number.isFinite(limit)&&actual>limit)failures.push({field,actual:Math.ceil(actual),limit:Math.floor(limit)});
 };
 if(Array.isArray(smart.inventory)&&typeof limits.contextChars==='number'){
  const inventoryChars=smart.inventory.map(x=>object(x)&&/^[0-9]{1,7}$/.test(text(x.contextChars)??'')?Number(x.contextChars):NaN).reduce((sum,n)=>sum+n,0);
  let contractChars:number;try{contractChars=smartJsonbChars(smart);}catch{contractChars=NaN;}
  if(Number.isFinite(contractChars)&&Number.isFinite(inventoryChars)&&contractChars+inventoryChars>limits.contextChars){
   failures.push({field:'smart.contextChars',actual:contractChars+inventoryChars,limit:limits.contextChars});
   // The two parts the manager controls, each against what the other leaves.
   failures.push({field:'smart.inventory[].contextChars(sum)',actual:inventoryChars,limit:Math.max(0,limits.contextChars-contractChars)});
   failures.push({field:'smart(contract JSON text)',actual:contractChars,limit:Math.max(0,limits.contextChars-inventoryChars)});
  }
 }
 const estimate=object(smart.estimate)?smart.estimate:{};
 const attempts=positive(smart.maxAssignments),seconds=positive(estimate.seconds);
 const share=typeof limits.remainingTokens==='number'?Math.max(0,limits.remainingTokens):Infinity;
 // The application raises the tokens of a contract to its estimate, so an estimate over the share has to shrink with them.
 check('smart.estimate.tokens*maxAssignments',positive(estimate.tokens)*attempts,Math.min(positive(smart.tokens),share));
 check('smart.tokens',positive(smart.tokens),share);
 const cutoffs=limits.deadlines.map(date).filter(Number.isFinite);
 if(cutoffs.length){
  const cutoff=Math.min(...cutoffs),end=date(smart.deadline);
  check('smart.deadline',end,cutoff);
  if(Number.isFinite(end))check('smart.estimate.seconds*maxAssignments',seconds*attempts,(Math.min(end,cutoff)-now)/1000);
 }
 return failures;
}
