import {createHash} from 'node:crypto';
import {WORKER_BASE} from './initial-review-request';
import {GAME_SPECIFICATION_FORMAT,GAME_SPECIFICATION_EXECUTION_RULES} from '@/lib/projects/game-specification-format';
import {getObjectiveFirstInstruction} from '@/lib/chat/deliverable-standard';
import {projectPlanSchema,validateProjectPlan,specificationView,canonical,PLAN_ASSERTION_RULE,PLAN_PATH_RULE,statementsOf} from '@/lib/projects/contract';
import {DEFINITION_RULE,DEFINITION_REVIEW} from '@/lib/projects/definition-of-done';
import {gameAssessmentCapacity} from '@/lib/projects/game-evidence';
import {gameCoverageRepair} from '@/lib/projects/game-coverage-repair.mjs';
import {GAME_RULE_CATEGORIES} from '../../scripts/project-game-rules.mjs';
import {parseJSON,type Claim,type Assignment} from './types';
import {jsonObjectInput} from './json-object-input';
import {fitsMissionEnvelope,missionInputLimit,missionOutputLimit} from './request-budget';
import {requestWithReading,type RepositoryReading} from './source-selection';
import {smartJsonbChars} from '@/lib/projects/smart-diagnostics';
import {fittedInventory} from '@/lib/projects/smart-completion';
import type {ReviewInputCount} from '@/lib/projects/initial-review-commissioning';

type Row=Record<string,unknown>;
/** The retained V1 correction has one rejected paid draft and no completed
 * technical work in its fresh child. Commission and execute this same input,
 * with the reading of the repository once its step has made one; full validation,
 * output limits and independent review remain unchanged. */
export function retainedSpecificationRepairRequest(claim:Claim,jobs:Assignment[]){
 const {mission,job}=claim,evidence=mission.project_evidence as Row|null;
 const checkpoint=evidence?.rejectedSpecificationCheckpoint as Row|undefined;
 const raw=job.result?.rejectedSpecification;
 if(mission.project_kind!=='specification'||evidence?.projectProfile!=='game'
  ||(evidence?.specificationBudget as Row|undefined)?.version!==1||!checkpoint
  ||job.role!=='compose'||job.job_key!=='compose'||typeof raw!=='string'
  ||job.result?.sourceCandidateId!==checkpoint.sourceJobId||job.result?.sourceCandidateHash!==checkpoint.sourceHash
  ||createHash('sha256').update(raw).digest('hex')!==checkpoint.sourceHash)return null;
 if(jobs.some(j=>j.status==='completed'&&j.role!=='plan')
  ||Array.isArray((evidence?.specificationRecovery as Row|undefined)?.priorReviews)
   &&((evidence!.specificationRecovery as Row).priorReviews as unknown[]).length)
  throw Error('Retained specification correction evidence changed');
 const agent=mission.team.find(a=>a.id===job.agent_id);if(!agent)throw Error('Saved correction worker unavailable');
 const plan=projectPlanSchema.parse(parseJSON(raw));
 let currentValidation='';try{validateProjectPlan(plan);}catch(error){currentValidation=error instanceof Error?error.message:String(error);}
 const covered=new Set(plan.game?.acceptance?.scenarios?.flatMap((s:Row)=>Array.isArray(s.ruleIds)?s.ruleIds:[])??[]);
 const missingRuleCoverage=plan.game?.rules?.rules?.filter((r:Row)=>r.status!=='unresolved'&&!covered.has(r.id)).map((r:Row)=>r.id)??[];
 const rejectedDraft={currentValidation,assessmentCapacity:gameAssessmentCapacity(plan),allowedRuleCategories:GAME_RULE_CATEGORIES,missingRuleCoverage,
  uniqueCharacters:canonical(specificationView(plan)).length,uniqueCharacterLimit:40000,status:'REJECTED, not approved evidence',
  specification:specificationView(plan),instruction:'Repair this saved draft against validation feedback and the original requirements. Server-generated contractRef/stepsRef resolve to the identical finalContract content. Return fully expanded JSON, never references. Prefer one complete milestone when the original brief permits it. Keep at most 100 total browser steps per contract; consolidate repeated setup while retaining all requirements. Also keep unique specification content below 40,000 characters.'};
 const input=requestWithReading(evidence?.repositoryReading as RepositoryReading|undefined,missionInputLimit(claim),repositoryReading=>JSON.stringify({
  objective:mission.objective,projectPhase:mission.project_kind,...(repositoryReading?{projectEvidence:{repositoryReading}}:{}),rejectedDraft,coverageRepair:gameCoverageRepair(plan),
  assignment:job.instruction,specificationValidationFeedback:job.result?.specificationValidationFeedback,evidence:[]}));
 const instruction=WORKER_BASE+specificationPhaseRule(evidence)+'\n'+GAME_SPECIFICATION_FORMAT+'\nSaved responsibilities: '+agent.config.instructions+'\n'+getObjectiveFirstInstruction()+'\n'+FINAL_DELIVERABLE_INSTRUCTION;
 if(!fitsMissionEnvelope(instruction,input,missionInputLimit(claim)))throw Error('Retained specification correction exceeds its existing worker envelope');
 return {instruction,input,outputTokens:missionOutputLimit(claim,input)};
}

export function retainedSpecificationCountRequest(request:NonNullable<ReturnType<typeof retainedSpecificationRepairRequest>>&{edits?:boolean},model:string){
 return jsonObjectInput({model,instructions:request.instruction+(request.edits?'':GAME_SPECIFICATION_EXECUTION_RULES),
  input:[{role:'user',content:request.input}],text:{format:{type:'json_object'}}});
}

export function retainedSpecificationSmart(input:{request:NonNullable<ReturnType<typeof retainedSpecificationRepairRequest>>;
 sourceContract:Row;job:Assignment;principal:Row;worker:Row;missionDeadline:unknown;projectDeadline:unknown;
 counted:ReviewInputCount;routingTokens:number;contextLimit:number;metered?:boolean;now?:number}){
 const {request,sourceContract,job,principal,worker,counted,routingTokens}=input;
 const source=sourceContract.contract as Row|undefined;
 if(!source||sourceContract.worker_id!==worker.id||sourceContract.manager_id!==principal.id
  ||sourceContract.role!=='compose'||source.parentObjective!==principal.objective
  ||sourceContract.agent_version!==worker.agentVersion||source.maxAssignments!==1
  ||!Number.isSafeInteger(sourceContract.token_limit)||Number(sourceContract.token_limit)<=0
  ||source.tokens!==sourceContract.token_limit||!Array.isArray(source.paths)||source.paths.length
  ||!Number.isSafeInteger(routingTokens)||routingTokens<=0
  ||!Number.isSafeInteger(counted.inputTokens)||counted.inputTokens<0)
  throw Error('Retained specification source SMART or sizing reference changed');
 const countRequest=retainedSpecificationCountRequest(request,counted.model);
 if(createHash('sha256').update(JSON.stringify(countRequest)).digest('hex')!==counted.requestHash)
  throw Error('Retained specification input count does not match execution');
 // V1 already reserves at least 6k output for a schema repair; native routing,
 // stage, worker and project reservations still enforce every actual request.
 const minimumTokens=counted.inputTokens+256+6000+routingTokens;
 // Where usage is only recorded, the correction gets what it needs instead of what the first draft was given.
 const tokens=Math.max(Number(sourceContract.token_limit),input.metered&&Number.isSafeInteger(minimumTokens)?minimumTokens:0),seconds=Number((source.estimate as Row|undefined)?.seconds);
 const cutoff=Math.min(...[input.missionDeadline,worker.deadline,principal.deadline,input.projectDeadline,source.deadline].map(v=>Date.parse(String(v))));
 if(!Number.isSafeInteger(minimumTokens)||minimumTokens>tokens)
  throw Error(`Retained specification correction needs ${minimumTokens} tokens (counted input ${counted.inputTokens}, counting headroom 256, minimum output 6000, retained routing ${routingTokens}); existing allocation ${tokens}. Request ${counted.requestHash}. No management inference was purchased.`);
 if(!Number.isSafeInteger(seconds)||seconds<1||!Number.isFinite(cutoff)||cutoff-(input.now??Date.now())<seconds*1000)
  throw Error(`Retained specification correction needs ${seconds} seconds; remaining window ${Math.floor((cutoff-(input.now??Date.now()))/1000)} seconds. Request ${counted.requestHash}. No management inference was purchased.`);
 // The declared size is the request the correction runs in, less the room its own contract text takes of the same limit.
 const smart=fittedInventory({...source,instruction:job.instruction,tokens,maxAssignments:1,deadline:new Date(cutoff).toISOString(),
  inventory:[{item:'Complete actual retained specification worker input, including original objective, full rejected draft projection, all current validation and rule coverage diagnostics, assigned correction and dependency evidence',contextChars:Array.from(request.input).length}],
  estimate:{basis:'declared_inventory',tokens:minimumTokens,seconds,
   rationale:JSON.stringify({requestHash:counted.requestHash,provider:counted.provider,model:counted.model,inputTokens:counted.inputTokens,minimumOutputTokens:6000,routingTokens,countedAt:counted.checkedAt}),
   uncertainty:'Authenticated input count and retained routing reservation size this established correction. Native admission still checks the selected model, complete provider request, all existing stage/worker/project limits and financial authority. Worker instructions retain their separate original bound.'}},input.contextLimit);
 const contextChars=smartJsonbChars(smart)+smart.inventory[0].contextChars;
 if(contextChars>input.contextLimit)throw Error(`Retained specification context requires ${contextChars} characters (actual input ${smart.inventory[0].contextChars}, SMART ${smartJsonbChars(smart)}); existing bound ${input.contextLimit}. Request ${counted.requestHash}. No management inference was purchased.`);
 return smart;
}

const NOT_INSPECTED=', and do not claim to have inspected it';
export const SPECIFICATION_PHASE_RULE = '\nSERVER-ASSIGNED PROJECT PHASE: specification. This mission produces the complete specification JSON requested in its objective, using the supplied reviewed research. The original build goal defines requirements for that specification; implementation belongs to later approved development missions. This read-only phase does not need repository execution tools. The project controller checks the connected repository and execution prerequisites before coding approval. Do not infer that the project lacks a repository from this mission having no repository write binding'+NOT_INSPECTED+'. Follow this phase and the authoritative objective if a generated assignment instead requests implementation or a repository-access blocker report.';
export const FINAL_DELIVERABLE_INSTRUCTION = 'Return only the final deliverable addressing the entire objective and saved review findings. When reporting completed development, the verified changedFiles patches, validation excerpts and immutable SHAs are authoritative. Report the actual work; never rewrite a file or reconstruct a diff as if it were committed. Quote exact content only from the supplied patch. Never invent check commands or outputs; cite the supplied check evidence. Apply whole-deliverable length limits to the ENTIRE response, including evidence, tables and source links. Apply section-specific length limits only to their named sections. Do not add a separate package, duplicated calculations, process commentary, or an offer of future work outside that limit.';
const BROWSER_CONTRACT_RULE='\nBROWSER CONTRACT: its scenarios are executed on the built application in a sandbox without network, credentials, sign-in or stored data, and again on its deployment in a signed-out browser. Every scenario starts with an empty browser; a download, a popup or a request to another host fails it. The final contract therefore covers the entire goal as far as the application itself shows it under these conditions; a scenario that cannot pass under them can never be completed. What needs a signed-in session, an AI model, the saved data of an account or another person stays a full requirement outside the contract: it names its own proof, such as a test with a stand-in that exists only in that test, and the definition of done proves it on production after the deployment. A switch in the product that simulates such a result for the contract is a defect. So is an element, a text or a style that this work would create only so that the contract finds it: a scenario checks what a visitor uses, before and after this work. When a signed-out visitor sees nothing of the goal, the contract checks existing signed-out behaviour near the change that must keep working, and the requirements name the tests that prove the goal itself.\nWHAT IS DUE WHEN: development delivers code and tests, and is complete without a deployment. A requirement that only a deployment can prove (live provider receipts, observed production use, release or CI records) begins with "After deployment:", stands apart from the requirements of development, and is no part of a milestone instruction, except for what the product itself must record to make the later check possible.';
const PLAN_FORM_RULE='\nFORM OF THE PLAN: '+PLAN_PATH_RULE+' '+PLAN_ASSERTION_RULE+' A plan that breaks one of these rules is returned without a review.';
/** The phase rule of a specification: with a reading of the repository, what exists is known, what is new is said to be new, and the contract asks only for what can be executed. */
export function specificationPhaseRule(evidence:unknown):string{
 const definition=statementsOf(evidence)?DEFINITION_RULE+'\nIts review: '+DEFINITION_REVIEW:'';
 if(!(evidence as {repositoryReading?:unknown}|null|undefined)?.repositoryReading)return SPECIFICATION_PHASE_RULE+PLAN_FORM_RULE+definition;
 return SPECIFICATION_PHASE_RULE.replace(NOT_INSPECTED,'')+PLAN_FORM_RULE+'\nREPOSITORY READING: projectEvidence.repositoryReading is the server\'s own read-only reading of the connected repository at the commit it names: numbered excerpts of chosen files and the layout of its directories. It is the evidence for what exists, and it is newer than the reviewed research, which had no access to the repository. Every existing file, route, selector, visible text, interface, helper or test hook that the specification builds on comes from this reading, from the prior project or from the original request. Everything else the specification names is new: its requirements or instructions say that this work creates it, and its files are inside allowedPaths. Such a new name needs no evidence that it already exists; it is right when it is used consistently and this work can create it within allowedPaths. What the reading does not show is unknown, not missing; only the paths it reports as not existing are known to be absent. Where the specification depends on existing source that is not shown, it says that the implementation reads that source first, and states no detail of it as a fact. Never claim to have read more than the excerpts.'+BROWSER_CONTRACT_RULE+definition;
}
