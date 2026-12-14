BEGIN;

-- A transport failure before the first grant is neither an owner decision nor
-- a second paid attempt. Keep all historical receipts and the one original
-- claim. The release operator must independently qualify the new release and
-- verify both production deployments before staging an unchanged handoff.
ALTER TABLE public.developer_native_release_handoffs ADD COLUMN pregrant jsonb;

CREATE FUNCTION public.developer_stage_pregrant_transport(p_target text,p_deployment text,p_archive text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE
 a benchmark_native_spending_approvals; s jsonb; e project_events; receipt jsonb;
 prior jsonb; stamp timestamptz:=clock_timestamp(); orig project_events; w project_work_packages;
BEGIN
 IF current_user<>'postgres' THEN RAISE EXCEPTION 'Authenticated release operator required'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 SELECT * INTO STRICT a FROM benchmark_native_spending_approvals
 WHERE id='889da546-5484-48b2-a09f-b5e662b110d6' FOR UPDATE;
 s:=developer_task_binding(a.owner_id,a.task_id);
 SELECT * INTO STRICT orig FROM project_events WHERE project_id=a.project_id AND event='developer_native_dispatch_claimed' AND data->>'approvalId'=a.id::text;
 SELECT * INTO STRICT e FROM project_events WHERE project_id=a.project_id AND event='worker_resource_amended' AND data->>'approvalId'=a.id::text;
 SELECT * INTO STRICT w FROM project_work_packages WHERE id='a5a5b658-8170-4a20-a56e-92f8c37c6b9e' AND project_id=a.project_id FOR UPDATE;
 receipt:=s#>'{task,external,receipt}';
 prior:=e.data#>'{priorTask,external,receipt}';
 IF NOT coalesce(
    a.project_id='5af9f23a-4746-475b-a7f4-87f19fb9e20a' AND a.task_id='1801a8de-17d4-4707-a0d8-de22cc98cd0c'
    AND a.repository='mfackrell/katie' AND a.trial_id IS NULL AND a.continuation_id IS NULL
    AND a.consumed_at IS NULL AND a.revoked_at IS NULL AND a.deadline>clock_timestamp()
    AND a.developer_authority->>'releaseSha'='b88ec8993f25323806c7f06923d834fb6a60b7f8'
    AND encode(sha256(convert_to(a.developer_authority::text,'UTF8')),'hex')='4f51590f429fa97f5c236bdaa2820ac205e29fd94f4d7959ccdd4cddbb318dfe'
    AND a.developer_authority->'binding'=s->'binding'
    AND a.developer_authority->'completionContract'=s#>'{project,completion_contract}'
    AND a.developer_authority#>>'{retainedCapacityAmendment,packageId}'=w.id::text
    AND a.developer_authority#>>'{retainedCapacityEvidence,latestFailure,receiptHash}'=encode(sha256(convert_to(project_canonical(prior),'UTF8')),'hex')
    AND a.developer_authority#>>'{retainedCapacityEvidence,latestFailure,diagnostic,artifactSha256}'=encode(sha256(decode(p_archive,'base64')),'hex')
    AND length(p_archive)<=4600 AND octet_length(decode(p_archive,'base64'))=3398
    AND prior->>'run_id'='47856811505' AND e.data->>'newOwnerConsent'='true'
    AND receipt=jsonb_set(prior,'{run_id}','49313328182'::jsonb)
    AND orig.data->>'releaseSha'=a.developer_authority->>'releaseSha' AND orig.data->>'taskId'=a.task_id::text
    AND s#>>'{task,external,developerApprovalId}'=a.id::text AND s#>>'{task,external,developerReleaseSha}'=orig.data->>'releaseSha'
    AND s#>>'{task,external,lifecycleProposalId}'=a.developer_proposal_id AND s#>>'{task,external,issueNumber}'='1238'
    AND s#>>'{task,external,prUrl}' IS NULL AND s#>>'{task,status}'='blocked' AND s#>>'{assignment,status}'='failed'
    AND s#>>'{assignment,lease}' IS NULL AND s#>>'{assignment,lease_until}' IS NULL AND s#>>'{mission,status}'='blocked'
    AND s#>>'{mission,id}'='35dfc06b-13c2-4011-be1c-32a722074b18' AND s#>>'{mission,id}'=s#>>'{project,active_mission_id}'
    AND s#>>'{project,status}'='blocked' AND s#>>'{project,phase}'='development' AND s#>>'{project,lease}' IS NULL
    AND s#>>'{project,lease_until}' IS NULL AND s#>>'{project,impediment}' IS NULL
    AND (s#>>'{project,deadline}')::timestamptz=a.deadline AND (s#>>'{mission,deadline}')::timestamptz=a.deadline
    AND w.status='review' AND w.deadline=a.deadline AND w.scope_hash=s#>>'{project,approved_hash}'
    AND EXISTS(SELECT FROM project_work_package_attempts WHERE package_id=w.id AND mission_id=(s#>>'{mission,id}')::uuid)
    AND EXISTS(SELECT FROM project_events WHERE project_id=a.project_id AND event='native_pregrant_transport_hold'
      AND data->>'approvalId'=a.id::text AND data->>'failedRunId'=receipt->>'run_id' AND created_at>orig.created_at)
    AND EXISTS(SELECT FROM benchmark_lifecycle_decisions d JOIN benchmark_lifecycle_proposals o ON o.id=d.proposal_id
      WHERE d.proposal_id=a.developer_proposal_id AND d.owner_id=a.owner_id AND d.decision='approved' AND d.developer_approval_id=a.id
      AND o.owner_id=a.owner_id AND o.project_id=a.project_id AND o.task_id=a.task_id AND o.checkpoint=a.developer_authority->'retainedCapacityEvidence')
    AND EXISTS(SELECT FROM project_execution_windows WHERE id=a.id AND owner_id=a.owner_id AND project_id=a.project_id
      AND release_sha=orig.data->>'releaseSha' AND cutoff=a.deadline)
    AND EXISTS(SELECT FROM benchmark_budget_accounts WHERE id=a.account_id AND frozen_at IS NULL AND arm='developer' FOR UPDATE)
    AND NOT EXISTS(SELECT FROM benchmark_native_spending_approvals WHERE previous_developer_approval_id=a.id)
    AND NOT EXISTS(SELECT FROM benchmark_execution_grants WHERE developer_approval_id=a.id OR
      (account_id=a.account_id AND stopped_at IS NULL AND revoked_at IS NULL))
    AND NOT EXISTS(SELECT FROM benchmark_budget_calls WHERE account_id=a.account_id AND state<>'settled')
    AND (SELECT count(*) FROM benchmark_budget_calls WHERE account_id=a.account_id)=12
    AND NOT EXISTS(SELECT FROM project_provider_requests WHERE project_id=a.project_id AND resolved_at IS NULL)
    AND NOT EXISTS(SELECT FROM agent_missions WHERE project_id=a.project_id AND status='running')
    AND NOT EXISTS(SELECT FROM developer_native_release_handoffs WHERE approval_id=a.id)
 ,false) THEN RAISE EXCEPTION 'Retained pregrant recovery no longer matches unused owner authority'; END IF;
 INSERT INTO developer_native_release_handoffs(approval_id,project_id,task_id,owner_id,proposal_id,source_release,target_release,
   source_deployment,target_deployment,checkpoint_sha,scope_hash,authority_digest,pregrant)
 VALUES (a.id,a.project_id,a.task_id,a.owner_id,a.developer_proposal_id,orig.data->>'releaseSha',p_target,
   'dpl_AJccQBdLYr95K3TDNrRUxX2e25Ke',p_deployment,a.developer_authority#>>'{checkpoint,checkpointSha}',s#>>'{project,approved_hash}',
   encode(sha256(convert_to(a.developer_authority::text,'UTF8')),'hex'),
   jsonb_build_object('claimId',orig.id,'failedReceipt',receipt,'failedExternal',s#>'{task,external}',
    'failedAssignment',s->'assignment','failedMission',s->'mission','priorProjectDetail',s#>'{project,detail}',
    'archive',jsonb_build_object('bytes',p_archive,'runId','47856811505','id',16076411669,'attempt',1,
     'expiresAt','2026-12-14T15:42:22Z','release','bc0057cd468d05b22423e50d3312c63d03cc8791',
     'sha256',encode(sha256(decode(p_archive,'base64')),'hex'))));
 -- Keep the failed transport receipt above. Restore only the actual receipt
 -- from the authenticated amendment for historic WIP validation.
 UPDATE project_work_packages SET status='running' WHERE id=w.id;
 UPDATE agent_tasks SET status='dispatching',details='Awaiting verified pregrant transport.',updated_at=stamp,
  external=external||jsonb_build_object('receipt',prior,'runUrl',e.data#>'{priorTask,external,runUrl}',
    'pregrantTransportRun',49313328182,'developerReleaseSha',p_target)
 WHERE id=a.task_id;
 UPDATE mission_assignments SET status='waiting_external',available_at=stamp,updated_at=stamp WHERE id=a.task_id;
 UPDATE agent_missions SET status='running',updated_at=stamp WHERE id=(s#>>'{mission,id}')::uuid;
 UPDATE work_projects SET status='running',detail='Native transport repaired. Verifying retained evidence.',updated_at=stamp WHERE id=a.project_id;
 INSERT INTO project_events(project_id,event,data) VALUES(a.project_id,'native_pregrant_transport_staged',
  jsonb_build_object('approvalId',a.id,'taskId',a.task_id,'claimId',orig.id,'target',p_target,'failedReceipt',receipt));
 RETURN jsonb_build_object('approvalId',a.id,'claimId',orig.id,'target',p_target,'deadline',a.deadline,'additionalSpending',0,'additionalTokens',0);
END $$;
REVOKE ALL ON FUNCTION public.developer_stage_pregrant_transport(text,text,text) FROM PUBLIC,anon,authenticated,service_role;

-- Use the existing private, append-only release handoff. Expose only the
-- evidence needed by the trusted scheduler and host, never a service key.
CREATE FUNCTION public.developer_pregrant_evidence(p_approval uuid,p_target text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('approvalId',a.id,'projectId',a.project_id,'taskId',a.task_id,
   'source',h.source_release,'target',h.target_release,'failedReceipt',h.pregrant->'failedReceipt',
   'archive',h.pregrant->'archive','claimed',EXISTS(
    SELECT FROM project_events ev WHERE ev.project_id=a.project_id AND ev.event='native_pregrant_transport_claimed'
    AND ev.data->>'approvalId'=a.id::text AND ev.data->>'claimId'=e.id::text AND ev.data->>'target'=p_target))
 FROM developer_native_release_handoffs h JOIN benchmark_native_spending_approvals a ON a.id=h.approval_id
 JOIN project_events e ON e.id=(h.pregrant->>'claimId')::uuid AND e.project_id=a.project_id
 JOIN agent_tasks t ON t.id=a.task_id JOIN mission_assignments j ON j.id=t.id
 JOIN agent_missions m ON m.id=j.mission_id JOIN work_projects p ON p.id=m.project_id AND p.id=a.project_id
 JOIN benchmark_lifecycle_decisions d ON d.proposal_id=h.proposal_id AND d.developer_approval_id=a.id AND d.owner_id=a.owner_id
 WHERE a.id=p_approval AND h.pregrant IS NOT NULL AND developer_dispatch_release_matches(a.id,p_target)
 AND t.external->>'developerApprovalId'=a.id::text AND t.external->>'developerReleaseSha'=p_target
 AND t.external->>'pregrantTransportRun'=h.pregrant#>>'{failedReceipt,run_id}'
 AND t.external->>'lifecycleProposalId'=h.proposal_id AND t.status IN ('dispatching','submitted')
 AND j.status='waiting_external' AND p.active_mission_id=m.id AND m.status='running' AND p.status='running'
 AND p.phase='development' AND p.approved_hash=h.scope_hash AND p.approval_hash=h.scope_hash
 AND e.event='developer_native_dispatch_claimed' AND e.data->>'approvalId'=a.id::text AND e.data->>'taskId'=t.id::text
 AND e.data->>'releaseSha'=h.source_release AND a.consumed_at IS NULL AND a.revoked_at IS NULL
 AND d.decision='approved' AND a.deadline>now() AND p.deadline=a.deadline AND m.deadline=a.deadline
 AND NOT EXISTS(SELECT FROM benchmark_native_spending_approvals WHERE previous_developer_approval_id=a.id)
 AND NOT EXISTS(SELECT FROM benchmark_execution_grants WHERE developer_approval_id=a.id OR
    (account_id=a.account_id AND stopped_at IS NULL AND revoked_at IS NULL))
 AND NOT EXISTS(SELECT FROM benchmark_budget_calls WHERE account_id=a.account_id AND state<>'settled')
 AND NOT EXISTS(SELECT FROM project_provider_requests WHERE project_id=a.project_id AND resolved_at IS NULL)
 AND EXISTS(SELECT FROM benchmark_budget_accounts WHERE id=a.account_id AND frozen_at IS NULL AND arm='developer')
$$;
REVOKE ALL ON FUNCTION public.developer_pregrant_evidence(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.developer_pregrant_evidence(uuid,text) TO service_role;

CREATE UNIQUE INDEX native_pregrant_one_transport ON public.project_events ((data->>'approvalId'))
 WHERE event='native_pregrant_transport_claimed';
CREATE FUNCTION public.developer_claim_pregrant_transport(p_approval uuid,p_target text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE h developer_native_release_handoffs; proof jsonb; stamp timestamptz;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 SELECT * INTO h FROM developer_native_release_handoffs WHERE approval_id=p_approval AND pregrant IS NOT NULL;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM benchmark_native_spending_approvals WHERE id=p_approval FOR UPDATE;
 PERFORM 1 FROM agent_tasks WHERE id=h.task_id AND status='dispatching' FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 proof:=developer_pregrant_evidence(p_approval,p_target);
 IF proof->>'claimed' IS DISTINCT FROM 'false' THEN RETURN false; END IF;
 stamp:=clock_timestamp();
 INSERT INTO project_events(project_id,event,data) VALUES(h.project_id,'native_pregrant_transport_claimed',
   jsonb_build_object('approvalId',h.approval_id,'claimId',h.pregrant->>'claimId','taskId',h.task_id,'target',p_target));
 UPDATE agent_tasks SET status='submitted',updated_at=stamp,
   external=external||jsonb_build_object('developerDispatchSince',stamp,'dispatchStartedAt',stamp,'developerDispatchRunPending',true)
 WHERE id=h.task_id;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.developer_claim_pregrant_transport(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.developer_claim_pregrant_transport(uuid,text) TO service_role;

-- A pregrant handoff must prove BOTH the original owner claim and the exact
-- repaired transport receipt. Ordinary grants keep the original direct check.
CREATE OR REPLACE FUNCTION public.developer_issue_execution_grant(p_approval uuid, p_task uuid, p_digest text, p_release text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare a benchmark_native_spending_approvals;s jsonb;g benchmark_execution_grants;epoch bigint;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into a from benchmark_native_spending_approvals where id=p_approval for update;
 if a.id is null or a.developer_authority is null or a.task_id is distinct from p_task
  or a.consumed_at is not null or a.revoked_at is not null or a.deadline<=clock_timestamp()
  or coalesce(p_digest,'')!~'^[a-f0-9]{64}$' or coalesce(p_release,'')!~'^[a-f0-9]{40}$'
  or exists(select 1 from benchmark_native_spending_approvals where previous_developer_approval_id=a.id)
  then raise exception 'Ordinary grant authority unavailable';end if;
 s:=developer_task_binding(a.owner_id,p_task);
 if a.developer_authority->'binding' is distinct from s->'binding'
  or a.developer_authority->'completionContract' is distinct from s->'project'->'completion_contract'
  or s->'project'->>'status'<>'running' or s->'mission'->>'status'<>'running'
  or s->'task'->'external'->>'developerApprovalId' is distinct from a.id::text
  or s->'task'->'external'->>'developerReleaseSha' is distinct from p_release
  or (case when exists(select from developer_native_release_handoffs where approval_id=a.id and pregrant is not null)
     then developer_pregrant_evidence(a.id,p_release)->>'claimed' is distinct from 'true'
     else not exists(select 1 from project_events where project_id=a.project_id and event='developer_native_dispatch_claimed' and data->>'approvalId'=a.id::text and data->>'releaseSha'=p_release)
     end)
  or exists(select 1 from benchmark_budget_calls where account_id=a.account_id and state<>'settled')
  then raise exception 'Ordinary dispatch binding or accounting unavailable';end if;
 perform 1 from benchmark_budget_accounts where id=a.account_id and arm='developer' and frozen_at is null for update;
 if not found then raise exception 'Ordinary account frozen or unavailable';end if;
 select coalesce(max(execution_epoch),0)+1 into epoch from benchmark_execution_grants where account_id=a.account_id;
 insert into benchmark_execution_grants(token_digest,trial_id,account_id,owner_actor_id,protocol_digest,repository,model,execution_epoch,deadline,project_id,mission_assignment_id,developer_approval_id)
 values(p_digest,null,a.account_id,a.actor_id,a.protocol_digest,a.repository,a.model,epoch,least(a.deadline,(s->'project'->>'deadline')::timestamptz),a.project_id,p_task,a.id) returning * into g;
 update benchmark_native_spending_approvals set consumed_at=clock_timestamp() where id=a.id;
 return jsonb_build_object('grantId',g.id,'executionEpoch',g.execution_epoch);
end $function$
;

-- Stop management from repeatedly spending on a terminal transport failure
-- where no worker ever received execution capacity. Never alter any exception.
CREATE FUNCTION public.developer_hold_ungranted_failure()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE unspent record;
BEGIN
 SELECT n.id,n.task_id,t.external->'receipt' AS receipt INTO unspent FROM mission_assignments j JOIN agent_tasks t ON t.id=j.id
 JOIN benchmark_native_spending_approvals n ON n.task_id=t.id AND n.id::text=t.external->>'developerApprovalId'
 WHERE j.mission_id=new.id AND j.status='failed' AND t.status='blocked' AND n.project_id=new.project_id
 AND n.consumed_at IS NULL AND n.revoked_at IS NULL AND n.trial_id IS NULL
 AND n.developer_authority#>>'{retainedCapacityAmendment,version}'='authenticated-retained-wip-capacity-v1'
 AND t.external#>>'{receipt,outcome}'='BLOCKED' AND t.external#>>'{receipt,pr_url}' IS NULL
 AND t.external#>>'{receipt,run_id}'<>n.developer_authority#>>'{retainedCapacityEvidence,latestFailure,runId}'
 AND EXISTS(SELECT FROM project_events WHERE project_id=n.project_id AND event='developer_native_dispatch_claimed' AND data->>'approvalId'=n.id::text)
 AND NOT EXISTS(SELECT FROM benchmark_execution_grants WHERE developer_approval_id=n.id);
 IF FOUND THEN
  UPDATE work_projects SET status='blocked',detail='Native workflow blocked before grant. Verify transport and retained evidence before continuation.',updated_at=now()
  WHERE id=new.project_id AND status='running' AND phase='development' AND active_mission_id=new.id AND lease IS NULL;
  IF FOUND THEN INSERT INTO project_events(project_id,event,data) VALUES(new.project_id,'native_pregrant_transport_hold',
    jsonb_build_object('approvalId',unspent.id,'taskId',unspent.task_id,'failedRunId',unspent.receipt->'run_id','reason','UNGRANTED_NATIVE_FAILURE')); END IF;
 END IF;
 RETURN new;
END $$;
REVOKE ALL ON FUNCTION public.developer_hold_ungranted_failure() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER developer_hold_ungranted_failure AFTER UPDATE OF status ON public.agent_missions FOR EACH ROW
 WHEN (OLD.status='running' AND NEW.status='blocked' AND NEW.project_kind='development')
 EXECUTE FUNCTION public.developer_hold_ungranted_failure();

COMMIT;
