BEGIN;
DO $patch$
DECLARE body text; anchor text;
BEGIN
 body:=pg_get_functiondef('public.project_smart_contract(uuid,uuid,uuid,text,jsonb,uuid,uuid,uuid)'::regprocedure);
 anchor:='budget bigint;seconds bigint;';
 IF strpos(body,anchor)=0 THEN RAISE EXCEPTION 'Unexpected SMART declarations';END IF;
 body:=replace(body,anchor,'existing project_worker_contracts; budget bigint;seconds bigint;');
 anchor:=' update project_organization_nodes set status=''active'',evidence=null';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected SMART activation';END IF;
 body:=replace(body,anchor,$reuse$
 -- project_org_principal has acquired the shared mission-state transaction
 -- lock and authenticated the current management lease. Reconcile before
 -- activation or additive allocation: replay is not a new reservation.
 if num_nonnulls(p_package,p_work,p_target)<>1 then
  raise exception 'Exactly one SMART execution binding required';
 end if;
 select * into existing from project_worker_contracts x
 where (p_target is not null and x.target_assignment=p_target)
    or (p_package is not null and x.package_id=p_package and x.role=p_role)
    or (p_work is not null and x.work_id=p_work and x.role=p_role)
 for update;
 if existing.id is not null then
  select * into a from managed_agents where id=w.agent_id;
  capability:=case when p_role='development' then 'development' when p_role in ('compose','review','revise') then 'analysis' else case when c->>'capability'='writing' then 'analysis' else c->>'capability' end end;
  if existing.project_id is distinct from p.id
   or existing.manager_id is distinct from n.id
   or existing.worker_id is distinct from w.id
   or existing.package_id is distinct from p_package
   or existing.work_id is distinct from p_work
   or existing.target_assignment is distinct from p_target
   or existing.role is distinct from p_role
   or existing.contract is distinct from c
   or existing.scope_hash is distinct from p.approved_hash
   or existing.parent_hash is distinct from encode(sha256(convert_to(n.objective,'UTF8')),'hex')
   or existing.agent_version is distinct from a.version
   or a.archived or w.deadline<=now() or existing.deadline<=now()
   or existing.deadline>least(w.deadline,n.deadline,p.deadline)
   or capability is null or not capability=any(w.tools)
   or p_target is not null and not exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id
    where j.id=p_target and j.agent_id=w.agent_id and m.project_id=p.id and j.role=p_role and j.instruction=existing.contract->>'instruction')
   or p_work is not null and not exists(select 1 from project_organization_work ow
    where ow.id=p_work and ow.node_id=w.id and ow.capability=c->>'capability')
   or p_package is not null and not exists(select 1 from project_work_packages package
    where package.id=p_package and package.manager_id=n.id and existing.deadline<=package.deadline
     and existing.max_assignments<=package.max_attempts
     and not exists(select 1 from jsonb_array_elements_text(existing.contract->'paths') path
      where not exists(select 1 from unnest(package.paths) prefix where path=prefix or right(prefix,1)='/' and starts_with(path,prefix))))
   or exists(select 1 from jsonb_array_elements_text(existing.contract->'paths') path
    where not exists(select 1 from unnest(coalesce((select g.paths from project_organization_scope_grants g where g.node_id=w.id and g.scope_hash=p.approved_hash),w.scope_paths)) prefix
     where path=prefix or right(prefix,1)='/' and starts_with(path,prefix))) then
   raise exception using errcode='22023',message='Existing SMART contract conflicts with requested commissioning',
    detail='Retained contract '||existing.id::text||'; conflicting commissioning was rejected. Inspect the retained authority before issuing a separately authorized assignment decision. No authority or history was overwritten.';
  end if;
  return existing.id;
 end if;
$reuse$||anchor);
 EXECUTE body;
 body:=pg_get_functiondef('public.project_org_decide_hierarchy(uuid,uuid,jsonb)'::regprocedure);
 anchor:='update mission_assignments set instruction=c->''smart''->>''instruction'',status=''queued'' where id=(c->>''assignmentId'')::uuid;';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected commissioning assignment transition';END IF;
 -- A compatible replay may observe active or completed work. Never rewind it.
 EXECUTE replace(body,anchor,'update mission_assignments set instruction=c->''smart''->>''instruction'',status=''queued'' where id=(c->>''assignmentId'')::uuid and status in (''queued'',''awaiting_approval'') and lease is null and not exists(select 1 from project_worker_admissions admission where admission.assignment_id=mission_assignments.id);');
END
$patch$;
COMMIT;
