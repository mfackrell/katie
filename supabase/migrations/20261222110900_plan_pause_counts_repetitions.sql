begin;
-- The pause between two versions of a plan grows with every version that ended, up to an hour. It is meant to space
-- repetitions, but it counted everything: after five versions that were interrupted before anybody read them, the first
-- version that a review refused with new findings waited an hour as well.
--
-- Now only the like of it counts. A refusal by the review counts the refusals before it. A version that ended in any
-- other way counts from the last refused one on. Two in a row are still followed at once, the third waits five minutes,
-- and what the owner says still starts the count again. The number of the round that is recorded stays as it was.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_revise_plan(uuid,uuid,text)'::regprocedure); r record;
begin
 for r in select * from (values
  ($old$round integer; pause interval;$old$,$new$round integer; repeats integer; pause interval;$new$),
  ($old$ if round>2 then pause:=least(interval '1 hour',interval '5 minutes'*power(2,least(round-3,8))::integer); end if;
$old$,$new$ select count(*)+1 into repeats from public.project_runs r where r.project_id=p.id and (r.outcome->>'planEndedAt')::timestamptz>greatest(
   (select max(e.created_at) from public.project_events e where e.project_id=p.id and e.event in ('resume','note','context','amend','answer','approve')),
   case when reason<>'plan_refused' then (select max((f.outcome->>'planEndedAt')::timestamptz) from public.project_runs f
     where f.project_id=p.id and f.outcome->>'reason'='plan_refused') end,'-infinity'::timestamptz)
  and (reason<>'plan_refused' or r.outcome->>'reason'='plan_refused');
 if repeats>2 then pause:=least(interval '1 hour',interval '5 minutes'*power(2,least(repeats-3,8))::integer); end if;
$new$)) v(old,new) loop
  if position(r.new in body)>0 then continue; end if;
  if (length(body)-length(replace(body,r.old,'')))/length(r.old)<>1 then
   raise exception 'Unexpected definition of project_org_revise_plan'; end if;
  body:=replace(body,r.old,r.new);
 end loop;
 execute body;
end $patch$;
commit;
