import type {VisualProfile,VisualCapture,VisualIssue} from './project-browser-engine.mjs';
export const VISUAL_PROFILES:readonly VisualProfile[];
/** Profiles of the scenario matrix: the capture profiles plus every phone profile in landscape. */
export const MATRIX_PROFILES:readonly VisualProfile[];
/** The part of the window a route has for itself in one profile: Katie's frame takes the rest, except on frame-free routes. */
export function firstScreenArea(path:string,profile:Pick<VisualProfile,'width'|'height'>):{width:number;height:number};
/**
 * A listed element whose grid no layout can fit on the first screen: the numbers of the profile it misses by most.
 * `viewport` is what a frame-free route has in that profile; `frameFreeFits` says whether the grid then fits every profile.
 */
export type FirstScreenMisfit={selector:string;cells:[number,number];profile:string;viewport:{width:number;height:number};needed:{width:number;height:number};available:{width:number;height:number};frameFreeFits:boolean};
/** Every entry of the contract's `firstscreen` that cannot fit; empty when all of them can, and without the key. */
export function firstScreenFeasibility(contract:{path:string;firstscreen?:ReadonlyArray<{selector:string;cells?:readonly number[]}>}):FirstScreenMisfit[];
export const SHEET:Readonly<{label:number;block:number;maxSide:number;maxBlocks:number;maxBytes:number;maxPanelBytes:number;qualities:readonly number[]}>;
/** Places the labelled panels of a review sheet; `blocks` counts its 32 px blocks. */
export function sheetLayout<T extends {label:string;width:number;height:number}>(profile:VisualProfile,panels:readonly T[]):{width:number;height:number;blocks:number;panels:Array<T&{left:number;top:number;labelTop:number}>};
/** Label text for the markup of a sheet: no control characters, markup escaped. */
export function sheetLabel(text:string):string;
export type VisualIdentity={projectId:string;headSha:string;contractHash:string;deploymentId?:number;statusId?:number;url?:string};
export type VisualScreenshot={file:string;mimeType:'image/jpeg';bytes:number;sha256:string};
/** With `panels`, `reviewScreenshot` is a sheet of the capture and these pictures (after a comparison, of the prior capture too). */
export type VisualPanel=VisualScreenshot&{label:string;width:number;height:number};
export type VisualManifest={version:1;projectId:string;headSha:string;contractHash:string;deploymentId?:number;statusId?:number;url?:string;checkedAt:string;previousHeadSha?:string;passed:boolean;independentReviewRequired:true;profiles:Array<VisualProfile&{passed:boolean;issues:VisualIssue[];controlsInspected:number;screenshot:VisualScreenshot;previousScreenshot?:VisualScreenshot;reviewScreenshot?:VisualScreenshot;panels?:VisualPanel[]}>};
export function visualManifest(identity:VisualIdentity,profiles:VisualCapture[]):VisualManifest;
export function visualHash(value:string|Buffer):string;
export function saveVisualEvidence(directory:string,manifest:VisualManifest,profiles:VisualCapture[]):void;
export function readVisualEvidence(directory:string,identity:VisualIdentity):{manifest:VisualManifest;manifestHash:string;images:Array<{path:string;sha256:string;bytes:number}>};
export function createVisualComparison(directory:string,previousDirectory:string):Promise<ReturnType<typeof readVisualEvidence>>;

export function bindVisualReview(evidence:{manifest:VisualManifest;manifestHash:string},decision:unknown,acceptedHashes:Set<string>):{version:1;projectId:string;headSha:string;contractHash:string;manifestHash:string;passed:boolean;profiles:Array<{id:string;screenshotSha256:string;reviewImageSha256:string;passed:boolean;findings:string;comparison:unknown}>};
