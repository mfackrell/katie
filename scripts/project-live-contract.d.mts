export type LiveStep={action:string;path?:string;selector?:string;selectors?:string[];value?:string;pattern?:string;within?:number;count?:number;max?:number;
 until?:{selector:string;pattern:string};steps?:LiveStep[]};
export type LiveScenario={name:string;signedIn:boolean;steps:LiveStep[];cleanup?:LiveStep[]};
export function validateLiveScenarios(scenarios:unknown):LiveScenario[];
