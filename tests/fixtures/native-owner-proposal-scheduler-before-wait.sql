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
