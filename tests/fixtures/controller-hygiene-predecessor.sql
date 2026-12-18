-- Function bodies exactly as the controller hygiene migrations (20261218050000 .. 20261218050200) find them:
-- the exception outcome trigger, organization scheduling, package review scheduling, project claiming, the
-- stall watchdog and the helper predicates they call. Regression tests load these, then apply the migrations.

CREATE OR REPLACE FUNCTION public.project_initial_financial_wait(p work_projects)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 select coalesce((p).organization_version=1 and (p).phase='research'
  and (p).active_mission_id is null and (p).spec is null and (p).baseline_sha is null
  and (p).verified_sha is null and (p).preview is null and (p).approval_hash is null
  and (p).approved_hash is null and (p).cycles=0 and (p).failures=0 and (p).repeated_errors=0
  and not public.project_provider_mode((p).id)
  and not exists(select 1 from public.agent_missions where project_id=(p).id)
  and not exists(select 1 from public.project_runs where project_id=(p).id)
  and not exists(select 1 from public.project_organization_decisions where project_id=(p).id)
  and not exists(select 1 from public.project_organization_work where project_id=(p).id)
  and not exists(select 1 from public.project_provider_requests where project_id=(p).id),false)
$function$

;

CREATE OR REPLACE FUNCTION public.project_org_native_owner_proposal_pending(p_project uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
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
$function$

;

CREATE OR REPLACE FUNCTION public.project_org_worker_outcome()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n project_organization_nodes;begin
 if new.status is not distinct from old.status or new.status not in ('completed','failed') then return new;end if;
 select x.* into n from project_organization_assignments b join project_organization_nodes x on x.id=b.node_id where b.assignment_id=new.id and x.kind='worker';
 if n.id is not null then
 update project_organization_nodes set decision_needed=true where id=n.parent_id;
 if new.status='failed' then insert into project_organization_exceptions(project_id,origin_id,owner_id,reason,detail) values(n.project_id,n.id,n.parent_id,'routine',coalesce(new.detail,'Worker failed; inspect saved evidence before bounded repair'));end if;
 end if;return new;
end $function$

;

CREATE OR REPLACE FUNCTION public.project_org_schedule(p_project uuid, p_lease uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare r jsonb; recovered uuid;
begin
 -- Preserve the original scheduler's lease, phase, dependency, mission-cap and
 -- one-shot behavior before considering the stranded state.

 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));

 IF project_org_retained_native_build_wait(p_project) AND NOT project_org_native_owner_proposal_pending(p_project) THEN
  IF NOT EXISTS(SELECT 1 FROM work_projects WHERE id=p_project AND lease=p_lease AND p_lease IS NOT NULL
   AND lease_until>now() AND status='running' AND deadline>now()) THEN RAISE EXCEPTION 'Project lease required'; END IF;
  RETURN jsonb_build_object('waiting',true,'detail','Retained native build failed; authenticated recovery evidence is required before management scheduling.');
 END IF;
 IF project_org_native_owner_proposal_pending(p_project) THEN
  IF NOT EXISTS(SELECT 1 FROM work_projects WHERE id=p_project AND lease=p_lease AND p_lease IS NOT NULL
   AND lease_until>now() AND status='running' AND deadline>now()) THEN RAISE EXCEPTION 'Project lease required'; END IF;
  RETURN jsonb_build_object('waiting',true,'detail','Native development is awaiting the owner decision on its saved lifecycle proposal.');
 END IF;

 IF project_org_direct_package_evidence(p_project) IS NOT NULL THEN
  IF NOT EXISTS(SELECT 1 FROM work_projects WHERE id=p_project AND lease=p_lease AND p_lease IS NOT NULL
   AND lease_until>now() AND status='running' AND deadline>now()) THEN RAISE EXCEPTION 'Project lease required'; END IF;
  IF NOT EXISTS(SELECT 1 FROM work_projects WHERE id=p_project AND active_mission_id IS NOT NULL
    AND project_smart_pending(active_mission_id)) THEN RETURN NULL; END IF;
 END IF;
 IF project_org_package_execution_required(p_project) THEN RETURN project_org_package_execution_schedule(p_project,p_lease); END IF;
 IF EXISTS(SELECT 1 FROM project_coding_capacity_authority WHERE project_id=p_project) THEN
  IF NOT EXISTS(SELECT 1 FROM work_projects WHERE id=p_project AND status='running' AND lease=p_lease AND p_lease IS NOT NULL AND lease_until>now())
   THEN RAISE EXCEPTION 'Project lease required'; END IF;
  IF NOT project_org_coding_capacity_live(p_project) THEN RETURN jsonb_build_object('blocked','One-time commissioning authority is no longer live'); END IF;
  IF EXISTS(SELECT 1 FROM work_projects p JOIN agent_missions m ON m.id=p.active_mission_id
   JOIN mission_assignments j ON j.mission_id=m.id WHERE p.id=p_project
   AND (m.status IN ('blocked','stopped','failed') OR (j.status='queued' AND j.attempts>0)))
   THEN RETURN jsonb_build_object('blocked','Commissioning assignment failed; automatic retries are not authorized'); END IF;
  IF EXISTS(SELECT 1 FROM work_projects p JOIN project_coding_capacity_authority c ON c.project_id=p.id
    WHERE p.id=p_project AND p.active_mission_id IS NULL AND
     ((SELECT count(*) FROM agent_missions WHERE project_id=p.id)>=c.approved_max_missions
      OR NOT EXISTS(SELECT 1 FROM project_organization_nodes n WHERE n.id IN(c.director_id,c.manager_id) AND (c.historical_missions=96 OR n.id=c.manager_id) AND n.status='active'
       AND n.decision_needed AND n.deadline>now() AND project_org_dependencies_ready(n.id))))
   THEN RETURN jsonb_build_object('blocked','Approved commissioning capacity exhausted or no authorized implementation decision is pending'); END IF;
 END IF;
 r:=project_org_schedule_before_exception_recovery(p_project,p_lease);
 IF EXISTS(SELECT 1 FROM project_coding_capacity_authority WHERE project_id=p_project) THEN
  IF r->>'missionId' IS NOT NULL THEN
   UPDATE agent_missions m SET project_evidence=m.project_evidence||jsonb_build_object('codingCapacityAuthorizationId',c.authorization_id)
    FROM project_coding_capacity_authority c WHERE c.project_id=p_project AND m.id::text=r->>'missionId' AND m.project_id=c.project_id
     AND m.project_kind='management' AND NOT m.id=ANY(c.historical_mission_ids)
     AND m.project_evidence->>'organizationNodeId' IN(c.director_id::text,c.manager_id::text) AND (c.historical_missions=96 OR m.project_evidence->>'organizationNodeId'=c.manager_id::text);
   IF NOT FOUND THEN RAISE EXCEPTION 'Scheduler proposed work outside commissioning authorization'; END IF;
  END IF;
  RETURN coalesce(r,jsonb_build_object('blocked','No authorized commissioning work remains'));
 END IF;

 if r->>'detail' is distinct from 'Functional Director must commission the next approved coding package.' then return r;end if;
 -- A wait can come from the ordinary fallback even when provider continuation
 -- membership is invalid. Require the existing authority predicate before our
 -- new mutation; projects without provider-controlled authority remain ordinary.
 if exists(select 1 from project_provider_execution where project_id=p_project)
  and not project_provider_continued(p_project) then return r;end if;
 select n.id into recovered from project_organization_nodes n
 join work_projects p on p.id=n.project_id
 join lateral (
  select j.id,j.status,m.status mission_status from project_organization_assignments a
  join mission_assignments j on j.id=a.assignment_id
  join agent_missions m on m.id=j.mission_id and m.project_id=n.project_id
  where a.node_id=n.id
  order by m.created_at desc,j.created_at desc,a.created_at desc,j.id desc limit 1
 ) latest on latest.status='completed' and latest.mission_status='completed'
 join project_organization_decisions d on d.assignment_id=latest.id and d.node_id=n.id and d.project_id=p.id
 where p.id=p_project and p.status='running' and p.phase='development' and p.active_mission_id is null
 and p.lease=p_lease and p_lease is not null and p.lease_until>now() and p.deadline>now()
 and n.kind<>'worker' and n.status='active' and not n.decision_needed and n.deadline>now()
 and jsonb_typeof(d.decision)='array' and jsonb_array_length(d.decision)>0
 and not exists(select 1 from jsonb_array_elements(d.decision) c where (c->>'action') is distinct from 'ready')
 and exists(select 1 from project_organization_exceptions e where e.project_id=p.id and e.owner_id=n.id and e.status='open' and e.created_at<=d.created_at)
 order by n.depth desc,n.created_at,n.id limit 1;
 if recovered is null then return r;end if;
 update project_organization_nodes set decision_needed=true where id=recovered;
 -- The newly scheduled assignment supersedes the old ready decision. Failure
 -- retries/escalation remain bounded by the existing historical failure counts.
 return project_org_schedule_before_exception_recovery(p_project,p_lease);
end $function$

;

CREATE OR REPLACE FUNCTION public.project_org_schedule_before_director_recovery(p_project uuid, p_lease uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare p work_projects;w project_work_packages;r jsonb;begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from work_projects where id=p_project and lease=p_lease and p_lease is not null and lease_until>now() and status='running' and deadline>now();
 if p.id is null then raise exception 'Project lease required';end if;
 select x.* into w from project_work_packages x join project_work_package_attempts a on a.package_id=x.id where a.mission_id=p.active_mission_id;
 if w.id is not null then
 if w.status='repair' then
 perform finish_work_project(p.id,p_lease,'retry',jsonb_build_object('findings',w.findings,'detail','Responsible Functional Director commissioned bounded correction; all prior records retained.'));
 return jsonb_build_object('handled',true);
 end if;
 if w.status in ('running','review','rejected') and exists(select 1 from agent_missions where id=p.active_mission_id and status in ('completed','blocked','stopped')) then
 update project_work_packages set status='review' where id=w.id and status='running';
 update project_organization_nodes set decision_needed=true where id=w.manager_id;
 -- Existing scheduler runs the lowest responsible manager and restores this
 -- exact execution mission after the management decision. Root is not involved.
 end if;
 end if;
 r:=project_org_schedule_hierarchy(p_project,p_lease);
 if r is null and p.organization_version=1 and p.phase='development' and p.active_mission_id is null
 and not exists(select 1 from project_work_packages where project_id=p.id and milestone_index=p.milestone_index and status='queued')
 then return jsonb_build_object('waiting',true,'detail','Functional Director must commission the next approved coding package.');end if;
 return r;
end $function$

;

CREATE OR REPLACE FUNCTION public.claim_work_project()
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$ declare p work_projects;expired uuid;begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 perform project_org_package_visual_correction_activate(e.project_id) from project_events e
  where e.event='package_visual_correction_authorized'
   and (e.data#>>'{window,cutoff}')::timestamptz>clock_timestamp()
   and not exists(select 1 from project_events activated where activated.project_id=e.project_id and activated.event='package_visual_correction_activated');

 for expired in update work_projects set status='blocked',detail='Project deadline reached; partial work and charges are preserved.',lease=null,lease_until=null where status='running' and deadline<=now() returning id loop perform project_publish(expired,'The project deadline was reached. Partial work is saved; this project is not complete.');end loop;
 select candidate.* into p from work_projects candidate
  where candidate.status='running' and (candidate.lease_until is null or candidate.lease_until<=now())
   and not (SELECT EXISTS(
  SELECT 1
  FROM work_projects waiting_project
  JOIN project_organization_authority authority ON authority.project_id=waiting_project.id
  JOIN agent_missions m ON m.id=waiting_project.active_mission_id AND m.project_id=waiting_project.id
  JOIN mission_assignments j ON j.mission_id=m.id
  JOIN agent_tasks t ON t.id=j.id
  JOIN benchmark_native_spending_approvals a ON a.task_id=t.id AND a.project_id=waiting_project.id
   AND a.id::text=t.external->>'developerApprovalId'
  JOIN benchmark_budget_accounts account ON account.id=a.account_id
  -- Refreshes may leave older undecided offers. Only the latest offered
  -- decision can suspend management; rejecting or expiring it cannot revive
  -- an older offer for the same task.
  JOIN LATERAL (SELECT offered.* FROM benchmark_lifecycle_proposals offered
   WHERE offered.project_id=waiting_project.id AND offered.task_id=t.id
   ORDER BY offered.created_at DESC,offered.id DESC LIMIT 1) offer ON true
  JOIN benchmark_execution_grants source_grant ON source_grant.id::text=offer.checkpoint->>'grantId'
   AND source_grant.developer_approval_id=a.id AND source_grant.account_id=a.account_id
  WHERE waiting_project.id=candidate.id AND waiting_project.status='running' AND waiting_project.phase='development' AND waiting_project.organization_version>0
   AND waiting_project.deadline>now() AND waiting_project.approved_hash IS NOT NULL AND waiting_project.approved_hash=waiting_project.approval_hash
   AND authority.owner_id=a.owner_id
   AND authority.objective_hash=encode(sha256(convert_to(waiting_project.objective||waiting_project.clarifications,'UTF8')),'hex')
   AND m.project_kind='development' AND m.status='blocked'
   AND j.role='development' AND j.status='failed' AND j.lease IS NULL AND j.lease_until IS NULL
   AND t.status='blocked' AND t.external#>>'{receipt,outcome}'='BLOCKED'
   AND a.trial_id IS NULL AND a.mission_assignment_id=j.id AND a.revoked_at IS NULL AND a.consumed_at IS NOT NULL AND a.deadline>now()
   AND a.actor_id=waiting_project.actor_id AND a.chat_id=waiting_project.chat_id
   AND a.developer_authority#>>'{binding,scopeHash}'=waiting_project.approved_hash
   AND account.arm='developer' AND account.developer_project_id=waiting_project.id AND account.developer_task_id=t.id
   AND account.owner_actor_id=waiting_project.actor_id AND account.frozen_at IS NULL
   AND offer.owner_id=a.owner_id AND offer.expires_at>now() AND offer.created_at<=now()
   AND offer.proposal->>'version'='lifecycle-owner-proposal-v1'
   AND offer.proposal->>'kind'='proposal_not_authorization'
   AND offer.proposal#>>'{binding,projectId}'=waiting_project.id::text
   AND offer.proposal#>>'{binding,taskId}'=t.id::text
   AND offer.proposal#>>'{binding,scopeHash}'=waiting_project.approved_hash
   AND source_grant.revoked_at IS NULL
   AND offer.proposal#>>'{current,expiresAt}'=(floor(extract(epoch FROM least(a.deadline,waiting_project.deadline,source_grant.deadline))*1000)::bigint)::text
   AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['cumulativeTokens','developmentTokens','developmentCalls',
    'completionTokens','completionCalls','assessmentTokens','assessmentCalls','ceilingMicrousd']) resource(key)
    WHERE offer.proposal->'current'->>resource.key IS NULL
     OR offer.proposal->'current'->>resource.key IS DISTINCT FROM a.developer_authority->'limits'->>resource.key)
   AND offer.checkpoint->>'kind'='native-unverified-wip'
   AND offer.checkpoint->>'authorityKind'='ordinary-developer'
   AND offer.checkpoint->>'verification'='unverified'
   AND offer.checkpoint->>'taskId'=t.id::text
   AND offer.checkpoint->>'projectId'=waiting_project.id::text
   AND offer.checkpoint->>'approvalId'=a.id::text
   AND offer.checkpoint->>'scopeHash'=waiting_project.approved_hash
   AND offer.checkpoint->>'approvedScopeHash'=waiting_project.approved_hash
   AND offer.checkpoint->>'runId'=t.external#>>'{receipt,run_id}'
   AND offer.checkpoint->>'checkpointSha' ~ '^[a-f0-9]{40}$'
   AND offer.proposal->>'checkpointSha'=offer.checkpoint->>'checkpointSha'
   AND NOT EXISTS(SELECT 1 FROM benchmark_lifecycle_decisions decision WHERE decision.proposal_id=offer.id)
   AND NOT EXISTS(SELECT 1 FROM benchmark_native_spending_approvals successor WHERE successor.previous_developer_approval_id=a.id)
   AND NOT EXISTS(SELECT 1 FROM benchmark_budget_calls call WHERE call.account_id=a.account_id AND call.state<>'settled')
 ))
  order by candidate.updated_at limit 1 for update of candidate skip locked;
 if not found then return null;end if;
 update work_projects set lease=gen_random_uuid(),lease_until=now()+interval '2 minutes',updated_at=now() where id=p.id returning * into p;return to_jsonb(p)||jsonb_build_object('token_allowance',benchmark_effective_project_cap(p.id));
end $function$

;

CREATE OR REPLACE FUNCTION public.finish_work_project(p_id uuid, p_lease uuid, p_action text, p_data jsonb DEFAULT '{}'::jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare spec_raw text; spec_feedback text; spec_source_id text; spec_cont benchmark_full_continuations; spec_checkpoint_data jsonb; spec_source mission_assignments; spec_spent bigint; spec_required integer; spec_future integer; spec_milestones integer; spec_hash text; spec_recovery_key text; spec_block text; spec_mid uuid; spec_agents uuid[]; p work_projects; signature text; action text:=p_action; payload jsonb:=p_data; ok boolean; terminal_failure boolean:=false; stall_window interval:=interval '45 minutes';
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from work_projects where id=p_id for update;
 if not found or p.status<>'running' or p_lease is null or p.lease_until is null or p.lease is distinct from p_lease or p.lease_until<=now() or p.deadline<=now() then return false;end if;

 -- The existing lease/deadline gate above remains authoritative. Only the
 -- database-proven initial owner wait suspends the execution inactivity clock.
 if action='wait' and payload->>'detail'='Project financial authority is required before management inference'
  and public.project_initial_financial_wait(p)
  and not exists(select 1 from public.project_organization_authority where project_id=p.id) then
  update public.work_projects set progress_signature=null,progress_since=null where id=p.id;
  return public.finish_work_project_lifecycle(p_id,p_lease,action,payload);
 end if;
 -- Existing engineering workflows can legitimately run for more than an hour.
 -- Preserve their two-hour reconciliation window; ordinary phase work is shorter.
 if exists(select 1 from agent_tasks t join mission_assignments j on j.id=t.id where j.mission_id=p.active_mission_id) then stall_window:=interval '2 hours';end if;
 -- Activity counters, polling timestamps and repeated analysis are not progress.
 -- Count completed artifacts and externally observed task transitions only.
 select md5(jsonb_build_object('phase',p.phase,'milestone',p.milestone_index,'mission',p.active_mission_id,'head',p.verified_sha,
  'completed',(select coalesce(jsonb_agg(jsonb_build_array(j.id,j.result) order by j.id),'[]') from mission_assignments j where j.mission_id=p.active_mission_id and j.status='completed'),
  'external',(select coalesce(jsonb_agg(jsonb_build_array(t.id,t.status,t.external->>'issueNumber',t.external->>'prNumber',t.external->>'runId',t.external->>'headSha') order by t.id),'[]') from agent_tasks t join mission_assignments j on j.id=t.id where j.mission_id=p.active_mission_id)
 )::text) into signature;
 if p.progress_signature is distinct from signature or p.progress_since is null then
  update work_projects set progress_signature=signature,progress_since=now(),error_signature=null,repeated_errors=0 where id=p.id;
 elsif action='wait' and greatest(p.progress_since,
  coalesce((select max(e.created_at) from public.project_events e where e.project_id=p.id and e.event='retained_package_transport_retry'
    and jsonb_typeof(e.data->'priorProject')='object' and e.data#>>'{priorProject,id}'=p.id::text
    and e.data->>'missionId'=p.active_mission_id::text
    and e.data#>>'{proof,scopeHash}'=p.approved_hash
    and exists(select 1 from mission_assignments recovered_job join project_events source
     on source.id::text=recovered_job.payload#>>'{deterministicPackageCommissioning,receiptId}'
     and source.project_id=p.id and source.event='resume' and source.data->>'recovery'='deterministic-package-commissioning'
     where recovered_job.id::text=e.data->>'assignmentId' and recovered_job.mission_id=p.active_mission_id
      and e.data->>'receiptId'=source.id::text and e.data->'proof'=source.data
      and source.data->>'operation'='native-package-resource-repair'
      and (e.data->>'priorAttempts'=recovered_job.attempts::text
       or e.data->>'priorAttempts'=(recovered_job.attempts::bigint-1)::text))),p.progress_since),

  coalesce((select max(e.created_at) from public.project_events e
   where e.project_id=p.id and (
   (e.event='resume' and
    (e.data->>'previous_status'='paused' or e.data->>'recovery'='management-context-preparation'
     or e.data->>'recovery'='deterministic-review-commissioning'
      and e.data->>'sourceMissionId'=p.active_mission_id::text
      and exists(select 1 from mission_assignments recovered_job where recovered_job.mission_id=p.active_mission_id
       and recovered_job.id::text=e.data->>'assignmentId'
       and recovered_job.payload->'deterministicReviewCommissioning'=jsonb_build_object(
        'assignmentId',e.data->>'reviewAssignmentId','checkpointMissionId',e.data->>'checkpointMissionId'))))
   or (e.event='research_resource_authorization'
    and e.data#>>'{priorMission,id}'=p.active_mission_id::text
    and exists(select 1 from project_execution_windows owner_window where owner_window.id::text=e.data->>'windowId'
     and owner_window.project_id=p.id and owner_window.owner_id::text=e.data->>'ownerId'
     and owner_window.cutoff=p.deadline))
   or (e.event='accepted_assessment_window_authorized' and p.phase='assessment'
    and e.data->>'authorizationId'=project_org_accepted_assessment_window(p.id)->>'authorizationId'
    and (p.active_mission_id is null or exists(select 1 from agent_missions assessment
     where assessment.id=p.active_mission_id and assessment.project_id=p.id and assessment.project_kind='assessment'
      and assessment.project_evidence->>'acceptedAssessmentAuthorizationId'=e.data->>'authorizationId')))
   or (e.event='package_visual_correction_activated'
    and e.data->>'authorizationId'=project_org_package_visual_correction_window(p.id)->>'authorizationId'
    and project_org_package_visual_correction_window(p.id)->'activated' IS NOT DISTINCT FROM 'true'::jsonb)
   or (e.event='mission_provider_availability_recovered'
    and e.data->'localAdmissionRecovery'='true'::jsonb
    and e.data->>'missionId'=p.active_mission_id::text
    and exists(select 1 from public.mission_assignments recovered_job
     where recovered_job.id::text=e.data->>'jobId'
      and recovered_job.mission_id=p.active_mission_id))
  )),p.progress_since))<=now()-stall_window then
  action:='block';
  payload:=jsonb_build_object('detail','No new completed artifact or external execution transition for '||stall_window||' in '||p.phase||'. Work is blocked; saved results and charges are retained.',
   'impediment',jsonb_build_object('kind','blocked','step',p.phase,'impediment','Saved execution has made no observable progress for '||stall_window||'.',
    'attempted',jsonb_build_array('Inspected persisted assignment artifacts and external task transitions; repeated polling is not execution.'),
    'minimumAction',case when p.phase in ('delivery','assessment') and p.verified_sha is not null
     then 'Restore the private Preview receipt for verified commit '||p.verified_sha||'; retain the approved acceptance contract.'
     else 'Restore the stalled worker or external workflow for saved mission '||coalesce(p.active_mission_id::text,'in project '||p.id)||', then resume within the existing authorization.' end));
 end if;
 if action='error' then
  if p.error_signature=md5(coalesce(payload->>'detail','')) and p.progress_signature=signature then
   update work_projects set repeated_errors=repeated_errors+1 where id=p.id;
   if p.repeated_errors>=1 then terminal_failure:=true;action:='block';end if;
  else update work_projects set error_signature=md5(coalesce(payload->>'detail','')),repeated_errors=1 where id=p.id;end if;
 end if;
 -- An unchanged failed repair is not permission for another coding cycle.
 if action='retry' then
  if jsonb_typeof(payload->'findings') is distinct from 'array' or jsonb_array_length(payload->'findings')=0 then
   raise exception 'A repair requires material failed acceptance evidence';
  end if;
  if exists(select 1 from project_events where project_id=p.id and event='retry' and data->'findings'=payload->'findings' and data->>'scopeHash'=p.approved_hash and (data->>'milestoneIndex')::integer=least(p.milestone_index,jsonb_array_length(p.spec->'milestones')-1)) then
   terminal_failure:=true;action:='block';payload:=payload||jsonb_build_object('detail','The same acceptance failure remains after targeted repair. Execution failed; no identical repair was started.');
  end if;
  payload:=payload||jsonb_build_object('scopeHash',p.approved_hash,'milestoneIndex',least(p.milestone_index,jsonb_array_length(p.spec->'milestones')-1));
 end if;


 if action='child' and payload->'evidence'->>'benchmarkContinuationId' is not null then
  select * into spec_cont from benchmark_full_continuations where id::text=payload->'evidence'->>'benchmarkContinuationId' and project_id=p.id;
  if not found or not benchmark_continuation_live(spec_cont.id,spec_cont.account_id,p.id) or
   spec_cont.plan_hash is distinct from payload->'evidence'->>'benchmarkContinuationPlanHash' or
   payload->>'kind' not in ('specification','development','assessment') then raise exception 'exact live continuation required';end if;
  if p.phase='specification' then
   
 if exists(select 1 from agent_missions where project_id=p.id and project_kind='specification' and project_evidence->>'benchmarkContinuationId'=spec_cont.id::text) then
  if not exists(select 1 from project_events e where e.project_id=p.id and e.event='uncharged_continuation_specification_replacement_prepared'
   and e.data->>'continuationId'=spec_cont.id::text and benchmark_uncharged_specification_source(p.id,spec_cont.id,(e.data->>'sourceMissionId')::uuid))
   or exists(select 1 from project_events where project_id=p.id and event='uncharged_continuation_specification_replacement_dispatched') then raise exception 'continuation specification already dispatched';end if;
 end if;


   if spec_cont.previous_continuation_id is not null then
    spec_checkpoint_data:=spec_cont.plan->'savedSpecificationCheckpoint';
    select j.* into spec_source from mission_assignments j join agent_missions sm on sm.id=j.mission_id
     where j.id::text=spec_checkpoint_data->>'sourceJobId' and sm.id=spec_cont.source_mission_id
      and sm.project_id=p.id and sm.project_kind='specification' and j.status='completed' and j.role in ('compose','revise');
    if not found or encode(sha256(convert_to(project_canonical((spec_source.result->>'text')::jsonb),'UTF8')),'hex')
      is distinct from spec_checkpoint_data->>'fullSpecificationHash' then raise exception 'Renewal checkpoint changed';end if;
    payload:=jsonb_set(payload,'{evidence,savedSpecificationCheckpoint}',spec_checkpoint_data);
   end if;
   spec_required:=(spec_cont.plan->>'specificationTokens')::integer;spec_future:=(spec_cont.plan->>'developmentTokens')::integer+(spec_cont.plan->>'assessmentTokens')::integer;
   select coalesce(sum(greatest(coalesce(actual_tokens,0),coalesce(reserved_tokens,0))),0) into spec_spent from agent_missions where project_id=p.id;
   if p.token_allowance-spec_spent<spec_required+spec_future or (select count(*) from project_runs where project_id=p.id)+3>p.max_missions then raise exception 'continuation project headroom changed';end if;
   if p.team[2] is null or p.team[2]=p.team[1] then raise exception 'independent reviewer required';end if;
   payload:=jsonb_set(payload,'{evidence}',payload->'evidence'||jsonb_build_object('specificationBudget',jsonb_build_object('version',2,'missionTokens',spec_required,'futureTokens',spec_future,'continuationId',spec_cont.id)));
  end if;
 elsif action='child' and exists(select 1 from benchmark_full_continuations where project_id=p.id) then
  raise exception 'continuation project cannot dispatch without explicit continuation identity';
 end if;
 if action='child' and p.phase='specification' and payload->>'kind'='specification' and spec_cont.id is null then

  spec_required:=120000; spec_milestones:=1;
  spec_checkpoint_data:=payload->'evidence'->'savedSpecificationCheckpoint';
  if spec_checkpoint_data is not null then
   select j.* into spec_source from mission_assignments j join agent_missions m on m.id=j.mission_id
    where j.id::text=spec_checkpoint_data->>'sourceJobId'
      and m.project_id=p.id and m.project_kind='specification' and j.status='completed'
      and j.role in ('compose','revise')
      and (not (spec_checkpoint_data ? 'text') or j.result->>'text'=spec_checkpoint_data->>'text');
   if not found then raise exception 'Saved specification checkpoint does not belong to this project lineage';end if;
   spec_hash:=encode(sha256(convert_to(project_canonical((spec_source.result->>'text')::jsonb),'UTF8')),'hex');
   if spec_hash is distinct from spec_checkpoint_data->>'fullSpecificationHash' then raise exception 'Saved specification checkpoint hash changed';end if;
   spec_milestones:=jsonb_array_length((spec_source.result->>'text')::jsonb->'milestones');
   if spec_milestones not between 1 and 6 then raise exception 'Saved specification milestone count invalid';end if;
   spec_required:=90000; -- review 24K + revision 40K + final review 24K + routing 2K
   -- Derive equivalence from locked authoritative state, never caller evidence.
   spec_recovery_key:=encode(sha256(convert_to(project_canonical(jsonb_build_object('sourceHash',spec_hash,'objective',p.objective,'clarifications',coalesce(p.clarifications,''))),'UTF8')),'hex');
   if exists(select 1 from project_events where project_id=p.id and event='specification_recovery_dispatched' and data->>'recoveryKey'=spec_recovery_key) then
    spec_block:='This exact saved specification and authoritative requirements already had a recovery attempt. No equivalent work was launched; prior artifacts and charges remain recorded.';
   end if;
  elsif exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id
    where m.project_id=p.id and m.project_kind='specification' and (j.result->>'text' is not null or j.result->>'rejectedSpecification' is not null) and j.role in ('compose','revise')) then
   spec_block:='Saved specification artifacts must be recovered or explicitly diagnosed; blank regeneration is not authorized.';
  end if;
  select coalesce(sum(greatest(coalesce(actual_tokens,0),coalesce(reserved_tokens,0))),0) into spec_spent from agent_missions where project_id=p.id;
  spec_future:=spec_milestones*120000+benchmark_project_assessment_cap(p.id); -- existing child ceiling: development + whole-project assessment
  if spec_block is null and p.token_allowance-spec_spent<spec_required+spec_future then
   spec_block:=format('Mandatory specification stages require %s tokens and remaining development/assessment headroom requires %s; %s remain of %s after %s charged. Owner resource approval is required; no mission was launched.',spec_required,spec_future,greatest(0,p.token_allowance-spec_spent),p.token_allowance,spec_spent);
  end if;
  if spec_block is null and (select count(*) from project_runs where project_id=p.id)+spec_milestones+2>p.max_missions then
   spec_block:='Mandatory specification, development and final assessment require additional mission slots. Owner resource approval is required; no mission was launched.';
  end if;
  if spec_block is not null then
   action:='block';payload:=jsonb_build_object('detail',spec_block,'impediment',jsonb_build_object('kind','blocked','step','specification','impediment',spec_block,
    'attempted',jsonb_build_array('Inspected saved specification lineage, prior attempts and aggregate max(actual,reserved) charges.'),
    'minimumAction','Resolve the recorded artifact/resource blocker and obtain any required owner authorization. Existing scope, charges and deadlines are unchanged.'));
  else
   -- Independent identities are checked against the resolved child roster below.
   payload:=jsonb_set(payload,'{evidence}',coalesce(payload->'evidence','{}')||jsonb_build_object('specificationBudget',jsonb_build_object('version',1,'missionTokens',spec_required,'futureTokens',spec_future,'sourceHash',spec_hash,'recoveryKey',spec_recovery_key)));
  end if;
 end if;

 if action='child' then
  payload:=jsonb_set(payload,'{evidence}',(case when jsonb_typeof(payload->'evidence')='object' then payload->'evidence' else '{}'::jsonb end)||jsonb_build_object('completionContract',
   jsonb_build_object('version',1,'ownerAgentId',p.completion_contract->>'ownerAgentId','scopeHash',p.approved_hash,'stoppingCondition',p.completion_contract->>'stoppingCondition')));
 end if;
 if action='complete' then
  -- The lifecycle below must still prove all original gates before publication.
  payload:=payload||jsonb_build_object('result','Completed: '||(p.spec->>'name')||E'.\n\nVerified commit: '||p.verified_sha||'. Independent implementation review and all '||jsonb_array_length(p.spec->'finalContract'->'scenarios')||E' approved deployed acceptance checks passed.\n\nVerified preview: '||(p.preview->>'url'));
 end if;
 ok:=finish_work_project_lifecycle(p_id,p_lease,action,payload);
 if not ok then return false;end if;
 if action='child' and spec_cont.id is not null then
  if p.phase='specification' and exists(select 1 from project_events where project_id=p.id and event='uncharged_continuation_specification_replacement_prepared') then
   insert into project_events(project_id,event,data) values(p.id,'uncharged_continuation_specification_replacement_dispatched',jsonb_build_object('continuationId',spec_cont.id,'replacementMissionId',(select active_mission_id from work_projects where id=p.id),'parentDeadline',spec_cont.deadline));
  end if;
  update agent_missions set deadline=least(deadline,spec_cont.deadline),
    token_allowance=case project_kind when 'specification' then (spec_cont.plan->>'specificationTokens')::integer when 'development' then (spec_cont.plan->>'developmentTokens')::integer when 'assessment' then (spec_cont.plan->>'assessmentTokens')::integer else token_allowance end
  where id=(select active_mission_id from work_projects where id=p.id)
   and project_evidence->>'benchmarkContinuationId'=spec_cont.id::text;
  if not found then raise exception 'continuation child provenance was not persisted';end if;
 end if;

 if action='child' and p.phase='assessment' then
  update agent_missions set token_allowance=least(token_allowance,benchmark_project_assessment_cap(p.id))
  where id=(select active_mission_id from work_projects where id=p.id);
 end if;

 if action='child' and p.phase='specification' then
  select active_mission_id into spec_mid from work_projects where id=p.id;
  if spec_mid is not null then
   select array[(m.team->0->>'id')::uuid,(m.team->1->>'id')::uuid] into spec_agents
    from agent_missions m where m.id=spec_mid and m.project_id=p.id and m.project_kind='specification';
   if spec_agents[1] is null or spec_agents[2] is null or spec_agents[1]=spec_agents[2]
    then raise exception 'Independent specification reviewer required';end if;
   update agent_missions set token_allowance=spec_required,deadline=least(deadline,p.deadline) where id=spec_mid;
   -- The phase contract is already known. Reuse the normal compose/review/revise
   -- lifecycle without paying another model to invent a task plan or research.
   update mission_assignments set status='completed',result=jsonb_build_object('output','Server-owned specification phase; no planning inference claimed.') where mission_id=spec_mid and job_key='plan';
   insert into mission_assignments(mission_id,job_key,role,agent_id,instruction,dependencies,payload) values
    (spec_mid,'compose','compose',spec_agents[1],'Produce the assigned specification. Reuse the saved checkpoint verbatim when present; preserve the original requirements.','{}','{}'),
    (spec_mid,'review','review',spec_agents[2],'Independently verify the complete specification against the original requirements, reviewed research and saved findings.',array['compose'],'{}');

   if spec_cont.id is not null then
    select d->>'candidate',d->>'validation_error',d->>'id' into spec_raw,spec_feedback,spec_source_id
     from jsonb_array_elements(coalesce(spec_cont.source_snapshot->'drafts','[]')) d
     where d->>'candidate' is not null order by d->>'created_at' desc,d->>'id' desc limit 1;
    if spec_raw is null then
     select j->'result'->>'rejectedSpecification',j->'result'->>'specificationValidationFeedback',j->>'id'
      into spec_raw,spec_feedback,spec_source_id from jsonb_array_elements(spec_cont.source_snapshot->'assignments') j
      where j->>'role' in ('compose','revise') and j->'result'->>'rejectedSpecification' is not null order by j->>'updated_at' desc,j->>'id' desc limit 1;
    end if;
    if spec_raw is not null then
     update mission_assignments set result=jsonb_build_object('rejectedSpecification',spec_raw,'specificationValidationFeedback',coalesce(spec_feedback,'Saved candidate requires fresh full validation and independent review'),'specificationCharacters',length(spec_raw),'sourceContinuationId',spec_cont.id,'sourceCandidateId',spec_source_id,'sourceCandidateHash',encode(sha256(convert_to(spec_raw,'UTF8')),'hex')) where mission_id=spec_mid and job_key='compose' and status='queued';
    end if;
   end if;
   insert into project_events(project_id,event,data) values(p.id,'specification_recovery_dispatched',jsonb_build_object('sourceHash',spec_hash,'recoveryKey',spec_recovery_key,'missionId',spec_mid,'missionTokens',spec_required,'futureTokens',spec_future));
  end if;
 end if;

 if terminal_failure then
  update work_projects set status='failed',detail=payload->>'detail',impediment=jsonb_build_object('kind','failed','step',p.phase,'impediment',payload->>'detail',
   'attempted',jsonb_build_array('Retried within the saved scope; the same failure recurred without new execution evidence.'),
   'minimumAction','Correct the recorded execution defect before starting a new attempt. Existing artifacts, permissions and charges remain recorded.') where id=p.id;
  insert into project_events(project_id,event,data) values(p.id,'failed',jsonb_build_object('ownerAgentId',p.completion_contract->>'ownerAgentId','cause',payload));
 elsif action in ('block','input','error') then
  update work_projects set impediment=coalesce(payload->'impediment',jsonb_build_object('kind','blocked','step',p.phase,'impediment',payload->>'detail',
   'attempted',jsonb_build_array('Inspected the saved phase and available execution receipts.'),'minimumAction','Resolve the recorded impediment before resuming the saved project.')) where id=p.id;
 elsif action<>'wait' then update work_projects set impediment=null where id=p.id;
 end if;
 -- The original conversation receives the actionable blocker, not merely a
 -- status label while the attempted work and required action stay hidden in DB.
 select * into strict p from work_projects where id=p_id;
 -- Input questions retain their exact saved text for authenticated short-answer
 -- binding in project-conversation; terminal blockers receive the full receipt.
 if p.status in ('blocked','failed') and p.impediment is not null then
  perform project_publish(p.id,case p.status when 'failed' then 'Failed' else 'Blocked' end||' at '||p.phase||': '||(p.impediment->>'impediment')||
   E'\n\nAttempted: '||(select string_agg(value,' ') from jsonb_array_elements_text(p.impediment->'attempted'))||
   E'\nRequired: '||(p.impediment->>'minimumAction'));
 end if;
 return true;
end $function$

;
