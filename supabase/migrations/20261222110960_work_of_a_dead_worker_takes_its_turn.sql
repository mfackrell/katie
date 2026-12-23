begin;
-- Work is taken in the order in which it became due (20261222110950). Work whose worker died kept its earlier due time: it was
-- always the first again, and three coding runs whose look dies every time took every place from all other projects.
--
-- Work whose worker died is due again from then on, behind the work that became due before.
do $patch$
declare f text; body text;
 old constant text:='lease=null,lease_until=null,detail=''Worker lease expired; prior model-call reservation remains charged.''';
 new constant text:='lease=null,lease_until=null,available_at=now(),detail=''Worker lease expired; prior model-call reservation remains charged.''';
begin
 foreach f in array array['public.claim_mission_work_release(text)','public.claim_mission_work_release_epoch(text,bigint,text)'] loop
  body:=pg_get_functiondef(f::regprocedure);
  if position(new in body)>0 then continue; end if;
  if (length(body)-length(replace(body,old,'')))/length(old)<>1 then raise exception 'Unexpected definition of %',f; end if;
  execute replace(body,old,new);
 end loop;
end $patch$;
commit;
