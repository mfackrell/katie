import type {DeveloperDispatchPayload} from './developer-dispatch-contract.mjs';
type Proof=DeveloperDispatchPayload;
export function sealNativeProductionRuntime(serviceRoleKey:string,proof:Proof,key:string,now?:number):string;
export function openNativeProductionRuntime(value:string,proof:Proof,key:string,now?:number):{url:string;serviceRoleKey:string};
