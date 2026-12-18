export type CheckpointEvidenceRow={id?:string;taskId:string;runId:string;runAttempt:number;status:'stored'|'unavailable';releaseSha:string;checkpointSha:string|null;digest:string|null;content:string|null;source:string;artifact:Record<string,unknown>|null;reason:string|null;createdAt?:number};
export type CheckpointEvidenceInput={taskId:string;runId:string|number;runAttempt:number;status:'stored'|'unavailable';releaseSha:string;checkpointSha?:string|null;digest?:string|null;content?:string|null;source:string;artifact?:Record<string,unknown>|null;reason?:string|null};
export type CheckpointEvidenceReader={read(input:{taskId:string;runId:string|number;runAttempt?:number|null}):Promise<CheckpointEvidenceRow|null>};
export type CheckpointEvidenceWriter=CheckpointEvidenceReader&{store(evidence:CheckpointEvidenceInput):Promise<{stored:boolean;existing:boolean;status:string;digest?:string|null;id?:string}>;pending(limit:number):Promise<{taskId:string;runId:string}[]>};
export const CHECKPOINT_EVIDENCE_LIMIT:number;
export function checkpointEvidenceDigest(text:string):string;
export function checkpointEvidenceStore(db:unknown,options:{write:true}):CheckpointEvidenceWriter;
export function checkpointEvidenceStore(db:unknown,options?:{write?:false}):CheckpointEvidenceReader;
