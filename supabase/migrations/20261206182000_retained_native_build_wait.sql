BEGIN;
-- A consumed, authenticated WIP renewal followed by a new failed build is
-- not a package-review result. Keep the existing development attempt at the
-- recovery boundary until the failure can be classified with signed evidence.
-- This predicate does not classify the failure, authorize spending, change
-- any pointer, or release reserves. The previous pending-offer guard stays.
CREATE FUNCTION public.project_org_retained_native_build_wait(p_project uuid)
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
 JOIN benchmark_execution_grants source ON source.id::text=o.checkpoint->>'grantId'
   AND source.account_id=b.id AND source.developer_approval_id::text=o.checkpoint->>'approvalId'
 WHERE p.id=p_project AND p.status='running' AND p.phase='development' AND p.organization_version>0
 AND p.deadline>now() AND p.approved_hash IS NOT NULL AND p.approved_hash=p.approval_hash
 AND org.owner_id=a.owner_id AND org.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
 AND m.project_kind='development' AND m.status='blocked'
 AND j.role='development' AND j.status='failed' AND j.lease IS NULL AND j.lease_until IS NULL
 AND t.status='blocked' AND t.external#>>'{receipt,outcome}'='BLOCKED'
 AND t.external#>>'{receipt,checks,build}'='failure'
 AND t.external#>>'{receipt,run_id}' ~ '^[0-9]+$'
 AND t.external#>>'{receipt,run_id}'<>o.checkpoint->>'runId'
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
 AND o.checkpoint=a.developer_authority->'checkpoint'
 AND o.checkpoint->>'kind'='native-unverified-wip'
 AND o.checkpoint->>'authorityKind'='ordinary-developer'
 AND o.checkpoint->>'verification'='unverified'
 AND o.checkpoint->>'taskId'=t.id::text AND o.checkpoint->>'projectId'=p.id::text
 AND o.checkpoint->>'scopeHash'=p.approved_hash AND o.checkpoint->>'approvedScopeHash'=p.approved_hash
 AND o.checkpoint->>'checkpointSha' ~ '^[a-f0-9]{40}$'
 AND o.proposal->>'checkpointSha'=o.checkpoint->>'checkpointSha'
 AND NOT EXISTS(SELECT 1 FROM benchmark_native_spending_approvals successor WHERE successor.previous_developer_approval_id=a.id)
 );
$function$;
REVOKE ALL ON FUNCTION public.project_org_retained_native_build_wait(uuid) FROM PUBLIC,anon,authenticated,service_role;

DO $patch$
DECLARE body text; anchor text;
BEGIN
 body:=pg_get_functiondef('public.project_org_schedule(uuid,uuid)'::regprocedure);
 anchor:=$old$ IF project_org_native_owner_proposal_pending(p_project) THEN$old$;
 IF (length(body)-length(replace(body,anchor,'')))<>length(anchor)
  OR position('project_org_retained_native_build_wait' IN body)>0 THEN
  RAISE EXCEPTION 'Unexpected retained native scheduler binding'; END IF;
 EXECUTE replace(body,anchor,$new$ IF project_org_retained_native_build_wait(p_project) AND NOT project_org_native_owner_proposal_pending(p_project) THEN
  IF NOT EXISTS(SELECT 1 FROM work_projects WHERE id=p_project AND lease=p_lease AND p_lease IS NOT NULL
   AND lease_until>now() AND status='running' AND deadline>now()) THEN RAISE EXCEPTION 'Project lease required'; END IF;
  RETURN jsonb_build_object('waiting',true,'detail','Retained native build failed; authenticated recovery evidence is required before management scheduling.');
 END IF;
 IF project_org_native_owner_proposal_pending(p_project) THEN$new$);
END $patch$;
COMMIT;
