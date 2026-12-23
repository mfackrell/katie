begin;
-- A step of a project whose usage is recorded and no limit thinks before it writes: its request has room for the thought
-- beside the text (thinkingCapacity in lib/missions/request-budget.ts). A long plan then needs more than the four minutes
-- that a lease of six leaves for the whole step, with the reading of the repository and a second provider among them.
--
-- The lease of such a step is twelve minutes, and a call it reserves does not make that shorter. Every other step keeps
-- its six, and so does the assignment that waits for a coding run: it asks no model. A server from before this release
-- ends its steps after four minutes as it did.
do $patch$
declare body text; r record;
begin
 for r in select * from (values
  ('public.claim_mission_work_release_epoch(text,bigint,text)',
   $old$lease_until=clock_timestamp()+interval '6 minutes'$old$,
   $new$lease_until=clock_timestamp()+case when j.role<>'development' and public.project_usage_metered((select thinking.project_id from agent_missions thinking where thinking.id=j.mission_id)) then interval '12 minutes' else interval '6 minutes' end$new$),
  ('public.try_reserve_mission_capacity(uuid,uuid,uuid,text,integer,boolean)',
   $old$lease_until=now()+interval '6 minutes'$old$,
   $new$lease_until=greatest(lease_until,now()+interval '6 minutes')$new$)) v(signature,old,new) loop
  body:=pg_get_functiondef(r.signature::regprocedure);
  if position(r.new in body)>0 then continue; end if;
  if (length(body)-length(replace(body,r.old,'')))/length(r.old)<>1 then
   raise exception 'Unexpected definition of %',r.signature; end if;
  execute replace(body,r.old,r.new);
 end loop;
end $patch$;
commit;
