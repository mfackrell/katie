BEGIN;
-- A settled routing call does not mean the research request was dispatched.
-- Authenticate the server's denial against its immutable admission and ledger.
create or replace function public.project_worker_request_correction(p_target uuid)
returns jsonb language plpgsql security definer set search_path to public,pg_temp as $fn$
declare j mission_assignments;m agent_missions;c project_worker_contracts;
 charged bigint;requested bigint;remaining bigint;proposal bigint;
begin
 select * into j from mission_assignments where id=p_target;
 select * into m from agent_missions where id=j.mission_id;
 select contract.* into c from project_worker_contracts contract
  join project_worker_admissions admission on admission.contract_id=contract.id
  where admission.assignment_id=j.id and contract.target_assignment=j.id
   and admission.fingerprint=project_smart_fingerprint(j);
 if not coalesce((j.status='failed' and j.role='work' and j.lease is null and j.lease_until is null
  and j.attempts>0 and m.project_kind='research' and c.project_id=m.project_id
  and not project_provider_mode(m.project_id) and c.contract->>'capability'='research'
  and c.package_id is null and c.work_id is null and c.max_assignments=1
  and c.deadline>now() and c.contract->>'instruction'=j.instruction
  and not j.payload ?| array['development_input','reviewModelCheckpoint']
  and j.detail='No eligible model request fits the remaining mission allowance. Saved work and all usage are preserved.'
  and j.result->>'detail'=j.detail and j.result->'admissionDenied'='true'::jsonb
  and j.result->'diagnostic'='{"stage":"work","errorType":"MissionModelFailure","acceptedIssue":false}'::jsonb
  and not j.result ?| array['text','output']
  and jsonb_typeof(j.result->'requestedTokens')='number' and j.result->>'requestedTokens'~'^[1-9][0-9]{0,8}$'
  and jsonb_typeof(j.result->'remainingTokens')='number' and j.result->>'remainingTokens'~'^[0-9]{1,9}$'
  and jsonb_typeof(j.result->'attemptedModels')='array'
  and jsonb_array_length(j.result->'attemptedModels')>0
  and not exists(select 1 from agent_tasks where id=j.id)
  and not exists(select 1 from benchmark_budget_accounts where developer_task_id=j.id)
  and exists(select 1 from mission_calls where job_id=j.id)
  and not exists(select 1 from mission_calls mc where mc.job_id=j.id and coalesce((
   mc.status<>'completed' or mc.actual_tokens is null or mc.organization_exposure_microusd is null
   or mc.provider_receipt->>'version'<>'1'
   or mc.provider_receipt#>>'{receipt,operation}'<>'routing'
   or length(mc.provider_receipt#>>'{receipt,id}')=0
   or mc.model is distinct from (mc.provider_receipt#>>'{receipt,provider}')||':'||(mc.provider_receipt#>>'{receipt,model}')
   or mc.actual_tokens::text is distinct from mc.provider_receipt#>>'{receipt,usage,total_tokens}'
   or not (j.result->'attemptedModels') ? mc.model
   or mc.created_at>j.updated_at
  ),true))
 ),false) then return null;end if;
 select coalesce(sum(greatest(mc.reserved_tokens,coalesce(mc.actual_tokens,0))),0) into charged
  from mission_calls mc join project_worker_admissions a on a.assignment_id=mc.job_id where a.contract_id=c.id;
 requested:=(j.result->>'requestedTokens')::bigint;remaining:=(j.result->>'remainingTokens')::bigint;
 if requested<=remaining or remaining<>c.token_limit-charged
  or j.result->>'admissionReason' is distinct from format('Model request requires %s reserved tokens; %s remain in the authorized allowance.',requested,remaining)
 then return null;end if;
 -- Keep all charged routing usage and reserve the observed routing allowance
 -- for the retry as well as the request that was refused. Existing allocation
 -- and deadline checks independently govern the actual amendment.
 proposal:=c.token_limit+requested-remaining+charged;
 return jsonb_build_object('assignmentId',j.id,'workerId',c.worker_id,'contractId',c.id,
  'expectedContractHash',encode(sha256(convert_to(project_canonical(c.contract),'UTF8')),'hex'),
  'resources',jsonb_build_object('tokens',proposal,'estimatedTokens',greatest(requested,(c.contract#>>'{estimate,tokens}')::bigint),'deadline',c.contract->>'deadline'));
end $fn$;
revoke all on function public.project_worker_request_correction(uuid) from public,anon,authenticated;
grant execute on function public.project_worker_request_correction(uuid) to service_role;

create unique index project_research_request_one_resume on public.project_events(project_id,(data->>'failureAssignmentId'))
 where event='resume' and data->>'recovery'='commissioned-research-request-recovery';
create trigger project_research_request_resume_immutable before update or delete on public.project_events
 for each row when (old.event='resume' and old.data->>'recovery'='commissioned-research-request-recovery')
 execute function public.project_org_change_immutable();
DO $patch$
DECLARE body text;anchor text;
BEGIN
 body:=pg_get_functiondef('public.project_smart_contract(uuid,uuid,uuid,text,jsonb,uuid,uuid,uuid)'::regprocedure);
 anchor:='and target.detail in (''Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Verified authorized management model and pricing required"}'',
     ''Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"SMART cumulative token authority exhausted"}'')';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected request correction boundary 0';END IF;
 body:=replace(body,anchor,'and (project_worker_request_correction(target.id) is not null or target.detail in (''Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Verified authorized management model and pricing required"}'',
     ''Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"SMART cumulative token authority exhausted"}''))');
 anchor:='or exists(select 1 from mission_calls where job_id=target.id)';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected request correction boundary 1';END IF;
 body:=replace(body,anchor,'or (exists(select 1 from mission_calls where job_id=target.id) and project_worker_request_correction(target.id) is null)');
 EXECUTE body;
 body:=pg_get_functiondef('public.project_recover_commissioned_research(uuid,uuid,uuid,text)'::regprocedure);
 anchor:='if p.status=''blocked'' and p.phase=''research'' and exists(select 1 from agent_missions m join mission_assignments j on j.mission_id=m.id
  where m.id=p.active_mission_id and m.project_kind=''management'' and m.status=''blocked''
   and j.detail in (
  ''Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Escalation outside reporting line"}'',
  ''Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Exception resolution requires authenticated subordinate evidence"}'')) then';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected request correction boundary 0';END IF;
 body:=replace(body,anchor,'if p.status in (''blocked'',''paused'') and p.phase=''research'' and exists(select 1 from agent_missions m join mission_assignments j on j.mission_id=m.id
  where m.id=p.active_mission_id and m.project_kind=''management'' and m.status=''blocked''
   and (j.detail in (
  ''Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Escalation outside reporting line"}'',
  ''Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Exception resolution requires authenticated subordinate evidence"}'') or (j.detail=''Correct SMART fields against the contract schema: smart.estimate.tokens.researchExecutionFloor''
     and j.result->>''detail''=j.detail and j.result#>>''{managementCommandRejection,code}''=''smart_contract_fields''
     and j.result#>>''{managementCommandRejection,action}''=''authorize_assignment''
     and j.result#>''{managementCommandRejection,smartFields}''=''["smart.estimate.tokens.researchExecutionFloor"]''::jsonb))) then');
 anchor:=';

  select * into saved from agent_missions where id::text=coordinator.project_evidence->>''previousMissionId'';';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected request correction boundary 1';END IF;
 body:=replace(body,anchor,';

  if exists(select 1 from mission_assignments j where j.mission_id=coordinator.id and j.status=''failed'' and j.detail=''Correct SMART fields against the contract schema: smart.estimate.tokens.researchExecutionFloor''
     and j.result->>''detail''=j.detail and j.result#>>''{managementCommandRejection,code}''=''smart_contract_fields''
     and j.result#>>''{managementCommandRejection,action}''=''authorize_assignment''
     and j.result#>''{managementCommandRejection,smartFields}''=''["smart.estimate.tokens.researchExecutionFloor"]''::jsonb)
  then resource_recovery:=''commissioned-research-request-recovery'';end if;

  select * into saved from agent_missions where id::text=coordinator.project_evidence->>''previousMissionId'';');
 anchor:='and (resource_recovery=''commissioned-research-resource-recovery'' or (
    exists(select 1 from project_events e where e.project_id=p.id and e.event=''resume''
     and e.data->>''recovery''=''commissioned-research-resource-recovery''
     and e.data->>''checkpointMissionId''=saved.id::text and e.created_at<coordinator.created_at)
    and not exists(select 1 from project_events e where e.project_id=p.id and e.event=''worker_resource_amended''
     and e.data#>>''{priorMission,id}''=saved.id::text)';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected request correction boundary 2';END IF;
 body:=replace(body,anchor,'and (resource_recovery=''commissioned-research-resource-recovery'' or (
    (resource_recovery=''commissioned-research-request-recovery'' or (
     exists(select 1 from project_events e where e.project_id=p.id and e.event=''resume''
      and e.data->>''recovery''=''commissioned-research-resource-recovery''
      and e.data->>''checkpointMissionId''=saved.id::text and e.created_at<coordinator.created_at)
     and not exists(select 1 from project_events e where e.project_id=p.id and e.event=''worker_resource_amended''
      and e.data#>>''{priorMission,id}''=saved.id::text)))');
 anchor:='and p.detail=''Project management cannot achieve its objective within bounded retry authority''
   and block_event.data->>''detail''=p.detail and block_event.created_at>=coordinator.created_at';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected request correction boundary 3';END IF;
 body:=replace(body,anchor,'and block_event.data->>''detail''=''Project management cannot achieve its objective within bounded retry authority''
   and block_event.created_at>=coordinator.created_at
   and (p.status=''blocked'' and p.detail=block_event.data->>''detail''
    or resource_recovery=''commissioned-research-request-recovery'' and p.status=''paused''
     and exists(select 1 from project_events e where e.project_id=p.id and e.event=''pause''
      and e.created_at=p.updated_at and e.created_at>=block_event.created_at and e.data->>''previous_status''=''blocked''))');
 anchor:='and saved.detail=recovery_job.detail and recovery_job.role=''work'' and recovery_job.attempts=1
   and recovery_job.detail=''Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Verified authorized management model and pricing required"}''
   and recovery_job.result->>''detail''=recovery_job.detail
   and recovery_job.updated_at<coordinator.created_at';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected request correction boundary 4';END IF;
 body:=replace(body,anchor,'and saved.detail=recovery_job.detail and recovery_job.role=''work''
   and (resource_recovery=''commissioned-research-request-recovery'' and project_worker_request_correction(recovery_job.id) is not null
    or resource_recovery<>''commissioned-research-request-recovery'' and recovery_job.attempts=1
     and recovery_job.detail=''Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Verified authorized management model and pricing required"}''
     and recovery_job.result->>''detail''=recovery_job.detail)
   and recovery_job.updated_at<=coordinator.created_at');
 anchor:='and c.contract->>''capability''=''research'' and c.token_limit<=11000';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected request correction boundary 5';END IF;
 body:=replace(body,anchor,'and c.contract->>''capability''=''research'' and (resource_recovery=''commissioned-research-request-recovery'' or c.token_limit<=11000)');
 anchor:='and not exists(select 1 from mission_calls where job_id=recovery_job.id)';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected request correction boundary 6';END IF;
 body:=replace(body,anchor,'and (resource_recovery=''commissioned-research-request-recovery'' or not exists(select 1 from mission_calls where job_id=recovery_job.id))');
 anchor:='and not exists(select 1 from project_events e where e.project_id=p.id and e.event in (''pause'',''stop'',''resume'') and e.created_at>block_event.created_at)
   and not exists(select 1 from project_events e where e.project_id=p.id and e.event=''resume'' and e.data->>''recovery''=resource_recovery and e.data->>''checkpointMissionId''=saved.id::text)';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected request correction boundary 7';END IF;
 body:=replace(body,anchor,'and not exists(select 1 from project_events e where e.project_id=p.id and e.event in (''pause'',''stop'',''resume'') and e.created_at>block_event.created_at
    and not (resource_recovery=''commissioned-research-request-recovery'' and e.event=''pause'' and e.created_at=p.updated_at and e.data->>''previous_status''=''blocked''))
   and not exists(select 1 from project_events e where e.project_id=p.id and e.event=''resume'' and e.data->>''recovery''=resource_recovery
    and (resource_recovery=''commissioned-research-request-recovery'' and e.data->>''failureAssignmentId''=recovery_job.id::text
     or resource_recovery<>''commissioned-research-request-recovery'' and e.data->>''checkpointMissionId''=saved.id::text))');
 EXECUTE body;
END $patch$;
COMMIT;
