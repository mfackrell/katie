BEGIN;
-- A rejected exception closure rolled back the previous resource decision.
-- Reuse the authenticated retained-checkpoint path once for that demonstrated
-- failure, without granting resources, closing exceptions or deleting attempts.
create unique index project_research_evidence_one_resume on public.project_events(project_id,(data->>'checkpointMissionId'))
 where event='resume' and data->>'recovery'='commissioned-research-evidence-recovery';
create trigger project_research_evidence_resume_immutable before update or delete on public.project_events
 for each row when (old.event='resume' and old.data->>'recovery'='commissioned-research-evidence-recovery')
 execute function public.project_org_change_immutable();
DO $patch$
DECLARE body text;anchor text;
BEGIN
 body:=pg_get_functiondef('public.project_recover_commissioned_research(uuid,uuid,uuid,text)'::regprocedure);
 anchor:='next_deadline timestamptz;recovery_job mission_assignments;';
 IF strpos(body,anchor)=0 THEN RAISE EXCEPTION 'Unexpected retained recovery declarations';END IF;
 body:=replace(body,anchor,'resource_recovery text:=''commissioned-research-resource-recovery''; '||anchor);
 anchor:='and j.detail=''Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Escalation outside reporting line"}''';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected resource recovery failure boundary';END IF;
 body:=replace(body,anchor,$failures$and j.detail in (
  'Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Escalation outside reporting line"}',
  'Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Exception resolution requires authenticated subordinate evidence"}')$failures$);
 anchor:='  select * into coordinator from agent_missions where id=p.active_mission_id;';
 -- Two retained recovery cases share this statement. Only the first is the
 -- resource path; the older duplicate-commissioning recovery stays unchanged.
 IF strpos(body,anchor)=0 THEN RAISE EXCEPTION 'Unexpected resource coordinator boundary';END IF;
 body:=overlay(body placing anchor||$kind$
  if exists(select 1 from mission_assignments j where j.mission_id=coordinator.id and j.status='failed'
   and j.detail='Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Exception resolution requires authenticated subordinate evidence"}'
   and j.result->>'detail'=j.detail) then resource_recovery:='commissioned-research-evidence-recovery';end if;
$kind$ from strpos(body,anchor) for length(anchor));
 anchor:='and p.lease is null and p.lease_until is null and p.cycles=0';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected resource recovery guard';END IF;
 body:=replace(body,anchor,anchor||$guards$
   and (resource_recovery='commissioned-research-resource-recovery' or (
    exists(select 1 from project_events e where e.project_id=p.id and e.event='resume'
     and e.data->>'recovery'='commissioned-research-resource-recovery'
     and e.data->>'checkpointMissionId'=saved.id::text and e.created_at<coordinator.created_at)
    and not exists(select 1 from project_events e where e.project_id=p.id and e.event='worker_resource_amended'
     and e.data#>>'{priorMission,id}'=saved.id::text)
    and not exists(select 1 from project_organization_decisions d where d.assignment_id in
     (select id from mission_assignments where mission_id=coordinator.id))
    and (select count(*) from mission_assignments where mission_id=coordinator.id)=1
    and exists(select 1 from mission_assignments j join project_organization_assignments b on b.assignment_id=j.id
     join project_organization_nodes n on n.id=b.node_id
     where j.mission_id=coordinator.id and j.role='work' and j.status='failed' and j.attempts=1
      and n.id::text=coordinator.project_evidence->>'organizationNodeId' and n.project_id=p.id
      and j.agent_id=n.agent_id and j.payload->>'organizationNodeId'=n.id::text
      and b.contract_hash=encode(sha256(convert_to(project_canonical(n.acceptance),'UTF8')),'hex'))
   ))
$guards$);
 anchor:='e.data->>''recovery''=''commissioned-research-resource-recovery'' and e.data->>''checkpointMissionId''=saved.id::text';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected resource replay fence';END IF;
 body:=replace(body,anchor,'e.data->>''recovery''=resource_recovery and e.data->>''checkpointMissionId''=saved.id::text');
 anchor:='''recovery'',''commissioned-research-resource-recovery'',''checkpointMissionId'',saved.id';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected resource recovery event';END IF;
 body:=replace(body,anchor,'''recovery'',resource_recovery,''checkpointMissionId'',saved.id');
 EXECUTE body;
END $patch$;
COMMIT;
