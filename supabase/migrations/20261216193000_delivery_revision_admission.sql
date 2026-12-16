BEGIN;
-- A changes_requested development review queues two read-only assignments.
-- They have no reusable package allocation. Keep the first review's contract
-- and its admission intact. Only the existing Director may commission the pair.
CREATE FUNCTION public.project_delivery_revision_jobs(p_mission uuid)
RETURNS TABLE(project_id uuid, manager_id uuid, worker_id uuid, assignment_id uuid)
LANGUAGE sql STABLE SET search_path=public,pg_temp AS $fn$
 SELECT p.id,w.manager_id,worker.id,j.id
 FROM agent_missions m
 JOIN work_projects p ON p.id=m.project_id
 JOIN project_work_package_attempts t ON t.mission_id=m.id
 JOIN project_work_packages w ON w.id=t.package_id AND w.project_id=p.id
 JOIN benchmark_mission_bindings b ON b.mission_id=m.id AND b.developer_project_id=p.id
 JOIN benchmark_budget_accounts acct ON acct.id=b.account_id AND acct.arm='developer' AND acct.frozen_at IS NULL
 JOIN mission_assignments dev ON dev.mission_id=m.id AND dev.role='development' AND dev.status='completed'
 JOIN benchmark_native_spending_approvals a ON a.account_id=acct.id AND a.project_id=p.id
   AND a.task_id=dev.id AND a.mission_assignment_id=dev.id
 JOIN benchmark_lifecycle_decisions d ON d.developer_approval_id=a.id AND d.proposal_id=a.developer_proposal_id
   AND d.owner_id=a.owner_id AND d.decision='approved'
 JOIN benchmark_lifecycle_proposals o ON o.id=d.proposal_id AND o.owner_id=a.owner_id
   AND o.project_id=p.id AND o.task_id=dev.id
 JOIN project_organization_nodes director ON director.id=w.manager_id AND director.project_id=p.id
   AND director.kind='project_director' AND director.parent_id IS NULL
 JOIN mission_assignments draft ON draft.mission_id=m.id AND draft.job_key='compose' AND draft.role='compose'
 JOIN mission_assignments review ON review.mission_id=m.id AND review.job_key='review' AND review.role='review'
 JOIN mission_assignments j ON j.mission_id=m.id AND j.job_key IN ('revision','review_again')
 JOIN project_organization_nodes worker ON worker.id=CASE j.job_key WHEN 'revision' THEN w.writer_id ELSE w.reviewer_id END
   AND worker.agent_id=j.agent_id AND worker.project_id=p.id AND worker.kind='worker' AND worker.parent_id=director.id
 JOIN project_organization_assignments binding ON binding.assignment_id=j.id AND binding.node_id=worker.id
   AND binding.contract_hash=encode(sha256(convert_to(project_canonical(worker.acceptance),'UTF8')),'hex')
 WHERE m.id=p_mission AND m.project_kind='development' AND m.status='running' AND m.deadline>now()
   AND p.organization_version=1 AND p.status='running' AND p.phase='development' AND p.deadline>now()
   AND NOT project_provider_mode(p.id) AND p.approved_hash=p.approval_hash AND p.approved_hash=w.scope_hash
   AND w.status='running' AND w.deadline>now() AND w.milestone_index=p.milestone_index
   AND w.reviewer_id<>w.writer_id AND w.reviewer_id<>w.worker_id AND draft.agent_id<>review.agent_id
   AND a.consumed_at IS NOT NULL AND a.revoked_at IS NULL AND a.deadline>now()
   AND a.developer_authority->>'scopeHash'=p.approved_hash
   AND a.developer_authority->'completionContract'=p.completion_contract
   AND NOT EXISTS(SELECT FROM benchmark_native_spending_approvals child WHERE child.previous_developer_approval_id=a.id)
   AND o.proposal#>>'{evidence,0,kind}'='delegated-review-capacity-v1'
   AND o.proposal#>>'{evidence,0,plan,version}'='delivery-capacity-v2'
   AND o.proposal#>>'{evidence,0,packageId}'=w.id::text
   AND draft.status='completed' AND review.status='completed'
   AND review.result->>'verdict'='changes_requested'
   AND jsonb_typeof(review.result->'findings')='array'
   AND EXISTS(SELECT FROM jsonb_array_elements_text(review.result->'findings') finding WHERE btrim(finding)<>'')
   AND (SELECT count(DISTINCT mc.job_id) FROM mission_calls mc
      JOIN benchmark_budget_calls bc ON bc.legacy_mission_call_id=mc.id AND bc.account_id=acct.id
      JOIN project_worker_admissions ad ON ad.assignment_id=mc.job_id
      JOIN project_worker_contracts orig ON orig.id=ad.contract_id AND orig.package_id=w.id AND orig.project_id=p.id
       AND orig.role=CASE mc.job_id WHEN draft.id THEN 'compose' ELSE 'review' END
      WHERE mc.job_id IN (draft.id,review.id) AND mc.status='completed' AND bc.state='settled'
       AND bc.actual_tokens=mc.actual_tokens AND bc.actual_tokens>0 AND bc.provider_request_id IS NOT NULL)=2
   AND NOT j.payload ?| ARRAY['development_input','reviewModelCheckpoint']
   AND ((j.job_key='revision' AND j.role='revise' AND j.agent_id=draft.agent_id AND j.dependencies=ARRAY['review']
     AND j.instruction='Resolve these substantive independent findings: '||
      array_to_string(ARRAY(SELECT jsonb_array_elements_text(review.result->'findings')),chr(10)))
    OR (j.job_key='review_again' AND j.role='review' AND j.agent_id=review.agent_id
     AND j.dependencies=ARRAY['revision'] AND j.instruction=review.instruction))
$fn$;
REVOKE ALL ON FUNCTION public.project_delivery_revision_jobs(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Management temporarily owns active_mission_id. A single original mission,
-- two untouched jobs and exactly one active Director turn are required.
CREATE FUNCTION public.project_delivery_revision_pending(p_mission uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $fn$
 SELECT count(*)=2 AND count(DISTINCT j.job_key)=2
 FROM public.project_delivery_revision_jobs(p_mission) x
 JOIN work_projects p ON p.id=x.project_id
 JOIN agent_missions manager ON manager.id=p.active_mission_id AND manager.project_id=p.id
  AND manager.project_kind='management' AND manager.status='running' AND manager.deadline>now()
  AND manager.project_evidence->>'previousMissionId'=p_mission::text
 JOIN mission_assignments j ON j.id=x.assignment_id
 WHERE j.status='queued' AND j.lease IS NULL AND j.lease_until IS NULL AND j.attempts=0 AND j.result IS NULL
  AND NOT EXISTS(SELECT FROM project_worker_admissions ad WHERE ad.assignment_id=j.id)
  AND NOT EXISTS(SELECT FROM project_worker_contracts c WHERE c.target_assignment=j.id)
  AND NOT EXISTS(SELECT FROM mission_calls mc WHERE mc.job_id=j.id)
$fn$;
REVOKE ALL ON FUNCTION public.project_delivery_revision_pending(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.project_delivery_revision_pending(uuid) TO service_role;

-- Called under project_org_principal's lease and mission-state lock. Reject
-- partial delegation before hierarchy code can rewrite either instruction.
CREATE FUNCTION public.project_delivery_revision_check(p_job uuid,p_manager uuid,p_commands jsonb)
RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $fn$
DECLARE source_id uuid; matches integer;
BEGIN
 SELECT m.id INTO source_id FROM mission_assignments manager_job
 JOIN agent_missions manager ON manager.id=manager_job.mission_id
 JOIN agent_missions m ON m.project_id=manager.project_id AND m.id::text=manager.project_evidence->>'previousMissionId'
 WHERE manager_job.id=p_job AND m.project_kind='development';
 IF source_id IS NULL OR NOT EXISTS(SELECT FROM public.project_delivery_revision_jobs(source_id)) THEN RETURN; END IF;
 SELECT count(DISTINCT j.job_key) INTO matches FROM jsonb_array_elements(p_commands) cmd
 JOIN public.project_delivery_revision_jobs(source_id) x ON x.assignment_id::text=cmd->>'assignmentId'
 JOIN mission_assignments j ON j.id=x.assignment_id
 WHERE x.manager_id=p_manager AND cmd->>'action'='authorize_assignment'
  AND NOT cmd ? 'expectedContractHash' AND NOT (cmd->'smart') ? 'previousContractHash'
  AND cmd#>>'{smart,instruction}'=j.instruction AND cmd#>>'{smart,capability}'='analysis'
  AND cmd#>>'{smart,tokens}'='30000' AND cmd#>>'{smart,maxAssignments}'='1' AND cmd#>'{smart,paths}'='[]'::jsonb;
 IF NOT public.project_delivery_revision_pending(source_id) OR matches<>2
  OR (SELECT count(*) FROM jsonb_array_elements(p_commands) cmd WHERE cmd->>'action' IS DISTINCT FROM 'ready')<>2
  OR jsonb_array_length(p_commands)>3
 THEN RAISE EXCEPTION 'The Director must commission both unchanged review follow-ups within the approved limits'; END IF;
END
$fn$;
REVOKE ALL ON FUNCTION public.project_delivery_revision_check(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Keep every other branch, lease, instruction, fingerprint, price and meter.
-- Abort on schema drift instead of replacing any concurrent engineering.
DO $patch$
DECLARE src text; anchor text;
BEGIN
 src:=pg_get_functiondef('public.project_org_decide_before_director_recovery(uuid,uuid,jsonb)'::regprocedure);
 anchor:=$old$ for c in select value from jsonb_array_elements(p_commands) loop$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Director decision definition changed'; END IF;
 EXECUTE replace(src,anchor,$new$ if exists(select 1 from jsonb_array_elements(p_commands) cmd where cmd->>'action'='authorize_assignment') then
  perform public.project_delivery_revision_check(p_job,n.id,p_commands);
 end if;
$new$||anchor);

 src:=pg_get_functiondef('public.project_smart_contract(uuid,uuid,uuid,text,jsonb,uuid,uuid,uuid)'::regprocedure);
 anchor:=$old$  then 48000 else coalesce((a.config->>'maxInputChars')::bigint,16000) end)$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'SMART context definition changed'; END IF;
 EXECUTE replace(src,anchor,$new$  then 48000
  when p_target is not null and p_package is null and p_work is null and capability='analysis'
   and exists(select 1 from mission_assignments j
    cross join lateral public.project_delivery_revision_jobs(j.mission_id) x
    where j.id=p_target and x.assignment_id=j.id and j.role=p_role and j.instruction=c->>'instruction'
     and x.project_id=p.id and x.manager_id=n.id and x.worker_id=w.id
     and j.status='queued' and j.lease is null and j.lease_until is null
     and exists(select 1 from agent_missions m, jsonb_array_elements(m.team) member
      where m.id=j.mission_id and member->>'id'=j.agent_id::text and (member->>'version')::int=a.version))
  then case when p_role='review' and p.profile='game' and jsonb_typeof(p.spec->'game')='object' then 96000 else 48000 end
  else coalesce((a.config->>'maxInputChars')::bigint,16000) end)$new$);

 src:=pg_get_functiondef('public.project_smart_admit(uuid,bigint)'::regprocedure);
 anchor:=$old$ select x.* into c from project_worker_contracts x left join project_work_package_attempts t on t.package_id=x.package_id$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'SMART lookup definition changed'; END IF;
 src:=replace(src,anchor,$new$ if m.project_kind='development' and j.job_key in ('revision','review_again')
   and exists(select 1 from public.project_delivery_revision_jobs(m.id) z where z.assignment_id=j.id) then
  select x.* into c from project_worker_contracts x
   join public.project_delivery_revision_jobs(m.id) z on z.assignment_id=x.target_assignment
    and z.project_id=x.project_id and z.manager_id=x.manager_id and z.worker_id=x.worker_id
   join project_organization_decisions d on d.assignment_id=x.decision_assignment
    and d.project_id=x.project_id and d.node_id=x.manager_id
   join mission_assignments decision_job on decision_job.id=d.assignment_id
   join agent_missions manager on manager.id=decision_job.mission_id and manager.project_id=p.id
    and manager.project_kind='management' and manager.project_evidence->>'previousMissionId'=m.id::text
   where x.target_assignment=j.id and x.project_id=p.id and x.role=j.role
    and x.max_assignments=1 and x.token_limit=30000 and x.package_id is null and x.work_id is null
    and exists(select 1 from jsonb_array_elements(d.decision) cmd where cmd->>'action'='authorize_assignment'
     and cmd->>'assignmentId'=j.id::text and cmd->'smart'=x.contract);
 else
$new$||anchor);
 anchor:=$old$ if c.id is null then raise exception 'Immediate manager SMART admission required before worker execution';end if;$old$;
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'SMART admission definition changed'; END IF;
 EXECUTE replace(src,anchor,E' end if;\n'||anchor);
END
$patch$;
COMMIT;
