BEGIN;
-- Exact owner-authorized retained-WIP recovery. The existing manager's failed
-- assignment remains evidence, not a newly invented management decision.
-- This private transaction helper is reachable only through the locked service
-- RPC below; the application must authenticate the owner and reverify GitHub
-- evidence before invoking an approval.
CREATE FUNCTION public.project_retained_wip_commit_decision(p_state jsonb,p_offer benchmark_lifecycle_proposals,
 p_owner uuid,p_task uuid,p_decision text,p_release text,p_checkpoint jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $function$
DECLARE source jsonb:=p_state->'source'; cap jsonb:=p_state->'capacity'; s jsonb:=p_state->'lifecycle';
 validated jsonb; resources jsonb; limits jsonb; k text; marker jsonb;
 p work_projects; w project_work_packages; c project_worker_contracts;
 j mission_assignments; m agent_missions; t agent_tasks;
 a benchmark_native_spending_approvals; fresh benchmark_native_spending_approvals;
 new_contract jsonb;new_package jsonb; window_proof jsonb; new_deadline timestamptz; window_stamp timestamptz; financial_data jsonb;
BEGIN
 IF NOT coalesce((p_offer.owner_id=p_owner AND p_offer.task_id=p_task
  AND p_offer.project_id::text=source->>'projectId' AND p_offer.snapshot_hash=s->>'snapshotHash'
  AND p_offer.checkpoint->>'kind'='authenticated-retained-wip-capacity'
  AND p_offer.expires_at>clock_timestamp() AND p_decision IN ('approved','rejected')
  AND source->>'ownerId'=p_owner::text AND source->>'taskId'=p_task::text
  AND NOT EXISTS(SELECT 1 FROM benchmark_lifecycle_decisions WHERE proposal_id=p_offer.id)),false)
 THEN RAISE EXCEPTION 'Exact undecided retained owner proposal required';END IF;
 validated:=project_retained_wip_validate_proposal(p_state,p_offer.proposal,p_offer.checkpoint);
 IF p_decision='rejected' THEN
  INSERT INTO benchmark_lifecycle_decisions(proposal_id,owner_id,decision) VALUES(p_offer.id,p_owner,'rejected');
  INSERT INTO project_events(project_id,event,data) VALUES(p_offer.project_id,'lifecycle_owner_rejected',
    jsonb_build_object('proposalId',p_offer.id,'taskId',p_task,'kind','authenticated-retained-wip-capacity'));
  RETURN jsonb_build_object('state','rejected','proposalId',p_offer.id,'authorityKind','ordinary-developer');
 END IF;
 IF p_checkpoint IS DISTINCT FROM p_offer.checkpoint OR coalesce(p_release,'')!~'^[a-f0-9]{40}$'
 THEN RAISE EXCEPTION 'Fresh authenticated retained checkpoint and qualified release required';END IF;
 SELECT * INTO p FROM work_projects WHERE id=p_offer.project_id FOR UPDATE;
 SELECT * INTO w FROM project_work_packages WHERE id=(source->>'packageId')::uuid FOR UPDATE;
 SELECT * INTO c FROM project_worker_contracts WHERE package_id=w.id AND role='development' FOR UPDATE;
 SELECT * INTO j FROM mission_assignments WHERE id=p_task FOR UPDATE;
 SELECT * INTO m FROM agent_missions WHERE id=j.mission_id FOR UPDATE;
 SELECT * INTO t FROM agent_tasks WHERE id=p_task FOR UPDATE;
 SELECT * INTO a FROM benchmark_native_spending_approvals WHERE id=(source->>'approvalId')::uuid FOR UPDATE;
 IF NOT coalesce((p.status='blocked' AND p.phase='development' AND p.active_mission_id::text=source->>'missionId'
  AND p.lease IS NULL AND p.lease_until IS NULL AND p.deadline>=a.deadline AND (a.deadline>clock_timestamp() OR validated ? 'window')
  AND m.id::text=source->>'sourceMissionId' AND m.project_id=p.id AND m.status='blocked'
  AND j.status='failed' AND j.lease IS NULL AND j.lease_until IS NULL AND t.status='blocked'
  AND t.external->>'developerApprovalId'=a.id::text AND t.external#>>'{receipt,run_id}'=cap->>'failedRunId'
  AND a.owner_id=p_owner AND a.task_id=p_task AND a.project_id=p.id AND a.consumed_at IS NOT NULL AND a.revoked_at IS NULL
  AND a.developer_authority->'checkpoint'=p_offer.checkpoint->'retainedWip'
  AND w.project_id=p.id AND w.status IN ('review','rejected') AND c.project_id=p.id AND c.package_id=w.id
  AND w.contract_hash=cap->>'packageContractHash'
  AND encode(sha256(convert_to(project_canonical(c.contract),'UTF8')),'hex')=cap->>'developmentContractHash'
  AND c.token_limit=(cap#>>'{current,developmentTokens}')::bigint AND w.token_limit=(cap#>>'{current,packageTokens}')::bigint
  AND EXISTS(SELECT 1 FROM project_work_package_attempts attempt WHERE attempt.package_id=w.id AND attempt.mission_id=m.id)
  AND NOT EXISTS(SELECT 1 FROM benchmark_native_spending_approvals successor WHERE successor.previous_developer_approval_id=a.id)
  AND NOT EXISTS(SELECT 1 FROM benchmark_budget_calls call WHERE call.account_id=a.account_id AND call.state<>'settled')),false)
 THEN RAISE EXCEPTION 'Retained original attempt, accounting or delegated contract changed';END IF;
 window_proof:=validated->'window';new_deadline:=a.deadline;
 IF window_proof IS NOT NULL THEN
  IF project_retained_wip_window_proof(source) IS DISTINCT FROM window_proof THEN RAISE EXCEPTION 'Retained execution window changed'; END IF;
  window_stamp:=clock_timestamp();
  new_deadline:=window_stamp+make_interval(secs=>(window_proof->>'durationSeconds')::integer);
  IF new_deadline<=p.deadline THEN RAISE EXCEPTION 'Retained execution window must extend the previous cutoff'; END IF;
 END IF;
 resources:=validated->'resources';
 limits:=a.developer_authority->'limits';
 FOREACH k IN ARRAY ARRAY['cumulativeTokens','developmentTokens','developmentCalls','completionTokens','completionCalls','assessmentTokens','assessmentCalls','ceilingMicrousd'] LOOP
  IF p_offer.proposal#>ARRAY['proposed',k] IS NULL
   OR (p_offer.proposal#>>ARRAY['proposed',k])::numeric<(limits->>k)::numeric
  THEN RAISE EXCEPTION 'Retained owner decision reduces existing protected authority';END IF;
  limits:=jsonb_set(limits,ARRAY[k],p_offer.proposal#>ARRAY['proposed',k]);
 END LOOP;
 IF NOT coalesce(developer_validate_limits(limits),false) THEN RAISE EXCEPTION 'Retained owner limits invalid';END IF;
 new_contract:=jsonb_set(c.contract,'{tokens}',resources->'developmentTokens');
 new_package:=jsonb_set(w.contract,'{tokens}',resources->'packageTokens');
 marker:=jsonb_build_object('version','authenticated-retained-wip-capacity-v1','packageId',w.id,
  'failedManagerAssignmentId',source->>'assignmentId','failedManagerMissionId',source->>'missionId',
  'previousContractHash',resources->>'previousContractHash','previousPackageHash',resources->>'previousPackageHash',
  'capacitySourceStateHash',cap->>'sourceStateHash','proposalId',p_offer.id);
 -- The original approval/checkpoint and all failed-manager records remain
 -- immutable. The newly consented approval retains the actual earlier WIP
 -- separately from the authenticated latest unchanged-source failure.
 INSERT INTO benchmark_native_spending_approvals(owner_id,actor_id,chat_id,trial_id,account_id,repository,model,protocol_digest,
  max_tokens,deadline,project_id,mission_assignment_id,task_id,developer_authority,previous_developer_approval_id,developer_proposal_id)
 VALUES(a.owner_id,a.actor_id,a.chat_id,NULL,a.account_id,a.repository,a.model,a.protocol_digest,
  (limits->>'cumulativeTokens')::bigint,new_deadline,p.id,p_task,p_task,
  a.developer_authority||jsonb_build_object('limits',limits,'checkpoint',p_offer.checkpoint->'retainedWip',
   'retainedCapacityEvidence',p_offer.checkpoint,'retainedCapacityAmendment',marker,
   'releaseSha',p_release,'snapshotHash',p_offer.snapshot_hash),a.id,p_offer.id) RETURNING * INTO fresh;
 INSERT INTO benchmark_lifecycle_decisions(proposal_id,owner_id,decision,developer_approval_id)
 VALUES(p_offer.id,p_owner,'approved',fresh.id);
 INSERT INTO project_events(project_id,event,data) VALUES(p.id,'worker_resource_amended',jsonb_build_object(
  'kind','authenticated-retained-wip-capacity-v1','ownerId',p_owner,'proposalId',p_offer.id,'assignmentId',j.id,
  'failedManagerAssignmentId',source->>'assignmentId','priorContract',to_jsonb(c),'contract',new_contract,
  'priorPackage',to_jsonb(w),'packageContract',new_package,'priorAssignment',to_jsonb(j),'priorMission',to_jsonb(m),
  'priorTask',to_jsonb(t),'priorApproval',to_jsonb(a),'checkpoint',p_offer.checkpoint,'sourceStateHash',cap->>'sourceStateHash',
  'newOwnerConsent',true));
 UPDATE project_worker_contracts SET token_limit=(resources->>'developmentTokens')::bigint,contract=new_contract WHERE id=c.id;
 UPDATE project_work_packages SET token_limit=(resources->>'packageTokens')::bigint,contract=new_package,
  contract_hash=encode(sha256(convert_to(project_canonical(new_package),'UTF8')),'hex'),status='running' WHERE id=w.id;
 IF window_proof IS NOT NULL THEN
  INSERT INTO project_execution_windows(id,project_id,owner_id,release_sha,decision_id,prior_cutoff,cutoff,prior_release_sha,authorized_at)
  VALUES(fresh.id,p.id,p_owner,p_release,(window_proof->>'priorDecisionId')::uuid,p.deadline,new_deadline,window_proof->>'priorReleaseSha',window_stamp);
  INSERT INTO project_organization_contract_changes(project_id,node_id,window_id,prior_deadline,deadline,prior_tools,tools,prior_submission,transaction_id)
  SELECT project_id,id,fresh.id,project_organization_nodes.deadline,new_deadline,tools,tools,completion_submission,txid_current()
  FROM project_organization_nodes WHERE project_id=p.id;
  UPDATE project_organization_nodes SET deadline=new_deadline WHERE project_id=p.id;
  UPDATE project_worker_contracts SET deadline=new_deadline WHERE project_id=p.id AND package_id=w.id;
  UPDATE project_work_packages SET deadline=new_deadline WHERE id=w.id;
  UPDATE agent_missions SET deadline=new_deadline WHERE id=m.id;
  SELECT e.data INTO financial_data FROM project_events e WHERE e.id=(window_proof->>'financialEventId')::uuid AND e.project_id=p.id;
  IF financial_data IS NULL THEN RAISE EXCEPTION 'Original financial authority receipt unavailable';END IF;
  UPDATE project_organization_authority SET created_at=window_stamp WHERE project_id=p.id;
  INSERT INTO project_events(project_id,event,created_at,data) VALUES(p.id,'organization_financial_authority',window_stamp,jsonb_set(financial_data,'{terms,deadline}',to_jsonb(new_deadline)));
  UPDATE work_projects SET deadline=new_deadline,progress_since=window_stamp WHERE id=p.id;
 END IF;
 UPDATE benchmark_execution_grants SET stopped_at=coalesce(stopped_at,clock_timestamp()) WHERE account_id=a.account_id AND stopped_at IS NULL;
 UPDATE agent_tasks SET status='dispatching',external=(external-'developerDispatchSince'-'developerReleaseSha')||
  jsonb_build_object('developerApprovalId',fresh.id,'lifecycleProposalId',p_offer.id),updated_at=now() WHERE id=j.id;
 UPDATE mission_assignments SET status='waiting_external',lease=NULL,lease_until=NULL,available_at=now(),updated_at=now() WHERE id=j.id;
 UPDATE agent_missions SET status='running',updated_at=now() WHERE id=m.id;
 -- No parent financial, token, mission/cycle ceiling or budget source is
 -- amended. Restore only the original active development mission.
 UPDATE work_projects SET status='running',active_mission_id=m.id,lease=NULL,lease_until=NULL,impediment=NULL,
  detail='Owner approved retained delegated capacity; original Developer task awaiting verified continuation.',updated_at=now() WHERE id=p.id;
 INSERT INTO project_events(project_id,event,data) VALUES(p.id,'lifecycle_amendment_authorized',jsonb_build_object(
  'kind','authenticated-retained-wip-capacity-v1','ownerId',p_owner,'proposalId',p_offer.id,'taskId',p_task,
  'approvalId',fresh.id,'previousApprovalId',a.id,'limits',limits,'failedManagerAssignmentId',source->>'assignmentId')||CASE WHEN window_proof IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('windowId',fresh.id,'window',window_proof,'projectDeadline',new_deadline) END);
 RETURN jsonb_build_object('state','approved','proposalId',p_offer.id,'approvalId',fresh.id,
  'authorityKind','ordinary-developer','deadline',new_deadline);
END $function$;
REVOKE ALL ON FUNCTION public.project_retained_wip_commit_decision(jsonb,benchmark_lifecycle_proposals,uuid,uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.project_retained_wip_decide(p_owner uuid,p_task uuid,p_job uuid,p_package uuid,
 p_proposal text,p_decision text,p_release text,p_checkpoint jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE o benchmark_lifecycle_proposals;d benchmark_lifecycle_decisions;state jsonb;project uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.claim',0));
 SELECT * INTO o FROM benchmark_lifecycle_proposals WHERE id=p_proposal FOR UPDATE;
 IF NOT coalesce((o.owner_id=p_owner AND o.task_id=p_task AND p_decision IN ('approved','rejected')
  AND o.checkpoint->>'kind'='authenticated-retained-wip-capacity'
  AND o.proposal#>>'{evidence,0,packageId}'=p_package::text),false)
 THEN RAISE EXCEPTION 'Exact retained proposal ownership denied';END IF;
 SELECT * INTO d FROM benchmark_lifecycle_decisions WHERE proposal_id=o.id;
 IF FOUND THEN
  IF d.owner_id IS DISTINCT FROM p_owner OR d.decision IS DISTINCT FROM p_decision
  THEN RAISE EXCEPTION 'Retained owner decision already committed';END IF;
  RETURN jsonb_build_object('state',d.decision,'proposalId',o.id,'approvalId',d.developer_approval_id,'authorityKind','ordinary-developer');
 END IF;
 project:=o.project_id;
 PERFORM 1 FROM project_organization_authority WHERE project_id=project FOR UPDATE;
 PERFORM 1 FROM project_organization_nodes WHERE project_id=project ORDER BY id FOR UPDATE;
 PERFORM 1 FROM project_work_packages WHERE project_id=project ORDER BY id FOR UPDATE;
 PERFORM 1 FROM project_worker_contracts WHERE project_id=project ORDER BY id FOR UPDATE;
 state:=project_retained_wip_capacity_inspect(p_owner,p_task,p_job,p_package);
 RETURN project_retained_wip_commit_decision(state,o,p_owner,p_task,p_decision,p_release,p_checkpoint);
END $function$;
REVOKE ALL ON FUNCTION public.project_retained_wip_decide(uuid,uuid,uuid,uuid,text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.project_retained_wip_decide(uuid,uuid,uuid,uuid,text,text,text,jsonb) TO service_role;
COMMIT;
