begin;

-- Corrections of project_ordered_work_material (20261222100240), which its review showed on copies of the release.
--
-- An earlier order of the same decision that ended without a result was passed over in silence. The lead had written
-- "review the text of the first order", and the worker of the second order got no text and no word about it. Such an
-- order is now among the missing ones, with what had been ordered.
-- The result of an order was handed on as the step "plan", whatever had been ordered, because the one job of every order
-- has that name. Several results differed only in an identifier that their lead could not know. The step of an order is
-- now the beginning of its text, and its time is the end of the work instead of the start.
--
-- Who gets material, which results, their order and the rights stay as they are. No record is changed.

-- The function is replaced as a whole. Only the released body, or the one below, may be replaced: a change made to it in
-- between would be lost without a word.
do $require$
begin
 if not exists(select 1 from pg_proc where oid=to_regprocedure('public.project_ordered_work_material(uuid,uuid)')
  and md5(prosrc) in ('308290d72a0831024490108e877377bd','e26c6857624b9ab04e56f238f7a89cb5')) then
  raise exception 'Unexpected predecessor of project_ordered_work_material'; end if;
end $require$;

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
   -- The one job of every order is called "plan" and keeps the time it was taken; its mission has the text of the order and its end.
   select placed.*,m.project_kind,j.role,j.status,j.result,
    case when m.project_kind='organization_work' then left(m.objective,200) else j.job_key end step,
    case when m.project_kind='organization_work' then m.updated_at else j.updated_at end finished
    from placed join public.mission_assignments j on j.id=placed.id
    join public.agent_missions m on m.id=j.mission_id and m.project_id=p.id and m.project_kind<>'management'),
  complete as (select * from found where status='completed' and jsonb_typeof(result)='object')
  select jsonb_build_object('contract',c,
   'project',jsonb_build_object('objective',p.objective,'clarifications',nullif(p.clarifications,''),'phase',p.phase),
   'results',coalesce((select jsonb_agg(jsonb_build_object('assignmentId',r.id,'phase',r.project_kind,'step',r.step,'role',r.role,
     'finishedAt',r.finished,'result',r.result) order by r.part,r.place) from complete r),'[]'::jsonb),
   'missing',coalesce((select jsonb_agg(jsonb_build_object('id',n.id,'reason',coalesce(
      case n.part when 0 then 'Its result is not there: the assignment is ' else 'The earlier order "'||f.step||'" of this decision has no result: its assignment is ' end||f.status||'.',
      'No work result of this project has this id.')) order by n.part,n.place)
     from placed n left join found f on f.id=n.id where n.id<>p_job and n.id not in (select r.id from complete r)),'[]'::jsonb)));
end $function$;
revoke all on function public.project_ordered_work_material(uuid,uuid) from public,anon,authenticated;
grant execute on function public.project_ordered_work_material(uuid,uuid) to service_role;

notify pgrst, 'reload schema';
commit;
