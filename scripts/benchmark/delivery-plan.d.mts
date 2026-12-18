import type {DeliveryPlan} from '../../lib/projects/lifecycle-owner-types';
export const DELIVERY_PLAN_KIND:'delivery-plan-v1';
export const DELIVERY_POLICY_VERSION:'delivery-policy-v1';
export const DELIVERY_POLICY_KEYS:readonly string[];
export const NATIVE_PHASES:readonly string[];
export const NEXT_ACTIONS:readonly string[];
export const PRICED_ROLES:readonly string[];
export const RELEASE_TARGETS:readonly string[];
export class DeliveryPlanError extends Error{reason:string;detail:Record<string,unknown>|null;constructor(reason:string,detail?:Record<string,unknown>|null);}
export function assertDeliveryPolicy<T>(policy:T):T;
export function deliveryPolicyDigest(policy:unknown):string;
export function proposalValidUntil(input:{now:number;policy:unknown;platform?:unknown}):number;
export function deliveryPlan(input:{checkpoint:unknown;snapshot:unknown;history:unknown;scope:unknown;prices:unknown;organization:unknown;policy:unknown}):DeliveryPlan;
export function deliveryPlanProblems(plan:unknown,context?:{prices?:unknown;approvalModel?:string|null;platform?:unknown;smartEstimateFloorSeconds?:number}):string[];
