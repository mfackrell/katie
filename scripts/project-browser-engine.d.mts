export type AcceptanceCheck={name:string;passed:boolean;detail:string};
export type PreviewCookie={name:string;value:string;url:string;httpOnly:boolean;secure:boolean;sameSite:'Lax'|'Strict'|'None';expires?:number};
export function localRequestAllowed(raw:string,origin:string,method?:string):boolean;
export function protectedPreviewHeaders(url:string,origin:string,original:Record<string,string>,cookies:PreviewCookie[]):Record<string,string>;

export function platformToolbar(raw:string,type:string,deployed:boolean):boolean;

export type VisualProfile={id:string;width:number;height:number;colorScheme:'light'|'dark';isMobile:boolean};
export type VisualIssue={code:string;element:string;detail:string};
/** A finding reproduced, in the listed profiles, on the control render (a guaranteed-nonexistent path) of the origin under verification. */
export type PlatformFinding={code:string;element:string;detail:string;profiles:string[]};
/**
 * `perception` (default: on locally, off for a deployed origin because of its time limit) measures contract targets and
 * ambiguous audit items on rendered pixels. `excused` is the platform reference (runControlAudit): audit
 * findings that match one of its entries exactly, in the same profile, do not count against the
 * candidate. Findings on contract targets are never excused.
 */
export type BrowserOptions={executablePath?:string;timeout?:number;deployed?:boolean;cookies?:PreviewCookie[];proxy?:{server:string;username?:string;password?:string};perception?:boolean;excused?:PlatformFinding[]};
export function runScenarios(contract:unknown,origin:string,options?:BrowserOptions):Promise<AcceptanceCheck[]>;
/** `platformIssues` is present only when an `excused` list was supplied. */
export type VisualCapture=VisualProfile&{passed:boolean;issues:VisualIssue[];controlsInspected:number;image:Buffer;platformIssues?:VisualIssue[]};
export function runVisualChecks(contract:unknown,origin:string,options?:BrowserOptions):Promise<VisualCapture[]>;
export type MatrixOptions=BrowserOptions&{profiles?:readonly VisualProfile[]};
export function runScenarioMatrix(contract:unknown,origin:string,options?:MatrixOptions):Promise<AcceptanceCheck[]>;
export type MatrixFailure={scenario:string;profiles:string[];step:number|null;action:string|null;selector:string|null;message:string};
export type MatrixIssue={code:string;element:string;detail:string;profiles:string[];attribution:'project';source:'target'|'audit';action?:string;selector?:string;scenarios:string[]};
export type MatrixReport={checks:AcceptanceCheck[];profiles:string[];failures:MatrixFailure[];issues:MatrixIssue[];platformFindings:PlatformFinding[];budgetMs:number;seconds:number};
/** The matrix outcome in structured form; `checks` is exactly what runScenarioMatrix returns. */
export function runScenarioMatrixReport(contract:unknown,origin:string,options?:MatrixOptions):Promise<MatrixReport>;
export type ControlAudit={path:string;available:boolean;profiles:Array<{id:string;available:boolean;reason?:string;issues:VisualIssue[]}>;findings:PlatformFinding[];omitted:number};
/** Audits a guaranteed-nonexistent path of the application at `origin` (the origin under verification). */
export function runControlAudit(origin:string,options?:Omit<MatrixOptions,'excused'>):Promise<ControlAudit>;
export type AcceptanceBudget={scenarios:number;steps:number;profiles:number;matrixMs:number;captureMs:number;controlMs:number;totalMs:number};
export function acceptanceBudget(contract:unknown,options?:{profiles?:readonly VisualProfile[]}):AcceptanceBudget;
