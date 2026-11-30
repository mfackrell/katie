-- Managed-agent maxInputChars limits the raw owner message. Expanded mission
-- evidence already uses a separate 48,000-character runtime envelope. Apply
-- that existing envelope only to authenticated, bound read-only assignments.
BEGIN;
DO $patch$
DECLARE body text; anchor text;
BEGIN
 body:=pg_get_functiondef('public.project_smart_contract(uuid,uuid,uuid,text,jsonb,uuid,uuid,uuid)'::regprocedure);
 anchor:=' if context_chars>coalesce((a.config->>''maxInputChars'')::bigint,16000)';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected SMART context bound';END IF;
 EXECUTE replace(body,anchor,$bound$
 if context_chars>(case when p_target is not null and p_package is null and p_work is null
  and p.status='running' and p.deadline>now()
  and exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id
   where j.id=p_target and j.agent_id=w.agent_id and j.role=p_role
    and m.project_id=p.id
    and exists(select 1 from mission_assignments manager_job join agent_missions manager_mission on manager_mission.id=manager_job.mission_id
     where manager_job.id=p_job and manager_mission.id=p.active_mission_id
      and manager_mission.project_kind='management' and manager_mission.project_id=p.id
      and manager_mission.project_evidence->>'previousMissionId'=m.id::text)
    and m.project_kind=p.phase and m.project_kind in ('research','specification','assessment')
    and m.status='running' and m.deadline>now() and j.status in ('queued','awaiting_approval')
    and j.lease is null and j.lease_until is null
    and exists(select 1 from project_organization_assignments binding where binding.assignment_id=j.id
     and binding.node_id=w.id and binding.contract_hash=encode(sha256(convert_to(project_canonical(w.acceptance),'UTF8')),'hex'))
    and not exists(select 1 from project_worker_admissions admission where admission.assignment_id=j.id)
    and (j.role in ('plan','compose','review','revise') and capability='analysis'
      or j.role='work' and j.payload->>'capability' in ('analysis','research','writing','repository_review')
       and capability=case when j.payload->>'capability'='writing' then 'analysis' else j.payload->>'capability' end)
    and not j.payload ?| array['development_input','reviewModelCheckpoint']
    and exists(select 1 from jsonb_array_elements(m.team) member where member->>'id'=w.agent_id::text
      and (member->>'version')::integer=a.version))
  then 48000 else coalesce((a.config->>'maxInputChars')::bigint,16000) end)$bound$);
END $patch$;
COMMIT;
