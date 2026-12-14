export type NativeRecoveryRecord={checkpointSha:string;ref:string;taskId:string;projectId:string;originalBaselineSha:string;approvedScopeHash:string;runId:string;sourceTreeSha:string;completedCheckpointSha:string;[key:string]:unknown};
export function loadRecoveryDiagnostics(input:Record<string,unknown>):Promise<{record:NativeRecoveryRecord|null;diagnostics:{capacityObservations?:unknown[];[key:string]:unknown}}>;
export function recoveryCompletedEvidence(record:NativeRecoveryRecord,diagnostics:unknown):unknown;
export function loadRetainedOrdinaryRecoveryDiagnostics(input:Record<string,unknown>):Promise<{record:NativeRecoveryRecord;diagnostics:Record<string,unknown>|null}>;
export function validateRecoveryRecords(input:Record<string,unknown>):Promise<unknown>;
export type RejectedRetainedCheckpointDiagnostic={kind:'rejected-retained-checkpoint-diagnostic';runId:string;runAttempt:number;releaseSha:string;artifactId:number;artifactSha256:string;diagnosticsDigest:string;retainedCheckpointSha:string;baselineSha:string;inventory:{status:string;path:string}[];unauthorized:{status:string;path:string}[]};
export function loadRejectedRetainedCheckpointDiagnostics(input:Record<string,unknown>):Promise<RejectedRetainedCheckpointDiagnostic>;
export function loadRetainedImplementationEvidence(input:Record<string,unknown>):Promise<{record:NativeRecoveryRecord;run:Record<string,unknown>;diagnostics:Record<string,unknown>|null;retainedDiagnosticsDigest:string}>;
