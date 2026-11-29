export type AcceptanceCheck={name:string;passed:boolean;detail:string};
export type PreviewCookie={name:string;value:string;url:string;httpOnly:boolean;secure:boolean;sameSite:'Lax'|'Strict'|'None';expires?:number};
export function localRequestAllowed(raw:string,origin:string,method?:string):boolean;
export function protectedPreviewHeaders(url:string,origin:string,original:Record<string,string>,cookies:PreviewCookie[]):Record<string,string>;
export function runScenarios(contract:unknown,origin:string,options?:{executablePath?:string;timeout?:number;deployed?:boolean;cookies?:PreviewCookie[];proxy?:{server:string;username?:string;password?:string}}):Promise<AcceptanceCheck[]>;

export function platformToolbar(raw:string,type:string,deployed:boolean):boolean;

export type VisualProfile={id:string;width:number;height:number;colorScheme:'light'|'dark';isMobile:boolean};
export type VisualIssue={code:string;element:string;detail:string};
export type VisualCapture=VisualProfile&{passed:boolean;issues:VisualIssue[];controlsInspected:number;image:Buffer};
export function runVisualChecks(contract:unknown,origin:string,options?:{executablePath?:string;timeout?:number;deployed?:boolean;cookies?:PreviewCookie[];proxy?:{server:string;username?:string;password?:string}}):Promise<VisualCapture[]>;
export function runScenarioMatrix(contract:unknown,origin:string,options?:{executablePath?:string;timeout?:number;deployed?:boolean;cookies?:PreviewCookie[];proxy?:{server:string;username?:string;password?:string}}):Promise<AcceptanceCheck[]>;
