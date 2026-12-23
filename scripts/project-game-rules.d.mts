export type ProjectGame={enginePath:string;rules:any;acceptance:any};
export function validateProjectGame(game:unknown,allowedPaths:string[],finalContract:unknown):ProjectGame;
export function validateGameRules(spec:unknown):unknown;
export function validateGameAcceptance(spec:unknown,acceptance:unknown):{contractReady:boolean};
export function positionState(spec:unknown,acceptance:unknown,id?:string):any;
export function firstDifference(expected:unknown,actual:unknown,path?:string):{path:string;expected:string;actual:string}|null;
export function runGameModelAcceptance(spec:unknown,acceptance:unknown,applyAction:(state:unknown,action:unknown)=>unknown):any;

export const GAME_RULE_CATEGORIES: readonly string[];
export const GAME_ACCEPTANCE_VERSIONS: readonly number[];
