begin;

-- A new project's Project Director could not finish its first decision.
--
-- The Director declares the areas its project needs and staffs them, with direct workers or with Functional Directors:
-- its instruction says that direct workers suffice. The check of that decision counted a declared area only when a
-- Functional Director held it. A Director that staffed its areas with direct workers was refused from then on, and it
-- stayed the next to decide, so the work it had already assigned never started. The refusal said neither which area was
-- open nor what would satisfy it, and the next session gave the same answer again.
--
-- A declared area now counts when a direct report holds it, a worker or a Functional Director. Nothing else changes: the
-- plan must exist for the current objective and every declared area must be staffed. The refusal names what is missing
-- and the decisions that settle it. Independent review, reporting lines, scope and contracts keep their own rules.

-- What keeps the opening decision of a node from being complete, or null. The only definition of that rule. The server
-- keeps the first 350 characters of a refusal, with its envelope, for the next session (lib/missions/store.ts): the text
-- stays below that, so the way out is never cut off, and lists the open areas in at most 100 characters.
create or replace function public.project_org_plan_gap(p_node uuid)
 returns text
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
 select case when plan.node_id is null then
   'no plan for the current objective. Issue plan with the appointments it needs, then ready.'
  else (select 'no direct report holds '||left(string_agg(declared.area,', ' order by declared.area),100)
    ||'. Appoint a worker or functional_director with exactly that area for each, or plan only the areas you staff ([] is valid), then ready.'
   from jsonb_array_elements_text(plan.organizations) declared(area)
   where not exists(select 1 from public.project_organization_nodes report where report.parent_id=plan.node_id and report.area=declared.area)
   having count(*)>0) end
 from (select p_node id) asked
 left join public.project_organization_nodes n on n.id=asked.id
 left join public.work_projects p on p.id=n.project_id
 left join public.project_organization_plans plan on plan.node_id=n.id
  and plan.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
$function$;
revoke all on function public.project_org_plan_gap(uuid) from public,anon,authenticated,service_role;

create or replace function public.project_org_plan_ready(p_node uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
 select public.project_org_plan_gap(p_node) is null
$function$;

-- The decision function names the gap in its refusal. Changed in place at exactly that statement; a function that does
-- not carry it exactly once is left unchanged and the migration stops.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_decide_hierarchy(uuid,uuid,jsonb)'::regprocedure);
 anchor constant text:=$old$raise exception 'Director must establish its purpose and justified functional organizations';end if;$old$;
begin
 if position('public.project_org_plan_gap(' in body)>0 then return; end if;
 if (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 then
  raise exception 'Unexpected opening check in project_org_decide_hierarchy'; end if;
 execute replace(body,anchor,$new$raise exception 'Director opening incomplete: %',public.project_org_plan_gap(n.id);end if;$new$);
end $patch$;

commit;
