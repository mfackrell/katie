begin;

-- Two corrections of 20261222100255 for projects whose usage is only recorded (project_usage_metered).
--
-- 1. A lead is asked when one of its orders has failed, before anything else it ordered runs. An order that waits from an
--    earlier decision looked for failures in its own decision only. When a newer order failed, the old one ran first: the
--    review of a text whose correction had just failed. It now waits for the lead, also while the lead rests.
-- 2. What the owner says ends the pause of a lead that has not heard it yet. It had to be later than the last failure. The
--    owner often speaks while an order runs: a note is older than the failure that follows, and words that change the
--    objective stop the order themselves, at the same moment. The lead then rested for up to 30 minutes. Now the owner's
--    words count when they came after the last session of this lead began. The next session hears them.
-- This migration changes no record, grants nothing and starts nothing.

create or replace function pg_temp.orders_replace(p_body text, p_old text, p_new text, p_name text) returns text language plpgsql as $f$
begin
 if (length(p_body)-length(replace(p_body,p_old,'')))/length(p_old)<>1 then raise exception 'Unexpected predecessor of %',p_name; end if;
 return replace(p_body,p_old,p_new);
end $f$;

-- The orders of one decision are saved at one moment: "as new as this one" are those of its own decision.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_next_order(uuid)'::regprocedure);
begin
 if position('e.created_at>=w.created_at' in body)>0 then return; end if;
 execute pg_temp.orders_replace(body,
  $old$    -- What is left of a decision in which an order failed waits for the lead, also while that lead rests.
    and not exists(select 1 from public.project_organization_work e join public.project_organization_nodes l on l.id=n.parent_id
      where e.decision_id=w.decision_id and$old$,
  $new$    -- An order waits for its lead when another one of the same or a newer decision has failed, also while that lead rests.
    and not exists(select 1 from public.project_organization_work e join public.project_organization_nodes o on o.id=e.node_id and o.parent_id=n.parent_id
      join public.project_organization_nodes l on l.id=n.parent_id where e.created_at>=w.created_at and$new$,'project_org_next_order');
end $patch$;

do $patch$
declare body text:=pg_get_functiondef('public.project_org_orders_continue(uuid)'::regprocedure);
begin
 if position('e.created_at>=w.created_at' in body)>0 then return; end if;
 execute pg_temp.orders_replace(body,
  $old$   and not exists(select 1 from public.project_organization_work e where e.decision_id=w.decision_id and$old$,
  $new$   and not exists(select 1 from public.project_organization_work e join public.project_organization_nodes o on o.id=e.node_id
    join public.project_organization_nodes own on own.id=w.node_id and own.parent_id=o.parent_id where e.created_at>=w.created_at and$new$,'project_org_orders_continue');
end $patch$;

do $patch$
declare body text:=pg_get_functiondef('public.project_org_management_resting(uuid,uuid,uuid)'::regprocedure);
begin
 if position('asked.created_at' in body)>0 then return; end if;
 execute pg_temp.orders_replace(body,$old$e.created_at>tried.latest$old$,
  $new$e.created_at>(select max(asked.created_at) from public.agent_missions asked
   where asked.project_id=p_project and asked.project_kind='management' and asked.project_evidence->>'organizationNodeId'=p_node::text)$new$,'project_org_management_resting');
end $patch$;

commit;
