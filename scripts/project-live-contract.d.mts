export type LiveStep={action:string;path?:string;selector?:string;selectors?:string[];value?:string;pattern?:string;within?:number;count?:number;max?:number;
 until?:{selector:string;pattern:string};steps?:LiveStep[]};
export type LiveScenario={name:string;signedIn:boolean;steps:LiveStep[];cleanup?:LiveStep[]};
/** What a live check is measured against. */
export const LIMIT:{scenarios:number;steps:number;repeat:number;selectors:number;wait:number;text:number;observed:number;records:number};
export function validateLiveScenarios(scenarios:unknown):LiveScenario[];
