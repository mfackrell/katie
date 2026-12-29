-- One Project Director, the workers it appoints, and independent QA: a project of any size has no other management level.
-- A project of several milestones needed a Functional Director between the Director and its workers, because the Director could
-- commission a package only for a single milestone. It commissions every approved milestone itself now, one package each, with
-- the same checks. Nodes, decisions and evidence of earlier projects stay as they are.
create function pg_temp.swap(body text,old_part text,new_part text) returns text language plpgsql as $$
begin
 if (length(body)-length(replace(body,old_part,'')))/length(old_part)<>1 then raise exception 'Expected once: %',left(old_part,120); end if;
 return replace(body,old_part,new_part);
end $$;
create function pg_temp.cut(body text,first_part text,next_part text) returns text language plpgsql as $$
declare start int:=position(first_part in body); rest int;
begin
 if start=0 then raise exception 'Missing: %',left(first_part,120); end if;
 rest:=position(next_part in substr(body,start));
 if rest=0 then raise exception 'Missing after it: %',left(next_part,120); end if;
 return left(body,start-1)||substr(body,start+rest-1);
end $$;

do $patch$
declare body text;
begin
 if to_regprocedure('public.project_package_command(uuid,uuid,jsonb)') is null then raise exception 'project_package_command missing'; end if;
 body:=pg_get_functiondef('public.project_package_command(uuid,uuid,jsonb)'::regprocedure);
 body:=pg_temp.cut(body,$a$ if n.kind='project_director' and c->>'action'='commission_package' and ($a$,$b$ if c->>'action'='commission_package' then
 if p.approved_hash$b$);
 execute body;

 body:=pg_get_functiondef('public.project_org_decide_hierarchy(uuid,uuid,jsonb)'::regprocedure);
 body:=pg_temp.swap(body,$a$ if c->>'kind' is null or c->>'kind' not in ('manager','worker') or length($a$,$b$ if c->>'kind' is distinct from 'worker' then raise exception 'The Project Director appoints workers; there is no other management level';end if;
 if length($b$);
 body:=pg_temp.cut(body,$a$ elsif c->>'action' in ('replace_leader','reorganize') then$a$,$b$ elsif c->>'action'='reject' then$b$);
 body:=pg_temp.swap(body,$a$ elsif c->>'action' in ('certify','submit_component') then$a$,$b$ elsif c->>'action'='certify' then$b$);
 -- A worker whose milestone was accepted earlier is certified on that accepted package: every later head is built on it.
 body:=pg_temp.swap(body,$a$r.outcome->>'head'=p.verified_sha or m.project_kind<>'development')$a$,$b$r.outcome->>'head'=p.verified_sha or m.project_kind<>'development'
  or exists(select 1 from project_work_packages w where w.project_id=p.id and w.status='accepted' and w.scope_hash=p.approved_hash and w.evidence->>'head'=r.outcome->>'head'))$b$);
 body:=pg_temp.cut(body,$a$ if c->>'action'='submit_component' then
 if n.kind<>'manager'$a$,$b$ select * into ch from project_organization_nodes where id=(c->>'nodeId')::uuid and parent_id=n.id and project_id=p.id;
 end if;$b$);
 body:=pg_temp.swap(body,$a$ select * into ch from project_organization_nodes where id=(c->>'nodeId')::uuid and parent_id=n.id and project_id=p.id;
 end if;
 if ch.id is null$a$,$b$ select * into ch from project_organization_nodes where id=(c->>'nodeId')::uuid and parent_id=n.id and project_id=p.id;
 if ch.id is null$b$);
 body:=pg_temp.cut(body,$a$ if c->>'action'='submit_component' then
 if not exists$a$,$b$ update project_organization_nodes set status='accepted',evidence=ev$b$);
 body:=pg_temp.swap(body,$a$decision_needed=false where id=ch.id;
 end if;
 elsif c->>'action'='close' then$a$,$b$decision_needed=false where id=ch.id;
 elsif c->>'action'='close' then$b$);
 body:=pg_temp.cut(body,$a$ or not public.project_usage_metered(p.id) and not exists(select 1 from project_organization_nodes where parent_id=n.id and kind='manager'$a$,
  $b$ or exists(select 1 from project_organization_exceptions where project_id=p.id and status<>'resolved') then raise exception 'Organizations$b$);
 -- A worker that never got any work has nothing to certify and keeps no project open.
 body:=pg_temp.swap(body,$a$if exists(select 1 from project_organization_nodes where project_id=p.id and parent_id is not null and status<>'accepted')$a$,
  $b$if exists(select 1 from project_organization_nodes x where x.project_id=p.id and x.parent_id is not null and x.status<>'accepted'
  and (x.kind<>'worker' or exists(select 1 from project_organization_assignments a where a.node_id=x.id)))$b$);
 body:=pg_temp.swap(body,$a$case when public.project_usage_metered(p.id) then not 'development'=any(qa.tools)
   else qa.area in ('quality_assurance','independent_qa') and qa.kind='manager' end and qa.status$a$,$b$not 'development'=any(qa.tools) and qa.status$b$);
 body:=pg_temp.cut(body,$a$ and jsonb_array_length(p.spec->'milestones')=1
$a$,$b$ and 'development'=any(n.tools)
 and exists(select 1 from project_organization_scope_grants g$b$);
 body:=pg_temp.cut(body,$a$ -- A separate package command is required after hierarchy changes.$a$,$b$ if n.parent_id is not null and exists(select 1 from project_organization_nodes where parent_id=n.id)$b$);
 execute body;
 drop function if exists public.project_org_restructure(uuid,jsonb);

 body:=pg_get_functiondef('public.project_org_closure_guard()'::regprocedure);
 body:=pg_temp.swap(body,$a$IF EXISTS(SELECT 1 FROM project_organization_nodes WHERE project_id=new.id AND parent_id IS NOT NULL AND status<>'accepted')$a$,
  $b$IF EXISTS(SELECT 1 FROM project_organization_nodes x WHERE x.project_id=new.id AND x.parent_id IS NOT NULL AND x.status<>'accepted'
   AND (x.kind<>'worker' OR EXISTS(SELECT 1 FROM project_organization_assignments a WHERE a.node_id=x.id)))$b$);
 execute body;

 -- The final package carries the whole approved contract; every package before it was accepted under the same scope.
 body:=pg_get_functiondef('public.project_org_direct_package_evidence(uuid)'::regprocedure);
 body:=pg_temp.swap(body,$a$ OR (SELECT count(*) FROM project_work_packages WHERE project_id=p.id)<>1
  OR jsonb_array_length(p.spec->'milestones') IS DISTINCT FROM 1
  OR p.spec->'milestones'->0->'contract' IS DISTINCT FROM p.spec->'finalContract'$a$,$b$ OR jsonb_typeof(p.spec->'milestones') IS DISTINCT FROM 'array'
  OR (SELECT count(*) FROM project_work_packages WHERE project_id=p.id)<>jsonb_array_length(p.spec->'milestones')
  OR p.spec->'milestones'->-1->'contract' IS DISTINCT FROM p.spec->'finalContract'$b$);
 body:=pg_temp.swap(body,$a$SELECT * INTO w FROM project_work_packages WHERE project_id=p.id;$a$,$b$SELECT * INTO w FROM project_work_packages WHERE project_id=p.id AND milestone_index=jsonb_array_length(p.spec->'milestones')-1;$b$);
 body:=pg_temp.swap(body,$a$AND w.scope_hash=p.approved_hash AND w.milestone_index=0$a$,$b$AND w.scope_hash=p.approved_hash
  AND NOT EXISTS(SELECT 1 FROM project_work_packages earlier WHERE earlier.project_id=p.id AND earlier.id<>w.id
   AND (earlier.status<>'accepted' OR earlier.scope_hash<>p.approved_hash OR earlier.manager_id<>w.manager_id))$b$);
 body:=pg_temp.swap(body,$a$p.phase='development' AND p.milestone_index=0 AND$a$,$b$p.phase='development' AND p.milestone_index=w.milestone_index AND$b$);
 body:=pg_temp.swap(body,$a$AND p.milestone_index=1 AND$a$,$b$AND p.milestone_index=w.milestone_index+1 AND$b$);
 execute body;

 body:=pg_get_functiondef('public.project_org_initial_development_scope(uuid,uuid)'::regprocedure);
 body:=pg_temp.swap(body,$a$jsonb_array_length(p.spec->'milestones')=1$a$,$b$jsonb_array_length(p.spec->'milestones')>0$b$);
 body:=pg_temp.swap(body,$a$p.spec#>'{milestones,0,contract}'=p.spec->'finalContract'$a$,$b$p.spec->'milestones'->-1->'contract'=p.spec->'finalContract'$b$);
 execute body;

 body:=pg_get_functiondef('public.project_org_plan_gap(uuid)'::regprocedure);
 body:=pg_temp.swap(body,'appoint a worker or functional_director with exactly each area','appoint a worker with exactly each area');
 body:=pg_temp.swap(body,'appoint the workers or functional_directors the project needs','appoint the workers the project needs');
 execute body;
 -- The Director is asked for the package of the next milestone in every project, not only in a covered one.
 body:=pg_get_functiondef('public.project_org_schedule(uuid,uuid)'::regprocedure);
 body:=pg_temp.swap(body,$a$ if public.project_usage_metered(p_project) then
  if exists(select 1 from project_events asked$a$,$b$ if exists(select 1 from project_provider_execution where project_id=p_project)
  and not project_provider_continued(p_project) then return r;end if;
 if exists(select 1 from project_events asked$b$);
 body:=pg_temp.cut(body,$a$ return project_org_schedule_before_exception_recovery(p_project,p_lease);
 end if;
 -- A wait can come from the ordinary fallback$a$,$b$ return project_org_schedule_before_exception_recovery(p_project,p_lease);
end $b$);
 execute body;
end $patch$;
