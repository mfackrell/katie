import {getSupabaseAdminClient} from '@/lib/data/supabase/admin';
import {digest,registeredGameFiles,singleIncrement,type ProjectPlan} from './contract';
import {databaseMessage} from './delivery-impediments';
import {gameAssessmentCapacity,storedGameEvidence} from './game-evidence';
import type {Project} from './store';
import {PROJECT_MARKER_MAX_BYTES,projectMarkerBytes,validateProjectContext} from '../../scripts/project-context.mjs';

// The size of a phase start. A start is composed here and measured by the
// database function the enforcing functions share their expressions with, so a
// plan is admitted, a package commissioned and a stop lifted on one measurement.
export type StartKind='research'|'specification'|'development'|'assessment';
export type StartCheck={
 name:'development.objective'|'development.evidence'|'development.input'|'development.marker'|'assessment.objective'|'assessment.evidence'
  |'specification.objective'|'specification.evidence'|'research.objective'|'research.evidence';
 /** Characters; bytes for the marker. */
 chars:number;limit:number;
 /** The number of the milestone, counted from one. */
 milestone?:number;
};
export type StartCapacity={version:1;fits:boolean;checks:StartCheck[]};
export type StartDb={rpc:(name:string,args:Record<string,unknown>)=>PromiseLike<{data:unknown;error:{message?:string}|null}>};

/** The size could not be measured. This is never feedback for a writer, never a rejection and never "fits". */
export class StartCapacityUnavailable extends Error{
 constructor(reason:unknown){
  // Bounded, so that what a caller adds to the text is never cut away behind it.
  super('Start capacity could not be measured: '+(reason instanceof Error?reason.message:typeof reason==='string'&&reason?reason:'no measurement was returned').slice(0,400));
  this.name='StartCapacityUnavailable';
 }
}

// What a plan does not contain yet when it is admitted. A package adds its own
// section, instruction and paths; a repair adds findings; the strategy of the
// project and its accepted components can grow after approval.
export const START_RESERVE={packageSection:2400,instruction:1600,findings:600,projectText:1000,packagePaths:600,assessmentReceipts:500} as const;
// Stands in a marker for text that is not known yet. A large marker is compressed, and this text hardly gets shorter.
const filler=(name:string,length:number)=>{let text='';for(let i=0;text.length<length;i++)text+=Buffer.from(digest(name+i),'hex').toString('base64url');return text.slice(0,length);};
const APPROVED_SCOPE='0'.repeat(64),VERIFIED_HEAD='0'.repeat(40);
// The first line of an assignment, up to this length, opens its request.
const INSTRUCTION_HEADING=180;
const PROVIDER_TRIAL='\nTrial boundary: one coding milestone at /milestone-3-tic-tac-toe. Write only under app/milestone-3-tic-tac-toe/, lib/milestone-3-tic-tac-toe/, or tests/milestone-3-tic-tac-toe/. Browser checks stay on the trial route.';

/** The plan command of a Project Director. Every later start repeats it. */
export type ProjectStrategy={purpose:unknown;direction:unknown;outcomes:unknown;milestones:unknown;organizations:unknown};

const outcome=(p:Project)=>`ORIGINAL USER OUTCOME (must remain authoritative):\n${p.objective}\n${p.clarifications}`;
// What a start says instead when it has no room for the project text. The coder reads the words of the owner at the beginning
// of its request (getDevelopmentProjectContext), and every other request of the mission gets them back.
const CITED_OUTCOME='ORIGINAL USER OUTCOME (must remain authoritative): its complete text is saved with this project and opens the coding request.';
/** The objective of a mission with the words of the owner that its start cites. */
export async function completeObjective(mission:{project_id?:string|null;objective:string}):Promise<string>{
 return mission.project_id&&mission.objective.startsWith(CITED_OUTCOME)?outcome(await savedProject(mission.project_id))+mission.objective.slice(CITED_OUTCOME.length):mission.objective;
}
/** The text every start of a project repeats: the original outcome and, in an organization project, its strategy and accepted components. */
export async function projectSource(p:Project,providerControlled=false,strategy?:ProjectStrategy):Promise<string>{
 // Loaded on use: the organization module measures its own commands with this module.
 return outcome(p)
  +(p.organization_version===1?`\nDIRECTOR STRATEGY AND ACCEPTED COMPONENT EVIDENCE (data, within original scope):\n${JSON.stringify(await (await import('./organization')).organizationProjectEvidence(p.id,strategy))}`:'')
  +(providerControlled?PROVIDER_TRIAL:'');
}
const planning=(p:Project)=>p.profile==='game'?'\nGAME SPECIALIST CONTRACT: Identify explicit edition and original versus reproduction. Preserve rule provenance, approved interpretations, unresolved mechanics, turn/phase transitions, legal/illegal actions, terminal states, player modes, persistence, and reset. Do not invent missing rules. Original user-defined games may use the original brief as their primary rules source. Architecture must separate a pure deterministic transition(state,action) engine from UI/persistence/bot/network behavior. A computer player is a module of its own beside the engine; the verifier checks both.':'';
// One package carries the whole approved contract of a project with a management organization, so its plan has one
// increment. A provider trial keeps the form its own boundary gives it.
const oneIncrement=(p:Project,source:string)=>p.organization_version===1&&!source.includes(PROVIDER_TRIAL);
/** A reviewed plan in the form in which its project saves it. Every plan that is not saved yet is measured in this form. */
export const planToSave=(p:Project,source:string,plan:ProjectPlan):ProjectPlan=>oneIncrement(p,source)?singleIncrement(plan):plan;
/** The research and specification starts. A follow-up project keeps its accepted predecessor in the evidence. */
export function researchObjective(p:Project,source:string,followup:boolean):string{
 return `${source}\n\nPHASE: Research only; this is not project completion. ${followup?'Prior source, approved requirements and any approved game rules are supplied in projectEvidence.priorProject. Preserve those paths and requirements; investigate the requested change and unresolved material questions only. Prior acceptance does not authorize this change.':''} ${planning(p)} Find primary-source rules, APIs and constraints needed for this exact outcome. Do not invent requirements. Identify edition/version ambiguities or missing material decisions as essential clarification. Give concise source-supported findings in at most 700 words. Do not implement or change repositories.`;
}
export function specificationObjective(p:Project,source:string,followup:boolean):string{
 return `${source}\n\nPRIOR PROJECT: ${followup?'projectEvidence.priorProject retains exact source, all prior requirements and any approved game rules. Preserve them unless this current request explicitly changes them. This new scope requires its own approval.':'No source-bound predecessor.'}\n\nREVIEWED RESEARCH: The complete independently reviewed research is supplied in projectEvidence.reviewedResearch; use it without repeating it in the instruction.\n\n${planning(p)} Produce ONLY the requested project specification JSON, not code. Preserve every original requirement. ${oneIncrement(p,source)?'Use exactly one coding milestone that delivers the complete outcome; its contract is the finalContract.':'Use the fewest necessary cumulative coding milestones (one to six); prefer one complete increment when sufficient.'} Optional enhancements are not acceptance requirements. Each milestone needs a phase-specific real browser contract for that increment; the final milestone contract MUST equal finalContract and cover the entire integrated original goal, including all required AI, human play, persistence and backend behavior. Earlier contracts may test partial milestones; they never replace the final requirements. Use isolated app/source/test paths, no dependencies/secrets/production resources. Include concrete DOM selectors and expected exact rendered states, interaction sequences, invalid-action boundaries and reload behavior as appropriate. Each scenario must assert actual application state. Each scenario starts in a fresh browser context with empty application storage; navigation within the same scenario preserves localStorage, so test persistence with multiple steps in that one scenario. Output {name,summary,requirements,allowedPaths,milestones:[{title,instruction,contract:{path,scenarios:[{name,steps:[{action,selector?,value?,path?}]}]${p.profile==='game'?',firstscreen?':''}}}],finalContract}. Actions: goto(path), click(selector), fill(selector,value), expectVisible(selector), expectText(selector,value). At most 100 steps per contract, 20 scenarios, each scenario at least one assertion. All navigation local paths only. allowedPaths must be narrow filenames or isolated directory prefixes ending in /. Do not scope the entire Katie application. ${p.profile==='game'?'Include game:{enginePath,rules,acceptance} validated by the server. Implement a pure engine in a self-contained .ts or .mjs file without imports or side effects, with the exports the registration format requires. Register full rules, sources, unknowns, invariants, state model and model/browser acceptance; every approved rule needs scenario coverage. Browser acceptance scenarios must exactly match finalContract.scenarios with full steps. Do not guess blocking mechanics, omit required assertions, or use unresolved questions as substitutes for requirements.':''} Return a complete specification satisfying the original user outcome; ambiguities require clarification rather than guessed gameplay.`;
}

export function developmentStart(p:Project,source:string,findings:string|null):{objective:string;evidence:Record<string,unknown>}{
 if(!p.spec||!p.approved_hash||p.approved_hash!==p.approval_hash)throw Error('Project scope not approved');
 const stage=p.spec.milestones[p.milestone_index],game=p.profile==='game';
 if(!stage)throw Error('Approved milestone missing');
 // The approved plan has durable, server-validated homes. The objective names them and repeats nothing: native coding
 // loads the exact approved contract from project_runs.binding, and the requests for the report and its review read the
 // plan itself (developmentRequestEvidence). So the size of a start does not grow with the plan.
 return {evidence:storedGameEvidence({
   ...(game?{gameContract:p.spec.game}:{}),
   approvedMilestone:{
    index:p.milestone_index,
    total:p.spec.milestones.length,
    title:stage.title,
    ...(game?{}:{summary:p.spec.summary}),
    instruction:stage.instruction,
    requirements:p.spec.requirements,
    allowedPaths:p.spec.allowedPaths,
    browserContractHash:digest(stage.contract),
    browserScenarioNames:stage.contract.scenarios.map(s=>s.name),
    browserContractSource:'server-owned project_runs.binding.contract',
    previousVerifiedHead:p.verified_sha??p.baseline_sha,
    unresolvedFindings:findings??null
   },
   approvedScopeHash:p.approved_hash
  }),objective:`${source}\n\nAPPROVED DEVELOPMENT MILESTONE ${p.milestone_index+1}/${p.spec.milestones.length}. The complete approved requirements, implementation instructions, narrow paths, verified base SHA${game?', original game rules, and scenario names are saved in projectEvidence.approvedMilestone and projectEvidence.gameContract':' and scenario names are saved in projectEvidence.approvedMilestone'}. The EXACT approved phase-specific browser contract, including every expected assertion and step, is bound by the trusted controller at project_runs.binding.contract for this development job. Follow these authoritative saved records; do not invent ${game?'rules':'requirements'}, skip scenarios, or take a previous mission as proof of this milestone.\nDo not merge, publish production, change dependencies/secrets/services, or touch files outside approved paths. Deliver a tested, independently reviewed draft PR with immutable commit and bound browser/model verification. Do not claim later stages are complete.`};
}

export function assessmentObjective(p:Project,source:string):string{
 return `${source}\n\nFINAL WHOLE-PROJECT DELIVERY: Independently check the ENTIRE original user outcome against all approved requirements and actual integrated evidence. A partial phase report, architecture document or loading page is not sufficient. Missing material evidence must remain blocked; do not invent test outcomes. Do not add features or checks beyond this contract unless actual evidence establishes a material failure of an existing requirement. If the complete outcome is supported, state completion, usable preview and actual verification briefly. Optional improvements belong only in optionalSuggestions, never prerequisites, unsolicited next steps or offers to continue.\nAPPROVED REQUIREMENTS:${JSON.stringify(p.spec!.requirements)}\nVERIFIED PREVIEW:See the full source-bound Preview receipt in projectEvidence.\nActual head-bound milestone and final browser evidence are provided in projectEvidence.`;
}

// The project marker of a coding request. One field order for every dispatch.
export function projectMarkerContext(binding:Record<string,unknown>,models:{codingModel:string;reviewModel:string},extra:{benchmarkContractHash?:string;providerExecution?:true}={}):Record<string,unknown>{
 const {version,projectId,baseSha,baselineSha,allowedPaths,cumulativePaths,contractHash,contract,game,gameFinal}=binding;
 return {version,projectId,baseSha,baselineSha,allowedPaths,...(cumulativePaths?{cumulativePaths}:{}),contractHash,contract,
  ...(extra.benchmarkContractHash?{benchmarkContractHash:extra.benchmarkContractHash}:{}),...(extra.providerExecution?{providerExecution:true}:{}),
  codingModel:models.codingModel,reviewModel:models.reviewModel,...(game?{game,gameFinal}:{})};
}
/** The binding the database makes for the development start of the current milestone, as the coding run reads it back. */
export function developmentBinding(p:Project,packagePaths:string[]|null):Record<string,unknown>{
 const stage=p.spec!.milestones[p.milestone_index];
 return {version:1,projectId:p.id,baseSha:p.verified_sha??p.baseline_sha,baselineSha:p.baseline_sha,
  allowedPaths:packagePaths??p.spec!.allowedPaths,...(packagePaths?{cumulativePaths:p.spec!.allowedPaths}:{}),
  contractHash:digest(stage.contract),contract:stage.contract,
  ...(p.profile==='game'&&p.spec!.game?{game:p.spec!.game,gameFinal:p.milestone_index===p.spec!.milestones.length-1}:{})};
}
// The dispatch of an ordinary coding run compresses a marker that needs it: the scripts that read it are released with this
// server, and its coder gets the request decoded. Every other marker holds its JSON as it is. A project without a management
// organization can be coded with an older copy of the scripts, and in an owner's provider trial the coder reads the request itself.
function markerBytes(p:Project,packagePaths:string[]|null,objective:string):number{
 // A dispatch chooses the model names, and one of its kinds names a benchmark contract. The widest marker a dispatch can build is counted.
 const context=projectMarkerContext(developmentBinding(p,packagePaths),{codingModel:filler('coding model',40),reviewModel:filler('review model',40)},{benchmarkContractHash:filler('benchmark contract',64)});
 return p.organization_version===1&&!objective.includes(PROVIDER_TRIAL)?projectMarkerBytes(context):Buffer.byteLength(JSON.stringify(context));
}

// ---------------------------------------------------------------------------
// Measurement. The database counts the texts it stores and names their limits.
// ---------------------------------------------------------------------------
type Measured={
 objective:{chars:number;limit:number;composedChars:number};evidence:{chars:number;limit:number};
 input:{chars:number|null;limit:number;fixedChars:number};packagePaths:string[]|null;
};
const count=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;
async function answer(db:StartDb,name:string,args:Record<string,unknown>):Promise<unknown>{
 let reply:{data:unknown;error:{message?:string}|null};
 try{reply=await db.rpc(name,args);}catch(error){throw new StartCapacityUnavailable(error);}
 if(!reply||reply.error)throw new StartCapacityUnavailable(databaseMessage(reply?.error));
 return reply.data;
}
async function measured(db:StartDb,p:Project,kind:StartKind,objective:string,evidence:Record<string,unknown>|undefined,at:{milestone?:number;command?:Record<string,unknown>}={}):Promise<Measured>{
 const row=await answer(db,'project_start_measure',{p_project:p.id,p_kind:kind,p_objective:objective,p_evidence:evidence??{},p_command:at.command??null,p_milestone:at.milestone??null}) as (Partial<Measured>&{fits?:unknown})|null|undefined;
 if(!row||!row.objective||!row.evidence||!row.input||typeof row.fits!=='boolean'
  ||![row.objective.chars,row.objective.limit,row.objective.composedChars,row.evidence.chars,row.evidence.limit,row.input.limit,row.input.fixedChars].every(count)
  ||row.input.chars!==null&&!count(row.input.chars))throw new StartCapacityUnavailable('the measurement is incomplete');
 const over=row.objective.chars>row.objective.limit||row.evidence.chars>row.evidence.limit||row.input.chars!==null&&row.input.chars>row.input.limit;
 if(row.fits===over)throw new StartCapacityUnavailable('the measured sizes and the verdict of the database disagree');
 return {objective:row.objective,evidence:row.evidence,input:row.input,packagePaths:Array.isArray(row.packagePaths)?row.packagePaths:null};
}
const capacity=(checks:StartCheck[]):StartCapacity=>({version:1,fits:checks.every(c=>c.chars<=c.limit),checks});
const ofMilestone=(p:Project,checks:StartCheck[])=>checks.map(check=>({...check,milestone:p.milestone_index+1}));

/** Measures the start the project waits for, exactly as it would be stored now. */
export async function measureStart(db:StartDb,p:Project,kind:StartKind,objective:string,evidence:Record<string,unknown>|undefined):Promise<StartCapacity>{
 const row=await measured(db,p,kind,objective,evidence);
 const checks:StartCheck[]=[{name:`${kind}.objective`,chars:row.objective.chars,limit:row.objective.limit},{name:`${kind}.evidence`,chars:row.evidence.chars,limit:row.evidence.limit}];
 if(kind!=='development')return capacity(checks);
 if(row.input.chars!==null)checks.push({name:'development.input',chars:row.input.chars,limit:row.input.limit});
 checks.push({name:'development.marker',chars:markerBytes(p,row.packagePaths,objective),limit:PROJECT_MARKER_MAX_BYTES});
 return capacity(ofMilestone(p,checks));
}

// The source text as the project worker composes it. The boundary of an owner's provider trial is part of it.
async function sourceOf(db:StartDb,p:Project,strategy?:ProjectStrategy):Promise<string>{
 const trial=p.organization_version===1&&await answer(db,'project_provider_mode',{p_project:p.id})===true;
 try{return await projectSource(p,trial,strategy);}catch(error){throw new StartCapacityUnavailable(error);}
}

/** What `start` makes of the project text. A covered project cites the text where the result has no room for it, so the size of its request never sends a plan back. */
export async function withRoom<T>(db:StartDb,p:Project,source:string,start:(source:string)=>Promise<T>,fits:(started:T)=>boolean):Promise<T>{
 const whole=await start(source);
 return fits(whole)||!oneIncrement(p,source)||await answer(db,'project_usage_metered',{p_project:p.id})!==true?whole:start(CITED_OUTCOME);
}

export type PlanMeasure={
 /** The source text, when the caller has composed it already. */
 source?:string;
 /** What the strategy and the accepted components may still grow by. */
 projectText?:number;
 /** The first milestone that has not started. Earlier ones start no more. */
 from?:number;
};
/** Measures every start of a plan, before it is approved and with room for what each start gains later. */
export async function planCapacity(db:StartDb,p:Project,spec:ProjectPlan,given:PlanMeasure={}):Promise<StartCapacity>{
 return withRoom(db,p,given.source??await sourceOf(db,p),source=>startsCapacity(db,p,spec,source,given),size=>size.fits);
}
async function startsCapacity(db:StartDb,p:Project,spec:ProjectPlan,source:string,given:PlanMeasure):Promise<StartCapacity>{
 // The project as it will be once approved, so the numbers are the same before and after the approval.
 const approved:Project={...p,spec,approval_hash:APPROVED_SCOPE,approved_hash:APPROVED_SCOPE,baseline_sha:VERIFIED_HEAD,verified_sha:VERIFIED_HEAD};
 const packaged=p.organization_version===1,growth=packaged?given.projectText??START_RESERVE.projectText:0;
 // A reserve cannot be added to a compressed size, so the one for package paths stands in the marker; two quotes and a comma are part of it.
 const markerPaths=packaged?[...spec.allowedPaths,filler('package paths',START_RESERVE.packagePaths-3)]:null;
 const starts=await Promise.all(spec.milestones.map((_stage,index)=>index).slice(given.from??0).map(async index=>{
  const at={...approved,milestone_index:index},start=developmentStart(at,source,'x'.repeat(START_RESERVE.findings));
  const row=await measured(db,p,'development',start.objective,start.evidence,{milestone:index});
  const objective=row.objective.composedChars+(packaged?START_RESERVE.packageSection:0)+growth;
  return ofMilestone(at,[
   {name:'development.objective',chars:objective,limit:row.objective.limit},
   {name:'development.evidence',chars:row.evidence.chars,limit:row.evidence.limit},
   {name:'development.input',chars:row.input.fixedChars+INSTRUCTION_HEADING+objective+START_RESERVE.instruction,limit:row.input.limit},
   {name:'development.marker',chars:markerBytes(at,markerPaths,start.objective),limit:PROJECT_MARKER_MAX_BYTES},
  ]);
 }));
 // One check per name: the milestone that comes closest to its limit, or exceeds it most.
 const development=starts[0].map((_check,column)=>starts.map(checks=>checks[column]).reduce((worst,check)=>check.chars-check.limit>worst.chars-worst.limit?check:worst));
 const last=spec.milestones.length;
 const row=await measured(db,p,'assessment',assessmentObjective(approved,source),{});
 const receipts=gameAssessmentCapacity(spec.game?spec:{...spec,game:{enginePath:'',rules:null,acceptance:null}})!;
 return capacity([...development,
  {name:'assessment.objective',chars:row.objective.composedChars+growth,limit:row.objective.limit,milestone:last},
  {name:'assessment.evidence',chars:receipts.requiredCharacters+START_RESERVE.assessmentReceipts,limit:receipts.maximumCharacters,milestone:last}]);
}

/** The saved project, complete. */
export async function savedProject(projectId:string):Promise<Project>{
 let row:{data:unknown;error:unknown};
 try{row=await getSupabaseAdminClient().from('work_projects').select('*').eq('id',projectId).maybeSingle();}
 catch(error){throw new StartCapacityUnavailable(error);}
 if(row.error||!row.data)throw new StartCapacityUnavailable('the saved project could not be read');
 return row.data as Project;
}
/** Measures a plan that is not saved yet. */
export async function planCapacityOfProject(db:StartDb,projectId:string,spec:ProjectPlan,given:PlanMeasure={}):Promise<StartCapacity>{
 const p=await savedProject(projectId),source=given.source??await sourceOf(db,p);
 return planCapacity(db,p,planToSave(p,source,spec),{...given,source});
}

// What a coding run says about the marker of this start, whatever its size. Its own reader is asked, without the models that
// only a dispatch names.
function markerError(p:Project,packagePaths:string[]|null):string|null{
 const context=projectMarkerContext(developmentBinding({...p,baseline_sha:VERIFIED_HEAD,verified_sha:VERIFIED_HEAD},packagePaths),{codingModel:'',reviewModel:''});
 try{validateProjectContext(JSON.parse(JSON.stringify({...context,codingModel:undefined,reviewModel:undefined})));return null;}catch(error){return (error as Error).message;}
}
/** Why no coding run could start with the files of a package. Only the files are the manager's to correct, so a marker that is refused without them as well is no reason. */
function packageFilesReason(p:Project,files:string[]|null):string|null{
 const error=markerError(p,files),registered=registeredGameFiles(p.spec);
 return error&&!markerError(p,null)?`No coding run can start with the files of this package: ${error}. tasks.development.paths names 1 to 12 exact files, written only with letters, digits and . _ / [ ] -${registered.length?`, and the registered files of the game are among them: ${registered.join(', ')}`:''}.`:null;
}
/** The coding start a proposed package would make, the same start without the package, and why no run could start with its files. */
export async function packageStartCapacity(db:StartDb,p:Project,command:Record<string,unknown>,strategy?:ProjectStrategy):Promise<{proposed:StartCapacity;without:StartCapacity;files:string|null}>{
 return withRoom(db,p,await sourceOf(db,p,strategy),source=>packageStart(db,p,command,source),size=>size.proposed.fits);
}
async function packageStart(db:StartDb,p:Project,command:Record<string,unknown>,source:string){
 const at={...p,milestone_index:Number(command.milestoneIndex)};
 const start=developmentStart(at,source,'x'.repeat(START_RESERVE.findings));
 const row=await measured(db,p,'development',start.objective,start.evidence,{command});
 if(row.input.chars===null)throw new StartCapacityUnavailable('the coding instruction of the package was not measured');
 const evidence:StartCheck={name:'development.evidence',chars:row.evidence.chars,limit:row.evidence.limit},composed=row.objective.composedChars;
 return {
  proposed:capacity(ofMilestone(at,[{name:'development.objective',chars:row.objective.chars,limit:row.objective.limit},evidence,
   {name:'development.input',chars:row.input.chars,limit:row.input.limit},{name:'development.marker',chars:markerBytes(at,row.packagePaths,start.objective),limit:PROJECT_MARKER_MAX_BYTES}])),
  without:capacity(ofMilestone(at,[{name:'development.objective',chars:composed,limit:row.objective.limit},evidence,
   {name:'development.input',chars:row.input.fixedChars+INSTRUCTION_HEADING+composed,limit:row.input.limit},{name:'development.marker',chars:markerBytes(at,null,start.objective),limit:PROJECT_MARKER_MAX_BYTES}])),
  files:packageFilesReason(at,row.packagePaths),
 };
}

// The smallest plan. A strategy that leaves no room for it leaves no room for any plan.
const smallest=(()=>{const contract={path:'/',scenarios:[]};return {name:'',summary:'',requirements:[],allowedPaths:[],milestones:[{title:'',instruction:'',contract}],finalContract:contract} as unknown as ProjectPlan;})();
/** The later starts that repeat a proposed strategy: of the approved plan, otherwise of the specification and of the smallest plan. */
async function strategyCapacity(db:StartDb,p:Project,strategy:ProjectStrategy):Promise<StartCapacity>{
 const source=await sourceOf(db,p,strategy);
 if(p.spec&&p.approved_hash&&p.approved_hash===p.approval_hash)
  return planCapacity(db,p,p.spec,{source,projectText:0,from:Math.min(p.milestone_index,p.spec.milestones.length-1)});
 // A saved plan was reviewed with the room for growth that this command may use. One that is still to be written keeps it.
 const plan=await planCapacity(db,p,p.spec??smallest,{source,...(p.spec?{projectText:0}:{})});
 // The wording of a follow-up project is the longer one.
 const row=await withRoom(db,p,source,text=>measured(db,p,'specification',specificationObjective(p,text,true),{}),({objective})=>objective.chars<=objective.limit);
 return capacity([{name:'specification.objective',chars:row.objective.chars,limit:row.objective.limit},...plan.checks]);
}

// ---------------------------------------------------------------------------
// The findings of a repair.
// ---------------------------------------------------------------------------
// The longest text of findings in a coding start. The evidence often has room for more, but the request for the report has
// not: 48,000 characters hold the objective, the milestone, this text and the receipts of the finished work.
export const FINDINGS_ROOM=6000;
/**
 * Packs the findings of a repair, whole and in their order, into the room their start leaves. `widest` is that start,
 * measured with a findings text of FINDINGS_ROOM characters, so a game is cited in it when it has to be; what exceeds the
 * limit there is taken from the room. The text counts what it does not show and says how each of those begins, because the
 * first words name the check that failed; it only counts them when no whole finding has room beside all beginnings. When no
 * finding fits whole at all, it shows the beginning of the shortest one: a repair that names no finding is no repair.
 */
export function packFindings(findings:string[],widest:StartCapacity):string{
 // The findings stand in the evidence of the start, as JSON.
 const evidence=widest.checks.find(c=>c.name==='development.evidence'),room=FINDINGS_ROOM-(evidence?Math.max(0,evidence.chars-evidence.limit):0);
 const size=(text:string)=>[...JSON.stringify(text)].length-2,rest='The complete list is saved with the repair.';
 const head='TARGETED REPAIR ONLY. Preserve the approved scope and the verified prior milestones. Fix these findings:\n';
 const numbered=findings.map((finding,index)=>`${index+1}. ${finding}`),beginning=(finding:string)=>{const start=[...finding.replace(/\s+/g,' ')];return start.slice(0,100).join('')+(start.length>100?'…':'');};
 const counted=(shown:string[])=>head+shown.join('\n')
  +(shown.length<findings.length?`\n${findings.length-shown.length} of ${findings.length} findings are not shown, because this start has no room for them. ${rest}`:'');
 const named=(shown:string[])=>counted(shown)+(shown.length<findings.length?' The ones not shown begin:\n'+numbered.filter(finding=>!shown.includes(finding)).map(beginning).join('\n'):'');
 // A shorter list also names what is missing, so it can need more room than the complete one.
 if(size(counted(numbered))<=room)return counted(numbered);
 for(const text of [named,counted]){
  const shown:string[]=[];
  for(const finding of numbered)if(size(text([...shown,finding]))<=room)shown.push(finding);
  if(shown.length)return text(shown);
 }
 const shortest=[...numbered.reduce((least,finding)=>size(finding)<size(least)?finding:least)];
 const cut=(length:number)=>`${head}${shortest.slice(0,length).join('')}…\nThis is the beginning of one of ${findings.length} findings, because this start has no room for more. ${rest}`;
 let length=0;
 for(let step=2**Math.ceil(Math.log2(shortest.length+1));step>=1;step/=2)if(length+step<=shortest.length&&size(cut(length+step))<=room)length+=step;
 return cut(length);
}

// ---------------------------------------------------------------------------
// The texts that state a size. The numbers come first: a longer channel cuts the end.
// ---------------------------------------------------------------------------
export const START_CAPACITY_PREFIX='Start capacity exceeded: ';
const digits=(n:number)=>n.toLocaleString('en-US');
const overLimit=(capacity:StartCapacity)=>capacity.checks.filter(c=>c.chars>c.limit);
export function startCapacityDetail(capacity:StartCapacity):string{
 return (START_CAPACITY_PREFIX+(overLimit(capacity).map(c=>
  `${c.name} ${digits(c.chars)} of ${digits(c.limit)} ${c.name==='development.marker'?'bytes':'characters'} (${digits(c.chars-c.limit)} over${c.milestone===undefined?'':', milestone '+c.milestone})`).join('; ')
  ||'the measured start does not fit its limits')+'.').slice(0,1500);
}
export function startCapacityFeedback(capacity:StartCapacity):string{
 return `${startCapacityDetail(capacity)} These sizes are fixed and the server measures the whole plan. Shorten the text of the plan and keep every requirement, rule, source, scenario and asserted state. State each rule once, in one short sentence. Use short scenario names and state field names. Write a board as one string per row, with '.' for an empty square. Merge scenarios that repeat the same setup.`;
}
export function startCapacityStatement(profile:string):string{
 return profile==='game'
  ?`\n\nSIZE OF THE PLAN: The server measures the plan before it can be approved, and returns a plan that does not fit with the measured numbers. The game rules, the final browser contract and the receipts of the finished work travel together in 24,000 characters. State each rule, source and requirement once, in one short sentence. Use short scenario names and state field names. Write a board as one string per row, with '.' for an empty square, never as one entry per square.`
  :`\n\nSIZE OF THE PLAN: The server measures the plan before it can be approved, and returns a plan that does not fit with the measured numbers. The complete plan takes at most 20,000 characters, where a milestone contract that equals finalContract counts once. The final browser contract and the receipts of the finished work travel together in 24,000 characters, and the original user outcome, the direction of the project and all requirements in 12,000. State each requirement once, in one short sentence. Give the browser contract of a milestone only the steps that prove that milestone.`;
}
/** Why a management command is refused: the numbers, the text that causes them and who can shorten it. */
export function packageCapacityReason(measured:{proposed:StartCapacity;without:StartCapacity}):string{
 return measured.without.fits
  ?`${startCapacityDetail(measured.proposed)} The proposed package causes this: the same start fits without it. Shorten the objective, deliverables, interfaces, acceptance and paths of the package and its development instruction by the stated numbers. The start cites the approved milestone, so the package does not need to repeat it.`
  :`${startCapacityDetail(measured.without)} The project text causes this, not the package: the start is over its limit before any package is added. It holds the original outcome, its clarifications, the plan command of the Project Director, the accepted components and the approved specification. The Project Director can shorten its plan command. Any other manager reports this with an exception, reason "resources".`;
}
export function strategyCapacityReason(proposed:StartCapacity):string{
 return `${startCapacityDetail(proposed)} The plan command causes this: every later start repeats its purpose, direction, outcomes, milestones and organizations, and fits without them. Shorten these fields by the stated numbers and keep the original outcome unchanged.`;
}
/** The starts that fit without the proposed strategy and do not fit with it. */
export async function strategyExcess(db:StartDb,p:Project,strategy:ProjectStrategy):Promise<StartCapacity|null>{
 const proposed=await strategyCapacity(db,p,strategy);
 if(proposed.fits)return null;
 const without=await strategyCapacity(db,p,{purpose:'',direction:'',outcomes:[],milestones:[],organizations:[]});
 const caused=overLimit(proposed).filter(check=>!overLimit(without).some(other=>other.name===check.name));
 return caused.length?capacity(caused):null;
}
