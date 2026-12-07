BEGIN;
-- Offer creation is not authorization. Only the server's authenticated
-- retained-capacity path may supply the independently verified GitHub proof.
-- Recompute the authoritative state inside the same state/claim locks.
CREATE FUNCTION public.project_retained_wip_store_offer(p_state jsonb,p_proposal jsonb,p_checkpoint jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $function$
DECLARE s jsonb:=p_state->'lifecycle'; source jsonb:=p_state->'source';
 existing benchmark_lifecycle_proposals; fingerprint_value text; proposal_hash text; expires timestamptz;
 owner_id_value uuid; task_id_value uuid; project_id_value uuid;
BEGIN
 PERFORM project_retained_wip_validate_proposal(p_state,p_proposal,p_checkpoint);
 IF p_proposal ? 'renewal' OR (p_proposal->'proposed')-'cumulativeTokens'-'developmentTokens'-'developmentCalls'
   -'completionTokens'-'completionCalls'-'assessmentTokens'-'assessmentCalls'-'ceilingMicrousd'
   -'expiresAt'-'durationSeconds'-'windowStartsAt'<>'{}'::jsonb
 THEN RAISE EXCEPTION 'Retained proposal must not add renewal or parent authority terms';END IF;
 owner_id_value:=(source->>'ownerId')::uuid;
 task_id_value:=(source->>'taskId')::uuid;
 project_id_value:=(source->>'projectId')::uuid;
 expires:=to_timestamp((p_proposal->>'expiresAt')::numeric/1000);
 proposal_hash:=encode(sha256(convert_to(project_canonical(p_proposal-'id'),'UTF8')),'hex');
 IF p_proposal ? 'id' AND p_proposal->>'id' IS DISTINCT FROM proposal_hash
 THEN RAISE EXCEPTION 'Retained proposal digest differs';END IF;
 fingerprint_value:=encode(sha256(convert_to(project_canonical(jsonb_build_object(
  'source',source,'snapshot',s->>'snapshotHash','proposal',p_proposal-'id'-'expiresAt','checkpoint',p_checkpoint)),'UTF8')),'hex');
 -- The exact same decision can never be solicited again after rejection.
 -- An unexpired identical offer is returned even if refreshed by the browser.
 SELECT o.* INTO existing FROM benchmark_lifecycle_proposals o
 WHERE o.owner_id=owner_id_value AND o.task_id=task_id_value AND o.project_id=project_id_value
 AND o.fingerprint=fingerprint_value AND (o.expires_at>clock_timestamp() OR EXISTS(
  SELECT 1 FROM benchmark_lifecycle_decisions d WHERE d.proposal_id=o.id))
 ORDER BY o.created_at DESC LIMIT 1;
 IF FOUND THEN RETURN to_jsonb(existing);END IF;
 IF EXISTS(SELECT 1 FROM benchmark_lifecycle_proposals o
  WHERE o.owner_id=owner_id_value AND o.task_id=task_id_value AND o.project_id=project_id_value
   AND o.expires_at>clock_timestamp() AND NOT EXISTS(SELECT 1 FROM benchmark_lifecycle_decisions d WHERE d.proposal_id=o.id))
 THEN RAISE EXCEPTION 'An existing undecided owner proposal must be resolved first';END IF;
 INSERT INTO benchmark_lifecycle_proposals(id,owner_id,task_id,project_id,snapshot_hash,fingerprint,proposal,checkpoint,expires_at)
 VALUES(proposal_hash,owner_id_value,task_id_value,project_id_value,s->>'snapshotHash',fingerprint_value,
   (p_proposal-'id')||jsonb_build_object('id',proposal_hash),p_checkpoint,expires)
 RETURNING * INTO existing;
 INSERT INTO project_events(project_id,event,data) VALUES(project_id_value,'lifecycle_owner_approval_requested',
   jsonb_build_object('proposalId',proposal_hash,'taskId',task_id_value,'kind','authenticated-retained-wip-capacity',
    'sourceMissionId',source->>'sourceMissionId','failedManagerAssignmentId',source->>'assignmentId',
    'packageId',source->>'packageId','previousApprovalId',source->>'approvalId'));
 RETURN to_jsonb(existing);
END $function$;
REVOKE ALL ON FUNCTION public.project_retained_wip_store_offer(jsonb,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.project_retained_wip_offer(p_owner uuid,p_task uuid,p_job uuid,p_package uuid,p_proposal jsonb,p_checkpoint jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE state jsonb;project uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.claim',0));
 state:=project_retained_wip_capacity_inspect(p_owner,p_task,p_job,p_package);
 project:=(state#>>'{source,projectId}')::uuid;
 PERFORM 1 FROM project_organization_authority WHERE project_id=project FOR UPDATE;
 PERFORM 1 FROM project_organization_nodes WHERE project_id=project ORDER BY id FOR UPDATE;
 PERFORM 1 FROM project_work_packages WHERE project_id=project ORDER BY id FOR UPDATE;
 PERFORM 1 FROM project_worker_contracts WHERE project_id=project ORDER BY id FOR UPDATE;
 -- The final inspected state, not the caller's copy, governs the offer.
 state:=project_retained_wip_capacity_inspect(p_owner,p_task,p_job,p_package);
 RETURN project_retained_wip_store_offer(state,p_proposal,p_checkpoint);
END $function$;
REVOKE ALL ON FUNCTION public.project_retained_wip_offer(uuid,uuid,uuid,uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.project_retained_wip_offer(uuid,uuid,uuid,uuid,jsonb,jsonb) TO service_role;
COMMIT;
