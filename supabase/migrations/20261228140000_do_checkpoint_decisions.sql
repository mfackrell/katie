-- Use the existing application decision route and its normal fallback.
-- No new entry points, permissions, payment paths, or automatic acceptances.
CREATE OR REPLACE FUNCTION public.project_org_application_commands(p_node uuid, p_mission uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 select coalesce(public.project_org_opening_commands(n.id),public.project_org_commissioning_commands(n.id,p_mission),
  (select jsonb_build_array(
    jsonb_build_object('action','evaluate_package','packageId',w.id,'assignmentId',dev.id,
     'accepted',false,'checks','[]'::jsonb,'findings',qa.result->'findings'),
    jsonb_build_object('action','repair_package','packageId',w.id))
   from public.project_work_packages w
   join lateral (select a.* from public.project_work_package_attempts a where a.package_id=w.id order by attempt desc limit 1) a on true
   join public.agent_missions m on m.id=a.mission_id and m.project_id=p.id and m.project_kind='development'
   join public.mission_assignments dev on dev.mission_id=m.id and dev.job_key='implement' and dev.role='development'
   join public.project_organization_assignments dbind on dbind.assignment_id=dev.id and dbind.node_id=w.worker_id
   join public.mission_assignments qa on qa.mission_id=m.id and qa.job_key='review_again' and qa.role='review'
   join public.project_organization_assignments qbind on qbind.assignment_id=qa.id and qbind.node_id=w.reviewer_id
   where w.project_id=p.id and w.manager_id=n.id and w.scope_hash=p.approved_hash and p.approved_hash=p.approval_hash
    and p.phase='development' and p.status='running' and w.status='review' and m.id=p_mission and m.status='blocked'
    and p.cycles<p.max_cycles and a.attempt<public.project_org_package_completion_limit(p.id,'developmentAttempts',w.max_attempts)
    and w.deadline>now() and p.deadline>now() and not public.project_provider_mode(p.id)
    and public.project_standing_authorization(p.id) is not null and not public.project_provider_request_pending(p.id)
    and exists(select 1 from public.mission_assignments rev where rev.mission_id=m.id and rev.job_key='revision' and rev.role='revise' and rev.status='completed')
    and exists(select 1 from public.mission_assignments first_review where first_review.mission_id=m.id and first_review.job_key='review'
       and first_review.role='review' and first_review.result->>'verdict'='changes_requested')
    and w.findings is distinct from qa.result->'findings'
    and dev.status='completed' and qa.status='completed' and dev.agent_id<>qa.agent_id
    and qa.result->>'verdict'='changes_requested' and nullif(btrim(qa.result->>'clarification'),'') is null
    and jsonb_typeof(qa.result->'findings')='array' and qa.result->'findings'<>'[]'::jsonb
    and not exists(select 1 from jsonb_array_elements(case when jsonb_typeof(qa.result->'findings')='array'
        then qa.result->'findings' else '[]'::jsonb end) f where jsonb_typeof(f)<>'string' or btrim(f#>>'{}')='')
    and not exists(select 1 from public.mission_assignments outstanding where outstanding.mission_id=m.id and outstanding.status<>'completed')
    and not exists(select 1 from public.project_work_packages other where other.project_id=p.id and other.manager_id=n.id
        and other.status='review' and other.id<>w.id)
    and not exists(select 1 from public.project_organization_exceptions x where x.project_id=p.id and x.status='open' and x.reason<>'routine')
    and not exists(select 1 from public.project_organization_work x where x.project_id=p.id and x.status in ('queued','running'))),
  case when n.decision_needed and (p.phase in ('research','specification')
     or p.phase='development' and not exists(select 1 from public.project_work_packages w where w.project_id=p.id and w.scope_hash=p.approved_hash))
    and (p_mission is null or exists(select 1 from public.agent_missions m where m.id=p_mission and m.status in ('completed','running')))
    and not exists(select 1 from public.project_org_attention_detail(p_mission) back where back.manager_id=n.id)
    and exists(select 1 from (select coalesce(max(e.created_at),'-infinity') as began from public.project_events e where e.project_id=p.id
       and e.event in ('advance','package_decision_requested','resume','note','context','amend','answer','approve')) step
      cross join lateral (select s.status,s.created_at from public.agent_missions s where s.project_id=p.id and s.project_kind='management' and s.created_at>step.began
       and s.project_evidence->>'organizationNodeId'=n.id::text and s.project_evidence->>'previousMissionId' is not distinct from p_mission::text
       and s.status in ('completed','blocked','stopped') and s.project_evidence->>'decidedBy' is null order by s.created_at desc,s.id limit 1) heard
      where (heard.status<>'completed' and p.phase<>'development' or exists(select 1 from public.agent_missions own join public.project_organization_nodes w on w.parent_id=n.id
         and w.id::text=own.project_evidence->>'organizationNodeId' where own.project_id=p.id and own.project_kind='organization_work'
         and own.project_evidence->>'previousMissionId' is not distinct from p_mission::text and own.created_at>step.began and own.created_at<heard.created_at))
       and not exists(select 1 from public.project_organization_exceptions e where e.project_id=p.id and e.owner_id=n.id and e.status='open'
        and (e.reason='routine' or e.created_at>heard.created_at)))
   then coalesce((select jsonb_agg(jsonb_build_object('action','escalate','exceptionId',e.id) order by e.created_at,e.id) from (
      select x.id,x.created_at from public.project_organization_exceptions x where x.project_id=p.id and x.owner_id=n.id and x.status='open'
       and x.reason<>'routine' order by x.created_at,x.id limit 15) e),'[]'::jsonb)||'[{"action":"ready"}]'::jsonb end)
 from public.project_organization_nodes n join public.work_projects p on p.id=n.project_id
 where n.id=p_node and n.kind<>'worker' and n.status='active' and public.project_usage_metered(p.id)
  and not exists(select 1 from public.project_coding_capacity_authority c where c.project_id=p.id)
  and not exists(select 1 from public.project_events refused where refused.project_id=p.id and refused.event='application_decision_refused'
   and refused.data->>'managerId'=n.id::text and refused.data->>'previousMissionId' is not distinct from p_mission::text
   and not exists(select 1 from public.project_events later where later.project_id=p.id and later.created_at>refused.created_at
    and later.event in ('standing_project_retry','standing_management_retry','resume','note','context','amend','answer','approve','advance')))
$function$
;
CREATE OR REPLACE FUNCTION public.project_org_application_decision(p_job uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare m public.agent_missions; node uuid; previous uuid; commands jsonb; facts jsonb; refusal text; held constant uuid:=gen_random_uuid(); opening boolean; asked boolean;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select x.* into m from public.agent_missions x join public.mission_assignments j on j.mission_id=x.id
  where j.id=p_job and j.status='queued' and j.lease is null and x.status='running' and x.project_kind='management';
 if m.id is null then return false; end if;
 node:=(m.project_evidence->>'organizationNodeId')::uuid; previous:=(m.project_evidence->>'previousMissionId')::uuid;
 commands:=public.project_org_application_commands(node,previous);
 if commands is null then return false; end if;
 opening:=public.project_org_opening_commands(node) is not null;
 select n.decision_needed into asked from public.project_organization_nodes n where n.id=node;
 facts:=jsonb_build_object('missionId',m.id,'managerId',node,'previousMissionId',previous,'assignmentId',p_job,'reason',case
   when commands->0->>'action'='evaluate_package' then 'final independent review requires repair of the current attempt'
   when opening then public.project_org_plan_gap(node)
   when commands->0->>'action'='authorize_assignment' then 'saved work was ready to be commissioned'
   else 'the manager was heard about this step and nothing new waits for its decision' end,
  'actions',(select jsonb_agg(c->>'action') from jsonb_array_elements(commands) c),'paidInference',0);
 begin
  update public.mission_assignments set status='running',attempts=attempts+1,lease=held,lease_until=now()+interval '5 minutes',heartbeat_at=now() where id=p_job;
  perform public.project_org_decide(p_job,held,commands);
  if commands->0->>'action'='authorize_assignment' and public.project_org_commissioning_commands(node,previous) is not null
   or public.project_org_opening_commands(node) is not null then raise exception 'The decision left open what it was made for'; end if;
 exception when others then
  get stacked diagnostics refusal=message_text;
  insert into public.project_events(project_id,event,data) values(m.project_id,'application_decision_refused',facts||jsonb_build_object('refusal',left(refusal,1000)));
  return false;
 end;
 update public.agent_missions set project_evidence=project_evidence||'{"decidedBy":"application"}'::jsonb where id=m.id;
 insert into public.project_events(project_id,event,data) values(m.project_id,'application_decision',facts);
 -- An opening or a contract answers nothing else: the result of its own analysis, or a question, for which the manager was to
 -- be asked and that came after its own last session still waits for it.
 if asked and (opening or commands->0->>'action'='authorize_assignment') then
  update public.project_organization_nodes n set decision_needed=true
   from (select coalesce(max(s.created_at),'-infinity') as heard from public.agent_missions s where s.project_id=m.project_id and s.project_kind='management'
     and s.project_evidence->>'organizationNodeId'=node::text and s.project_evidence->>'decidedBy' is null) last
   where n.id=node and (exists(select 1 from public.agent_missions own join public.project_organization_nodes w on w.parent_id=node and w.id::text=own.project_evidence->>'organizationNodeId'
      where own.project_id=m.project_id and own.project_kind='organization_work' and own.status in ('completed','blocked','stopped') and own.created_at>last.heard)
    or exists(select 1 from public.project_organization_exceptions e where e.project_id=m.project_id and e.owner_id=node and e.status='open' and e.created_at>last.heard));
 end if;
 return true;
end $function$
;
CREATE OR REPLACE FUNCTION public.project_standing_resume(p_project uuid, p_evidence jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare p public.work_projects; m public.agent_missions; standing uuid; kind text; node uuid; job uuid; target uuid;
 since timestamptz; stopped timestamptz; rounds integer; due timestamptz; note text; exposure numeric; ceiling numeric; restored jsonb;
 usage_at timestamptz; usage_before text; usage_detail text; named_state text; named_changed boolean:=false; refused_figure boolean:=false; named_record jsonb;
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
 elsif public.project_org_named_stop_kind(p.detail)='start_capacity' then kind:='start_capacity';
 elsif p.detail like 'Project coordination error: %' or p.detail='Project coordination failed' then kind:='coordination_error';
 elsif p.detail like 'No new completed artifact or external execution transition for %' then kind:='no_progress';
 elsif public.project_org_named_stop_kind(p.detail) is not null then kind:=public.project_org_named_stop_kind(p.detail);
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
 if public.project_org_refused_plan(p.id) is not null or kind is null and p.phase='specification' and p.approved_hash is null
  and p.active_mission_id is null and public.project_usage_metered(p.id) then kind:='plan_refused'; end if;
 if kind is null then return null; end if;
 standing:=public.project_standing_authorization(p.id);
 if standing is null then return null; end if;

 -- When the stop began, and how many rounds this stop has had.
 if kind in ('management_evidence','management_retry_bound') then
  select coalesce(max(done.created_at),'-infinity'::timestamptz) into since from public.agent_missions done
   where done.project_id=p.id and done.project_kind='management' and done.status='completed'
    and done.project_evidence->>'organizationNodeId'=node::text;
  -- A clock tick is not evidence that an unchanged DB rejection can succeed.
  if kind='management_retry_bound' and m.detail like 'Mission state operation failed:%"code":"P0001"%'
    and m.project_evidence->>'stateBefore' is not null
    and m.project_evidence->>'stateBefore'=public.project_org_management_state(p.id,(m.project_evidence->>'previousMissionId')::uuid)
    and exists(select 1 from public.agent_missions prior
     where prior.project_id=p.id and prior.project_kind='management' and prior.status='blocked'
       and prior.created_at>since and prior.created_at<m.created_at and prior.detail=m.detail
       and prior.project_evidence->>'organizationNodeId'=node::text
       and prior.project_evidence->>'stateBefore'=m.project_evidence->>'stateBefore'
       and prior.project_evidence->>'previousMissionId' is not distinct from m.project_evidence->>'previousMissionId'
       and not exists(select 1 from public.project_events e where e.project_id=p.id and e.created_at>=prior.created_at
        and e.event in ('advance','resume','note','context','amend','answer','approve','package_decision_requested')))
    and public.project_org_application_commands(node,(m.project_evidence->>'previousMissionId')::uuid) is null then
    if not exists(select 1 from public.project_events e where e.project_id=p.id and e.event='management_retry_held'
       and e.data->>'missionId'=m.id::text) then
      insert into public.project_events(project_id,event,data) values(p.id,'management_retry_held',
       jsonb_build_object('missionId',m.id,'managerId',node,'reason',m.detail,'state',m.project_evidence->>'stateBefore'));
      update public.work_projects set impediment=coalesce(impediment,'{}'::jsonb)||jsonb_build_object(
       'impediment',m.detail,'minimumAction','Correct the repeated database rejection and resume the saved checkpoint, or supply changed evidence.') where id=p.id;
    end if;
    return jsonb_build_object('waiting',true,'kind','unchanged_management_rejection','missionId',m.id);
  end if;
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
 if public.project_org_named_stop_kind(p.detail)=kind then
  -- The state the stop was recorded at. A stop recorded before this state was
  -- kept is decided once more under the current rules.
  select e.data->>'managementState' into named_state from public.project_events e where e.project_id=p.id and e.event='block'
   order by e.created_at desc,e.id desc limit 1;
  named_changed:=named_state is null
   or named_state is distinct from public.project_org_management_state(p.id,public.project_org_lifecycle_mission(p.id));
  if kind='repair_unavailable' and not named_changed then
   -- An unavailable bounded repair of a package also resumes when the limit that stopped it has changed.
   select e.data into named_record from public.project_events e where e.project_id=p.id and e.event='package_repair_unavailable'
    order by e.created_at desc,e.id desc limit 1;
   named_changed:=coalesce(named_record->>'packageId','') ~ uuid_text
    and (public.project_org_package_repair_availability((named_record->>'packageId')::uuid)->>'limit') is distinct from named_record->>'limit';
  end if;
  if kind='lifecycle_job_failed' and not named_changed and public.project_usage_metered(p.id) then
   -- A job that was only refused for a recorded figure still has its one rerun.
   refused_figure:=exists(select 1 from public.mission_assignments j where j.mission_id=public.project_org_lifecycle_mission(p.id) and j.status='failed'
    and j.result->'admissionDenied'='true'::jsonb and jsonb_typeof(j.result->'requestedTokens')='number' and jsonb_typeof(j.result->'remainingTokens')='number'
    and not exists(select 1 from public.project_events e where e.project_id=p.id and e.event='worker_resource_amended'
     and e.data->>'kind'='lifecycle-rerun-v1' and e.data->>'assignmentId'=j.id::text));
  end if;
  if kind not in ('management_unchanged','start_capacity') and not named_changed and not refused_figure then
   return jsonb_build_object('waiting',true,'kind',kind,'reason','This stop resumes when its recorded project state changes.');
  end if;
 end if;
 due:=stopped+least(interval '1 hour',interval '5 minutes'*power(2,least(rounds,8))::integer);
 if clock_timestamp()<due and not named_changed then return jsonb_build_object('waiting',true,'kind',kind,'until',due,'round',rounds+1); end if;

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
  if ceiling is null or (exposure>ceiling and not public.project_usage_metered(p.id)) then return jsonb_build_object('held',true,'kind',kind,'reason','recorded exposure is above the recorded ceiling'); end if;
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

 if kind='start_capacity' then
  -- The size of a start changes only with the start, its limits or the build that composes it. The server measures the
  -- start, or before approval the plan, with the code that composes it. The database measures its own part of the start.
  declare measured jsonb; server jsonb; capacity_key text; reason text; last_hold jsonb; held_until timestamptz;
  begin
   if p_evidence is null then
    select max(e.created_at)+interval '1 hour' into held_until from public.project_events e
     where e.project_id=p.id and e.event='standing_project_hold' and e.data->>'kind'=kind and e.created_at>since;
    if held_until>clock_timestamp() then
     return jsonb_build_object('waiting',true,'kind',kind,'until',held_until,'reason','This start was measured within the last hour and is held.');
    end if;
    return jsonb_build_object('attest',true,'kind',kind,'projectId',p.id,'phase',p.phase,'milestoneIndex',p.milestone_index,
     'activeMissionId',p.active_mission_id,'round',rounds+1);
   end if;
   server:=nullif(p_evidence->'server','null'::jsonb);
   if p_evidence->>'phase' is distinct from p.phase
    or coalesce(p_evidence->>'build','') !~ '^[0-9a-f]{40}$' or coalesce(jsonb_typeof(server),'object')<>'object'
    or coalesce(jsonb_typeof(p_evidence->'objective'),'null') not in ('null','string')
    or jsonb_typeof(p_evidence->'objective')='string' and p.phase not in ('research','specification','development','assessment')
   then reason:='the measurement is not for this stop';
   else
    if jsonb_typeof(p_evidence->'objective')='string' then
     measured:=public.project_start_measure(p.id,p.phase,p_evidence->>'objective',p_evidence->'evidence');
    end if;
    -- A start that only the project worker can compose has no measurement here. Its build stands for it: one try each.
    if server is not null and server->'fits' is distinct from 'true'::jsonb or measured is not null and measured->'fits' is distinct from 'true'::jsonb
    then reason:='the start does not fit its limits'; end if;
   end if;
   -- The same sizes under the same limits from the same build are the same measurement, whenever it was made.
   capacity_key:=encode(sha256(convert_to(public.project_canonical(jsonb_build_object('phase',p.phase,'milestoneIndex',p.milestone_index,
    'build',p_evidence->'build','server',server,'measured',measured)),'UTF8')),'hex');
   if reason is null and exists(select 1 from public.project_events e where e.project_id=p.id and e.event='standing_project_retry'
     and e.data->>'kind'=kind and e.created_at>since and e.data->'evidence'->>'key'=capacity_key)
   then reason:='this measurement was already tried and the start stopped again'; end if;
   if reason is not null then
    select e.data into last_hold from public.project_events e where e.project_id=p.id and e.event='standing_project_hold'
     and e.data->>'kind'=kind and e.created_at>since order by e.created_at desc,e.id desc limit 1;
    insert into public.project_events(project_id,event,data) values(p.id,'standing_project_hold',jsonb_build_object('kind',kind,'key',capacity_key,
     'reason',reason,'unchanged',last_hold->>'key' is not distinct from capacity_key,'blockedAt',stopped,'blockedDetail',p.detail,
     'standingAuthorizationId',standing,'server',server,'measured',measured,'build',p_evidence->'build'));
    return jsonb_build_object('held',true,'kind',kind,'reason',reason,'key',capacity_key);
   end if;
   p_evidence:=(p_evidence-'objective'-'evidence')||jsonb_build_object('measured',measured,'key',capacity_key);
  end;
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
   'activeMissionId',p.active_mission_id,'missionWindow',restored)||case when kind='start_capacity' then jsonb_build_object('evidence',p_evidence) else '{}'::jsonb end);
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
end $function$
;
