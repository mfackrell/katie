begin;

-- Standing recovery: every stop is named, and none is a dead end.
--
-- A project covered by its owner's standing authorization returned to work by
-- itself after one kind of stop only (a management session that failed inside
-- its retry bound). In its final assessment the same project met four others,
-- none of which had a way back:
--
-- 1. EVIDENCE STOP. A management session whose evidence did not fit its input
--    limit fails before any model call, and the scheduler stops the project.
--    The standing resume skipped that state, and the scheduler would have
--    stopped the project again for the same saved mission. The server now
--    measures the evidence again with the assembler it would use (no model
--    call), and only when it fits does the resume make the transition the
--    scheduler itself makes for a failed session inside its bound: the same
--    manager is asked again and the mission under decision becomes active.
--
-- 2. THE CLOCK OF A WAITING MISSION. A lifecycle mission has a fixed window.
--    It kept running while the project was stopped, so the mission expired
--    without a single worker call and its work could no longer be commissioned.
--    A project stop now suspends that window: the resume gives the mission
--    under decision the time the stop took, never past the project deadline,
--    and records it.
--
-- 3. A CALL WHOSE OUTCOME STAYED UNKNOWN. A call left 'uncertain' keeps its
--    whole reservation charged but is never settled, and one such call makes
--    project closure impossible. Under a standing authorization, a call that
--    has no provider receipt and no ledger projection after one hour is settled
--    at its full reservation. Nothing is released and nothing is charged that
--    was not already charged. The call's receipt stays empty, because there is
--    none; the settlement and its basis are recorded as a project event.
--
-- 4. THE SAME COORDINATION ERROR TWICE. Two identical coordination errors set a
--    project to 'failed', which nothing can resume. For a covered project the
--    second error is a stop like any other: recorded with its full text and
--    retried with the same growing delay.
--
-- The resume now names the stop it acts on and records that name. A stop it
-- does not know is left alone. No allowance, ceiling, approval or reservation
-- is created or changed, and the project deadline is never moved.
--
-- One stop is set by the settlement of a call, whatever the project was doing
-- at that moment: a call that used more than it had reserved. It overwrites a
-- project its owner had paused or stopped just as it overwrites a running one,
-- and it wrote no record. That stop now records what it replaced. It is
-- resumed only when it replaced a running project. When it replaced an
-- earlier stop, that stop is put back and decided by its own rule. A project
-- its owner had paused or stopped, or one that had failed, is never started.

-- Under a standing authorization, settles the calls of a project whose provider
-- outcome has stayed unknown for an hour, at the reservation they already hold.
create or replace function public.project_settle_unknown_calls(p_project uuid)
 returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare c record; standing uuid; settled jsonb:='[]'::jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 standing:=public.project_standing_authorization(p_project);
 if standing is null then return jsonb_build_object('settled',settled); end if;
 for c in select call.id,call.reserved_tokens,call.model,call.created_at,job.mission_id
   from public.mission_calls call
   join public.mission_assignments job on job.id=call.job_id
   join public.agent_missions mission on mission.id=job.mission_id
  where mission.project_id=p_project and call.status='uncertain' and call.actual_tokens is null
   and call.provider_receipt is null and call.created_at<=now()-interval '1 hour'
   and not exists(select 1 from public.benchmark_budget_calls paid
    where paid.request_key=call.id::text or paid.legacy_mission_call_id=call.id)
  order by call.created_at,call.id
  for update of call
 loop
  -- The receipt of a call is proof of a provider response. There is none, so
  -- it stays empty; the basis of the settlement is recorded as a project event.
  update public.mission_calls set actual_tokens=c.reserved_tokens,status='completed' where id=c.id;
  update public.agent_missions set actual_tokens=actual_tokens+c.reserved_tokens where id=c.mission_id;
  insert into public.project_events(project_id,event,data) values(p_project,'unknown_call_settled',jsonb_build_object(
   'callId',c.id,'missionId',c.mission_id,'model',c.model,'reservedTokens',c.reserved_tokens,
   'unknownSince',c.created_at,'standingAuthorizationId',standing,'settlement','reservation_retained',
   'basis','The provider outcome of this call stayed unknown. It is settled at the full reservation it already held. No usage was reported and no provider receipt exists.'));
  settled:=settled||jsonb_build_array(c.id);
 end loop;
 return jsonb_build_object('settled',settled);
end $function$;
revoke all on function public.project_settle_unknown_calls(uuid) from public,anon,authenticated,service_role;
grant execute on function public.project_settle_unknown_calls(uuid) to service_role;

-- A project stop suspends the window of the mission that waits for it. Gives
-- that mission the time the stop took, bounded by the project deadline, when
-- the mission still had time left at the stop and nothing in it has failed.
create or replace function public.project_restore_mission_window(p_project uuid,p_mission uuid,p_stopped timestamptz)
 returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare p public.work_projects; m public.agent_missions; restored timestamptz;
 expired constant text:='Mission deadline reached. Inspect partial results; no new work will start.';
begin
 if p_mission is null or p_stopped is null then return null; end if;
 select * into p from public.work_projects where id=p_project;
 select * into m from public.agent_missions where id=p_mission and project_id=p_project for update;
 if p.id is null or m.id is null or m.project_kind='management' or m.deadline is null or m.deadline<=p_stopped
  or not (m.status='running' or m.status='blocked' and m.detail=expired)
  or exists(select 1 from public.mission_assignments job where job.mission_id=m.id and job.status='failed')
 then return null; end if;
 restored:=least(p.deadline,m.deadline+greatest(clock_timestamp()-p_stopped,interval '0'));
 if restored<=m.deadline and m.status='running' then return null; end if;
 if restored<=clock_timestamp() then return null; end if;
 update public.agent_missions set deadline=restored,status='running',
  detail=case when m.status='blocked' then 'Mission window restored after a project stop. Saved work is unchanged.' else detail end,
  updated_at=now() where id=m.id;
 insert into public.project_events(project_id,event,data) values(p_project,'mission_window_restored',jsonb_build_object(
  'missionId',m.id,'kind',m.project_kind,'previousDeadline',m.deadline,'deadline',restored,
  'stoppedAt',p_stopped,'previousStatus',m.status,'projectDeadline',p.deadline));
 return jsonb_build_object('missionId',m.id,'deadline',restored);
end $function$;
revoke all on function public.project_restore_mission_window(uuid,uuid,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.project_restore_mission_window(uuid,uuid,timestamptz) to service_role;

-- Two identical coordination errors end a project as 'failed'. A project that
-- is covered by a standing authorization is stopped instead, with the same
-- text, and the standing resume retries it. Changed in place at its one clause.
do $patch$
declare body text; anchor text;
begin
 body:=pg_get_functiondef('public.finish_work_project(uuid,uuid,text,jsonb)'::regprocedure);
 if position('terminal_failure:=public.project_standing_authorization(p.id) is null' in body)=0 then
  anchor:=$old$if p.repeated_errors>=1 then terminal_failure:=true;action:='block';end if;$old$;
  if (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 then raise exception 'Unexpected repeated error rule'; end if;
  body:=replace(body,anchor,$new$if p.repeated_errors>=1 then terminal_failure:=public.project_standing_authorization(p.id) is null;action:='block';end if;$new$);
  execute body;
 end if;
end $patch$;

-- The settlement of a call stops its project when the call used more than it
-- had reserved, or the recorded ceiling is passed. When the stop is set, and
-- what it stops, is unchanged; it now records what it replaced. Changed in
-- place at its one statement.
do $patch$
declare body text; anchor text;
begin
 body:=pg_get_functiondef('public.project_org_call_settlement()'::regprocedure);
 if position('''usage_stop''' in body)=0 then
  anchor:=$old$ update work_projects set status='blocked',detail='Actual provider usage exceeded reserved authority; receipt preserved for reconciliation.' where id=pid;$old$;
  if (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 then raise exception 'Unexpected usage stop statement'; end if;
  body:=replace(body,anchor,$new$ insert into project_events(project_id,event,data) select stopped.id,'usage_stop',jsonb_build_object('callId',new.id,'previousStatus',stopped.status,'previousDetail',stopped.detail,'reservedTokens',new.reserved_tokens,'actualTokens',new.actual_tokens) from work_projects stopped where stopped.id=pid and not (stopped.status='blocked' and stopped.detail is not distinct from 'Actual provider usage exceeded reserved authority; receipt preserved for reconciliation.');$new$||anchor);
  execute body;
 end if;
end $patch$;

-- Returns a blocked project that is covered by a standing authorization to
-- running, for the stops named below and no other, after a delay that doubles
-- with every round (five minutes up to one hour).
--
--  management_retry_bound  a management session failed inside its retry bound
--  management_evidence     the manager's evidence did not fit its input limit;
--                          needs p_evidence, the server's own measurement that
--                          it fits now: {"assignmentId","chars","inputLimit"}
--  coordination_error      the project worker recorded a coordination error
--  no_progress             the progress watchdog stopped the project
--  usage_over_reservation  a call used more than it had reserved; resumed only
--                          when the stop's own record shows that it replaced a
--                          running project, and only while the project stays
--                          inside its recorded ceiling
--
-- Returns null when it does not apply, the time it waits for, a request for the
-- measurement ({"attest":true,...}), or the round it started.
drop function if exists public.project_standing_resume(uuid);
create or replace function public.project_standing_resume(p_project uuid,p_evidence jsonb default null)
 returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare p public.work_projects; m public.agent_missions; standing uuid; kind text; node uuid; job uuid; target uuid;
 since timestamptz; stopped timestamptz; rounds integer; due timestamptz; note text; exposure numeric; ceiling numeric; restored jsonb;
 usage_at timestamptz; usage_before text; usage_detail text;
 uuid_text constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
 evidence_stop constant text:='Management evidence could not be prepared within its existing input limit. Saved work and unused inference authority are preserved.';
 bound_stop constant text:='Project management cannot achieve its objective within bounded retry authority';
 usage_stop constant text:='Actual provider usage exceeded reserved authority; receipt preserved for reconciliation.';
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from public.work_projects where id=p_project for update;
 if not found or p.status<>'blocked' or p.organization_version<>1 or p.deadline<=now() then return null; end if;
 select * into m from public.agent_missions where id=p.active_mission_id and project_id=p.id;

 -- What stopped the project. A stop that is not named here is not resumed.
 if p.detail=usage_stop then
  -- Set by the settlement of a call, whatever the project was doing. Its own
  -- record says what it replaced; without that record it is left alone.
  select e.created_at,e.data->>'previousStatus',e.data->>'previousDetail' into usage_at,usage_before,usage_detail from public.project_events e
   where e.project_id=p.id and e.event='usage_stop' order by e.created_at desc,e.id desc limit 1;
  if usage_before='running' or usage_before='blocked' and usage_detail is not null then kind:='usage_over_reservation'; end if;
 elsif p.detail like 'Project coordination error: %' or p.detail='Project coordination failed' then kind:='coordination_error';
 elsif p.detail like 'No new completed artifact or external execution transition for %' then kind:='no_progress';
 elsif m.id is not null and p.detail in (evidence_stop,bound_stop) then
  if m.project_kind='management' and m.status in ('blocked','stopped')
   and coalesce(m.project_evidence->>'organizationNodeId','') ~ uuid_text then
   node:=(m.project_evidence->>'organizationNodeId')::uuid;
   if exists(select 1 from public.project_organization_nodes n where n.id=node and n.project_id=p.id and n.status='active' and n.deadline>now()) then
    if p.detail=evidence_stop and public.project_management_context_preparation_failed(m.id) then kind:='management_evidence';
    elsif p.detail=bound_stop and not public.project_management_context_preparation_failed(m.id) then kind:='management_retry_bound';
    end if;
   end if;
  end if;
 end if;
 if kind is null then return null; end if;
 standing:=public.project_standing_authorization(p.id);
 if standing is null then return null; end if;

 -- When the stop began, and how many rounds this stop has had.
 if kind in ('management_evidence','management_retry_bound') then
  select coalesce(max(done.created_at),'-infinity'::timestamptz) into since from public.agent_missions done
   where done.project_id=p.id and done.project_kind='management' and done.status='completed'
    and done.project_evidence->>'organizationNodeId'=node::text;
  select count(*) into rounds from public.project_events e
   where e.project_id=p.id and e.event='standing_management_retry' and e.data->>'managerId'=node::text and e.created_at>since;
  select coalesce(max(e.created_at),p.updated_at) into stopped from public.project_events e
   where e.project_id=p.id and e.event='block';
 else
  select coalesce(max(e.created_at),'-infinity'::timestamptz) into since from public.project_events e
   where e.project_id=p.id and e.event in ('child','advance','preview','browser','retry','complete');
  select count(*) into rounds from public.project_events e
   where e.project_id=p.id and e.event='standing_project_retry' and e.data->>'kind'=kind and e.created_at>since;
  if kind='usage_over_reservation' then stopped:=usage_at;
  else
   select coalesce(max(e.created_at),p.updated_at) into stopped from public.project_events e
    where e.project_id=p.id and e.event in ('block','error');
  end if;
 end if;
 due:=stopped+least(interval '1 hour',interval '5 minutes'*power(2,least(rounds,8))::integer);
 if clock_timestamp()<due then return jsonb_build_object('waiting',true,'kind',kind,'until',due,'round',rounds+1); end if;

 if kind='usage_over_reservation' then
  select coalesce(sum(call.organization_exposure_microusd),0) into exposure from public.mission_calls call
   join public.mission_assignments call_job on call_job.id=call.job_id
   join public.agent_missions call_mission on call_mission.id=call_job.mission_id
   where call_mission.project_id=p.id;
  exposure:=exposure+(select coalesce(sum(e.exposure_microusd),0) from public.benchmark_dollar_exposures e
   join public.benchmark_budget_calls paid on paid.id=e.call_id
   join public.benchmark_budget_accounts account on account.id=paid.account_id
   where account.developer_project_id=p.id and paid.legacy_mission_call_id is null);
  select a.ceiling_microusd into ceiling from public.project_organization_authority a where a.project_id=p.id;
  if ceiling is null or exposure>ceiling then return jsonb_build_object('held',true,'kind',kind,'reason','recorded exposure is above the recorded ceiling'); end if;
  if usage_before='blocked' then
   -- The settlement replaced an earlier stop. That stop is put back and is
   -- decided by its own rule; nothing is started here.
   update public.work_projects set detail=usage_detail where id=p.id;
   insert into public.project_events(project_id,event,data) values(p.id,'usage_stop_lifted',jsonb_build_object(
    'restoredDetail',usage_detail,'usageStopAt',usage_at,'standingAuthorizationId',standing));
   return jsonb_build_object('restored',true,'kind',kind,'projectId',p.id);
  end if;
 end if;

 if kind='management_evidence' then
  select only_job.id into job from public.mission_assignments only_job where only_job.mission_id=m.id;
  if p_evidence is null then
   return jsonb_build_object('attest',true,'kind',kind,'projectId',p.id,'managerId',node,'missionId',m.id,'assignmentId',job,'round',rounds+1);
  end if;
  if jsonb_typeof(p_evidence) is distinct from 'object' or p_evidence->>'assignmentId' is distinct from job::text
   or coalesce(p_evidence->>'chars','') !~ '^[1-9][0-9]{0,8}$' or coalesce(p_evidence->>'inputLimit','') !~ '^[1-9][0-9]{0,8}$'
   or (p_evidence->>'chars')::bigint>(p_evidence->>'inputLimit')::bigint
  then return jsonb_build_object('held',true,'kind',kind,'reason','the evidence was not measured to fit its input limit'); end if;
 end if;

 -- The mission whose window the stop suspended: the lifecycle mission that is
 -- active, or the one the active management session is deciding about.
 target:=case when m.id is null then null
  when m.project_kind<>'management' then m.id
  when coalesce(m.project_evidence->>'previousMissionId','') ~ uuid_text then (m.project_evidence->>'previousMissionId')::uuid end;
 restored:=public.project_restore_mission_window(p.id,target,stopped);

 if kind in ('management_evidence','management_retry_bound') then
  note:='Project management is being retried on the owner''s standing authorization. Saved work and all usage records are retained.';
  insert into public.project_events(project_id,event,data) values(p.id,'standing_management_retry',jsonb_build_object(
   'kind',kind,'managerId',node,'missionId',m.id,'round',rounds+1,'standingAuthorizationId',standing,
   'blockedAt',stopped,'blockedDetail',p.detail,'missionDetail',m.detail,'evidence',p_evidence,'missionWindow',restored));
 else
  note:='The project is being continued on the owner''s standing authorization. Saved work and all usage records are retained.';
  insert into public.project_events(project_id,event,data) values(p.id,'standing_project_retry',jsonb_build_object(
   'kind',kind,'round',rounds+1,'standingAuthorizationId',standing,'blockedAt',stopped,'blockedDetail',p.detail,
   'activeMissionId',p.active_mission_id,'missionWindow',restored));
 end if;
 if kind='management_evidence' then
  -- The scheduler's own transition for a failed session inside its bound: the
  -- same manager decides again, about the mission the failed session was for.
  update public.project_organization_nodes set decision_needed=true where id=node;
  update public.work_projects set active_mission_id=target where id=p.id;
 end if;
 -- A stop is not execution inactivity: the progress watchdog starts again.
 update public.work_projects set status='running',failures=0,lease=null,lease_until=null,
  progress_signature=null,progress_since=null,detail=note,updated_at=now() where id=p.id;
 perform public.project_publish(p.id,note);
 return jsonb_build_object('resumed',true,'projectId',p.id,'kind',kind,'managerId',node,'round',rounds+1,'standingAuthorizationId',standing);
end $function$;
revoke all on function public.project_standing_resume(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.project_standing_resume(uuid,jsonb) to service_role;

-- One call per scheduler pass. Settles calls whose outcome stayed unknown, then
-- offers every blocked covered project to project_standing_resume, which alone
-- decides. Returns the rounds it started and the measurements it needs first.
create or replace function public.project_standing_resume_due()
 returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare candidate uuid; result jsonb; resumed jsonb:='[]'::jsonb; attest jsonb:='[]'::jsonb; settled jsonb:='[]'::jsonb;
begin
 for candidate in select distinct w.id from public.work_projects w
   join public.agent_missions mission on mission.project_id=w.id
   join public.mission_assignments job on job.mission_id=mission.id
   join public.mission_calls call on call.job_id=job.id
  where w.organization_version=1 and w.status not in ('completed','stopped','failed')
   and call.status='uncertain' and call.created_at<=now()-interval '1 hour'
 loop
  result:=public.project_settle_unknown_calls(candidate);
  settled:=settled||coalesce(result->'settled','[]'::jsonb);
 end loop;
 for candidate in select w.id from public.work_projects w
  where w.status='blocked' and w.organization_version=1 and w.deadline>now()
   and public.project_standing_authorization(w.id) is not null
  order by w.updated_at,w.id
 loop
  result:=public.project_standing_resume(candidate,null);
  if result->>'resumed'='true' then resumed:=resumed||jsonb_build_array(result);
  elsif result->>'attest'='true' then attest:=attest||jsonb_build_array(result); end if;
 end loop;
 return jsonb_build_object('resumed',resumed,'attest',attest,'settled',settled);
end $function$;
revoke all on function public.project_standing_resume_due() from public,anon,authenticated,service_role;
grant execute on function public.project_standing_resume_due() to service_role;

-- project_standing_resume has a new signature; the API layer reads it again.
notify pgrst, 'reload schema';

commit;
