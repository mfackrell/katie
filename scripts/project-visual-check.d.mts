import type {VisualProfile,VisualCapture,VisualIssue} from './project-browser-engine.mjs';
export const VISUAL_PROFILES:readonly VisualProfile[];
/** Profiles of the scenario matrix: the capture profiles plus every phone profile in landscape. */
export const MATRIX_PROFILES:readonly VisualProfile[];
export type VisualIdentity={projectId:string;headSha:string;contractHash:string;deploymentId?:number;statusId?:number;url?:string};
export type VisualScreenshot={file:string;mimeType:'image/jpeg';bytes:number;sha256:string};
export type VisualManifest={version:1;projectId:string;headSha:string;contractHash:string;deploymentId?:number;statusId?:number;url?:string;checkedAt:string;previousHeadSha?:string;passed:boolean;independentReviewRequired:true;profiles:Array<VisualProfile&{passed:boolean;issues:VisualIssue[];controlsInspected:number;screenshot:VisualScreenshot;previousScreenshot?:VisualScreenshot;reviewScreenshot?:VisualScreenshot}>};
export function visualManifest(identity:VisualIdentity,profiles:VisualCapture[]):VisualManifest;
export function visualHash(value:string|Buffer):string;
export function saveVisualEvidence(directory:string,manifest:VisualManifest,profiles:VisualCapture[]):void;
export function readVisualEvidence(directory:string,identity:VisualIdentity):{manifest:VisualManifest;manifestHash:string;images:Array<{path:string;sha256:string;bytes:number}>};
export function createVisualComparison(directory:string,previousDirectory:string):Promise<ReturnType<typeof readVisualEvidence>>;

export function bindVisualReview(evidence:{manifest:VisualManifest;manifestHash:string},decision:unknown,acceptedHashes:Set<string>):{version:1;projectId:string;headSha:string;contractHash:string;manifestHash:string;passed:boolean;profiles:Array<{id:string;screenshotSha256:string;reviewImageSha256:string;passed:boolean;findings:string;comparison:unknown}>};
