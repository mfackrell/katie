import type {VisualIssue,VisualProfile,PlatformFinding} from './project-browser-engine.mjs';
import type {FirstScreenEntry} from './project-context.mjs';
export const PLATFORM_FINDINGS_LIMIT:number;
/** Returns the list unchanged (an absent list is empty); throws 'Invalid platform findings' otherwise. */
export function validatePlatformFindings(value:unknown):PlatformFinding[];
/** Splits the findings of one inspected page state in one profile; matching is exact and counted. */
export function attributeIssues<T extends VisualIssue>(issues:readonly T[],excused:readonly PlatformFinding[]|undefined,profileId:string):{project:T[];platform:T[]};
export function platformReference(audited:ReadonlyArray<{id:string;issues:readonly VisualIssue[]}>):{findings:PlatformFinding[];omitted:number};
/** Reviewer-facing text for findings that are outside the candidate's scope; '' when there are none. */
export function formatPlatformFindings(findings:readonly PlatformFinding[]|undefined,options?:{limit?:number}):string;
export function profileSetLabel(ids:readonly string[],profiles:readonly VisualProfile[]):string;
export function describeProfiles(profiles:readonly VisualProfile[]):string;
/** Where one listed element stands (client pixels, nothing scrolled, animations at rest), the part of the window its clipping ancestors leave, and the ancestor that sets each limit. */
export type FirstScreenFact={displayed:false}|{displayed:true;width:number;height:number;box:FirstScreenEdges;area:FirstScreenEdges;by:Partial<Record<keyof FirstScreenEdges,string>>};
export type FirstScreenEdges={left:number;top:number;right:number;bottom:number};
/** What the verdict of one listed element says, in whole pixels; equal records mean an equal verdict and equal text. */
export type FirstScreenRecord={displayed:boolean;outside?:[side:string,beyond:number][];visible?:string;by?:string[];small?:string};
/** Runs in the page (self-contained). `found` holds, by position, matches the page's own selector engine cannot resolve. */
export function firstScreenFacts(input:{selectors:readonly string[];found?:Element[][]}):FirstScreenFact[];
export function measureFirstScreen(page:unknown,selectors:readonly string[]):Promise<FirstScreenFact[]>;
export function judgeFirstScreen(list:readonly FirstScreenEntry[],facts:readonly FirstScreenFact[],options:{minimum:number;opening?:boolean}):{records:FirstScreenRecord[];findings:VisualIssue[]};
export function sameFirstScreen(first:readonly FirstScreenRecord[]|null,second:readonly FirstScreenRecord[]|null):boolean;
export function unsettledFirstScreen(selector:string):VisualIssue;
/** One remedy sentence per finding code ('' when the code has none). */
export const REMEDIES:Readonly<Record<string,string>>;
export function remedyFor(code:string):string;
