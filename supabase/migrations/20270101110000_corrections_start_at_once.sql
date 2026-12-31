begin;

-- A correction starts at once.
--
-- commit_mission_work lets every assignment that goes back to the queue wait a minute. That is right after a provider or a
-- connection failed, and for work that waits for something outside. An answer that did not have the required form failed
-- nothing outside: its correction was only waiting. The mission worker names that case (correctAtOnce in the saved result,
-- lib/missions/worker.ts), and the assignment is due now. Attempts, leases, claims and every limit stay as they are.
do $patch$
declare body text:=pg_get_functiondef('public.commit_mission_work(uuid,uuid,jsonb,jsonb,text,text,text)'::regprocedure);
 old constant text:=$old$lease_until=null,available_at=now()+interval '1 minute',updated_at=now() where id=j.id;$old$;
begin
 if position('correctAtOnce' in body)>0 then return; end if;
 if (length(body)-length(replace(body,old,'')))/length(old)<>1 then raise exception 'Unexpected definition of commit_mission_work'; end if;
 execute replace(body,old,$new$lease_until=null,available_at=case when p_status='queued' and p_result->'correctAtOnce'='true'::jsonb then now() else now()+interval '1 minute' end,updated_at=now() where id=j.id;$new$);
end $patch$;

notify pgrst, 'reload schema';
commit;
