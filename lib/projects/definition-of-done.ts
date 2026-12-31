// The definition of done: what the owner asked for, statement by statement, the criteria that make each outcome
// measurable, and the checks that prove it. It is part of the plan the owner's approval freezes (project_definitions),
// and only its outcomes, proven on production, complete a project (project_definition_unmet).
import {z} from 'zod';
import {LIMIT,validateLiveScenarios,type LiveScenario} from '../../scripts/project-live-contract.mjs';

const verification=z.union([z.object({live:z.string().min(1).max(200)}).strict(),z.object({contract:z.string().min(1).max(200)}).strict(),
 z.object({record:z.enum(['full_ci','independent_review','release'])}).strict()]);
export const definitionSchema=z.object({
 outcomes:z.array(z.object({statements:z.array(z.number().int().min(1)).min(1).max(60),criteria:z.array(z.string().min(1).max(600)).min(1).max(12),
  verify:z.array(verification).min(1).max(12)}).strict()).min(1).max(30),
 context:z.array(z.number().int().min(1)).max(60),
 live:z.array(z.object({name:z.string(),signedIn:z.boolean(),steps:z.array(z.record(z.unknown())),cleanup:z.array(z.record(z.unknown())).optional()}).strict()).min(1).max(12),
}).strict();
export type DefinitionOfDone=Omit<z.infer<typeof definitionSchema>,'live'>&{live:LiveScenario[]};

export type StoredDefinition={definition:Pick<DefinitionOfDone,'outcomes'|'live'>;source:string;owner_message:string|null};
/** What the owner changed after the plan was approved, for whoever builds or judges the work by that plan. */
export const ownerChange=(d:StoredDefinition|null|undefined)=>d?.source==='owner_amendment'&&d.owner_message
 ?{rule:'The owner changed the request after its objective, plan and package were written. Where they differ, these words of the owner and the criteria decide.',message:d.owner_message}:null;

/** The owner's request in numbered statements: its sentences and lines, verbatim and complete, in their order. */
export function ownerStatements(objective:string,clarifications=''):string[]{
 const parts=[objective,clarifications].join('\n').split(/\n+|(?<=[.!?;])\s+(?=\S)/).map(s=>s.trim()).filter(Boolean);
 // A fragment without a word of its own belongs to the statement before it.
 return parts.reduce<string[]>((all,part)=>{if(all.length&&!/[\p{L}\p{N}]{2,}/u.test(part))all[all.length-1]+=' '+part;else all.push(part);return all;},[]);
}

/** Throws everything that keeps a definition from deciding completion, so its writer corrects it at once. */
export function validateDefinition(raw:unknown,statements:string[],contractScenarios:string[]):DefinitionOfDone{
 const definition=definitionSchema.parse(raw),problems:string[]=[];
 const attempt=(check:()=>unknown)=>{try{check();}catch(error){problems.push((error as Error).message);}};
 // Each check by itself, so that one that proves nothing does not hide the next one.
 for(const check of definition.live)attempt(()=>validateLiveScenarios([check]));
 if(!problems.length)attempt(()=>validateLiveScenarios(definition.live));
 const mapped=definition.outcomes.flatMap(o=>o.statements),known=new Set([...mapped,...definition.context]);
 const missing=statements.map((_,i)=>i+1).filter(n=>!known.has(n)),unknown=[...known].filter(n=>n>statements.length),both=definition.context.filter(n=>mapped.includes(n));
 if(missing.length)problems.push('Statements of the owner without an outcome: '+missing.map(n=>`${n} (${JSON.stringify(statements[n-1].slice(0,90))})`).join('; '));
 if(unknown.length)problems.push('There are no statements '+unknown.join(', '));
 if(both.length)problems.push('Statements that are both outcome and context: '+both.join(', '));
 const live=new Set(definition.live.map(l=>l.name)),contract=new Set(contractScenarios),used=new Set<string>();
 definition.outcomes.forEach((outcome,i)=>{for(const v of outcome.verify){
  if('live' in v){used.add(v.live);if(!live.has(v.live))problems.push(`Outcome ${i+1} names the unknown live check ${JSON.stringify(v.live)}`);}
  if('contract' in v&&!contract.has(v.contract))problems.push(`Outcome ${i+1} names the unknown finalContract scenario ${JSON.stringify(v.contract)}`);
 }});
 for(const name of live)if(!used.has(name))problems.push(`Live check ${JSON.stringify(name)} proves no outcome`);
 if(problems.length)throw Error(('The definition of done is incomplete. '+problems.join('. ')).slice(0,2000));
 return definition as DefinitionOfDone;
}

/** What the writer of a plan is told. The statements themselves are in projectEvidence.ownerStatements. */
export const DEFINITION_RULE='\nDEFINITION OF DONE: the plan also has definitionOfDone:{outcomes:[{statements,criteria,verify}],context,live}. projectEvidence.ownerStatements is the owner\'s request verbatim, in numbered statements (the first is 1). '
 +'Every statement appears in the outcome that delivers it, or in context when it asks for no outcome of its own (background, how to work). An outcome states in criteria what is measurably true when it is delivered, weaker than the owner\'s words in nothing. verify names what proves it: {live:name}, {contract:name of a finalContract scenario}, or {record:"full_ci"|"independent_review"|"release"} for what only such a record shows. '
 +'live is [{name,signedIn,steps}], run on production after the deployment with real integrations and, where signedIn is true, as the signed-in owner; this is the place for what the browser contract cannot show. Each live check uses the product as a person would and then reads the result: it plays to the end, sends the request, reads what was stored. An element or label that exists proves nothing. '
 +'Actions: goto(path), click(selector), clickAny(selectors: 1 to '+LIMIT.selectors+', the first usable one is clicked), fill(selector,value: in a dropdown the value or text of an option), expectText(selector,value), expectMatch(selector,pattern: regular expression), expectApi(path,pattern,count?: same-origin GET), expectResponse(path,pattern,count?: what the server answered to the requests of the page itself, for the origin of a result the page does not show), expectVisible(selector), expectAbsent(selector), repeat(until:{selector,pattern},max,steps: max is 1 to '+LIMIT.repeat+'; a round runs all its steps before until is read, so a longer game puts several moves in one round and ends each clickAny with a selector that stays usable after the game); within gives a step up to 90 seconds; {{run}} is a text unique to the run. At most '+LIMIT.scenarios+' live checks of 170 seconds and '+LIMIT.steps+' written steps each, the steps inside repeat and cleanup included. '
 +'A check that creates something also has cleanup: the steps that remove or stop it again, run whether the check passed or not. Nothing beyond the owner\'s request is an outcome.';
export const DEFINITION_REVIEW='The definitionOfDone captures the owner\'s request completely: every ownerStatement is delivered by an outcome whose criteria are measurable and no weaker than its words, only background is context, and the named checks would fail if the outcome were missing, simulated or only labelled.';
