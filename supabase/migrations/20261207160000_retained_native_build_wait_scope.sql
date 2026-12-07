BEGIN;
-- Normalize the already-authenticated retained envelope in the existing wait.
-- No approval, grant, budget, mission or task state is changed.
CREATE OR REPLACE FUNCTION public.project_org_retained_native_build_wait(p_project uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
 SELECT EXISTS(
 SELECT 1 FROM work_projects p
 JOIN project_organization_authority org ON org.project_id=p.id
 JOIN agent_missions m ON m.id=p.active_mission_id AND m.project_id=p.id
 JOIN mission_assignments j ON j.mission_id=m.id
 JOIN agent_tasks t ON t.id=j.id
 JOIN benchmark_native_spending_approvals a ON a.id::text=t.external->>'developerApprovalId'
   AND a.task_id=t.id AND a.mission_assignment_id=j.id AND a.project_id=p.id
 JOIN benchmark_budget_accounts b ON b.id=a.account_id
 JOIN benchmark_lifecycle_proposals o ON o.id=a.developer_proposal_id
   AND o.task_id=t.id AND o.project_id=p.id AND o.owner_id=a.owner_id
 JOIN benchmark_lifecycle_decisions d ON d.proposal_id=o.id AND d.developer_approval_id=a.id
   AND d.owner_id=a.owner_id AND d.decision='approved'
 JOIN benchmark_execution_grants g ON g.developer_approval_id=a.id AND g.account_id=b.id
 CROSS JOIN LATERAL (SELECT CASE
   WHEN o.checkpoint->>'kind'='authenticated-retained-wip-capacity'
    AND o.checkpoint->>'version'='1'
    AND o.checkpoint=a.developer_authority->'retainedCapacityEvidence'
    AND a.developer_authority#>>'{retainedCapacityAmendment,version}'='authenticated-retained-wip-capacity-v1'
    AND a.developer_authority#>>'{retainedCapacityAmendment,proposalId}'=o.id
    AND a.developer_authority#>>'{retainedCapacityAmendment,capacitySourceStateHash}'=o.checkpoint->>'capacitySourceStateHash'
   THEN o.checkpoint->'retainedWip'
   WHEN o.checkpoint->>'kind'='native-unverified-wip' THEN o.checkpoint
   ELSE NULL END AS wip) retained
 JOIN benchmark_execution_grants source ON source.id::text=retained.wip->>'grantId'
   AND source.account_id=b.id AND source.developer_approval_id::text=retained.wip->>'approvalId'
 WHERE p.id=p_project AND p.status='running' AND p.phase='development' AND p.organization_version>0
 AND p.deadline>now() AND p.approved_hash IS NOT NULL AND p.approved_hash=p.approval_hash
 AND org.owner_id=a.owner_id AND org.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
 AND m.project_kind='development' AND m.status='blocked'
 AND j.role='development' AND j.status='failed' AND j.lease IS NULL AND j.lease_until IS NULL
 AND t.status='blocked' AND t.external#>>'{receipt,outcome}'='BLOCKED'
 AND t.external#>>'{receipt,checks,build}'='failure'
 AND t.external#>>'{receipt,run_id}' ~ '^[0-9]+$'
 AND t.external#>>'{receipt,run_id}'<>retained.wip->>'runId'
 AND t.external#>>'{receipt,reviewed_head_sha}' IS NULL
 AND t.external#>>'{receipt,tested_head_sha}' IS NULL
 AND a.previous_developer_approval_id IS NOT NULL AND a.trial_id IS NULL
 AND a.revoked_at IS NULL AND a.consumed_at IS NOT NULL AND a.deadline>now()
 AND a.actor_id=p.actor_id AND a.chat_id=p.chat_id
 AND a.developer_authority#>>'{binding,scopeHash}'=p.approved_hash
 AND b.arm='developer' AND b.developer_project_id=p.id AND b.developer_task_id=t.id
 AND b.owner_actor_id=p.actor_id AND b.frozen_at IS NULL
 AND g.revoked_at IS NULL AND source.revoked_at IS NULL
 AND o.proposal->>'version'='lifecycle-owner-proposal-v1'
 AND o.proposal->>'kind'='proposal_not_authorization'
 AND retained.wip=a.developer_authority->'checkpoint'
 AND retained.wip->>'kind'='native-unverified-wip'
 AND retained.wip->>'authorityKind'='ordinary-developer'
 AND retained.wip->>'verification'='unverified'
 AND retained.wip->>'taskId'=t.id::text AND retained.wip->>'projectId'=p.id::text
 AND retained.wip->>'scopeHash'=p.approved_hash AND retained.wip->>'approvedScopeHash'=p.approved_hash
 AND retained.wip->>'checkpointSha' ~ '^[a-f0-9]{40}$'
 AND o.proposal->>'checkpointSha'=retained.wip->>'checkpointSha'
 AND NOT EXISTS(SELECT 1 FROM benchmark_native_spending_approvals successor WHERE successor.previous_developer_approval_id=a.id)
 );
$function$;
REVOKE ALL ON FUNCTION public.project_org_retained_native_build_wait(uuid) FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
