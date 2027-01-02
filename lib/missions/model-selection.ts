import {rpc} from './store';

// The model of an assignment is chosen once and kept (mission_model_selection in PostgreSQL). This is for the code that reads
// the receipts of a finished text or review.
type Call=Record<string,unknown>;
/** The assignments that share the model of this one (mission_selection_assignments): the writer of a project's plan keeps its
 * model for the whole project, and so does its independent reviewer. A review never shares a writer's. */
export async function selectionAssignments(jobId:string):Promise<string[]>{
 const shared=await rpc<string[]|null>('mission_selection_assignments',{p_job:jobId});
 if(!Array.isArray(shared)||!shared.includes(jobId))throw Error('The saved model selection of this assignment is unavailable');
 return shared;
}
/** The routing receipts of the choice that an execution used: those of its own attempt. An attempt that kept its model has none;
 * then they are the ones of the latest earlier attempt that chose it, which called that same model itself (calls). */
export function selectionRouting(routing:Call[],execution:Call,calls:Call[]):Call[]{
 const before=(a:Call,b:Call)=>String(a.created_at)<=String(b.created_at),of=(e:Call)=>routing.filter(c=>c.lease===e.lease&&before(c,e)),own=of(execution);
 if(own.length)return own;
 return calls.filter(c=>c.model===execution.model&&c.lease!==execution.lease&&before(c,execution)&&(c.provider_receipt as {receipt?:Call}|null)?.receipt?.operation==='execution')
  .sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))).map(of).find(found=>found.length)??[];
}
