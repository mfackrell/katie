import { createHash } from 'node:crypto';
import { z } from 'zod';
import {validateGameAssessmentCapacity} from './game-evidence';
import {validateProjectGame,type ProjectGame} from '../../scripts/project-game-rules.mjs';
import {validateContract} from '../../scripts/project-context.mjs';
import {releasePathDenied,releasePrefixValid} from '../../scripts/project-release-handoff.mjs';
import {beginning,shares} from '@/lib/missions/text-room';
const path = z.string().min(1).max(300).refine(s => s.startsWith('/') && !s.startsWith('//') && !/[\\\s#%]/.test(s) && !s.split('/').some(p => p === '.' || p === '..'), 'Internal application route required');
const step = z.discriminatedUnion('action', [
    z.object({ action: z.literal('goto'), path }).strict(), z.object({ action: z.literal('click'), selector: z.string().min(1).max(500) }).strict(), z.object({ action: z.literal('fill'), selector: z.string().min(1).max(500), value: z.string().min(1).max(2000) }).strict(), z.object({ action: z.literal('expectVisible'), selector: z.string().min(1).max(500) }).strict(), z.object({ action: z.literal('expectText'), selector: z.string().min(1).max(500), value: z.string().max(2000) }).strict(),
]);
const scenarioContract = z.object({ path, scenarios: z.array(z.object({ name: z.string().min(1).max(200), steps: z.array(step).min(1).max(100) }).strict()).min(1).max(20) }).strict();
// What must be visible without scrolling. An entry is named as a step names its element; `cells` is the grid it holds, as
// [columns, rows]. The verifier reads the same shape with its own validator (scripts/project-context.mjs).
const cellCount = z.number().int().min(1).max(40);
const firstScreen = z.array(z.object({ selector: z.string().min(1).max(500).refine(s => s.trim() !== '' && !/[\u0000-\u001f\u007f]/.test(s) && !/^(?:\*|html|body|:root)$/i.test(s.trim()), 'A first-screen element must name application UI'), cells: z.tuple([cellCount, cellCount]).optional() }).strict()).min(1).max(8).refine(list => new Set(list.map(e => e.selector)).size === list.length, 'First-screen selectors must be unique');
export const browserContract = scenarioContract.extend({ firstscreen: firstScreen.optional() });
const planOf = <Contract extends z.ZodTypeAny>(contract: Contract) => z.object({ name: z.string().min(1).max(120), summary: z.string().min(1).max(1800), requirements: z.array(z.string().min(1).max(500)).min(1).max(30), allowedPaths: z.array(z.string().min(1).max(200)).min(1).max(12), milestones: z.array(z.object({ title: z.string().min(1).max(120), instruction: z.string().min(1).max(3500), contract }).strict()).min(1).max(6), finalContract: contract }).strict();
// The output format of a plan that is not a game. A provider's strict format makes every key required, so this one has
// none of the optional keys: with `firstscreen` in it, every such plan would have to declare a first screen.
export const projectPlanOutput = planOf(scenarioContract);
export const projectPlanSchema = planOf(browserContract).extend({ game: z.custom<ProjectGame>().optional() });
export type ProjectPlan = z.infer<typeof projectPlanSchema>;
export function canonical(value: unknown): string { if (Array.isArray(value))
    return '[' + value.map(canonical).join(',') + ']'; if (value && typeof value === 'object')
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical((value as Record<string, unknown>)[k])).join(',') + '}'; return JSON.stringify(value); }
export const digest = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');
/** The files in which an approved game plan places its rules and its computer player. Every coding run of the game names them. */
export function registeredGameFiles(plan:unknown):string[]{
 const game=(plan as {game?:{enginePath?:unknown;acceptance?:{opponent?:{path?:unknown}|null}|null}|null}|null|undefined)?.game;
 return [game?.enginePath,game?.acceptance?.opponent?.path].filter((path):path is string=>typeof path==='string'&&path!=='');
}
// Lossless view of a validated plan. Only canonically identical contracts are
// referenced; the complete expanded specification remains stored and hashed.
export function specificationView(p:ProjectPlan){
 const view={...p,milestones:p.milestones.map(({contract,...m})=>digest(contract)===digest(p.finalContract)?{...m,contractRef:'finalContract'}:{...m,contract})};
 return p.game?{...view,game:{...p.game,acceptance:{...p.game.acceptance,scenarios:p.game.acceptance.scenarios.map((s:Record<string,unknown>)=>{
   const final=p.finalContract.scenarios.find(b=>b.name===s.id);
   if(s.kind==='browser'&&final&&digest(final.steps)===digest(s.steps)){const metadata={...s};delete metadata.steps;return{...metadata,stepsRef:`finalContract.scenarios[name=${String(s.id)}].steps`};}
   return s;
  })}}}:view;
}
/** What a writer may return, measured on specificationView: what a plan repeats counts once. */
export const SPECIFICATION_LIMIT=20000,GAME_SPECIFICATION_LIMIT=40000;
// PostgreSQL stores neither of them, so a plan that holds one could never be measured or saved.
const unstorable = (value: unknown): boolean => typeof value === 'string' ? /[\0\p{Cs}]/u.test(value) : Array.isArray(value) ? value.some(unstorable) : Boolean(value) && typeof value === 'object' && Object.entries(value as object).some(entry => entry.some(unstorable));
/** Two rules that a writer hears before its first draft, and again with the names of what broke them. */
export const PLAN_PATH_RULE = 'Each entry of allowedPaths names, once, a file with its extension or a directory with a closing slash below app/, apps/, components/, lib/, public/, tests/ or docs/, never one of these directories itself, in letters, digits and _ . - [ ] only, with no .env, .git, .github, node_modules, package.json, lock file, .npmrc, vercel.json or next.config in it.';
export const PLAN_ASSERTION_RULE = 'Every scenario has an expectVisible or expectText step, and the selector of such a step names an element of the application, never html, body, :root or *.';
// The writer reads 2,000 characters of a refusal: every broken rule, and beside them as many of the names as fit the room. The others are counted.
function refusal(broken: Array<[rule: string, names: string[]]>, room: number) {
    const lists = broken.filter(([, names]) => names.length).map(([rule, names]) => ({ rule: rule + ' Refused: ', names: [...new Set(names)].map(name => { const shown = beginning(name, 100); return JSON.stringify(shown === name ? name : shown + '…'); }) }));
    const rooms = shares(lists.map(l => l.names.join('; ').length), room - lists.map(l => l.rule).join('\n').length);
    return lists.map(({ rule, names }, i) => { const listed = (n: number) => names.slice(0, n).join('; ') + (n < names.length ? `; and ${names.length - n} more` : ''); let n = names.length; while (n > 1 && listed(n).length > rooms[i]) n--; return rule + listed(n); }).join('\n');
}
// Whether the last milestone and the whole plan demand the same but for the first screen, which has a message of its own.
const sameButFirstScreen = (p: ProjectPlan) => { const [last, final] = [p.milestones.at(-1)!.contract, p.finalContract].map(({ path, scenarios }) => digest({ path, scenarios })); return last === final; };
// The two rules of a plan's `firstscreen`. A step asserts every listed element, because whether an element is covered or
// painted over is judged only where a step asserts it. And the last milestone delivers all that the final contract demands.
function firstScreenFindings(p: ProjectPlan) {
 const contracts=[...p.milestones.map(m=>m.contract),p.finalContract],last=p.milestones.at(-1)!.contract;
 const found=contracts.flatMap(c=>{
  const asserted=new Set(c.scenarios.flatMap(s=>s.steps.flatMap(s=>s.action==='expectVisible'||s.action==='expectText'?[s.selector]:[])));
  return (c.firstscreen??[]).filter(e=>!asserted.has(e.selector)).map(e=>`firstscreen selector ${e.selector} is not asserted: add an expectVisible or expectText step with exactly this selector`);
 });
 if(digest(last)!==digest(p.finalContract)&&sameButFirstScreen(p))found.push("the last milestone's contract must carry the same firstscreen as finalContract");
 return [...new Set(found)];
}
// A writer has few drafts: what the first-screen rules find comes in one message with the first other violation. Whether the
// plan can be stored comes before both, because a finding quotes the plan and is stored with it.
export function validateProjectPlan(raw: unknown) {
 const p=projectPlanSchema.parse(raw);
 if(unstorable(p))throw Error('Specification contains a null character or half of a surrogate pair (a broken emoji), which no database can store; remove it');
 const findings=firstScreenFindings(p);
 try{validateParsedPlan(p,2000-findings.join('; ').length-2);}catch(error){if(!findings.length)throw error;findings.push(error instanceof Error?error.message:String(error));}
 if(findings.length)throw Error(findings.join('; '));
 return p;
}
function validateParsedPlan(p: ProjectPlan, room: number) {
    // A writer has few drafts. It learns every refused path and scenario at once and by name, because it answers a rule that names no place with the same mistake again.
    const contracts = [...p.milestones.map(m => m.contract), p.finalContract];
    // What no release may publish, no coding run may change either. A name without a closing slash allows one file, and a path that is named twice fits no package.
    const paths = p.allowedPaths.filter((prefix, at) => !releasePrefixValid(prefix) || releasePathDenied(prefix.replace(/\/$/, '')) || !/(?:\/|\.[a-zA-Z0-9]+)$/.test(prefix) || p.allowedPaths.indexOf(prefix) !== at);
    const silent = contracts.flatMap(c => c.scenarios.filter(s => !s.steps.some(s => s.action === 'expectText' || s.action === 'expectVisible') || s.steps.some(s => s.action.startsWith('expect') && 'selector' in s && /^(?:\*|html|body|:root)$/i.test(s.selector))).map(s => s.name));
    const named = refusal([['Scope requires isolated application/source/test paths; dependencies, secrets and deployment configuration need a separate decision. ' + PLAN_PATH_RULE, paths], ['Scenarios require actual application assertions. ' + PLAN_ASSERTION_RULE, silent]], room);
    if (named) throw Error(named); for (const c of contracts) {
    if (new Set(c.scenarios.map(s => s.name)).size !== c.scenarios.length)
        throw Error('Browser scenario names must be unique within each contract');
    const steps=c.scenarios.reduce((n,s)=>n+s.steps.length,0);
    if(steps>100)throw Error(`Browser contract ${c.path} has ${steps} total steps across ${c.scenarios.length} scenarios; maximum 100 TOTAL steps per contract. Consolidate repeated setup into end-to-end scenarios, retaining every required state assertion, invalid action and reload check. Updating finalContract also requires identical updates to the final milestone contract and registered browser scenarios.`);
    // A coding run reads its contract with these rules. What it would refuse goes back to the writer of the plan instead.
    const refused = (contract: unknown) => { try { validateContract(contract); return null; } catch (error) { return (error as Error).message; } }, reason = refused(c);
    if (reason) {
        const s = c.scenarios.find(s => refused({ path: '/', scenarios: [s] }));
        throw Error(`No coding run can read ${s ? `scenario ${JSON.stringify(s.name)} of ` : ''}the browser contract ${c.path}: ${reason}. Every path, name, selector, filled value and expected text is one line without control characters and has a visible character; only an expected text may be empty.`);
    }
} if (digest(p.milestones.at(-1)!.contract) !== digest(p.finalContract) && !sameButFirstScreen(p))
    throw Error('Final milestone must execute the entire final acceptance contract'); if(p.game){validateProjectGame(p.game,p.allowedPaths,p.finalContract);validateGameAssessmentCapacity(p);if(canonical(specificationView(p)).length>GAME_SPECIFICATION_LIMIT)throw Error('Specification exceeds the 40,000-character lossless game approval/evidence package; preserve requirements and remove duplicate explanatory material');}
    // A contract that equals finalContract is counted once, as every plan needs both.
    else { const characters = canonical(specificationView(p)).length; if (characters > SPECIFICATION_LIMIT)
        throw Error(`Specification needs ${characters.toLocaleString('en-US')} characters, maximum ${SPECIFICATION_LIMIT.toLocaleString('en-US')}; a milestone contract that equals finalContract is counted once. Preserve every requirement; state each one once, shorten the instructions and give a milestone contract only the steps that prove that milestone`); } }
// A Project Director orders one package that covers the whole approved contract (project_package_command). A valid plan in several
// cumulative milestones becomes that one increment in a covered project, with every instruction in its order; the last milestone
// already carries the final contract. Nothing is cut: instructions that are too long for one milestone go back to the writer.
export function singleIncrement(p:ProjectPlan):ProjectPlan{
 if(p.milestones.length===1)return p;
 const instruction=p.milestones.map((m,i)=>`${i+1}. ${m.title}: ${m.instruction}`).join('\n');
 if(instruction.length>3500)throw Error(`This project has one coding milestone. The instructions of these ${p.milestones.length} milestones have ${instruction.length.toLocaleString('en-US')} characters together, maximum 3,500. Write one milestone that delivers the complete outcome: state each instruction once and leave out what the requirements and the final contract say already`);
 return {...p,milestones:[{title:p.name,contract:p.finalContract,instruction}]};
}
export function projectMessage(id: string, status: string, text: string) { return `<!-- katie-project-status:${id}:${status} -->\n\n${text}`; }
export function projectId(request: string) { const h = createHash('sha256').update('katie-project:' + request).digest('hex'); return h.slice(0, 8) + '-' + h.slice(8, 12) + '-4' + h.slice(13, 16) + '-a' + h.slice(17, 20) + '-' + h.slice(20, 32); }
