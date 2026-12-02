BEGIN;
-- Report the same remaining delegated authority enforced by atomic admission.
-- A cheaper eligible candidate may then be tried after a local refusal without
-- buying management inference or changing any ledger, grant or ceiling.
DO $patch$
DECLARE body text; anchor text;
BEGIN
 body:=pg_get_functiondef('public.mission_call_capacity(uuid,uuid)'::regprocedure);
 anchor:='j.status<>''running'' or j.lease is distinct from p_lease or j.lease_until<=now()';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected mission capacity lease boundary';END IF;
 body:=replace(body,anchor,'j.status<>''running'' or p_lease is null or j.lease is distinct from p_lease or j.lease_until is null or j.lease_until<=now()');
 anchor:=' return jsonb_build_object(''authorized'',true,''remainingTokens'',greatest(0,remaining)';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected mission capacity result';END IF;
 body:=replace(body,anchor,$capacity$
 if exists(select 1 from work_projects p where p.id=m.project_id and p.organization_version=1)
  and not project_provider_mode(m.project_id) then
  select least(remaining,project_org_remaining_tokens(n.id)) into remaining
   from project_organization_assignments binding join project_organization_nodes n on n.id=binding.node_id
   where binding.assignment_id=j.id and n.project_id=m.project_id and n.agent_id=j.agent_id;
  remaining:=coalesce(remaining,0);
 end if;
$capacity$||anchor);
 EXECUTE body;
END $patch$;
-- The delegated ledger remains private. Expose it only through this existing
-- lease-scoped capacity RPC; do not grant callers access to the helper/tables.
ALTER FUNCTION public.mission_call_capacity(uuid,uuid) SECURITY DEFINER;
ALTER FUNCTION public.mission_call_capacity(uuid,uuid) SET search_path=public,pg_temp;
REVOKE ALL ON FUNCTION public.mission_call_capacity(uuid,uuid) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.mission_call_capacity(uuid,uuid) TO service_role;
COMMIT;
