BEGIN;
-- Normalize only the historical authenticated offer envelope. Preserve all
-- existing failure, binding, accounting, owner-decision and no-child guards.
-- This does not authorize rejected-checkpoint continuation or paid execution.
CREATE OR REPLACE FUNCTION public.project_org_retained_wip_capacity_source(p_job uuid,p_package uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
 SELECT jsonb_build_object('assignmentId',manager_job.id,'missionId',manager.id,
   'sourceMissionId',m.id,'principalId',principal.id,'taskId',j.id,'projectId',p.id,'ownerId',a.owner_id,
   'packageId',w.id,'approvalId',a.id)
 FROM mission_assignments manager_job
 JOIN agent_missions manager ON manager.id=manager_job.mission_id
 JOIN work_projects p ON p.id=manager.project_id AND p.active_mission_id=manager.id
 JOIN project_organization_assignments manager_binding ON manager_binding.assignment_id=manager_job.id
 JOIN project_organization_nodes principal ON principal.id=manager_binding.node_id
 JOIN project_work_packages w ON w.id=p_package AND w.project_id=p.id AND w.manager_id=principal.id
 JOIN project_work_package_attempts attempt ON attempt.package_id=w.id
 JOIN agent_missions m ON m.id=attempt.mission_id AND m.project_id=p.id
   AND m.id::text=manager.project_evidence->>'previousMissionId'
 JOIN mission_assignments j ON j.mission_id=m.id AND j.role='development'
 JOIN agent_tasks t ON t.id=j.id
 JOIN benchmark_native_spending_approvals a ON a.id::text=t.external->>'developerApprovalId'
   AND a.task_id=j.id AND a.project_id=p.id AND a.mission_assignment_id=j.id
 JOIN benchmark_budget_accounts account ON account.id=a.account_id
 JOIN project_organization_authority org ON org.project_id=p.id AND org.owner_id=a.owner_id
 JOIN benchmark_lifecycle_proposals offer ON offer.id=a.developer_proposal_id
   AND offer.task_id=j.id AND offer.project_id=p.id AND offer.owner_id=a.owner_id
 -- Only accept an envelope already bound into the consumed owner approval.
 JOIN LATERAL (SELECT CASE
   WHEN offer.checkpoint->>'kind'='native-unverified-wip' THEN offer.checkpoint
   WHEN offer.checkpoint->>'kind'='authenticated-retained-wip-capacity'
    AND offer.checkpoint->>'version'='1'
    AND offer.checkpoint=a.developer_authority->'retainedCapacityEvidence'
    AND offer.checkpoint->'retainedWip'=a.developer_authority->'checkpoint'
    AND a.developer_authority#>>'{retainedCapacityAmendment,version}'='authenticated-retained-wip-capacity-v1'
    AND a.developer_authority#>>'{retainedCapacityAmendment,proposalId}'=offer.id
    AND a.developer_authority#>>'{retainedCapacityAmendment,packageId}'=w.id::text
    AND a.developer_authority#>>'{retainedCapacityAmendment,capacitySourceStateHash}'=offer.checkpoint->>'capacitySourceStateHash'
    AND offer.checkpoint->>'capacitySourceStateHash'~'^[a-f0-9]{64} decision.proposal_id=offer.id AND decision.developer_approval_id=a.id
   AND decision.owner_id=a.owner_id AND decision.decision='approved'
 JOIN benchmark_execution_grants grant_current ON grant_current.developer_approval_id=a.id AND grant_current.account_id=account.id
 JOIN benchmark_execution_grants grant_source ON grant_source.id::text=retained.checkpoint->>'grantId'
   AND grant_source.account_id=account.id AND grant_source.developer_approval_id::text=retained.checkpoint->>'approvalId'
 WHERE manager_job.id=p_job AND p.status='blocked' AND p.phase='development' AND p.deadline=a.deadline
 AND p.approved_hash IS NOT NULL AND p.approval_hash=p.approved_hash AND w.scope_hash=p.approved_hash
 AND org.autonomous_execution AND org.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
 AND standalone_authorize_scope(org.owner_id,p.actor_id,p.chat_id)
 AND principal.project_id=p.id AND principal.agent_id=manager_job.agent_id
 AND principal.kind IN ('project_director','manager') AND principal.status='active' AND principal.deadline=(SELECT deadline FROM work_projects WHERE id=principal.project_id)
 AND manager_binding.contract_hash=encode(sha256(convert_to(project_canonical(principal.acceptance),'UTF8')),'hex')
 AND manager.project_kind='management' AND manager.status='blocked' AND manager.deadline=p.deadline
 AND manager.project_evidence=jsonb_build_object('previousMissionId',m.id,'organizationNodeId',principal.id)
 AND manager.calls=0 AND manager.routing_calls=0 AND manager.actual_tokens=0 AND manager.reserved_tokens=0
 AND manager_job.role='work' AND manager_job.job_key='plan' AND manager_job.status='failed'
 AND manager_job.attempts=1 AND manager_job.lease IS NULL AND manager_job.lease_until IS NULL
 AND manager_job.payload=jsonb_build_object('organizationNodeId',principal.id)
 AND manager.detail='NATIVE_PACKAGE_CLEAN_BASELINE_DENIED: WIP inventory contradicts clean baseline diagnostics'
 AND manager_job.result->>'detail'=manager.detail AND manager_job.result#>>'{diagnostic,stage}'='work'
 AND manager_job.result#>>'{diagnostic,errorType}'='Error' AND manager_job.result#>'{diagnostic,acceptedIssue}'='false'::jsonb
 AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=manager_job.id)
 AND NOT EXISTS(SELECT 1 FROM project_organization_decisions WHERE assignment_id=manager_job.id)
 AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE decision_assignment=manager_job.id)
 AND NOT EXISTS(SELECT 1 FROM mission_assignments peer WHERE peer.mission_id=manager.id AND peer.id<>manager_job.id)
 AND w.status IN ('review','rejected') AND w.deadline=p.deadline
 AND m.project_kind='development' AND m.status='blocked' AND m.deadline=p.deadline
 AND j.status='failed' AND j.lease IS NULL AND j.lease_until IS NULL AND t.status='blocked'
 AND t.external->'receipt'=j.result#>'{external,receipt}' AND t.external#>>'{receipt,outcome}'='BLOCKED'
 AND t.external#>>'{receipt,checks,build}'='failure'
 AND t.external#>>'{receipt,run_id}'~'^[1-9][0-9]*$' AND t.external#>>'{receipt,run_id}'<>retained.checkpoint->>'runId'
 AND t.external#>>'{receipt,tested_head_sha}' IS NULL AND t.external#>>'{receipt,reviewed_head_sha}' IS NULL
 AND a.actor_id=p.actor_id AND a.chat_id=p.chat_id AND a.trial_id IS NULL AND a.previous_developer_approval_id IS NOT NULL
 AND a.revoked_at IS NULL AND a.consumed_at IS NOT NULL AND a.deadline=p.deadline
 AND account.arm='developer' AND account.developer_task_id=j.id AND account.developer_project_id=p.id
 AND account.owner_actor_id=p.actor_id AND account.frozen_at IS NULL
 AND grant_current.revoked_at IS NULL AND grant_source.revoked_at IS NULL
 AND offer.proposal->>'version'='lifecycle-owner-proposal-v1' AND offer.proposal->>'kind'='proposal_not_authorization'
 AND retained.checkpoint=a.developer_authority->'checkpoint'
 AND retained.checkpoint->>'kind'='native-unverified-wip' AND retained.checkpoint->>'authorityKind'='ordinary-developer'
 AND retained.checkpoint->>'verification'='unverified' AND retained.checkpoint->>'taskId'=j.id::text
 AND retained.checkpoint->>'projectId'=p.id::text AND retained.checkpoint->>'scopeHash'=p.approved_hash
 AND retained.checkpoint->>'approvedScopeHash'=p.approved_hash AND retained.checkpoint->>'checkpointSha'~'^[a-f0-9]{40}$'
 AND offer.proposal->>'checkpointSha'=retained.checkpoint->>'checkpointSha'
 AND a.developer_authority#>>'{binding,scopeHash}'=p.approved_hash
 AND NOT EXISTS(SELECT 1 FROM benchmark_native_spending_approvals child WHERE child.previous_developer_approval_id=a.id)
 AND NOT EXISTS(SELECT 1 FROM benchmark_budget_calls call WHERE call.account_id=account.id AND call.state<>'settled');
$function$;
   THEN offer.checkpoint->'retainedWip' ELSE NULL END AS checkpoint) retained
   ON retained.checkpoint IS NOT NULL
 JOIN benchmark_lifecycle_decisions decision ON decision.proposal_id=offer.id AND decision.developer_approval_id=a.id
   AND decision.owner_id=a.owner_id AND decision.decision='approved'
 JOIN benchmark_execution_grants grant_current ON grant_current.developer_approval_id=a.id AND grant_current.account_id=account.id
 JOIN benchmark_execution_grants grant_source ON grant_source.id::text=retained.checkpoint->>'grantId'
   AND grant_source.account_id=account.id AND grant_source.developer_approval_id::text=retained.checkpoint->>'approvalId'
 WHERE manager_job.id=p_job AND p.status='blocked' AND p.phase='development' AND p.deadline=a.deadline
 AND p.approved_hash IS NOT NULL AND p.approval_hash=p.approved_hash AND w.scope_hash=p.approved_hash
 AND org.autonomous_execution AND org.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
 AND standalone_authorize_scope(org.owner_id,p.actor_id,p.chat_id)
 AND principal.project_id=p.id AND principal.agent_id=manager_job.agent_id
 AND principal.kind IN ('project_director','manager') AND principal.status='active' AND principal.deadline=(SELECT deadline FROM work_projects WHERE id=principal.project_id)
 AND manager_binding.contract_hash=encode(sha256(convert_to(project_canonical(principal.acceptance),'UTF8')),'hex')
 AND manager.project_kind='management' AND manager.status='blocked' AND manager.deadline=p.deadline
 AND manager.project_evidence=jsonb_build_object('previousMissionId',m.id,'organizationNodeId',principal.id)
 AND manager.calls=0 AND manager.routing_calls=0 AND manager.actual_tokens=0 AND manager.reserved_tokens=0
 AND manager_job.role='work' AND manager_job.job_key='plan' AND manager_job.status='failed'
 AND manager_job.attempts=1 AND manager_job.lease IS NULL AND manager_job.lease_until IS NULL
 AND manager_job.payload=jsonb_build_object('organizationNodeId',principal.id)
 AND manager.detail='NATIVE_PACKAGE_CLEAN_BASELINE_DENIED: WIP inventory contradicts clean baseline diagnostics'
 AND manager_job.result->>'detail'=manager.detail AND manager_job.result#>>'{diagnostic,stage}'='work'
 AND manager_job.result#>>'{diagnostic,errorType}'='Error' AND manager_job.result#>'{diagnostic,acceptedIssue}'='false'::jsonb
 AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=manager_job.id)
 AND NOT EXISTS(SELECT 1 FROM project_organization_decisions WHERE assignment_id=manager_job.id)
 AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE decision_assignment=manager_job.id)
 AND NOT EXISTS(SELECT 1 FROM mission_assignments peer WHERE peer.mission_id=manager.id AND peer.id<>manager_job.id)
 AND w.status IN ('review','rejected') AND w.deadline=p.deadline
 AND m.project_kind='development' AND m.status='blocked' AND m.deadline=p.deadline
 AND j.status='failed' AND j.lease IS NULL AND j.lease_until IS NULL AND t.status='blocked'
 AND t.external->'receipt'=j.result#>'{external,receipt}' AND t.external#>>'{receipt,outcome}'='BLOCKED'
 AND t.external#>>'{receipt,checks,build}'='failure'
 AND t.external#>>'{receipt,run_id}'~'^[1-9][0-9]*$' AND t.external#>>'{receipt,run_id}'<>retained.checkpoint->>'runId'
 AND t.external#>>'{receipt,tested_head_sha}' IS NULL AND t.external#>>'{receipt,reviewed_head_sha}' IS NULL
 AND a.actor_id=p.actor_id AND a.chat_id=p.chat_id AND a.trial_id IS NULL AND a.previous_developer_approval_id IS NOT NULL
 AND a.revoked_at IS NULL AND a.consumed_at IS NOT NULL AND a.deadline=p.deadline
 AND account.arm='developer' AND account.developer_task_id=j.id AND account.developer_project_id=p.id
 AND account.owner_actor_id=p.actor_id AND account.frozen_at IS NULL
 AND grant_current.revoked_at IS NULL AND grant_source.revoked_at IS NULL
 AND offer.proposal->>'version'='lifecycle-owner-proposal-v1' AND offer.proposal->>'kind'='proposal_not_authorization'
 AND retained.checkpoint=a.developer_authority->'checkpoint'
 AND retained.checkpoint->>'kind'='native-unverified-wip' AND retained.checkpoint->>'authorityKind'='ordinary-developer'
 AND retained.checkpoint->>'verification'='unverified' AND retained.checkpoint->>'taskId'=j.id::text
 AND retained.checkpoint->>'projectId'=p.id::text AND retained.checkpoint->>'scopeHash'=p.approved_hash
 AND retained.checkpoint->>'approvedScopeHash'=p.approved_hash AND retained.checkpoint->>'checkpointSha'~'^[a-f0-9]{40}$'
 AND offer.proposal->>'checkpointSha'=retained.checkpoint->>'checkpointSha'
 AND a.developer_authority#>>'{binding,scopeHash}'=p.approved_hash
 AND NOT EXISTS(SELECT 1 FROM benchmark_native_spending_approvals child WHERE child.previous_developer_approval_id=a.id)
 AND NOT EXISTS(SELECT 1 FROM benchmark_budget_calls call WHERE call.account_id=account.id AND call.state<>'settled');
$function$;
REVOKE ALL ON FUNCTION public.project_org_retained_wip_capacity_source(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
