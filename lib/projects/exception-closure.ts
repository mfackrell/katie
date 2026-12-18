// Closes the organization exceptions that later evidence has superseded, so that everything that sizes work from
// the open exceptions of a project (the delivery plan's management turns above all) counts only what still needs
// a decision. The database function cites the evidence of every closure it makes and is idempotent.

type Rpc=(name:string,args:Record<string,unknown>)=>PromiseLike<{data:unknown;error:{message?:string}|null}>;

/** True when the database does not have the supersession function yet (code deployed before its migration). */
export function supersessionUnavailable(message:string):boolean{
 return /PGRST202|could not find the function|function .*project_org_supersede_exceptions.* does not exist/i.test(message);
}

/** Number of exceptions closed now; a missing function means nothing can be closed yet, any other failure is raised. */
export async function closeSupersededExceptions(db:{rpc:Rpc},projectId:string):Promise<number>{
 const closed=await db.rpc('project_org_supersede_exceptions',{p_project:projectId});
 if(closed.error){
  const message=String(closed.error.message??'');
  if(supersessionUnavailable(message))return 0;
  throw Error('Superseded exceptions could not be closed: '+message.slice(0,300));
 }
 return typeof closed.data==='number'?closed.data:0;
}
