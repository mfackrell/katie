begin;

-- One assignment that cannot be admitted must not stop the queue.
--
-- The claim takes the oldest ready assignment of all missions and sets it
-- running. For a project organization that update is where the assignment is
-- admitted against its contract, and a refusal is raised there: the contract
-- or the worker's time has run out, the estimate no longer fits the window,
-- the contract has no assignment left. The refusal ended the whole claim. The
-- same assignment was the oldest candidate again on the next pass, so no
-- assignment of any mission, project or conversation was claimed until its
-- project stopped, and an assignment claimed earlier in the same pass lost its
-- lease without having run.
--
-- A refusal now ends the claim of that one assignment only. Every admission
-- rule is unchanged and the assignment is not admitted: it stays queued, is
-- offered again later, the refusal is recorded for its project, and the claim
-- continues with the next ready assignment.

-- Sets a refused assignment aside for five minutes and records why. Returns
-- whether the assignment was set aside (only then may the claim continue).
create or replace function public.mission_claim_refused(p_job uuid,p_reason text)
 returns boolean language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare j public.mission_assignments; m public.agent_missions; reason text:=left(coalesce(nullif(p_reason,''),'unknown'),400);
begin
 begin
  update public.mission_assignments set available_at=clock_timestamp()+interval '5 minutes'
   where id=p_job and status in ('queued','waiting_external') returning * into j;
 exception when others then return false;
 end;
 if j.id is null then return false; end if;
 select * into m from public.agent_missions where id=j.mission_id;
 if m.project_id is not null and not exists(select 1 from public.project_events e where e.project_id=m.project_id
   and e.event='assignment_admission_refused' and e.data->>'assignmentId'=j.id::text and e.data->>'reason'=reason
   and e.created_at>clock_timestamp()-interval '1 hour') then
  insert into public.project_events(project_id,event,data) values(m.project_id,'assignment_admission_refused',jsonb_build_object(
   'assignmentId',j.id,'missionId',m.id,'role',j.role,'reason',reason,'offeredAgainAt',j.available_at));
 end if;
 raise warning 'Mission assignment % was not admitted and is offered again later: %',j.id,reason;
 return true;
end $function$;
revoke all on function public.mission_claim_refused(uuid,text) from public,anon,authenticated;
grant execute on function public.mission_claim_refused(uuid,text) to service_role;

-- Both claim functions end with the same two statements. Changed in place at
-- exactly those statements; a function that does not end that way is left
-- unchanged and the migration stops.
do $patch$
declare item record; body text; head text; tail text;
begin
 head:=$old$ update mission_assignments set status='running',attempts=case when status='waiting_external' then attempts else attempts+1 end,$old$;
 tail:=$old$ return jsonb_build_object('job',to_jsonb(j),'mission',to_jsonb(m)||jsonb_build_object('deadline',benchmark_effective_mission_deadline(m.id)));$old$;
 for item in select * from (values
   ('public.claim_mission_work_release_epoch(text,bigint,text)','public.claim_mission_work_release_epoch(p_release,p_epoch,p_deployment)'),
   ('public.claim_mission_work_release(text)','public.claim_mission_work_release(p_release)')) as claim(signature,again)
 loop
  body:=pg_get_functiondef(item.signature::regprocedure);
  if position('public.mission_claim_refused(' in body)>0 then continue; end if;
  if (length(body)-length(replace(body,head,'')))/length(head)<>1 or (length(body)-length(replace(body,tail,'')))/length(tail)<>1
   or position(head in body)>position(tail in body) then raise exception 'Unexpected claim statements in %',item.signature; end if;
  body:=replace(body,head,' begin'||E'\n'||head);
  body:=replace(body,tail,tail||E'\n'
   ||' exception when others then'||E'\n'
   ||'  -- The assignment was refused, not the queue: set it aside and claim the next one.'||E'\n'
   ||'  if public.mission_claim_refused(j.id,sqlerrm) then return '||item.again||'; end if;'||E'\n'
   ||'  return null;'||E'\n'
   ||' end;');
  execute body;
 end loop;
end $patch$;

commit;
