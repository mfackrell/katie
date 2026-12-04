BEGIN;

-- Release continuity is an operator action on an already committed, unused
-- ordinary WIP owner approval. No new consent, grant, money, or task state.
-- The authenticated production operator must independently verify the old
-- canonical deployment, qualified successor commit, and READY successor alias.
CREATE TABLE public.developer_native_release_handoffs (
 approval_id uuid PRIMARY KEY REFERENCES public.benchmark_native_spending_approvals(id),
 project_id uuid NOT NULL REFERENCES public.work_projects(id),
 task_id uuid NOT NULL REFERENCES public.agent_tasks(id),
 owner_id uuid NOT NULL,
 proposal_id text NOT NULL REFERENCES public.benchmark_lifecycle_proposals(id),
 source_release text NOT NULL CHECK(source_release ~ '^[a-f0-9]{40}$'),
 target_release text NOT NULL CHECK(target_release ~ '^[a-f0-9]{40}$' AND target_release<>source_release),
 source_deployment text NOT NULL CHECK(source_deployment ~ '^dpl_[A-Za-z0-9]+$'),
 target_deployment text NOT NULL CHECK(target_deployment ~ '^dpl_[A-Za-z0-9]+$' AND target_deployment<>source_deployment),
 checkpoint_sha text NOT NULL CHECK(checkpoint_sha ~ '^[a-f0-9]{40}$'),
 scope_hash text NOT NULL CHECK(scope_hash ~ '^[a-f0-9]{64}$'),
 authority_digest text NOT NULL CHECK(authority_digest ~ '^[a-f0-9]{64}$'),
 authorized_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.developer_native_release_handoffs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.developer_native_release_handoffs FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER developer_native_release_handoff_immutable BEFORE UPDATE OR DELETE
 ON public.developer_native_release_handoffs FOR EACH ROW EXECUTE FUNCTION public.project_org_change_immutable();

CREATE FUNCTION public.developer_record_native_release_handoff(
 p_approval uuid,p_source_release text,p_source_deployment text,p_target_release text,p_target_deployment text,
 p_scope_hash text,p_checkpoint_sha text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $function$
DECLARE a benchmark_native_spending_approvals; o benchmark_lifecycle_proposals;
 d benchmark_lifecycle_decisions; b benchmark_budget_accounts; s jsonb; h developer_native_release_handoffs;
BEGIN
 IF current_user<>'postgres' THEN RAISE EXCEPTION 'Authenticated production database operator required'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 SELECT * INTO a FROM benchmark_native_spending_approvals WHERE id=p_approval FOR UPDATE;
 IF NOT coalesce(a.id IS NOT NULL AND a.trial_id IS NULL AND a.continuation_id IS NULL
  AND a.previous_developer_approval_id IS NOT NULL AND a.consumed_at IS NULL AND a.revoked_at IS NULL
  AND a.deadline>clock_timestamp() AND a.repository='mfackrell/katie'
  AND a.developer_authority->>'version'='ordinary-developer-v1'
  AND NOT a.developer_authority ? 'task4aContinuationId' AND NOT a.developer_authority ? 'task4aCapacityRenewal'
  AND a.project_id<>'6d1c29f1-b31e-47a5-aabb-cbcf1326f388'::uuid
  AND a.developer_authority->>'releaseSha'=p_source_release
  AND p_source_release ~ '^[a-f0-9]{40}$' AND p_target_release ~ '^[a-f0-9]{40}$' AND p_target_release<>p_source_release
  AND p_source_deployment ~ '^dpl_[A-Za-z0-9]+$' AND p_target_deployment ~ '^dpl_[A-Za-z0-9]+$' AND p_target_deployment<>p_source_deployment
  AND p_scope_hash ~ '^[a-f0-9]{64}$' AND p_checkpoint_sha ~ '^[a-f0-9]{40}$'
  AND a.developer_authority#>>'{binding,scopeHash}'=p_scope_hash
  AND a.developer_authority#>>'{checkpoint,kind}'='native-unverified-wip'
  AND a.developer_authority#>>'{checkpoint,verification}'='unverified'
  AND a.developer_authority#>>'{checkpoint,authorityKind}'='ordinary-developer'
  AND a.developer_authority#>>'{checkpoint,checkpointSha}'=p_checkpoint_sha
  AND a.developer_authority#>>'{checkpoint,taskId}'=a.task_id::text
  AND a.developer_authority#>>'{checkpoint,projectId}'=a.project_id::text
  AND a.developer_authority#>>'{checkpoint,approvalId}'=a.previous_developer_approval_id::text
  AND a.developer_authority#>>'{checkpoint,scopeHash}'=p_scope_hash
 ,false) THEN RAISE EXCEPTION 'Exact unused ordinary WIP authority required'; END IF;
 SELECT * INTO o FROM benchmark_lifecycle_proposals WHERE id=a.developer_proposal_id;
 SELECT * INTO d FROM benchmark_lifecycle_decisions WHERE proposal_id=o.id;
 SELECT * INTO b FROM benchmark_budget_accounts WHERE id=a.account_id FOR UPDATE;
 s:=developer_task_binding(a.owner_id,a.task_id);
 IF NOT coalesce(o.id IS NOT NULL AND o.owner_id=a.owner_id AND o.task_id=a.task_id AND o.project_id=a.project_id
  AND o.snapshot_hash=a.developer_authority->>'snapshotHash' AND o.checkpoint=a.developer_authority->'checkpoint'
  AND o.proposal->>'kind'='proposal_not_authorization' AND o.proposal->>'version'='lifecycle-owner-proposal-v1'
  AND o.proposal#>>'{binding,scopeHash}'=p_scope_hash
  AND o.proposal#>>'{binding,projectId}'=a.project_id::text AND o.proposal#>>'{binding,taskId}'=a.task_id::text
  AND o.proposal#>>'{binding,baselineSha}'=a.developer_authority#>>'{binding,baselineSha}'
  AND o.proposal#>>'{binding,contractHash}'=a.developer_authority#>>'{binding,contractHash}'
  AND d.decision='approved' AND d.developer_approval_id=a.id AND d.owner_id=a.owner_id
  AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['cumulativeTokens','developmentTokens','developmentCalls','completionTokens','completionCalls','assessmentTokens','assessmentCalls','ceilingMicrousd']) AS k(key)
    WHERE o.proposal->'proposed'->>k.key IS NULL OR o.proposal->'proposed'->>k.key IS DISTINCT FROM a.developer_authority->'limits'->>k.key)
  AND b.arm='developer' AND b.frozen_at IS NULL AND b.developer_project_id=a.project_id AND b.developer_task_id=a.task_id
  AND b.owner_actor_id=a.actor_id
  AND s->'binding'=a.developer_authority->'binding' AND s#>'{project,completion_contract}' IS NOT DISTINCT FROM a.developer_authority->'completionContract'
  AND s#>>'{project,status}'='running' AND s#>>'{project,phase}'='development'
  AND s#>>'{project,approved_hash}'=p_scope_hash AND s#>>'{project,approval_hash}'=p_scope_hash
  AND s#>>'{project,active_mission_id}'=s#>>'{mission,id}' AND s#>>'{mission,status}'='running'
  AND (s#>>'{project,deadline}')::timestamptz>clock_timestamp()
  AND s#>>'{assignment,status}'='waiting_external' AND s#>>'{assignment,lease}' IS NULL AND s#>>'{assignment,lease_until}' IS NULL
  AND s#>>'{task,status}'='dispatching' AND s#>>'{task,external,developerApprovalId}'=a.id::text
  AND s#>>'{task,external,developerDispatchSince}' IS NULL
  AND s#>>'{task,external,receipt,outcome}'='BLOCKED'
  AND s#>>'{task,external,receipt,run_id}'=a.developer_authority#>>'{checkpoint,runId}'
  AND NOT EXISTS(SELECT 1 FROM benchmark_native_spending_approvals n WHERE n.previous_developer_approval_id=a.id)
  AND NOT EXISTS(SELECT 1 FROM project_events e WHERE e.project_id=a.project_id AND e.event='developer_native_dispatch_claimed' AND e.data->>'approvalId'=a.id::text)
  AND NOT EXISTS(SELECT 1 FROM benchmark_execution_grants g WHERE g.developer_approval_id=a.id OR
    (g.account_id=a.account_id AND g.stopped_at IS NULL AND g.revoked_at IS NULL))
  AND NOT EXISTS(SELECT 1 FROM benchmark_budget_calls c WHERE c.account_id=a.account_id AND c.state<>'settled')
  AND NOT EXISTS(SELECT 1 FROM project_provider_requests r WHERE r.project_id=a.project_id AND r.resolved_at IS NULL)
 ,false) THEN RAISE EXCEPTION 'Owner decision, pending execution, or retained accounting changed'; END IF;
 INSERT INTO developer_native_release_handoffs(approval_id,project_id,task_id,owner_id,proposal_id,source_release,target_release,source_deployment,target_deployment,checkpoint_sha,scope_hash,authority_digest)
 VALUES(a.id,a.project_id,a.task_id,a.owner_id,o.id,p_source_release,p_target_release,p_source_deployment,p_target_deployment,p_checkpoint_sha,p_scope_hash,
  encode(sha256(convert_to(a.developer_authority::text,'UTF8')),'hex')) RETURNING * INTO h;
 RETURN jsonb_build_object('approvalId',h.approval_id,'projectId',h.project_id,'taskId',h.task_id,'sourceRelease',h.source_release,
  'targetRelease',h.target_release,'targetDeployment',h.target_deployment,'checkpointSha',h.checkpoint_sha,
  'additionalPaidCalls',0,'additionalTokens',0,'additionalSpending',0,'dispatched',false);
END $function$;
REVOKE ALL ON FUNCTION public.developer_record_native_release_handoff(uuid,text,text,text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;

-- A recorded exact successor replaces only the release pin. The original
-- dispatcher still independently verifies canonical production + main, and all
-- existing SQL scope/ledger/lease/one-shot/grant checks remain unchanged.
CREATE FUNCTION public.developer_dispatch_release_matches(p_approval uuid,p_release text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=public,pg_temp AS $function$
 SELECT coalesce((SELECT CASE WHEN h.approval_id IS NULL THEN
  NOT a.developer_authority ? 'releaseSha' OR a.developer_authority->>'releaseSha'=p_release
 ELSE
  h.target_release=p_release AND h.source_release=a.developer_authority->>'releaseSha'
  AND h.project_id=a.project_id AND h.task_id=a.task_id AND h.owner_id=a.owner_id AND h.proposal_id=a.developer_proposal_id
  AND h.authority_digest=encode(sha256(convert_to(a.developer_authority::text,'UTF8')),'hex')
 END FROM benchmark_native_spending_approvals a LEFT JOIN developer_native_release_handoffs h ON h.approval_id=a.id WHERE a.id=p_approval),false);
$function$;
REVOKE ALL ON FUNCTION public.developer_dispatch_release_matches(uuid,text) FROM PUBLIC,anon,authenticated,service_role;

DO $patch$
DECLARE body text; anchor text:=$old$or (a.developer_authority ? 'releaseSha' and a.developer_authority->>'releaseSha' is distinct from p_release)$old$;
BEGIN
 body:=pg_get_functiondef('public.developer_claim_dispatch_without_task4a_guard(uuid,text)'::regprocedure);
 IF length(body)-length(replace(body,anchor,''))<>length(anchor) THEN
  RAISE EXCEPTION 'Unexpected ordinary native dispatch release guard';
 END IF;
 EXECUTE replace(body,anchor,'or not public.developer_dispatch_release_matches(a.id,p_release)');
END $patch$;
COMMIT;
