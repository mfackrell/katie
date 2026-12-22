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

-- What keeps the opening decision of a node from being complete, or null. The only definition of that rule. A refused
-- decision stores none of its commands, and the server keeps the first 350 characters of a refusal, with its envelope,
-- for the next session (lib/missions/store.ts). So the text says that the whole decision is needed again and what
-- settles it, and stays below that length: open areas are listed by whole names up to 62 characters, then counted.
create or replace function public.project_org_plan_gap(p_node uuid)
 returns text
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
 select case when plan.node_id is null then
   'no plan for the current objective. Send it whole again: plan, the appointments the plan needs, then ready.'
  else coalesce((select 'no direct report holds '
    ||coalesce(string_agg(open.area,', ' order by open.place) filter (where open.used<=62),left(min(open.area) filter (where open.place=1),59)||'...')
    ||case when count(*) filter (where open.used>62 and open.place>1)>0
      then ' and '||count(*) filter (where open.used>62 and open.place>1)||' more' else '' end
    ||'. Send it whole again: appoint a worker or functional_director with exactly each area, or drop an area a staffed one covers, then ready.'
   from (select named.area,row_number() over listed place,sum(length(named.area)+2) over listed-2 used
     from (select coalesce(declared.area,'(unnamed)') area,declared.position
       from jsonb_array_elements_text(plan.organizations) with ordinality declared(area,position)
       where not exists(select 1 from public.project_organization_nodes report where report.parent_id=plan.node_id and report.area=declared.area)) named
     window listed as (order by named.area,named.position)) open
   having count(*)>0),
   -- Without any direct report no phase of the project has a worker.
   case when not exists(select 1 from public.project_organization_nodes report where report.parent_id=plan.node_id)
    then 'nobody is appointed. Send it whole again: appoint the workers or functional_directors the project needs, then ready.' end) end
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
 execute replace(body,anchor,$new$raise exception 'Opening incomplete, decision not saved: %',public.project_org_plan_gap(n.id);end if;$new$);
end $patch$;

commit;
