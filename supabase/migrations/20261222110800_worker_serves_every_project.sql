begin;
-- The saved team of a project allows each of its workers a number of active tasks, usually one. The count covered every
-- project the worker serves: while a coding run of one project was open, the plan and the code of every other project with
-- the same worker waited, for hours. For the assignment of a covered project the limit now holds within that project.
--
-- Everything else is counted as before: within one project, for an assignment of a project whose usage is limited, for a
-- task started by hand, and when nobody asks. The limit itself, the grants and the claim functions stay as they are.
do $known$
begin
 -- The function is replaced as a whole, so only a text this migration knows may stand there: the one of
 -- 20261016234048_autonomous_missions.sql, or the one below when the migration runs again.
 if (select md5(p.prosrc)='554e75d4cda18056c69a47b034366627' or position('project_usage_metered' in p.prosrc)>0
     from pg_proc p where p.oid='public.active_managed_work(uuid,uuid)'::regprocedure) is distinct from true then
  raise exception 'Unexpected definition of active_managed_work';
 end if;
end $known$;

create or replace function public.active_managed_work(p_agent uuid,p_exclude uuid default null) returns bigint
language sql stable set search_path=public as $$
 with asking as (
  -- The covered project whose assignment asks. No row for every other case.
  select m.project_id from mission_assignments j join agent_missions m on m.id=j.mission_id
  where j.id=p_exclude and m.project_id is not null and project_usage_metered(m.project_id)
 ), active as (
  select t.id,(select m.project_id from mission_assignments j join agent_missions m on m.id=j.mission_id where j.id=t.id) project_id
  from agent_tasks t where t.agent_id=p_agent and t.status in ('running','pending','dispatching','submitted')
  union all
  select j.id,m.project_id from mission_assignments j join agent_missions m on m.id=j.mission_id
  where j.agent_id=p_agent and j.status='running' and j.lease_until>now() and m.status in ('running','awaiting_approval')
   and not exists(select 1 from agent_tasks t where t.id=j.id and t.status in ('running','pending','dispatching','submitted'))
 )
 select count(*) from active where active.id is distinct from p_exclude
  and (not exists(select 1 from asking) or active.project_id=(select asking.project_id from asking));
$$;
commit;
