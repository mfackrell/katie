import { createHash } from 'node:crypto';
import { z } from 'zod';
import {validateGameAssessmentCapacity} from './game-evidence';
import {gameContractProblems,validateProjectGame,type ProjectGame} from '../../scripts/project-game-rules.mjs';
import {validateContract} from '../../scripts/project-context.mjs';
import {definitionSchema,validateDefinition} from './definition-of-done';
import {beginning,shares} from '@/lib/missions/text-room';
const path = z.string().min(1).max(300).refine(s => s.startsWith('/') && !s.startsWith('//') && !/[\\\s#%]/.test(s) && !s.split('/').some(p => p === '.' || p === '..'), 'Internal application route required');
const step = z.discriminatedUnion('action', [
    z.object({ action: z.literal('goto'), path }).strict(), z.object({ action: z.literal('click'), selector: z.string().min(1).max(500) }).strict(), z.object({ action: z.literal('fill'), selector: z.string().min(1).max(500), value: z.string().min(1).max(2000) }).strict(), z.object({ action: z.literal('expectVisible'), selector: z.string().min(1).max(500) }).strict(), z.object({ action: z.literal('expectText'), selector: z.string().min(1).max(500), value: z.string().max(2000) }).strict(),
]);
export const browserContract = z.object({ path, scenarios: z.array(z.object({ name: z.string().min(1).max(200), steps: z.array(step).min(1).max(100) }).strict()).min(1).max(20) }).strict();
export const projectPlanSchema = z.object({ name: z.string().min(1).max(120), summary: z.string().min(1).max(1800), requirements: z.array(z.string().min(1).max(500)).min(1).max(30), allowedPaths: z.array(z.string().min(1).max(200)).min(1).max(12), milestones: z.array(z.object({ title: z.string().min(1).max(120), instruction: z.string().min(1).max(3500), contract: browserContract }).strict()).min(1).max(6), finalContract: browserContract, game: z.custom<ProjectGame>().optional(), definitionOfDone: definitionSchema.optional() }).strict();
export type ProjectPlan = z.infer<typeof projectPlanSchema>;
export function canonical(value: unknown): string { if (Array.isArray(value))
    return '[' + value.map(canonical).join(',') + ']'; if (value && typeof value === 'object')
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical((value as Record<string, unknown>)[k])).join(',') + '}'; return JSON.stringify(value); }
export const digest = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');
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
export const PLAN_PATH_RULE = 'Each entry of allowedPaths names a file or a directory below app/, apps/, components/, lib/, public/, tests/ or docs/, never one of these directories itself, in letters, digits and _ . - [ ] only, with no .env, .github or node_modules in it.';
export const PLAN_ASSERTION_RULE = 'Every scenario has an expectVisible or expectText step, and the selector of such a step names an element of the application, never html, body, :root or *.';
// The writer reads 2,000 characters of a refusal: every broken rule, and beside them as many of the names as fit. The others are counted.
function refusal(broken: Array<[rule: string, names: string[]]>) {
    const lists = broken.filter(([, names]) => names.length).map(([rule, names]) => ({ rule: rule + ' Refused: ', names: [...new Set(names)].map(name => { const shown = beginning(name, 100); return JSON.stringify(shown === name ? name : shown + '…'); }) }));
    const rooms = shares(lists.map(l => l.names.join('; ').length), 2000 - lists.map(l => l.rule).join('\n').length);
    return lists.map(({ rule, names }, i) => { const listed = (n: number) => names.slice(0, n).join('; ') + (n < names.length ? `; and ${names.length - n} more` : ''); let n = names.length; while (n > 1 && listed(n).length > rooms[i]) n--; return rule + listed(n); }).join('\n');
}
/** A plan written for an owner's request (its ownerStatements) says when that request is fulfilled. */
export function requireDefinition(p: ProjectPlan, statements: string[] | null | undefined): ProjectPlan {
    if (!statements?.length) return p;
    if (!p.definitionOfDone) throw Error('The plan needs definitionOfDone: every statement of the owner, its measurable criteria and the live checks that prove it');
    validateDefinition(p.definitionOfDone, statements, p.finalContract.scenarios.map(s => s.name));
    return p;
}
/** The numbered request a specification mission was given, or null for one that started before there was a definition. */
export const statementsOf = (evidence: unknown) => { const s = (evidence as {ownerStatements?: unknown} | null | undefined)?.ownerStatements; return Array.isArray(s) ? s.map(String) : null; };
export function validateProjectPlan(raw: unknown) {
    const p = projectPlanSchema.parse(raw);
    planRules(p, message => { throw Error(message); });
    return p;
}
/** The rules of a plan that has its form. Each broken one is given to refuse: validation stops at the first, a diagnosis lists all. */
function planRules(p: ProjectPlan, refuse: (message: string) => void, gameRules?: () => unknown) {
    if (unstorable(p))
        refuse('Specification contains a null character or half of a surrogate pair (a broken emoji), which no database can store; remove it');
    // A writer has few drafts. It learns every refused path and scenario at once and by name, because it answers a rule that names no place with the same mistake again.
    const contracts = [...p.milestones.map(m => m.contract), p.finalContract];
    const paths = p.allowedPaths.filter(prefix => !/^(?:app|apps|components|lib|public|tests|docs)\/[a-zA-Z0-9_./[\]-]+\/?$/.test(prefix) || prefix.split('/').some(s => s === '.' || s === '..') || /\.env|\.github|node_modules/.test(prefix));
    const silent = contracts.flatMap(c => c.scenarios.filter(s => !s.steps.some(s => s.action === 'expectText' || s.action === 'expectVisible') || s.steps.some(s => s.action.startsWith('expect') && 'selector' in s && /^(?:\*|html|body|:root)$/i.test(s.selector))).map(s => s.name));
    const named = refusal([['Scope requires isolated application/source/test paths; dependencies, secrets and deployment configuration need a separate decision. ' + PLAN_PATH_RULE, paths], ['Scenarios require actual application assertions. ' + PLAN_ASSERTION_RULE, silent]]);
    if (named) refuse(named);
    for (const c of contracts) {
        if (new Set(c.scenarios.map(s => s.name)).size !== c.scenarios.length)
            refuse('Browser scenario names must be unique within each contract');
        const steps = c.scenarios.reduce((n, s) => n + s.steps.length, 0);
        if (steps > 100) refuse(`Browser contract ${c.path} has ${steps} total steps across ${c.scenarios.length} scenarios; maximum 100 TOTAL steps per contract. Consolidate repeated setup into end-to-end scenarios, retaining every required state assertion, invalid action and reload check. Updating finalContract also requires identical updates to the final milestone contract and registered browser scenarios.`);
        // A coding run reads its contract with these rules. What it would refuse goes back to the writer of the plan instead.
        const refused = (contract: unknown) => { try { validateContract(contract); return null; } catch (error) { return (error as Error).message; } }, reason = refused(c);
        if (reason) {
            const s = c.scenarios.find(s => refused({ path: '/', scenarios: [s] }));
            refuse(`No coding run can read ${s ? `scenario ${JSON.stringify(s.name)} of ` : ''}the browser contract ${c.path}: ${reason}. Every path, name, selector, filled value and expected text is one line without control characters and has a visible character; only an expected text may be empty.`);
        }
    }
    if (digest(p.milestones.at(-1)!.contract) !== digest(p.finalContract))
        refuse('Final milestone must execute the entire final acceptance contract');
    if (p.game) {
        if (gameRules) gameRules(); else validateProjectGame(p.game,p.allowedPaths,p.finalContract);
        try { validateGameAssessmentCapacity(p); } catch (error) { refuse((error as Error).message); }
        if (canonical(specificationView(p)).length>GAME_SPECIFICATION_LIMIT) refuse('Specification exceeds the 40,000-character lossless game approval/evidence package; preserve requirements and remove duplicate explanatory material');
    }
    // A contract that equals finalContract is counted once, as every plan needs both.
    else {
        const characters = canonical(specificationView(p)).length;
        if (characters > SPECIFICATION_LIMIT)
            refuse(`Specification needs ${characters.toLocaleString('en-US')} characters, maximum ${SPECIFICATION_LIMIT.toLocaleString('en-US')}; a milestone contract that equals finalContract is counted once. Preserve every requirement; state each one once, shorten the instructions and give a milestone contract only the steps that prove that milestone`);
    }
}
/** Where a value of a plan stands, as its writer addresses it: definitionOfDone.context[0]. */
export const fieldPath = (path: ReadonlyArray<string | number>) => path.reduce<string>((all, part) => typeof part === 'number' ? `${all}[${part}]` : all ? `${all}.${part}` : part, '');
function shapeProblems(error: z.ZodError): string[] {
    return error.issues.flatMap(issue => issue.code === 'invalid_union'
        ? [`${fieldPath(issue.path)}: matches none of the allowed forms (${[...new Set(issue.unionErrors.flatMap(e => e.issues.map(i => `${fieldPath(i.path.slice(issue.path.length)) || 'value'}: ${i.message}`)))].slice(0, 6).join('; ')})`]
        : [`${fieldPath(issue.path) || 'the specification'}: ${issue.message}`]);
}
/** Everything that keeps a saved draft from being a valid plan, each with the field it is about. An empty list says that
 * the validation accepts it; nothing here accepts a plan that the validation refuses. */
export function planProblems(raw: unknown, game: boolean, statements: string[] | null | undefined): string[] {
    const found: string[] = [], attempt = (check: () => unknown) => { try { check(); } catch (error) { found.push(error instanceof z.ZodError ? shapeProblems(error).join('\n') : (error as Error).message); } };
    const shape = projectPlanSchema.safeParse(raw), draft = raw as ProjectPlan | null;
    const registered = (p: ProjectPlan) => { for (const problem of gameContractProblems(p.game, p.allowedPaths, p.finalContract)) found.push('Game contract invalid: ' + problem); };
    if (game && !draft?.game) found.push('game: a game specification requires source-grounded rules, a pure engine and registered acceptance');
    if (shape.success) {
        attempt(() => planRules(shape.data, message => found.push(message), () => registered(shape.data)));
        attempt(() => requireDefinition(shape.data, statements));
    } else {
        found.push(...shapeProblems(shape.error));
        // A field of the wrong form elsewhere does not hide what is wrong with the game.
        if (draft?.game && Array.isArray(draft.allowedPaths) && Array.isArray(draft.finalContract?.scenarios)) registered(draft);
    }
    return [...new Set(found)];
}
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
