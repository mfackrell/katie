-- A queued organizational assignment is not executable before its immediate
-- manager commissions it. Skip that waiting state before acquiring a lease,
-- without weakening the final SMART admission trigger or other claim fences.
BEGIN;
DO $patch$
DECLARE
 signature text;
 body text;
 anchor text := ' and active_managed_work(a.agent_id,a.id) < least';
 predicate text := $filter$
 -- Presence only: project_smart_assignment_guard remains the authority for
 -- identity, instruction, capability, scope, deadlines and remaining capacity.
 and (not exists(select 1 from work_projects smart_project
      where smart_project.id=b.project_id and smart_project.organization_version=1)
  or b.project_kind='management'
  or exists(select 1 from project_worker_admissions admission where admission.assignment_id=a.id)
  or exists(select 1 from project_worker_contracts contract
   left join project_work_package_attempts attempt on attempt.package_id=contract.package_id
   left join project_organization_work work on work.id=contract.work_id
   where contract.role=a.role and (attempt.mission_id=b.id or work.mission_id=b.id
    or contract.target_assignment=a.id
    or (b.project_kind='assessment' and a.role in ('compose','review')
     and exists(select 1 from project_package_checkpoint_continuations continuation
      where continuation.project_id=b.project_id and continuation.package_id=contract.package_id
       and b.project_evidence->>'checkpointRecoveryAuthorizationId'=continuation.authorization_id::text
       and project_org_package_execution_assignment(a.id)))))
 )
$filter$;
BEGIN
 -- The no-argument entry point delegates to the release claimant; verify that
 -- installed contract instead of copying a third, diverging claim body.
 body:=pg_get_functiondef('public.claim_mission_work()'::regprocedure);
 IF body !~ 'select public\.claim_mission_work_release\(null\)' THEN
  RAISE EXCEPTION 'Unexpected no-argument mission claim delegate';
 END IF;
 FOREACH signature IN ARRAY ARRAY[
  'public.claim_mission_work_release(text)',
  'public.claim_mission_work_release_epoch(text,bigint,text)'
 ] LOOP
  body:=pg_get_functiondef(signature::regprocedure);
  IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN
   RAISE EXCEPTION 'Unexpected SMART candidate selection in %',signature;
  END IF;
  EXECUTE replace(body,anchor,predicate||anchor);
 END LOOP;
END
$patch$;
COMMIT;
