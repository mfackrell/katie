-- An ordinary commissioned package already holds the owner's exact scope and
-- autonomous authority. Freeze that server-owned approval before first SMART
-- admission; the later legacy per-job approval would mutate its fingerprint.
-- Existing tasks, contracts and provider-controlled execution are unchanged.
BEGIN;
DO $patch$
DECLARE body text;anchor text;replacement text;
BEGIN
 body:=pg_get_functiondef('public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)'::regprocedure);
 anchor:=$old$    if exists(select 1 from project_organization_nodes org where id in(wp.worker_id,wp.writer_id,wp.reviewer_id)$old$;
 replacement:=$new$    if not project_provider_mode(p.id) and not exists(
     select 1 from project_organization_authority a where a.project_id=p.id and a.autonomous_execution
      and a.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex'))
    then raise exception 'Original autonomous package authority required';end if;
    if exists(select 1 from project_organization_nodes org where id in(wp.worker_id,wp.writer_id,wp.reviewer_id)$new$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1
 THEN RAISE EXCEPTION 'Unexpected commissioned package authority boundary';END IF;
 body:=replace(body,anchor,replacement);
 anchor:=$old$'{}','{"capability":"development"}'),(mid,'compose'$old$;
 replacement:=$new$'{}',case when wp.id is not null and not project_provider_mode(p.id)
     then '{"capability":"development","approved":true}'::jsonb
     else '{"capability":"development"}'::jsonb end),(mid,'compose'$new$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1
 THEN RAISE EXCEPTION 'Unexpected commissioned development assignment boundary';END IF;
 EXECUTE replace(body,anchor,replacement);
 -- The old awaiting-approval transition also prepared immutable coding input.
 -- Prepare it at actual task creation for the already approved package, before
 -- retrieving or creating the native task; keep the same authenticated RPC.
 body:=pg_get_functiondef('public.mission_development_task(uuid,uuid)'::regprocedure);
 anchor:=$old$frozen_input:=j.payload->>'development_input';$old$;
 replacement:=$new$if j.payload->'approved'='true'::jsonb and not project_provider_mode(m.project_id)
  and exists(select 1 from project_work_package_attempts attempt
   join project_work_packages package on package.id=attempt.package_id
   join work_projects project on project.id=package.project_id
   join project_organization_authority authority on authority.project_id=project.id
   where attempt.mission_id=m.id and project.id=m.project_id
    and project.approved_hash=project.approval_hash and package.scope_hash=project.approved_hash
    and authority.autonomous_execution
    and authority.objective_hash=encode(sha256(convert_to(project.objective||project.clarifications,'UTF8')),'hex'))
 then frozen_input:=prepare_mission_development(j.id,p_lease);
 else frozen_input:=j.payload->>'development_input';end if;$new$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1
 THEN RAISE EXCEPTION 'Unexpected commissioned input preparation boundary';END IF;
 EXECUTE replace(body,anchor,replacement);
END
$patch$;
COMMIT;
