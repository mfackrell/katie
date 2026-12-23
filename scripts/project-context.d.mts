export const GAME_PROJECT_CONTEXT_VERSION:1;
export const FIRST_SCREEN_VERSION:1;
/** An element that must be visible without scrolling; `cells` is the grid it holds as [columns, rows]. */
export type FirstScreenEntry={selector:string;cells?:[number,number]};
export const PROJECT_MARKER_MAX_ENCODED:number;
export const PROJECT_MARKER_MAX_BYTES:number;
export const PROJECT_MARKER_MAX_JSON:number;
export const PROJECT_MARKER_PLAIN_MAX:number;
export function projectMarkerBytes(context:Record<string,unknown>):number;
export function decodeProjectMarker(encoded:string):unknown;
export function internalPath(value:unknown):string;
export function canonicalJSON(value:unknown):string;
export function contractHash(contract:unknown):string;
export function validateContract(contract:unknown):unknown;
export function validateProjectContext(value:unknown):Record<string,unknown>;
export function parseProjectContext(request:string):Record<string,unknown>|null;
export function projectMarker(context:Record<string,unknown>):string;
