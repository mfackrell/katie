BEGIN;

-- An authenticated, undecided WIP proposal is an owner decision, not new
-- management work. This read-only predicate grants no execution authority and
-- changes neither the saved proposal nor any execution/progress clock.
CREATE FUNCTION public.project_org_native_owner_proposal_pending(p_project uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public
AS $function$
 SELECT EXISTS(
  SELECT 1
  FROM work_projects p
  JOIN project_organization_authority authority ON authority.project_id=p.id
  JOIN agent_missions m ON m.id=p.active_mission_id AND m.project_id=p.id
  JOIN mission_assignments j ON j.mission_id=m.id
  JOIN agent_tasks t ON t.id=j.id
  JOIN benchmark_native_spending_approvals a ON a.task_id=t.id AND a.project_id=p.id
   AND a.id::text=t.external->>'developerApprovalId'
  JOIN benchmark_budget_accounts account ON account.id=a.account_id
  -- Refreshes may leave older undecided offers. Only the latest offered
  -- decision can suspend management; rejecting or expiring it cannot revive
  -- an older offer for the same task.
  JOIN LATERAL (SELECT offered.* FROM benchmark_lifecycle_proposals offered
   WHERE offered.project_id=p.id AND offered.task_id=t.id
   ORDER BY offered.created_at DESC,offered.id DESC LIMIT 1) offer ON true
  JOIN benchmark_execution_grants source_grant ON source_grant.id::text=offer.checkpoint->>'grantId'
   AND source_grant.developer_approval_id=a.id AND source_grant.account_id=a.account_id
  WHERE p.id=p_project AND p.status='running' AND p.phase='development' AND p.organization_version>0
   AND p.deadline>now() AND p.approved_hash IS NOT NULL AND p.approved_hash=p.approval_hash
   AND authority.owner_id=a.owner_id
   AND authority.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
   AND m.project_kind='development' AND m.status='blocked'
   AND j.role='development' AND j.status='failed' AND j.lease IS NULL AND j.lease_until IS NULL
   AND t.status='blocked' AND t.external#>>'{receipt,outcome}'='BLOCKED'
   AND a.trial_id IS NULL AND a.mission_assignment_id=j.id AND a.revoked_at IS NULL AND a.consumed_at IS NOT NULL AND a.deadline>now()
   AND a.actor_id=p.actor_id AND a.chat_id=p.chat_id
   AND a.developer_authority#>>'{binding,scopeHash}'=p.approved_hash
   AND account.arm='developer' AND account.developer_project_id=p.id AND account.developer_task_id=t.id
   AND account.owner_actor_id=p.actor_id AND account.frozen_at IS NULL
   AND offer.owner_id=a.owner_id AND offer.expires_at>now() AND offer.created_at<=now()
   AND offer.proposal->>'version'='lifecycle-owner-proposal-v1'
   AND offer.proposal->>'kind'='proposal_not_authorization'
   AND offer.proposal#>>'{binding,projectId}'=p.id::text
   AND offer.proposal#>>'{binding,taskId}'=t.id::text
   AND offer.proposal#>>'{binding,scopeHash}'=p.approved_hash
   AND source_grant.revoked_at IS NULL
   AND offer.proposal#>>'{current,expiresAt}'=(floor(extract(epoch FROM least(a.deadline,p.deadline,source_grant.deadline))*1000)::bigint)::text
   AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['cumulativeTokens','developmentTokens','developmentCalls',
    'completionTokens','completionCalls','assessmentTokens','assessmentCalls','ceilingMicrousd']) resource(key)
    WHERE offer.proposal->'current'->>resource.key IS NULL
     OR offer.proposal->'current'->>resource.key IS DISTINCT FROM a.developer_authority->'limits'->>resource.key)
   AND offer.checkpoint->>'kind'='native-unverified-wip'
   AND offer.checkpoint->>'authorityKind'='ordinary-developer'
   AND offer.checkpoint->>'verification'='unverified'
   AND offer.checkpoint->>'taskId'=t.id::text
   AND offer.checkpoint->>'projectId'=p.id::text
   AND offer.checkpoint->>'approvalId'=a.id::text
   AND offer.checkpoint->>'scopeHash'=p.approved_hash
   AND offer.checkpoint->>'approvedScopeHash'=p.approved_hash
   AND offer.checkpoint->>'runId'=t.external#>>'{receipt,run_id}'
   AND offer.checkpoint->>'checkpointSha' ~ '^[a-f0-9]{40}$'
   AND offer.proposal->>'checkpointSha'=offer.checkpoint->>'checkpointSha'
   AND NOT EXISTS(SELECT 1 FROM benchmark_lifecycle_decisions decision WHERE decision.proposal_id=offer.id)
   AND NOT EXISTS(SELECT 1 FROM benchmark_native_spending_approvals successor WHERE successor.previous_developer_approval_id=a.id)
   AND NOT EXISTS(SELECT 1 FROM benchmark_budget_calls call WHERE call.account_id=a.account_id AND call.state<>'settled')
 );
$function$;
REVOKE ALL ON FUNCTION public.project_org_native_owner_proposal_pending(uuid) FROM PUBLIC,anon,authenticated,service_role;

DO $patch$
DECLARE body text; anchor text; replacement text;
BEGIN
 body:=pg_get_functiondef('public.project_org_schedule(uuid,uuid)'::regprocedure);
 anchor:=$old$ PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));$old$;
 replacement:=anchor||$new$

 IF project_org_native_owner_proposal_pending(p_project) THEN
  IF NOT EXISTS(SELECT 1 FROM work_projects WHERE id=p_project AND lease=p_lease AND p_lease IS NOT NULL
   AND lease_until>now() AND status='running' AND deadline>now()) THEN RAISE EXCEPTION 'Project lease required'; END IF;
  RETURN jsonb_build_object('waiting',true,'detail','Native development is awaiting the owner decision on its saved lifecycle proposal.');
 END IF;$new$;
 IF position(anchor IN body)=0 OR position('project_org_native_owner_proposal_pending' IN body)>0
  OR length(body)-length(replace(body,anchor,''))<>length(anchor)
 THEN RAISE EXCEPTION 'Unexpected native owner proposal scheduler'; END IF;
 EXECUTE replace(body,anchor,replacement);
END $patch$;

COMMIT;
