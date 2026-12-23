begin;

-- The newest decision of a lead about its orders (assign) holds, and the orders of one decision run without a stop between them.
--
-- A worker had one order at a time. When the first order of a decision failed, the second one stayed in the queue. The lead
-- then decided what was right, the failed work again and the review of it again, and the whole decision was refused,
-- because the reviewer still had its old order. The next sessions decided the same and were refused the same way until the
-- project was blocked. In two real projects eight of the thirteen refused decisions about workers ended like this.
-- The lead was also asked after each order while the others of its decision waited. It could only say "ready"; everything
-- else it ordered for those workers was refused by the same rule.
--
-- Where usage is only recorded (project_usage_metered):
-- - an order replaces the one that its worker has from an earlier decision and that has not started;
-- - one decision may give a worker several orders, which run as the lead listed them;
-- - the lead is asked when the orders of its decision have ended, or when one of them has failed.
-- A project whose usage is a limit keeps its rules.
--
-- In every project an order that failed or was replaced has ended. It used to count as unfinished work for ever, so the
-- accepted result of a small project's only package was no evidence for it and the project could never be completed.
-- This migration changes no record, grants nothing and starts nothing.

create or replace function pg_temp.orders_replace(p_body text, p_old text, p_new text, p_name text) returns text language plpgsql as $f$
begin
 if (length(p_body)-length(replace(p_body,p_old,'')))/length(p_old)<>1 then raise exception 'Unexpected predecessor of %',p_name; end if;
 return replace(p_body,p_old,p_new);
end $f$;

-- 1. Where an order stands among the orders of its decision. Two orders of one worker differ in their text.
create or replace function public.project_org_order_position(p_work uuid)
 returns bigint
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
 select coalesce(min(t.position) filter (where t.command->'smart'->>'instruction'=w.instruction),min(t.position))
  from public.project_organization_work w join public.project_organization_decisions d on d.id=w.decision_id
  cross join lateral jsonb_array_elements(case when jsonb_typeof(d.decision)='array' then d.decision else '[]'::jsonb end) with ordinality t(command,position)
  where w.id=p_work and t.command->>'action'='assign' and t.command->>'nodeId'=w.node_id::text
$function$;
revoke all on function public.project_org_order_position(uuid) from public,anon,authenticated;

-- 2. Whether the next order of a decision runs before anyone is asked: an earlier one of the same decision has ended well,
-- and none has failed. An order that was replaced never ran and is no failure.
create or replace function public.project_org_orders_continue(p_project uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
 select public.project_usage_metered(p_project) and exists(
  select 1 from public.project_organization_work w where w.project_id=p_project and w.status='queued' and public.project_org_dependencies_ready(w.node_id)
   and exists(select 1 from public.project_organization_work e where e.decision_id=w.decision_id and e.status='completed')
   and not exists(select 1 from public.project_organization_work e where e.decision_id=w.decision_id and e.status='blocked' and e.mission_id is not null))
$function$;
revoke all on function public.project_org_orders_continue(uuid) from public,anon,authenticated,service_role;

do $patch$
declare body text:=pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure);
begin
 if position('project_org_orders_continue' in body)>0 then return; end if;
 execute pg_temp.orders_replace(body,
  $old$ and not public.project_org_management_braked(p.id,id,previous_mid) and not public.project_org_management_resting(p.id,id,previous_mid)
$old$,
  $new$ and not public.project_org_management_braked(p.id,id,previous_mid) and not public.project_org_management_resting(p.id,id,previous_mid)
 and not public.project_org_orders_continue(p.id)
$new$,'project_org_schedule_hierarchy');
end $patch$;

-- 3. The order of a new decision takes the place of the one that has not started.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_decide_hierarchy(uuid,uuid,jsonb)'::regprocedure);
begin
 if position('organization_order_replaced' in body)>0 then return; end if;
 execute pg_temp.orders_replace(body,
  $old$ if exists(select 1 from project_organization_work where node_id=ch.id and status in ('queued','running')) then raise exception 'Worker already has outstanding work';end if;$old$,
  $new$ -- The newest decision holds: it replaces an order of an earlier one that has not started. What was replaced is recorded.
 if public.project_usage_metered(p.id) then
 with replaced as (update project_organization_work set status='blocked' where node_id=ch.id and status='queued' and mission_id is null and decision_id<>did
  returning id,decision_id) insert into project_events(project_id,event,data) select p.id,'organization_order_replaced',jsonb_build_object('workId',r.id,'workerId',ch.id,'decisionId',r.decision_id,'replacedBy',did) from replaced r;
 end if;
 if exists(select 1 from project_organization_work where node_id=ch.id and status in ('queued','running') and (decision_id<>did or not public.project_usage_metered(p.id))) then raise exception 'Worker already has outstanding work';end if;$new$,'project_org_decide_hierarchy');
end $patch$;

-- 4. The accepted package is the project's evidence when all orders have ended. What a failed one left open is its exception,
-- and every exception must be settled, as before.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_direct_package_evidence(uuid)'::regprocedure);
begin
 if position('project_organization_work WHERE project_id=p.id AND status IN(''queued'',''running''))' in body)>0 then return; end if;
 execute pg_temp.orders_replace(body,
  $old$project_organization_work WHERE project_id=p.id AND status IN('queued','running','blocked'))$old$,
  $new$project_organization_work WHERE project_id=p.id AND status IN('queued','running'))$new$,'project_org_direct_package_evidence');
end $patch$;

notify pgrst, 'reload schema';
commit;
