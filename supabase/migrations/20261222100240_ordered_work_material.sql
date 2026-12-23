begin;

-- An order that a lead gives directly to its worker (assign) reaches the worker with what it names.
--
-- The worker of such an order sees nothing but its own request, and that request held the text of the order and three
-- identifiers. "Review the plan of assignment ..." or "compare it with the owner's requirements" could therefore not be
-- done: the worker reported that the material was missing, the lead ordered again, and the project went in circles.
-- The orders of one decision also ran in no particular order: a review could run before the text it was to review was
-- written.
--
-- This migration collects what an order names, and runs the orders of one decision as its lead listed them. It changes
-- no record, grants nothing and starts nothing.

create or replace function pg_temp.ordered_work_replace(p_body text, p_old text, p_new text, p_name text) returns text language plpgsql as $f$
begin
 if (length(p_body)-length(replace(p_body,p_old,'')))/length(p_old)<>1 then raise exception 'Unexpected predecessor of %',p_name; end if;
 return replace(p_body,p_old,p_new);
end $f$;

-- 1. Where an order stands among the orders of its decision. One decision gives a worker at most one order.
create or replace function public.project_org_order_position(p_work uuid)
 returns bigint
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
 select min(t.position) from public.project_organization_work w join public.project_organization_decisions d on d.id=w.decision_id
  cross join lateral jsonb_array_elements(case when jsonb_typeof(d.decision)='array' then d.decision else '[]'::jsonb end) with ordinality t(command,position)
  where w.id=p_work and t.command->>'action'='assign' and t.command->>'nodeId'=w.node_id::text
$function$;
revoke all on function public.project_org_order_position(uuid) from public,anon,authenticated;

-- 2. What an order gives its worker: its contract, the owner's objective, the completed results of this project whose
-- assignments the contract names, and those of the earlier orders of the same decision. A name that stands for no such
-- result is returned as missing. The sessions of managers are decisions, never material for a worker.
-- Only for the worker that holds the assignment, and only where usage is recorded and never a limit
-- (project_usage_metered): elsewhere a lead sized its order without what is added here. Everything else gets null.
create or replace function public.project_ordered_work_material(p_job uuid, p_lease uuid)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare w public.project_organization_work; p public.work_projects; c jsonb; written text;
begin
 select x.* into w from public.mission_assignments j join public.agent_missions m on m.id=j.mission_id and m.project_kind='organization_work' and m.status='running'
  join public.project_organization_work x on x.mission_id=m.id and x.project_id=m.project_id
  where j.id=p_job and j.lease=p_lease and j.status='running' and j.lease_until>now();
 if w.id is null or public.project_usage_metered(w.project_id) is not true then return null; end if;
 select * into p from public.work_projects where id=w.project_id;
 select x.contract into c from public.project_worker_contracts x where x.work_id=w.id order by x.created_at desc limit 1;
 c:=coalesce(c,'{}'::jsonb);
 -- The objective of the lead itself, which the contract repeats, names nothing for the worker.
 written:=concat_ws(chr(10),(select string_agg(i.value->>'item',chr(10) order by i.ordinality)
   from jsonb_array_elements(case when jsonb_typeof(c->'inventory')='array' then c->'inventory' else '[]'::jsonb end) with ordinality i),
  w.instruction,c->>'objective',c->>'deliverable');
 return (with named as (
   select t.name[1]::uuid id,min(t.place) place from regexp_matches(written,'\m([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\M','gi') with ordinality t(name,place) group by 1),
  wanted as (
   select id,0 part,place from named
   union all
   select j.id,1,public.project_org_order_position(e.id) from public.project_organization_work e join public.mission_assignments j on j.mission_id=e.mission_id
    where e.decision_id=w.decision_id and public.project_org_order_position(e.id)<public.project_org_order_position(w.id)),
  placed as (select distinct on (id) id,part,place from wanted order by id,part,place),
  found as (
   select placed.*,m.project_kind,j.job_key,j.role,j.status,j.updated_at,j.result from placed join public.mission_assignments j on j.id=placed.id
    join public.agent_missions m on m.id=j.mission_id and m.project_id=p.id and m.project_kind<>'management'),
  complete as (select * from found where status='completed' and jsonb_typeof(result)='object')
  select jsonb_build_object('contract',c,
   'project',jsonb_build_object('objective',p.objective,'clarifications',nullif(p.clarifications,''),'phase',p.phase),
   'results',coalesce((select jsonb_agg(jsonb_build_object('assignmentId',r.id,'phase',r.project_kind,'step',r.job_key,'role',r.role,
     'finishedAt',r.updated_at,'result',r.result) order by r.part,r.place) from complete r),'[]'::jsonb),
   'missing',coalesce((select jsonb_agg(jsonb_build_object('id',n.id,'reason',coalesce('Its result is not there: the assignment is '||(select f.status from found f where f.id=n.id)||'.',
     'No work result of this project has this id.')) order by n.place) from named n where n.id<>p_job and n.id not in (select r.id from complete r)),'[]'::jsonb)));
end $function$;
revoke all on function public.project_ordered_work_material(uuid,uuid) from public,anon,authenticated;
grant execute on function public.project_ordered_work_material(uuid,uuid) to service_role;

-- 3. The orders of one decision are saved at the same moment. The next one to run is the first its lead listed.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure);
begin
 if position('project_org_order_position' in body)>0 then return; end if;
 execute pg_temp.ordered_work_replace(body,
  $old$project_org_dependencies_ready(node_id) order by created_at,id limit 1;$old$,
  $new$project_org_dependencies_ready(node_id) order by created_at,public.project_org_order_position(id),id limit 1;$new$,'project_org_schedule_hierarchy');
end $patch$;

notify pgrst, 'reload schema';
commit;
