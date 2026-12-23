begin;
-- The mission worker takes at most three pieces of work every minute, the oldest first. An open coding run is looked at
-- every other minute for hours, and its assignment is older than the later steps of every other project. Since the coding
-- runs of several projects can be open at the same time, six of them took every place: no other project went on.
--
-- Work is now taken in the order in which it became due. Work that became due at the same moment is taken as before.
do $patch$
declare f text; body text;
 old constant text:='order by a.created_at,a.job_key limit 1 for update of a skip locked;';
 new constant text:='order by a.available_at,a.created_at,a.job_key limit 1 for update of a skip locked;';
begin
 foreach f in array array['public.claim_mission_work_release(text)','public.claim_mission_work_release_epoch(text,bigint,text)'] loop
  body:=pg_get_functiondef(f::regprocedure);
  if position(new in body)>0 then continue; end if;
  if (length(body)-length(replace(body,old,'')))/length(old)<>1 then raise exception 'Unexpected definition of %',f; end if;
  execute replace(body,old,new);
 end loop;
end $patch$;
commit;
