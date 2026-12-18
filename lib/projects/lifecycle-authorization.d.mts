import type {LifecycleProposal,LifecycleSnapshot,DeliveryPlan,DeliveryOfferPayload} from './lifecycle-owner-types';
export function proposalDigest(value:unknown):string;
export function readableDollars(value:string|null|undefined):string;
export function proposeLifecycleAmendment(value:unknown):{state:string;proposal:LifecycleProposal|null;reasons?:string[]};
export function deliveryOffer(input:{snapshot:LifecycleSnapshot;checkpoint:Record<string,unknown>;plan:DeliveryPlan;expiresAt:number}):DeliveryOfferPayload;
