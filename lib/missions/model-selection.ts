// The model of an assignment is chosen once and kept (mission_model_selection in PostgreSQL). These are the same rules for
// the code that reads the receipts of a finished text or review.
type Call=Record<string,unknown>;
const WRITERS=['compose','revise'];
/** A text and its revision share one selection, and so do a review and the one after it. A review never shares a writer's. */
export const sharesSelection=(a:{role:string},b:{role:string})=>WRITERS.includes(a.role)&&WRITERS.includes(b.role)||a.role==='review'&&b.role==='review';
/** The routing receipts of the choice that an execution used: those of its own attempt, or else the last one before it. */
export function selectionRouting(routing:Call[],execution:Call):Call[]{
 const earlier=routing.filter(c=>String(c.created_at)<=String(execution.created_at)),own=earlier.filter(c=>c.lease===execution.lease);
 return own.length?own:earlier.sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))).slice(0,1);
}
