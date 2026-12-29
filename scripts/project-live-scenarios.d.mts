import type {BrowserOptions,InfrastructureReason,PreviewCookie} from './project-browser-engine.mjs';
import type {LiveScenario} from './project-live-contract.mjs';
export type LiveObservation={action:string;on:string;seen:string};
export type LiveResult=
 |{status:'complete';passed:boolean;detail:string;observed:LiveObservation[]}
 |{status:'inconclusive';reason:InfrastructureReason;detail:string};
export const LIVE_ENGINE_VERSION:string;
export const LIVE_SCENARIO_MS:number;
export function runLiveScenario(scenario:LiveScenario,origin:string,options:Omit<BrowserOptions,'cookies'|'timeout'>&{deadline:number;run:string;cookies?:PreviewCookie[];
 session?:Record<string,string>;launchBrowser?:(options:BrowserOptions,deadline:number)=>Promise<unknown>}):Promise<LiveResult>;
