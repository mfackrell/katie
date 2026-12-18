import type {VisualIssue,VisualProfile,PlatformFinding} from './project-browser-engine.mjs';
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
/** One remedy sentence per finding code ('' when the code has none). */
export const REMEDIES:Readonly<Record<string,string>>;
export function remedyFor(code:string):string;
