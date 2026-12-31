// The model of an assignment is chosen once and kept (mission_model_selection in PostgreSQL). These are the same rules for
// the code that reads the receipts of a finished text or review.
type Call=Record<string,unknown>;
const WRITERS=['compose','revise'];
/** A text and its revision share one selection, and so do a review and the one after it. A review never shares a writer's. */
export const sharesSelection=(a:{role:string},b:{role:string})=>WRITERS.includes(a.role)&&WRITERS.includes(b.role)||a.role==='review'&&b.role==='review';
/** The routing receipts of the choice that an execution used: those of its own attempt. An attempt that kept its model has none;
 * then they are the ones of the latest earlier attempt that chose it, which called that same model itself (calls). */
export function selectionRouting(routing:Call[],execution:Call,calls:Call[]):Call[]{
 const before=(a:Call,b:Call)=>String(a.created_at)<=String(b.created_at),of=(e:Call)=>routing.filter(c=>c.lease===e.lease&&before(c,e)),own=of(execution);
 if(own.length)return own;
 return calls.filter(c=>c.model===execution.model&&c.lease!==execution.lease&&before(c,execution)&&(c.provider_receipt as {receipt?:Call}|null)?.receipt?.operation==='execution')
  .sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))).map(of).find(found=>found.length)??[];
}
