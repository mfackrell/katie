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
-- - the lead is asked when the orders of its decision have ended, or when one of them has failed;
-- - an order that still waits when its lead orders something else runs after the newer orders and gets their results. A lead
--   that ordered only the failed work again counted on the waiting review of it, and that review ran first, without a text.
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

-- 2. Which waiting order runs next: the lead whose order has waited longest has its turn, and of its orders those of its
-- newest decision come first. The lead gave them when it knew how the earlier ones had ended.
create or replace function public.project_org_next_order(p_project uuid)
 returns uuid
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
 with waiting as (select w.id,w.created_at,public.project_org_order_position(w.id) place,n.parent_id manager
   from public.project_organization_work w join public.project_organization_nodes n on n.id=w.node_id
   where w.project_id=p_project and w.status='queued' and public.project_org_dependencies_ready(w.node_id)
    -- What is left of a decision in which an order failed waits for the lead, also while that lead rests.
    and not exists(select 1 from public.project_organization_work e join public.project_organization_nodes l on l.id=n.parent_id
      where e.decision_id=w.decision_id and e.status='blocked' and e.mission_id is not null
       and l.status='active' and l.decision_needed and l.deadline>now()
       and public.project_org_management_resting(p_project,l.id,public.project_org_lifecycle_mission(p_project)))),
 -- Every lead has one next order, the first of its newest decision; of these the one that waits longest comes first.
 newest as (select distinct on (manager) id,created_at,place from waiting order by manager,created_at desc,place,id)
 select id from newest order by created_at,place,id limit 1
$function$;
revoke all on function public.project_org_next_order(uuid) from public,anon,authenticated,service_role;

-- 3. Whether the next order of a decision runs before anyone is asked: an earlier one of the same decision has ended well,
-- and none has failed. An order that was replaced never ran and is no failure.
create or replace function public.project_org_orders_continue(p_project uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
 select public.project_usage_metered(p_project) and exists(
  select 1 from public.project_organization_work w where w.id=public.project_org_next_order(p_project)
   and exists(select 1 from public.project_organization_work e where e.decision_id=w.decision_id and e.status='completed')
   and not exists(select 1 from public.project_organization_work e where e.decision_id=w.decision_id and e.status='blocked' and e.mission_id is not null)
   -- What the owner has said since the last decision of its lead comes first: it can change what the order is for.
   and not exists(select 1 from public.project_events e where e.project_id=p_project and e.event in ('note','context','amend','answer','approve')
    and e.created_at>(select max(d.created_at) from public.project_organization_decisions d join public.project_organization_nodes n on n.parent_id=d.node_id where n.id=w.node_id)))
$function$;
revoke all on function public.project_org_orders_continue(uuid) from public,anon,authenticated,service_role;

do $patch$
declare body text:=pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure);
begin
 if position('project_org_orders_continue' in body)>0 then return; end if;
 body:=pg_temp.orders_replace(body,$old$ if p.organization_version=0 then return null;end if;
$old$,$new$ if p.organization_version=0 then return null;end if;
 -- An order has ended when its mission has ended and is not the active one: the owner's new words stop it that way. Its lead decides what follows.
 if public.project_usage_metered(p.id) then
 with ended as (update project_organization_work x set status=case when m.status='completed' then 'completed' else 'blocked' end from agent_missions m
  where x.project_id=p.id and x.status='running' and m.id=x.mission_id and m.status in ('completed','blocked','stopped') and m.id is distinct from p.active_mission_id
  returning x.node_id) update project_organization_nodes l set decision_needed=true from project_organization_nodes c where c.id in (select node_id from ended) and l.id=c.parent_id and l.status='active';
 end if;
$new$,'project_org_schedule_hierarchy');
 body:=pg_temp.orders_replace(body,
  $old$ and project_org_dependencies_ready(node_id) order by created_at,public.project_org_order_position(id),id limit 1;$old$,
  $new$ and project_org_dependencies_ready(node_id)
  and (not public.project_usage_metered(p.id) or id=public.project_org_next_order(p.id)) order by created_at,public.project_org_order_position(id),id limit 1;$new$,'project_org_schedule_hierarchy');
 execute pg_temp.orders_replace(body,
  $old$ and not public.project_org_management_braked(p.id,id,previous_mid) and not public.project_org_management_resting(p.id,id,previous_mid)
$old$,
  $new$ and not public.project_org_management_braked(p.id,id,previous_mid) and not public.project_org_management_resting(p.id,id,previous_mid)
 and not public.project_org_orders_continue(p.id)
$new$,'project_org_schedule_hierarchy');
end $patch$;

-- A lead rests longer after each failed order. An exception that its own rejection of the worker wrote is no other matter that waits for it.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_management_resting(uuid,uuid,uuid)'::regprocedure);
begin
 if position('command->>''findings''=e.detail' in body)>0 then return; end if;
 body:=pg_temp.orders_replace(body,$old$     and not (e.reason='routine' and exists(select 1 from public.project_organization_work failed$old$,
  $new$     and not (e.reason='routine' and (exists(select 1 from public.project_organization_work failed$new$,'project_org_management_resting');
 execute pg_temp.orders_replace(body,$old$'Worker failed; inspect saved evidence before bounded repair'))))$old$,
  $new$'Worker failed; inspect saved evidence before bounded repair'))
      or exists(select 1 from public.project_organization_decisions own cross join lateral jsonb_array_elements(case jsonb_typeof(own.decision) when 'array' then own.decision else '[]'::jsonb end) command
       where own.node_id=p_node and command->>'action'='reject' and command->>'nodeId'=e.origin_id::text and command->>'findings'=e.detail))))$new$,'project_org_management_resting');
end $patch$;

-- 4. An order also gets what the newer orders of its lead have produced before it.
do $patch$
declare body text:=pg_get_functiondef('public.project_ordered_work_material(uuid,uuid)'::regprocedure);
begin
 if position('newer orders of its lead' in body)>0 then return; end if;
 execute pg_temp.orders_replace(body,
  $old$    where e.decision_id=w.decision_id and public.project_org_order_position(e.id)<public.project_org_order_position(w.id)),
$old$,
  $new$    where e.decision_id=w.decision_id and public.project_org_order_position(e.id)<public.project_org_order_position(w.id)
   union all
   -- The newer orders of its lead that ran before it: often the failed work, ordered again.
   select j.id,2,row_number() over (order by e.created_at,public.project_org_order_position(e.id),e.id)
    from public.project_organization_work e join public.mission_assignments j on j.mission_id=e.mission_id
    join public.project_organization_nodes en on en.id=e.node_id join public.project_organization_nodes own on own.id=w.node_id and own.parent_id=en.parent_id
    where e.project_id=w.project_id and e.created_at>w.created_at and e.status='completed'),
$new$,'project_ordered_work_material');
end $patch$;

-- 5. The order of a new decision takes the place of the one that has not started.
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

-- 6. The accepted package is the project's evidence when all orders have ended. What a failed one left open is its exception,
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
