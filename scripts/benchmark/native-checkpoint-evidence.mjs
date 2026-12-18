// Durable checkpoint evidence: the digest rule and the database access shared by
// the server (which stores authenticated diagnostics) and the trusted host
// (which may only read them). A stored copy is never trusted by itself: the
// recovery loader verifies its digest, the authenticated workflow run it
// belongs to, and every record validation a fresh artifact must pass.
import {createHash} from 'node:crypto';

export const CHECKPOINT_EVIDENCE_LIMIT=8*1024*1024;
// SHA-256 of the UTF-8 diagnostics text; the database recomputes the same value.
export const checkpointEvidenceDigest=text=>createHash('sha256').update(Buffer.from(String(text),'utf8')).digest('hex');

// db: a service-role database client with rpc(name,args) -> {data,error}.
// Without write access only read() exists.
export function checkpointEvidenceStore(db,{write=false}={}){
 const rpc=async(name,args)=>{
  const {data,error}=await db.rpc(name,args);
  if(error)throw Error('CHECKPOINT_EVIDENCE_UNAVAILABLE: '+String(error.message??'').replace(/[\x00-\x1f\x7f]+/g,' ').slice(0,200));
  return data;
 };
 const store={
  async read({taskId,runId,runAttempt=null}){
   const row=await rpc('developer_checkpoint_evidence_read',{p_task:taskId,p_run:String(runId),p_attempt:runAttempt});
   return row&&typeof row==='object'?row:null;
  }
 };
 if(write){
  store.store=evidence=>rpc('developer_checkpoint_evidence_store',{p_task:evidence.taskId,p_run:String(evidence.runId),
   p_attempt:evidence.runAttempt,p_status:evidence.status,p_release:evidence.releaseSha,p_checkpoint:evidence.checkpointSha??null,
   p_digest:evidence.digest??null,p_content:evidence.content??null,p_source:evidence.source,p_artifact:evidence.artifact??null,
   p_reason:evidence.reason??null});
  store.pending=async limit=>{
   const rows=await rpc('developer_checkpoint_evidence_pending',{p_limit:limit});
   return Array.isArray(rows)?rows.filter(row=>typeof row?.taskId==='string'&&typeof row.runId==='string'):[];
  };
 }
 return store;
}
