-- The release this change patches, as the negative-outcome scenarios execute it: the tables and functions that
-- the scheduler, management decisions, package and contract commands, the claim and admission of an assignment, the
-- admission of a model call with the capacity it measures, the finish and resume functions and the owner's project
-- controls run for these scenarios, exactly as the production migrations through
-- 20261220060000_standing_project_authorization define them. Captured from a database built by those migrations;
-- no rows, no grants. Three kinds of objects are left out: conversation tables, foreign keys to tables outside this
-- set, and triggers whose functions are outside it, among them the package, native-ledger and projection checks of a
-- model call, which pass every lifecycle call these scenarios make. The one branch of the owner's project controls
-- that reads a conversation is kept as defined; these scenarios never reach it. Five functions are stand-ins, marked
-- where they are defined: two release definitions without their conversation check, the status post, and two
-- recoveries that return their release answer for every state these scenarios build and refuse any other. The
-- functions these definitions name but the scenarios never call refuse to run.
-- Regenerate it only from a database built by the migrations it names.
set check_function_bodies = off;

-- Functions, exactly as the release defines them.
CREATE OR REPLACE FUNCTION public.active_managed_work(p_agent uuid, p_exclude uuid DEFAULT NULL::uuid)
 RETURNS bigint
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
 select (select count(*) from agent_tasks t where t.agent_id=p_agent and t.id is distinct from p_exclude and t.status in ('running','pending','dispatching','submitted'))
 + (select count(*) from mission_assignments j join agent_missions m on m.id=j.mission_id where j.agent_id=p_agent and j.id is distinct from p_exclude and j.status='running' and j.lease_until>now() and m.status in ('running','awaiting_approval')
 and not exists(select 1 from agent_tasks t where t.id=j.id and t.status in ('running','pending','dispatching','submitted')));
$function$;

CREATE OR REPLACE FUNCTION public.benchmark_bind_full_project_mission()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare b public.benchmark_full_project_bindings; a public.benchmark_budget_accounts;
begin
 if new.project_id is null then return new;end if;
 select * into b from public.benchmark_full_project_bindings where project_id=new.project_id;
 if not found then return new;end if;
 insert into public.benchmark_mission_bindings(mission_id,account_id,experiment_id,baseline_sha)
 values(new.id,b.account_id,(select experiment_id from public.benchmark_budget_accounts where id=b.account_id),b.baseline_sha)
 on conflict(mission_id) do nothing;
 select * into a from public.benchmark_budget_accounts where id=b.account_id;
 if not exists(select 1 from public.benchmark_mission_bindings where mission_id=new.id
   and account_id=b.account_id and experiment_id=a.experiment_id and baseline_sha=b.baseline_sha) then
  raise exception 'Full project mission accounting binding conflict';
 end if;
 return new;
end $function$;

CREATE OR REPLACE FUNCTION public.benchmark_effective_mission_allowance(p_mission uuid, p_continuation uuid)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
 select coalesce((developer_current_mission_authority(p_mission)->'developer_authority'->'limits'->>
  case when (select project_kind from agent_missions where id=p_mission)='assessment' then 'assessmentTokens' else 'developmentTokens' end)::bigint,
  benchmark_effective_mission_allowance_benchmark(p_mission,p_continuation))
$function$;

CREATE OR REPLACE FUNCTION public.benchmark_effective_mission_allowance_benchmark(p_mission uuid, p_continuation uuid)
 RETURNS bigint
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
 select coalesce((select a.development_limit from benchmark_development_resource_amendments a
 join benchmark_full_continuations c on c.id=a.continuation_id
 where a.mission_id=m.id and a.continuation_id=p_continuation and a.deadline=c.deadline and a.plan_hash=c.plan_hash
 and c.plan->>'resourceAmendment'='true' and benchmark_development_renewal_matches(m.id,c.id)),m.token_allowance)
 from agent_missions m where m.id=p_mission;
$function$;

CREATE OR REPLACE FUNCTION public.benchmark_effective_mission_call_limit(p_mission uuid, p_continuation uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
 select coalesce((developer_current_mission_authority(p_mission)->'developer_authority'->'limits'->>
  case when (select project_kind from agent_missions where id=p_mission)='assessment' then 'assessmentCalls' else 'developmentCalls' end)::integer,
  benchmark_effective_mission_call_limit_benchmark(p_mission,p_continuation))
$function$;

CREATE OR REPLACE FUNCTION public.benchmark_effective_mission_call_limit_benchmark(p_mission uuid, p_continuation uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
 select coalesce((select a.call_limit from benchmark_development_resource_amendments a
 join benchmark_full_continuations c on c.id=a.continuation_id
 where a.mission_id=m.id and a.continuation_id=p_continuation and a.deadline=c.deadline and a.plan_hash=c.plan_hash
 and c.plan->>'resourceAmendment'='true' and benchmark_development_renewal_matches(m.id,c.id)),m.max_calls)
 from agent_missions m where m.id=p_mission;
$function$;

CREATE OR REPLACE FUNCTION public.benchmark_effective_mission_continuation(p_mission uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
 select coalesce((select r.continuation_id from benchmark_development_renewals r
 where r.mission_id=m.id and benchmark_development_renewal_matches(m.id,r.continuation_id)
 order by r.created_at desc limit 1),nullif(m.project_evidence->>'benchmarkContinuationId','')::uuid)
 from agent_missions m where m.id=p_mission;
$function$;

CREATE OR REPLACE FUNCTION public.benchmark_effective_mission_deadline(p_mission uuid)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
 select coalesce((developer_current_mission_authority(p_mission)->>'deadline')::timestamptz,benchmark_effective_mission_deadline_benchmark(p_mission))
$function$;

CREATE OR REPLACE FUNCTION public.benchmark_effective_mission_deadline_benchmark(p_mission uuid)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
 select coalesce((select c.deadline from benchmark_development_renewals r
 join benchmark_full_continuations c on c.id=r.continuation_id
 where r.mission_id=m.id and benchmark_development_renewal_matches(m.id,c.id)
 order by r.created_at desc limit 1),m.deadline) from agent_missions m where m.id=p_mission;
$function$;

CREATE OR REPLACE FUNCTION public.benchmark_effective_project_cap(p_project uuid)
 RETURNS bigint
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
 select greatest(p.token_allowance,coalesce((select benchmark_effective_account_cap(b.account_id) from benchmark_full_project_bindings b where b.project_id=p.id),0)) from work_projects p where p.id=p_project;
$function$;

CREATE OR REPLACE FUNCTION public.claim_mission_work_release_epoch(p_release text, p_epoch bigint, p_deployment text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare j mission_assignments;m agent_missions;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 -- One bounded global claim lock; no overlapping cron can exceed three workers.
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.claim',0));
 -- Original management mission 79 is one authorized attempt, not an
 -- automatic retry. Only an EXACT active gate generation/deployment may
 -- terminalize an expired lease or previously queued unsuccessful attempt.
 -- Unresolved provider activity prevents settlement and release promotion.
 update mission_assignments j79
 set status='failed',lease=null,lease_until=null,updated_at=clock_timestamp(),
  detail=coalesce(nullif(j79.detail,''),'Original mission79 attempt terminally settled after expired lease or rejected automatic retry.')
 from agent_missions m79
 join project_retest_claim_release_receipts receipt on receipt.project_id=m79.project_id
 join project_retest_production_release_gate fence on fence.project_id=m79.project_id
 where j79.id='85e229aa-e571-43ef-9d4a-5cb64f4efcd1'::uuid
  and m79.id='b7c2e557-83e1-41cb-b174-bdb0d77d12e5'::uuid
  and j79.mission_id=m79.id and receipt.mission_id=m79.id
  and receipt.assignment_id=j79.id and receipt.bound_release_sha=p_release
  and receipt.bound_release_generation=p_epoch and receipt.bound_deployment_id=p_deployment
  and fence.release_sha=p_release and fence.generation=p_epoch
  and fence.deployment_id=p_deployment and fence.state='active'
  and fence.alias_name='katie-mu.vercel.app'
  and j79.attempts>0
  and ((j79.status='running' and j79.lease_until<=clock_timestamp())
       or (j79.status='queued' and j79.lease is null and j79.lease_until is null))
  and not public.project_provider_request_pending(m79.project_id)
 returning j79.* into j;
 if found then
  update agent_missions set status='blocked',
   detail='Original mission79 attempt settled terminally; no automatic second inference attempt.',
   updated_at=clock_timestamp()
  where id='b7c2e557-83e1-41cb-b174-bdb0d77d12e5'::uuid
   and status in ('running','awaiting_approval');
  insert into project_events(project_id,event,data)
   values('fe9d2658-41e3-44c1-ae8e-a0cba98371fe'::uuid,
    'mission79_attempt_terminally_settled',
    jsonb_build_object('missionId','b7c2e557-83e1-41cb-b174-bdb0d77d12e5',
     'assignmentId',j.id,'attempts',j.attempts,'releaseSha',p_release,
     'deploymentId',p_deployment,'generation',p_epoch,
     'settledAt',clock_timestamp()));
 end if;
 -- A newly bound, never-claimed mission that reaches its owner cutoff has
 -- no provider call, charge or recoverable lease. Terminalize that ONE saved
 -- assignment under the exact gate generation, leaving all receipts intact.
 update mission_assignments unleased
 set status='failed',detail='Original mission79 cutoff expired before first worker lease; no inference was authorized.',
  updated_at=clock_timestamp()
 from agent_missions m79
 join work_projects p79 on p79.id=m79.project_id
 join project_retest_claim_release_receipts receipt on receipt.project_id=m79.project_id
 join project_retest_production_release_gate fence on fence.project_id=m79.project_id
 where unleased.id='85e229aa-e571-43ef-9d4a-5cb64f4efcd1'::uuid
  and unleased.mission_id=m79.id and m79.id='b7c2e557-83e1-41cb-b174-bdb0d77d12e5'::uuid
  and p79.id='fe9d2658-41e3-44c1-ae8e-a0cba98371fe'::uuid
  and p79.status in ('running','blocked') and p79.active_mission_id=m79.id
  and p79.deadline<=clock_timestamp() and m79.deadline<=clock_timestamp()
  and m79.status in ('running','blocked') and unleased.status='queued'
  and unleased.attempts=0 and unleased.lease is null and unleased.lease_until is null
  and receipt.mission_id=m79.id and receipt.assignment_id=unleased.id
  and receipt.bound_release_sha=p_release
  and receipt.bound_release_generation=p_epoch and receipt.bound_deployment_id=p_deployment
  and fence.release_sha=p_release and fence.generation=p_epoch
  and fence.deployment_id=p_deployment and fence.state='active'
  and fence.alias_name='katie-mu.vercel.app'
  and not public.project_provider_request_pending(p79.id)
 returning unleased.* into j;
 if found then
  update agent_missions set status='blocked',
   detail='Original mission79 owner window expired before any worker lease; no inference or new mission was admitted.',
   updated_at=clock_timestamp()
   where id='b7c2e557-83e1-41cb-b174-bdb0d77d12e5'::uuid and status='running';
  update work_projects set status='blocked',
   detail='Original mission79 owner window expired before first worker lease; original results and charges retained.',
   updated_at=clock_timestamp()
   where id='fe9d2658-41e3-44c1-ae8e-a0cba98371fe'::uuid
    and status='running' and active_mission_id='b7c2e557-83e1-41cb-b174-bdb0d77d12e5'::uuid;
  insert into project_events(project_id,event,data)
   values('fe9d2658-41e3-44c1-ae8e-a0cba98371fe'::uuid,
    'mission79_unleased_owner_window_expired',
    jsonb_build_object('missionId','b7c2e557-83e1-41cb-b174-bdb0d77d12e5',
     'assignmentId',j.id,'attempts',0,'releaseSha',p_release,
     'deploymentId',p_deployment,'generation',p_epoch,'expiredAt',clock_timestamp()));
 end if;

 update agent_missions set status='blocked',detail='Mission deadline reached. Inspect partial results; no new work will start.',updated_at=now() where status in ('running','awaiting_approval') and benchmark_effective_mission_deadline(id)<=now()
   and id is distinct from 'b7c2e557-83e1-41cb-b174-bdb0d77d12e5'::uuid;
 update mission_assignments j0 set status=case when attempts<2 and not exists(select 1 from project_director_recoveries recovery where recovery.assignment_id=j0.id)
 and not exists(select 1 from agent_missions expired_mission where expired_mission.id=j0.mission_id and project_org_package_execution_required(expired_mission.project_id))
 then 'queued' else 'failed' end,lease=null,lease_until=null,detail='Worker lease expired; prior model-call reservation remains charged.',updated_at=now()
 where j0.status='running' and lease_until<=now()
   and j0.id is distinct from '85e229aa-e571-43ef-9d4a-5cb64f4efcd1'::uuid;
 update agent_missions m0 set status='blocked',detail='An assignment exhausted recovery attempts.',updated_at=now() where m0.status='running' and exists(select 1 from mission_assignments a where a.mission_id=m0.id and a.status='failed')
   and m0.id is distinct from 'b7c2e557-83e1-41cb-b174-bdb0d77d12e5'::uuid;
 if (select count(*) from mission_assignments a join agent_missions b on b.id=a.mission_id where a.status='running' and a.lease_until>now() and b.status in ('running','awaiting_approval'))>=3 then return null; end if;
 select a.* into j from mission_assignments a join agent_missions b on b.id=a.mission_id
 where b.status='running' and (b.project_id is null or exists(select 1 from work_projects p where p.id=b.project_id and p.status='running' and p.active_mission_id=b.id and p.deadline>now())) and a.status in ('queued','waiting_external') and a.available_at<=now()
    and (not exists(select 1 from project_provider_execution wa where wa.project_id=b.project_id and wa.window_id is not null)
 or (project_provider_continued_assignment(a.id) and ((p_release=(select continuation_release_sha from project_provider_execution where project_id=b.project_id) and not exists(select 1 from project_retest_future_window_receipts q where q.project_id=b.project_id)) or project_org_retest_claim_release_authorized_epoch(b.project_id,p_release,p_epoch,p_deployment))))
 and ((project_provider_continued_assignment(a.id) and ((p_release=(select continuation_release_sha from project_provider_execution where project_id=b.project_id) and not exists(select 1 from project_retest_future_window_receipts q where q.project_id=b.project_id)) or project_org_retest_claim_release_authorized_epoch(b.project_id,p_release,p_epoch,p_deployment))) or not exists(select 1 from project_director_recoveries recovery where recovery.project_id=b.project_id)
     or exists(select 1 from project_director_recoveries recovery where recovery.project_id=b.project_id
      and recovery.assignment_id=a.id and recovery.mission_id=b.id and recovery.release_sha=p_release
      and recovery.cutoff>clock_timestamp() and a.attempts=0 and a.status='queued'))
 and (not project_org_package_execution_required(b.project_id)
  or (project_org_package_execution_assignment(a.id) and project_org_package_execution_claim(b.project_id,p_release,p_epoch,p_deployment)
    and (a.attempts=0 or (a.role='development' and a.status='waiting_external') or project_org_package_corrective_retake(a.id,p_release,p_epoch,p_deployment))))

 -- Presence only: project_smart_assignment_guard remains the authority for
 -- identity, instruction, capability, scope, deadlines and remaining capacity.
 and (not exists(select 1 from work_projects smart_project
      where smart_project.id=b.project_id and smart_project.organization_version=1)
  or b.project_kind='management'
  or exists(select 1 from project_worker_admissions admission where admission.assignment_id=a.id)
  or exists(select 1 from project_worker_contracts contract
   left join project_work_package_attempts attempt on attempt.package_id=contract.package_id
   left join project_organization_work work on work.id=contract.work_id
   where contract.role=a.role and (attempt.mission_id=b.id or work.mission_id=b.id
    or contract.target_assignment=a.id
    or (b.project_kind='assessment' and a.role in ('compose','review')
     and exists(select 1 from project_package_checkpoint_continuations continuation
      where continuation.project_id=b.project_id and continuation.package_id=contract.package_id
       and b.project_evidence->>'checkpointRecoveryAuthorizationId'=continuation.authorization_id::text
       and project_org_package_execution_assignment(a.id)))))
 )
 and active_managed_work(a.agent_id,a.id) < least((select (v->'config'->>'maxActiveTasks')::integer from jsonb_array_elements(b.team) v where v->>'id'=a.agent_id::text),(select (config->>'maxActiveTasks')::integer from managed_agents where id=a.agent_id))
 and not exists(select 1 from unnest(a.dependencies) dep where not exists(select 1 from mission_assignments d where d.mission_id=a.mission_id and d.job_key=dep and d.status='completed'))
 order by a.created_at,a.job_key limit 1 for update of a skip locked;
 if not found then return null; end if;
 select * into m from agent_missions where id=j.mission_id for update;
 if m.status<>'running' or benchmark_effective_mission_deadline(m.id)<=now() then return null; end if;
 perform 1 from managed_agents where id=j.agent_id for update;
 if active_managed_work(j.agent_id,j.id)>=least((select (v->'config'->>'maxActiveTasks')::integer from jsonb_array_elements(m.team) v where v->>'id'=j.agent_id::text),(select (config->>'maxActiveTasks')::integer from managed_agents where id=j.agent_id)) then return null; end if;
 begin
 update mission_assignments set status='running',attempts=case when status='waiting_external' then attempts else attempts+1 end,lease=gen_random_uuid(),lease_until=clock_timestamp()+interval '6 minutes',heartbeat_at=clock_timestamp(),updated_at=clock_timestamp() where id=j.id and
    (j.id is distinct from '85e229aa-e571-43ef-9d4a-5cb64f4efcd1'::uuid
     or project_org_retest_claim_release_authorized_epoch(m.project_id,p_release,p_epoch,p_deployment))
    returning * into j;
   if not found then return null; end if;
 return jsonb_build_object('job',to_jsonb(j),'mission',to_jsonb(m)||jsonb_build_object('deadline',benchmark_effective_mission_deadline(m.id)));
 exception when others then
  -- The assignment was refused, not the queue: set it aside and claim the next one.
  if public.mission_claim_refused(j.id,sqlerrm) then return public.claim_mission_work_release_epoch(p_release,p_epoch,p_deployment); end if;
  return null;
 end;
end $function$;

CREATE OR REPLACE FUNCTION public.claim_work_project()
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$ declare p work_projects;expired uuid;begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 perform project_org_package_visual_correction_activate(e.project_id) from project_events e
  where e.event='package_visual_correction_authorized'
   and (e.data#>>'{window,cutoff}')::timestamptz>clock_timestamp()
   and not exists(select 1 from project_events activated where activated.project_id=e.project_id and activated.event='package_visual_correction_activated');

 for expired in update work_projects set status='blocked',detail='Project deadline reached; partial work and charges are preserved.',lease=null,lease_until=null where status='running' and deadline<=now() returning id loop perform project_publish(expired,'The project deadline was reached. Partial work is saved; this project is not complete.');end loop;
 select candidate.* into p from work_projects candidate
  where candidate.status='running' and (candidate.lease_until is null or candidate.lease_until<=now())
   and not public.project_waiting_on_owner(candidate.id)
  order by candidate.updated_at limit 1 for update of candidate skip locked;
 if not found then return null;end if;
 update work_projects set lease=gen_random_uuid(),lease_until=now()+interval '2 minutes',updated_at=now() where id=p.id returning * into p;return to_jsonb(p)||jsonb_build_object('token_allowance',benchmark_effective_project_cap(p.id));
end $function$;

CREATE OR REPLACE FUNCTION public.control_work_project(p_id uuid, p_actor uuid, p_chat uuid, p_action text, p_text text DEFAULT ''::text, p_hash text DEFAULT NULL::text, p_repository uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$ declare p work_projects; final_run project_runs; development agent_missions; implementation mission_assignments; failure project_events; progress text; saved agent_missions; coordinator agent_missions; grant_row project_organization_authority; grant_event project_events; block_event project_events; checkpoint_event project_events; saved_run project_runs; next_deadline timestamptz; preparation_job mission_assignments; preparation_node project_organization_nodes; preparation_pause project_events; preparation_deadline timestamptz; preparation_clock jsonb; recovery_result jsonb;begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));select * into strict p from work_projects where id=p_id and actor_id=p_actor and chat_id=p_chat for update;
 if p_action='status' then return to_jsonb(p);end if;
 if p_action='resume' and p.status='blocked' and p.phase='development' and p_hash is null then
  declare transport_proof jsonb; retry_job mission_assignments; retry_mission agent_missions; retained_receipt project_events;
  begin
   select * into retry_job from mission_assignments where mission_id=p.active_mission_id and role='work' and job_key='plan';
   transport_proof:=project_org_retained_package_commands(retry_job.id,null);
   if transport_proof is null and retry_job.status='queued' and retry_job.payload ? 'deterministicPackageCommissioning'
    and p.detail='No new completed artifact or external execution transition for 00:45:00 in development. Work is blocked; saved results and charges are retained.' then
    raise exception 'Existing authenticated retained watchdog interval or unchanged authority is unavailable';
   end if;

   if transport_proof is not null then
    select * into retry_mission from agent_missions where id=retry_job.mission_id;
    select * into retained_receipt from project_events where id::text=retry_job.payload#>>'{deterministicPackageCommissioning,receiptId}';
    if retry_job.status='queued' then
     -- Complete the already authorized invocation. This audit is deliberately
     -- excluded from the watchdog clock and creates no attempt authorization.
     insert into project_events(project_id,event,data)
      select p.id,'retained_package_transport_watchdog_continued',jsonb_build_object(
       'assignmentId',retry_job.id,'missionId',retry_mission.id,'transportRetryId',pending.id,
       'transportCreatedAt',pending.created_at,'sourceReceiptId',retained_receipt.id,
       'watchdogBlockEventId',(select id from project_events blocked where blocked.project_id=p.id and blocked.event='block'
        and blocked.created_at=p.updated_at and blocked.data->>'detail'=p.detail),
       'priorProject',p,'priorAssignment',retry_job)
      from project_events pending where pending.project_id=p.id and pending.event='retained_package_transport_retry'
       and pending.data->>'assignmentId'=retry_job.id::text and pending.data->>'priorAttempts'=retry_job.attempts::text;
     if not found then raise exception 'Existing authenticated retained invocation changed';end if;
     update work_projects set status='running',detail='Continuing the already authorized retained decision within its original execution interval; no attempt or authority changed.',updated_at=now() where id=p.id;
     select * into p from work_projects where id=p.id;perform project_publish(p.id,p.detail);return to_jsonb(p);
    end if;

    insert into project_events(project_id,event,data) values(p.id,'retained_package_transport_retry',jsonb_build_object(
     'assignmentId',retry_job.id,'missionId',retry_mission.id,'receiptId',retained_receipt.id,'priorAttempts',retry_job.attempts,
     'previousRetryId',(select id from project_events history where history.project_id=p.id and history.event='retained_package_transport_retry'
      and history.data->>'assignmentId'=retry_job.id::text and history.data->>'priorAttempts'=(retry_job.attempts-1)::text),
     'result',retry_job.result,'priorAssignment',retry_job,'priorMission',retry_mission,'priorProject',p,'proof',retained_receipt.data));
    update mission_assignments set status='queued',available_at=now(),updated_at=now() where id=retry_job.id;
    update agent_missions set status='running',updated_at=now() where id=retry_mission.id;
    update work_projects set status='running',detail='Retrying the same retained decision after a transient verification read failed; all paid history and original limits are preserved.',updated_at=now() where id=p.id;
    select * into p from work_projects where id=p.id;perform project_publish(p.id,p.detail);return to_jsonb(p);
   end if;
  end;
 end if;

 if p_action='resume' and p.status='blocked' and p.phase='development' and p_hash is null then
  declare archive_retry jsonb;
  begin
   archive_retry:=project_org_management_archive_retry(p.id,p.active_mission_id);
   if archive_retry is not null then
    insert into project_events(project_id,event,data) values(p.id,'resume',archive_retry||jsonb_build_object(
     'recovery','ordinary-management-archive','previous_status',p.status,'deadline',p.deadline,
     'maxMissions',p.max_missions,'tokenAllowance',p.token_allowance,'maxCodingJobs',p.max_cycles));
    update work_projects set status='running',detail='Resuming the remaining package management decision; its prior paid response and all historical authority and charges are preserved.',updated_at=now() where id=p.id;
    select * into p from work_projects where id=p.id;perform project_publish(p.id,p.detail);return to_jsonb(p);
   end if;
  end;
 end if;

 if p_action='resume' and p.status='blocked' and p.phase='development' and p_hash is null then
  declare prepared_native jsonb;
  begin
   prepared_native:=project_org_native_dispatch_wait(p.id,(select id from mission_assignments where mission_id=p.active_mission_id and role='development'));
   if prepared_native is not null then
    insert into project_events(project_id,event,data) values(p.id,'resume',prepared_native||jsonb_build_object(
     'recovery','ordinary-native-dispatch-wait','previous_status',p.status,'deadline',p.deadline,
     'maxMissions',p.max_missions,'tokenAllowance',p.token_allowance,'maxCodingJobs',p.max_cycles));
    -- Keep the failed result, recovery events, attempts, coding cycle and all
    -- authority. Only resume polling of the same unclaimed native task.
    update mission_assignments set status='waiting_external',available_at=now(),updated_at=now() where id=(prepared_native->>'taskId')::uuid;
    update agent_missions set status='running',updated_at=now() where id=p.active_mission_id;
    update work_projects set status='running',detail='Resuming the existing prepared native task; its original authority, failure evidence and charges are preserved.',updated_at=now() where id=p.id;
    select * into p from work_projects where id=p.id;perform project_publish(p.id,p.detail);return to_jsonb(p);
   end if;
  end;
 end if;

 if p_action='resume' and p.status='blocked' and p.phase='development' and p_hash is null then
  declare retained_package jsonb;
  begin
   retained_package:=project_org_retained_package_proposal(p.id,(select id from mission_assignments where mission_id=p.active_mission_id));
   if retained_package is not null then
    insert into project_events(project_id,event,data) values(p.id,'resume',retained_package||jsonb_build_object(
     'recovery','deterministic-package-commissioning','previous_status',p.status,
     'ownerId',(select owner_id from project_organization_authority where project_id=p.id),'deadline',p.deadline,
     'maxMissions',p.max_missions,'tokenAllowance',p.token_allowance,'maxCodingJobs',p.max_cycles));
    -- The failed mission/job and its two consumed paid decisions are retained.
    -- Only the active pointer advances to the existing deterministic scheduler.
    update work_projects set status='running',active_mission_id=CASE
      WHEN retained_package->>'operation'='native-package-resource-repair' THEN (retained_package->>'developmentMissionId')::uuid ELSE NULL END,
     detail='Executing the retained paid package command without further management inference.',updated_at=now() where id=p.id;
    select * into p from work_projects where id=p.id;
    perform project_publish(p.id,p.detail);return to_jsonb(p);
   end if;
  end;
 end if;

 if p_action='resume' and p.status='blocked' and p.phase='development' and p_hash is null then
  declare approved_retry jsonb;
  begin
  approved_retry:=project_org_approved_management_retry(p.id,p.active_mission_id);
  if approved_retry is not null then
   -- Resume the existing scheduler, not the failed assignment. Its recorded
   -- first decision and all provider charges remain immutable checkpoints.
   insert into project_events(project_id,event,data) values(p.id,'resume',approved_retry||jsonb_build_object(
    'recovery','approved-management-retry','previous_status',p.status,'ownerId',(select owner_id from project_organization_authority where project_id=p.id),
    'deadline',p.deadline,'maxMissions',p.max_missions,'tokenAllowance',p.token_allowance,'maxCodingJobs',p.max_cycles));
   update work_projects set status='running',detail='Resuming the remaining approved-scope management decision; historical attempts and charges are preserved.',updated_at=now() where id=p.id;
   select * into p from work_projects where id=p.id;perform project_publish(p.id,p.detail);return to_jsonb(p);
  end if;
  end;
 end if;

 if p_action='resume' and p.status='failed' and p.phase='specification' then
  declare
   authority project_organization_authority; financial project_events;
   failed_event project_events; research_run project_runs; research agent_missions;
   reviewed mission_assignments; composer mission_assignments; prior_progress text;
  begin
   -- The existing controller holds the state lock and exact actor/chat row.
   select * into authority from project_organization_authority where project_id=p.id;
   select * into financial from project_events where project_id=p.id
    and event='organization_financial_authority' and created_at=authority.created_at order by id limit 1;
   select * into failed_event from project_events where project_id=p.id and event='failed' order by created_at desc,id desc limit 1;
   select * into research_run from project_runs where project_id=p.id and kind='research' order by ordinal desc limit 1;
   select * into research from agent_missions where id=research_run.mission_id;
   select * into reviewed from mission_assignments where mission_id=research.id and role='review'
    and status='completed' and result->>'verdict'='pass' order by updated_at desc,id desc limit 1;
   select * into composer from mission_assignments where mission_id=research.id and role in('compose','revise')
    and status='completed' and result->>'text'=research.result order by updated_at desc,id desc limit 1;
   select md5(jsonb_build_object('phase',p.phase,'milestone',p.milestone_index,'mission',p.active_mission_id,'head',p.verified_sha,
    'completed',(select coalesce(jsonb_agg(jsonb_build_array(j.id,j.result) order by j.id),'[]') from mission_assignments j where j.mission_id=p.active_mission_id and j.status='completed'),
    'external',(select coalesce(jsonb_agg(jsonb_build_array(t.id,t.status,t.external->>'issueNumber',t.external->>'prNumber',t.external->>'runId',t.external->>'headSha') order by t.id),'[]') from agent_tasks t join mission_assignments j on j.id=t.id where j.mission_id=p.active_mission_id)
   )::text) into prior_progress;
   if not coalesce((
    p.organization_version=1 and not project_provider_mode(p.id)
    and p.active_mission_id is null and p.lease is null and p.lease_until is null
    and p.deadline>now() and p.spec is null and p.approval_hash is null and p.approved_hash is null and p.cycles=0
    and p.milestone_index=0 and p.verified_sha is null and p.preview is null
    and p.detail='Project coordination error: Error; Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Assignment lacks appointed execution owner"}'
    and p.impediment->>'kind'='failed' and p.impediment->>'step'='specification' and p.impediment->>'impediment'=p.detail
    and p.error_signature=md5(p.detail) and p.repeated_errors>=2 and p.progress_signature=prior_progress
    and failed_event.data#>>'{cause,detail}'=p.detail and failed_event.data#>>'{cause,impediment,step}'='specification'
    and failed_event.data->>'ownerAgentId'=p.completion_contract->>'ownerAgentId'
    and failed_event.created_at>=reviewed.updated_at
    and authority.autonomous_execution and authority.ceiling_microusd>0 and authority.per_call_microusd>0
    and standalone_authorize_scope(authority.owner_id,p.actor_id,p.chat_id)
    and authority.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
    and financial.data=jsonb_build_object('owner',authority.owner_id,'objectiveHash',authority.objective_hash,
     'ceilingMicrousd',authority.ceiling_microusd,'perCallMicrousd',authority.per_call_microusd,'autonomousExecution',true,
     'terms',jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,'repositoryId',p.repository_id,
      'repository',p.repository_full_name,'deadline',financial.data#>>'{terms,deadline}',
      'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance)))
    and (financial.data#>>'{terms,deadline}')::timestamptz=p.deadline
    and research.project_id=p.id and research.project_kind='research' and research.status='completed' and length(research.result)>0
    and research_run.outcome=jsonb_build_object('result',research.result,'reviewedMissionId',research.id)
    and reviewed.agent_id<>composer.agent_id and composer.id is not null
    and not exists(select 1 from mission_assignments where mission_id=research.id and status<>'completed')
    and exists(select 1 from project_organization_nodes root
     join project_organization_nodes developer on developer.parent_id=root.id and developer.project_id=p.id
     join project_organization_nodes reviewer on reviewer.parent_id=root.id and reviewer.project_id=p.id and reviewer.id<>developer.id
     where root.project_id=p.id and root.kind='project_director' and root.parent_id is null and root.status='active' and root.deadline>now() and root.deadline<=p.deadline
      and developer.kind='worker' and developer.agent_id=composer.agent_id and developer.status in('active','accepted') and developer.deadline>now() and developer.deadline<=p.deadline
      and array['analysis','development']::text[]<@developer.tools
      and reviewer.kind='worker' and reviewer.agent_id=reviewed.agent_id and reviewer.status in('active','accepted') and reviewer.deadline>now() and reviewer.deadline<=p.deadline
      and 'analysis'=any(reviewer.tools) and not 'development'=any(reviewer.tools))
    and (select count(*) from project_organization_nodes where project_id=p.id)=3
    and not exists(select 1 from agent_missions where project_id=p.id and project_kind in('specification','development','assessment'))
    and not exists(select 1 from project_runs where project_id=p.id and kind in('specification','development','assessment'))
    and not exists(select 1 from project_work_packages where project_id=p.id)
    and not exists(select 1 from agent_missions where project_id=p.id and status in('draft','running','awaiting_approval'))
    and not exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id where m.project_id=p.id
     and (j.lease is not null or j.lease_until is not null or j.status in('running','waiting_external')))
    and not exists(select 1 from agent_tasks t join mission_assignments j on j.id=t.id join agent_missions m on m.id=j.mission_id
     where m.project_id=p.id and t.status in('dispatching','submitted'))
    and not project_provider_request_pending(p.id)
    and not exists(select 1 from benchmark_budget_accounts where developer_project_id=p.id)
    and not exists(select 1 from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id
     where m.project_id=p.id and (c.status<>'completed' or c.actual_tokens is null or c.organization_exposure_microusd is null))
    and (select count(*) from agent_missions where project_id=p.id)<p.max_missions
    and (select coalesce(sum(case when c.actual_tokens=0 then 0 else greatest(c.reserved_tokens,c.actual_tokens) end),0)
     from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=p.id)<p.token_allowance
    and (select coalesce(sum(c.organization_exposure_microusd),0) from mission_calls c join mission_assignments j on j.id=c.job_id
     join agent_missions m on m.id=j.mission_id where m.project_id=p.id)<authority.ceiling_microusd
    and not exists(select 1 from project_events e where e.project_id=p.id and e.event='resume'
     and e.data->>'recovery'='unstarted-specification-coordination' and e.data->>'failureEventId'=failed_event.id::text)
   ),false) then raise exception 'Only unchanged authorized research with an unstarted specification and diagnosed owner-assignment failure can resume';end if;
   -- No grants, deadlines, attempts, counters, artifacts or failure history change.
   insert into project_events(project_id,event,data) values(p.id,'resume',jsonb_build_object(
    'text',p_text,'previous_status',p.status,'recovery','unstarted-specification-coordination',
    'failureEventId',failed_event.id,'researchMissionId',research.id,'researchReviewAssignmentId',reviewed.id,
    'authorizationEventId',financial.id,'priorImpediment',p.impediment,'errorSignature',p.error_signature,
    'repeatedErrors',p.repeated_errors,'additionalPaidInference',0));
   update work_projects set status='running',detail='Resuming the unstarted specification with its appointed developer and independent reviewer; prior research, authority and history are preserved.',updated_at=now() where id=p.id;
   select * into strict p from work_projects where id=p.id;
   perform project_publish(p.id,p.detail);return to_jsonb(p);
  end;
 end if;

 if p_action='resume' then
  if p.organization_version=1 and p.status in ('blocked','paused') and recover_mission_credit_failure(p.id) then
   select * into strict p from work_projects where id=p.id;
   return to_jsonb(p);
  end if;
  recovery_result:=project_recover_commissioned_research(p.id,p_actor,p_chat,p_text);
  if recovery_result is not null then return recovery_result;end if;
 end if;

 -- A context-preflight snapshot is checked even if a newer owner action changed
 -- eligibility. It must never fall through into an unrelated ordinary resume.
 if p_action='resume' and p_hash like 'management-context-preparation-v1:%'
  and p_hash is distinct from 'management-context-preparation-v1:'||encode(sha256(convert_to(project_canonical(
   jsonb_build_array('management-context-preparation-v1',p.id,p.status,p.active_mission_id,p.updated_at)),'UTF8')),'hex') then
  raise exception 'Project changed after management context preflight; inspect the current owner state before resuming';
 end if;
 if p_action='resume' and p.status in ('paused','blocked')
  and project_management_context_preparation_failed(p.active_mission_id) then
  select * into coordinator from agent_missions where id=p.active_mission_id for update;
  select * into preparation_job from mission_assignments where mission_id=coordinator.id for update;
  select n.* into preparation_node from project_organization_nodes n
   join project_organization_assignments binding on binding.node_id=n.id where binding.assignment_id=preparation_job.id;
  select * into saved from agent_missions where id::text=coordinator.project_evidence->>'previousMissionId' for update;
  select * into grant_row from project_organization_authority where project_id=p.id;
  select * into grant_event from project_events where project_id=p.id and event='organization_financial_authority'
   and created_at=grant_row.created_at order by id limit 1;
  preparation_deadline:=saved.deadline;
  if saved.id is not null then
   select * into preparation_pause from project_events where project_id=p.id and event='pause'
    and created_at=p.updated_at order by id limit 1;
   -- A pause is not execution time. Restore only the unused internal research
   -- interval at that recorded pause, never a fresh phase or owner window.
   -- This shape has one genuinely completed plan and untouched downstream work.
   if coalesce((p.status='paused' and p.phase='research' and saved.project_id=p.id
    and saved.project_kind='research' and saved.repository_id is null and saved.result is null
    and (saved.status='running' and saved.detail is null or saved.status='blocked'
     and saved.detail='Mission deadline reached. Inspect partial results; no new work will start.')
    and preparation_pause.id is not null and preparation_pause.data->>'previous_status' in ('running','blocked')
    and (select count(*) from project_events e where e.project_id=p.id and e.event='pause' and e.created_at=p.updated_at)=1
    and preparation_pause.created_at<saved.deadline and preparation_pause.created_at>=saved.created_at
    and preparation_pause.created_at>=coordinator.updated_at and preparation_pause.created_at>=preparation_job.updated_at
    and grant_row.created_at<=preparation_pause.created_at
    and saved.deadline-preparation_pause.created_at<=make_interval(mins=>saved.max_minutes)
    and exists(select 1 from project_runs r where r.project_id=p.id and r.mission_id=saved.id
     and r.kind='research' and r.binding is null and r.outcome is null and r.created_at<=preparation_pause.created_at)
    and (select count(*) from mission_assignments j where j.mission_id=saved.id and j.role='plan')=1
    and exists(select 1 from mission_assignments j
     join project_worker_admissions admission on admission.assignment_id=j.id
     join project_worker_contracts contract on contract.id=admission.contract_id
     join project_organization_nodes worker on worker.id=contract.worker_id
     join managed_agents agent on agent.id=worker.agent_id
     where j.mission_id=saved.id and j.role='plan' and j.status='completed' and j.attempts between 1 and 2
      and length(coalesce(j.result->>'text',''))>0 and jsonb_typeof(j.result#>'{output,assignments}')='array'
      and jsonb_array_length(j.result#>'{output,assignments}')>0
      and contract.project_id=p.id and contract.target_assignment=j.id and contract.role='plan'
      and contract.manager_id=preparation_node.id and worker.parent_id=preparation_node.id and worker.agent_id=j.agent_id
      and contract.agent_version=agent.version and contract.scope_hash is not distinct from p.approved_hash
      and contract.contract->>'instruction'=j.instruction
      and contract.parent_hash=encode(sha256(convert_to(preparation_node.objective,'UTF8')),'hex')
      and admission.fingerprint=encode(sha256(convert_to(jsonb_build_object('mission',j.mission_id,'worker',j.agent_id,
       'role',j.role,'instruction',j.instruction,'payload',j.payload-'development_input'-'reviewModelCheckpoint',
       'dependencies',j.dependencies)::text,'UTF8')),'hex')
      and exists(select 1 from mission_calls paid where paid.job_id=j.id and paid.status='completed' and paid.actual_tokens is not null
       and paid.organization_exposure_microusd is not null and paid.created_at<=preparation_pause.created_at))
    and exists(select 1 from mission_assignments j where j.mission_id=saved.id and j.role<>'plan')
    and not exists(select 1 from mission_assignments j where j.mission_id=saved.id
     and (j.created_at>preparation_pause.created_at or j.updated_at>preparation_pause.created_at
      or j.lease is not null or j.lease_until is not null or j.payload ?| array['development_input','reviewModelCheckpoint']
      or j.role not in ('plan','work','compose','review')
      or j.role='work' and coalesce(j.payload->>'capability','') not in ('analysis','research','writing','repository_review')
      or j.role<>'plan' and (j.status<>'queued' or j.attempts<>0 or j.result is not null
       or exists(select 1 from project_worker_admissions a where a.assignment_id=j.id)
       or exists(select 1 from project_worker_contracts c where c.target_assignment=j.id))
      or exists(select 1 from agent_tasks task where task.id=j.id)
      or not exists(select 1 from project_organization_assignments b
       join project_organization_nodes w on w.id=b.node_id join managed_agents a on a.id=w.agent_id
       where b.assignment_id=j.id and b.created_at<=preparation_pause.created_at
        and w.project_id=p.id and w.parent_id=preparation_node.id and w.agent_id=j.agent_id and w.kind='worker'
        and w.status in ('active','accepted') and w.deadline>now() and not a.archived
        and b.contract_hash=encode(sha256(convert_to(project_canonical(w.acceptance),'UTF8')),'hex')
        and exists(select 1 from jsonb_array_elements(saved.team) member where member->>'id'=a.id::text
         and member->'config'=a.config and (member->>'version')::integer=a.version))))
    -- The ledger has no settlement timestamp. Completed source-job updated_at
    -- above is causal completion evidence; also honor optional receipt timing.
    and not exists(select 1 from mission_calls c join mission_assignments j on j.id=c.job_id
     join agent_missions m on m.id=j.mission_id where m.project_id=p.id and
      (c.created_at>preparation_pause.created_at or (c.provider_receipt->>'observedAt')::timestamptz>preparation_pause.created_at))
    and not exists(select 1 from benchmark_budget_calls c join benchmark_budget_accounts a on a.id=c.account_id
     where a.developer_project_id=p.id and c.created_at>preparation_pause.created_at)
    and not exists(select 1 from project_worker_admissions a join mission_assignments j on j.id=a.assignment_id
     join agent_missions m on m.id=j.mission_id where m.project_id=p.id and a.created_at>preparation_pause.created_at)
    and not exists(select 1 from project_worker_contracts c where c.project_id=p.id and c.created_at>preparation_pause.created_at)
    and not exists(select 1 from project_organization_decisions d where d.project_id=p.id and d.created_at>preparation_pause.created_at)
    and not exists(select 1 from project_organization_nodes n where n.project_id=p.id and n.created_at>preparation_pause.created_at)
    and not exists(select 1 from project_organization_contract_changes c where c.project_id=p.id and c.changed_at>preparation_pause.created_at)
   ),false) then
    next_deadline:=least(p.deadline,now()+(saved.deadline-preparation_pause.created_at));
    if next_deadline>saved.deadline then preparation_deadline:=next_deadline;end if;
   end if;
  end if;
  preparation_clock:=project_management_context_checkpoint_clock(p.id,coordinator.id,saved.id);
  IF preparation_clock IS NOT NULL THEN preparation_deadline:=(preparation_clock->>'deadline')::timestamptz;END IF;
  if not coalesce((
   project_management_context_preparation_failed(coordinator.id)
   and p_hash='management-context-preparation-v1:'||encode(sha256(convert_to(project_canonical(jsonb_build_array('management-context-preparation-v1',p.id,p.status,p.active_mission_id,p.updated_at)),'UTF8')),'hex')
   and p.organization_version=1 and coordinator.project_id=p.id and p.deadline>now()
   and p.lease is null and p.lease_until is null and preparation_job.attempts=1
   and coordinator.deadline>now() and coordinator.deadline<=p.deadline and preparation_node.deadline>now()
   and (coordinator.project_evidence->>'previousMissionId' is null or
    saved.project_id=p.id and saved.project_kind=p.phase and
     (saved.status in ('running','awaiting_approval','completed') and saved.deadline>now()
      or saved.status='completed' and project_org_completed_specification_handoff(p.id,coordinator.id) IS NOT NULL
      or (preparation_pause.id is not null or preparation_clock is not null) and preparation_deadline>saved.deadline and preparation_deadline>now()))
   and grant_row.autonomous_execution and grant_row.ceiling_microusd>0
   and grant_row.per_call_microusd>0 and grant_row.per_call_microusd<=grant_row.ceiling_microusd
   and standalone_authorize_scope(grant_row.owner_id,p.actor_id,p.chat_id)
   and grant_row.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
   and grant_event.data=jsonb_build_object('owner',grant_row.owner_id,'objectiveHash',grant_row.objective_hash,
    'ceilingMicrousd',grant_row.ceiling_microusd,'perCallMicrousd',grant_row.per_call_microusd,'autonomousExecution',true,
    'terms',jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,'repositoryId',p.repository_id,
     'repository',case when project_org_initial_development_scope(p.id,coordinator.id) IS NOT NULL
      then grant_event.data#>>'{terms,repository}' else p.repository_full_name end,'deadline',grant_event.data#>>'{terms,deadline}',
     'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance)))
   and (grant_event.data#>>'{terms,deadline}')::timestamptz=p.deadline
   and not exists(select 1 from project_events e where e.project_id=p.id and e.event='resume'
    and e.data->>'recovery'='management-context-preparation' and e.data->>'assignmentId'=preparation_job.id::text)
   and not exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id
    where m.project_id=p.id and (j.lease is not null or j.lease_until is not null or j.status in ('running','waiting_external')))
   and not exists(select 1 from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id
    where m.project_id=p.id and (c.status<>'completed' or c.actual_tokens is null or c.organization_exposure_microusd is null))
   and not exists(select 1 from benchmark_budget_calls c join benchmark_budget_accounts a on a.id=c.account_id
    where a.developer_project_id=p.id and (c.state<>'settled' or c.actual_tokens is null
     or not exists(select 1 from benchmark_dollar_exposures e where e.call_id=c.id)))
   and not project_provider_request_pending(p.id)
   and coordinator.calls<coordinator.max_calls and greatest(coordinator.actual_tokens,coordinator.reserved_tokens)<coordinator.token_allowance
   and (select coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) from agent_missions where project_id=p.id)<p.token_allowance
   and (select coalesce(sum(c.organization_exposure_microusd),0) from mission_calls c join mission_assignments j on j.id=c.job_id
    join agent_missions m on m.id=j.mission_id where m.project_id=p.id)
    +(select coalesce(sum(e.exposure_microusd),0) from benchmark_dollar_exposures e join benchmark_budget_calls c on c.id=e.call_id
     join benchmark_budget_accounts a on a.id=c.account_id where a.developer_project_id=p.id and c.legacy_mission_call_id is null)<grant_row.ceiling_microusd
  ),false) then raise exception 'Existing owner authority and one unused management preparation retry are required';end if;
  -- The ordinary controller first runs the current read-only context assembler.
  -- This writer independently rechecks every authority under its existing lock.
  -- Preserve the failure verbatim before requeueing the same bounded attempt.
  insert into project_events(project_id,event,data) values(p.id,'resume',jsonb_build_object(
   'text',p_text,'previous_status',p.status,'recovery','management-context-preparation',
   'missionId',coordinator.id,'assignmentId',preparation_job.id,'managerId',preparation_node.id,
   'checkpointMissionId',saved.id,'authorizationEventId',grant_event.id,
   'priorMission',to_jsonb(coordinator),'priorAssignment',to_jsonb(preparation_job),
   'priorCheckpoint',to_jsonb(saved),'priorCheckpointAssignments',(select jsonb_agg(to_jsonb(j) order by j.id) from mission_assignments j where j.mission_id=saved.id),
   'checkpointPauseEventId',case when preparation_deadline>saved.deadline then preparation_pause.id end,
   'previousCheckpointDeadline',saved.deadline,'checkpointDeadline',preparation_deadline,
   'checkpointBlockEventId',preparation_clock->>'blockEventId','unusedCheckpointMilliseconds',preparation_clock->'unusedMilliseconds',

   'additionalPaidInference',0,'attemptsPreserved',preparation_job.attempts,'controlSnapshotHash',p_hash,'initialDevelopmentScope',project_org_initial_development_scope(p.id,coordinator.id),'completedSpecificationHandoff',project_org_completed_specification_handoff(p.id,coordinator.id)));
  if preparation_deadline>saved.deadline then
   update agent_missions set status='running',deadline=preparation_deadline,
    detail=case when preparation_clock is not null and detail='Mission deadline reached. Inspect partial results; no new work will start.' then null else detail end,
    updated_at=now() where id=saved.id;
   saved.status:='running';saved.deadline:=preparation_deadline;
   IF preparation_clock IS NOT NULL AND saved.detail='Mission deadline reached. Inspect partial results; no new work will start.' THEN saved.detail:=NULL;END IF;

  end if;
  update mission_assignments set status='queued',available_at=now(),updated_at=now() where id=preparation_job.id;
  IF p.phase='specification' THEN
   UPDATE mission_assignments resumed SET payload=resumed.payload||jsonb_build_object('deterministicReviewCommissioning',
    jsonb_build_object('assignmentId',eligible.id,'checkpointMissionId',saved.id))
   FROM mission_assignments eligible WHERE resumed.id=preparation_job.id AND EXISTS(
SELECT 1 FROM mission_assignments target
 JOIN project_organization_assignments binding ON binding.assignment_id=target.id
 JOIN project_organization_nodes worker ON worker.id=binding.node_id
 JOIN mission_assignments candidate ON candidate.mission_id=target.mission_id AND candidate.job_key='compose' AND candidate.role='compose'
 JOIN mission_assignments first_review ON first_review.mission_id=target.mission_id AND first_review.job_key='review' AND first_review.role='review'
 WHERE target.mission_id=saved.id AND saved.project_id=p.id AND saved.project_kind='specification' AND saved.status='running' AND saved.deadline>now()
  AND saved.project_evidence->>'projectProfile'='game' AND saved.project_evidence#>>'{specificationBudget,version}'='1'
  AND position(E'\nExecutive source handoff: use the verified source reports supplied in projectEvidence.executiveSources.' in saved.objective)=0
  AND NOT (saved.objective ~* '(^|[^a-z0-9_])audit([^a-z0-9_]|$)' AND saved.objective ~* '(^|[^a-z0-9_])(workflow|operational|assignment histor|execution record)')
  AND CASE WHEN jsonb_typeof(saved.project_evidence#>'{specificationRecovery,priorReviews}')='array'
   THEN jsonb_array_length(saved.project_evidence#>'{specificationRecovery,priorReviews}')=0 ELSE true END
  AND target.status='queued' AND target.attempts=0 AND target.result IS NULL AND target.lease IS NULL AND target.lease_until IS NULL
  AND target.payload='{}'::jsonb AND worker.project_id=p.id AND worker.parent_id=preparation_node.id
  AND worker.kind='worker' AND worker.status='active' AND worker.deadline>now() AND 'analysis'=ANY(worker.tools)
  AND worker.agent_id=target.agent_id AND binding.contract_hash=encode(sha256(convert_to(project_canonical(worker.acceptance),'UTF8')),'hex')
  AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE target_assignment=target.id)
  AND NOT EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=target.id)
  AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=target.id)
  AND candidate.status='completed' AND candidate.agent_id<>first_review.agent_id
  AND candidate.result#>>'{specificationNormalization,operation}'='canonical-validation-and-contract-expansion'
  AND candidate.result#>>'{specificationNormalization,expandedHash}'=encode(sha256(convert_to(candidate.result->>'text','UTF8')),'hex')
  AND candidate.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb
  AND EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=candidate.id)
  AND first_review.status='completed' AND first_review.dependencies=ARRAY['compose']::text[]
  AND first_review.result->>'verdict'='changes_requested' AND jsonb_typeof(first_review.result->'findings')='array'
  AND first_review.result#>'{clarification,essential}' IS DISTINCT FROM 'true'::jsonb
  AND jsonb_array_length(CASE WHEN jsonb_typeof(first_review.result->'findings')='array' THEN first_review.result->'findings' ELSE '[]'::jsonb END)>0
  AND jsonb_array_length(CASE WHEN jsonb_typeof(first_review.result->'checks')='array' THEN first_review.result->'checks' ELSE '[]'::jsonb END)=6
  AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['requirement:assigned-outcome','criterion:1','criterion:2','overall-objective','factual-support','prior-findings']) expected(id)
   WHERE (SELECT count(*) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(first_review.result->'checks')='array' THEN first_review.result->'checks' ELSE '[]'::jsonb END) check_row
    WHERE check_row->>'id'=expected.id AND jsonb_typeof(check_row->'passed')='boolean' AND jsonb_typeof(check_row->'evidence')='string')<>1)
  AND EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(first_review.result->'checks')='array' THEN first_review.result->'checks' ELSE '[]'::jsonb END) check_row WHERE check_row->'passed'='false'::jsonb)
  AND (SELECT count(*) FROM mission_assignments stage WHERE stage.mission_id=saved.id AND stage.job_key IN ('compose','review','revision','review_again'))=4
  AND EXISTS(SELECT 1 FROM mission_assignments second_review WHERE second_review.mission_id=saved.id AND second_review.job_key='review_again'
   AND second_review.role='review' AND second_review.agent_id=first_review.agent_id AND second_review.dependencies=ARRAY['revision']::text[])

  AND EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=first_review.id)
  AND EXISTS(SELECT 1 FROM mission_calls call WHERE call.job_id=first_review.id AND call.status='completed' AND call.actual_tokens>0
   AND call.provider_receipt->>'version'='1' AND call.provider_receipt#>>'{receipt,operation}'='execution'
   AND call.provider_receipt#>>'{receipt,responseStatus}'='completed' AND length(call.provider_receipt#>>'{receipt,id}')>0
   AND length(call.provider_receipt#>>'{receipt,requestId}')>0)
  AND (
   target.role='revise' AND target.job_key='revision' AND target.dependencies=ARRAY['review']::text[] AND target.agent_id=candidate.agent_id
   OR target.role='review' AND target.job_key='review_again' AND target.dependencies=ARRAY['revision']::text[]
    AND target.agent_id=first_review.agent_id AND NOT 'development'=ANY(worker.tools)
    AND EXISTS(SELECT 1 FROM mission_assignments revision JOIN project_worker_admissions admission ON admission.assignment_id=revision.id
     WHERE revision.mission_id=saved.id AND revision.role='revise' AND revision.job_key='revision' AND revision.status='completed'
      AND revision.agent_id=candidate.agent_id AND revision.dependencies=ARRAY['review']::text[]
      AND revision.result#>>'{specificationNormalization,operation}'='canonical-validation-and-contract-expansion'
      AND revision.result#>>'{specificationNormalization,expandedHash}'=encode(sha256(convert_to(revision.result->>'text','UTF8')),'hex')
      AND revision.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb)) AND target.id=eligible.id);
  END IF;

  update mission_assignments resumed set payload=resumed.payload||jsonb_build_object('deterministicReviewCommissioning',
   jsonb_build_object('assignmentId',review.id,'checkpointMissionId',saved.id))
  from mission_assignments review join project_organization_assignments binding on binding.assignment_id=review.id
   join project_organization_nodes worker on worker.id=binding.node_id
  where resumed.id=preparation_job.id and p.phase='specification' and saved.project_kind='specification'
   and saved.project_evidence->>'projectProfile'='game' and saved.project_evidence#>>'{specificationBudget,version}'='1'
   and position(E'\nExecutive source handoff: use the verified source reports supplied in projectEvidence.executiveSources.' in saved.objective)=0
   and not (saved.objective ~* '(^|[^a-z0-9_])audit([^a-z0-9_]|$)'
    and saved.objective ~* '(^|[^a-z0-9_])(workflow|operational|assignment histor|execution record)')
   and case when jsonb_typeof(saved.project_evidence#>'{specificationRecovery,priorReviews}')='array'
    then jsonb_array_length(saved.project_evidence#>'{specificationRecovery,priorReviews}')=0 else true end
   and review.mission_id=saved.id and review.role='review' and review.job_key='review' and review.status='queued'
   and review.attempts=0 and review.result is null and review.lease is null and review.lease_until is null
   and review.dependencies=array['compose']::text[] and worker.project_id=p.id and worker.parent_id=preparation_node.id
   and worker.kind='worker' and worker.status='active' and worker.deadline>now() and 'analysis'=any(worker.tools)
   and not 'development'=any(worker.tools) and worker.agent_id=review.agent_id
   and binding.contract_hash=encode(sha256(convert_to(project_canonical(worker.acceptance),'UTF8')),'hex')
   and not exists(select 1 from project_worker_contracts where target_assignment=review.id)
   and not exists(select 1 from project_worker_admissions where assignment_id=review.id)
   and not exists(select 1 from mission_calls where job_id=review.id)
   and not exists(select 1 from mission_assignments where mission_id=saved.id and (role='revise' or role='review' and id<>review.id))
   and exists(select 1 from mission_assignments candidate join project_worker_admissions admission on admission.assignment_id=candidate.id
    where candidate.mission_id=saved.id and candidate.role='compose' and candidate.job_key='compose' and candidate.status='completed'
     and candidate.agent_id<>review.agent_id and candidate.result#>>'{specificationNormalization,operation}'='canonical-validation-and-contract-expansion'
     and candidate.result#>>'{specificationNormalization,expandedHash}'=encode(sha256(convert_to(candidate.result->>'text','UTF8')),'hex')
     and candidate.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb);

  update agent_missions set status='running',updated_at=now() where id=coordinator.id;
  update work_projects set status='running',updated_at=now(),
   detail='Continuing the saved project after correcting work preparation. Existing approval, completed work and spending are preserved.' where id=p.id;
  select * into strict p from work_projects where id=p.id;
  perform project_publish(p.id,p.detail);return to_jsonb(p);
 end if;

 if p_action='resume' and p.status in ('paused','blocked') and p.phase='research'
  and exists(select 1 from agent_missions m where m.id=p.active_mission_id and m.project_kind='management' and m.status='blocked') then
  select * into coordinator from agent_missions where id=p.active_mission_id;
  select * into saved from agent_missions where id::text=coordinator.project_evidence->>'previousMissionId';
  select * into saved_run from project_runs where project_id=p.id and mission_id=saved.id;
  select * into grant_row from project_organization_authority where project_id=p.id;
  select * into grant_event from project_events where project_id=p.id and event='organization_financial_authority' and created_at=grant_row.created_at order by id limit 1;
  select * into block_event from project_events where project_id=p.id and event='block' order by created_at desc,id desc limit 1;
  select * into checkpoint_event from project_events where project_id=p.id and event='child' and created_at=saved.created_at order by id limit 1;
  if not coalesce((
   p.organization_version=1 and not project_provider_mode(p.id)
   and p.deadline>now() and p.lease is null and p.lease_until is null
   and p.spec is null and p.approval_hash is null and p.approved_hash is null
   and p.cycles=0 and p.milestone_index=0 and p.verified_sha is null and p.preview is null
   and grant_row.autonomous_execution and grant_row.ceiling_microusd>0
   and grant_row.per_call_microusd>0 and grant_row.per_call_microusd<=grant_row.ceiling_microusd
   and standalone_authorize_scope(grant_row.owner_id,p.actor_id,p.chat_id)
   and grant_row.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
   and grant_event.data=jsonb_build_object('owner',grant_row.owner_id,'objectiveHash',grant_row.objective_hash,
    'ceilingMicrousd',grant_row.ceiling_microusd,'perCallMicrousd',grant_row.per_call_microusd,'autonomousExecution',true,
    'terms',jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,'repositoryId',p.repository_id,
     'repository',p.repository_full_name,'deadline',grant_event.data#>>'{terms,deadline}',
     'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance)))
   and (grant_event.data#>>'{terms,deadline}')::timestamptz=p.deadline
   and coordinator.project_id=p.id and coordinator.calls>0
   and exists(select 1 from mission_assignments j join project_organization_assignments b on b.assignment_id=j.id
    join project_organization_nodes n on n.id=b.node_id
    where j.mission_id=coordinator.id and j.role='work' and j.status='failed' and j.attempts>0
     and j.agent_id=n.agent_id and n.project_id=p.id and n.id::text=coordinator.project_evidence->>'organizationNodeId'
     and j.payload->>'organizationNodeId'=n.id::text
     and b.contract_hash=encode(sha256(convert_to(project_canonical(n.acceptance),'UTF8')),'hex'))
   and coordinator.created_at>=saved.created_at and block_event.created_at>=coordinator.created_at
   and block_event.data->>'detail'='Project management cannot achieve its objective within bounded retry authority'
   and p.impediment->>'impediment'=block_event.data->>'detail' and p.impediment->>'step'='research'
   and exists(select 1 from project_organization_nodes n where n.id::text=coordinator.project_evidence->>'organizationNodeId'
    and n.project_id=p.id and n.kind='project_director' and n.parent_id is null and n.status='active' and n.deadline>now())
   and (p.status='blocked' and p.detail=block_event.data->>'detail'
    or p.status='paused' and exists(select 1 from project_events e where e.project_id=p.id and e.event='pause'
      and e.created_at=p.updated_at and e.created_at>=block_event.created_at and e.data->>'previous_status'='blocked'))
   and saved.project_id=p.id and saved.project_kind='research' and saved.repository_id is null
   and (saved.status='running' and saved.deadline>now() or saved.status='blocked'
    and saved.deadline<=now() and saved.detail='Mission deadline reached. Inspect partial results; no new work will start.')
   and saved.deadline>saved.created_at and saved.deadline<=p.deadline
   and saved.calls=0 and saved.routing_calls=0 and saved.reserved_tokens=0 and saved.actual_tokens=0 and saved.result is null
   and not exists(select 1 from jsonb_array_elements(saved.team) member where not exists(
    select 1 from managed_agents a join project_organization_nodes n on n.agent_id=a.id
     where a.id::text=member->>'id' and a.version=(member->>'version')::integer and a.config=member->'config' and not a.archived
      and n.project_id=p.id and n.kind='worker' and n.parent_id::text=coordinator.project_evidence->>'organizationNodeId'
      and n.status='active' and n.deadline>now()))
   and saved_run.kind='research' and saved_run.binding is null and saved_run.outcome is null and saved_run.milestone_index=p.milestone_index
   and saved_run.ordinal=(select max(r.ordinal) from project_runs r where r.project_id=p.id)
   and checkpoint_event.data->>'kind'='research' and checkpoint_event.data->>'objective'=saved.objective
   and checkpoint_event.data->'evidence'=saved.project_evidence
   and (select count(*) from mission_assignments j where j.mission_id=saved.id)=1
   and exists(select 1 from mission_assignments j where j.mission_id=saved.id and j.role='plan' and j.job_key='plan'
    and j.status='queued' and j.attempts=0 and j.result is null and j.detail is null and j.lease is null and j.lease_until is null
    and j.payload='{}'::jsonb and cardinality(j.dependencies)=0 and j.heartbeat_at is null
    and j.instruction='Decompose the objective into bounded assignments and verifiable deliverables.'
    and exists(select 1 from jsonb_array_elements(saved.team) member where member->>'id'=j.agent_id::text)
    and exists(select 1 from project_organization_nodes n where n.project_id=p.id and n.agent_id=j.agent_id and n.kind='worker'
     and n.parent_id::text=coordinator.project_evidence->>'organizationNodeId' and n.status='active' and n.deadline>now()
     and exists(select 1 from project_organization_assignments b where b.assignment_id=j.id and b.node_id=n.id
      and b.contract_hash=encode(sha256(convert_to(project_canonical(n.acceptance),'UTF8')),'hex'))))
   and not exists(select 1 from mission_calls c join mission_assignments j on j.id=c.job_id where j.mission_id=saved.id)
   and not exists(select 1 from project_worker_contracts c where c.project_id=p.id)
   and not exists(select 1 from agent_tasks t join mission_assignments j on j.id=t.id where j.mission_id=saved.id)
   and not exists(select 1 from agent_missions m where m.project_id=p.id and m.id<>saved.id and m.status in ('draft','running','awaiting_approval'))
   and not exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id where m.project_id=p.id
    and (j.lease is not null or j.lease_until is not null or j.status in ('running','waiting_external')))
   and not exists(select 1 from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id
    where m.project_id=p.id and (c.status<>'completed' or c.actual_tokens is null or c.organization_exposure_microusd is null))
   and not exists(select 1 from benchmark_budget_calls c join benchmark_budget_accounts a on a.id=c.account_id
    where a.developer_project_id=p.id and (c.state<>'settled' or c.actual_tokens is null
      or not exists(select 1 from benchmark_dollar_exposures e where e.call_id=c.id)))
   and not project_provider_request_pending(p.id)
   and not exists(select 1 from project_events e where e.project_id=p.id and e.event='resume'
    and e.data->>'recovery'='unstarted-research-commissioning' and e.data->>'checkpointMissionId'=saved.id::text)
   and (select count(*) from agent_missions where project_id=p.id)<p.max_missions
   and (select coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) from agent_missions where project_id=p.id)<p.token_allowance
   and (select coalesce(sum(c.organization_exposure_microusd),0) from mission_calls c join mission_assignments j on j.id=c.job_id
    join agent_missions m on m.id=j.mission_id where m.project_id=p.id)
    +(select coalesce(sum(e.exposure_microusd),0) from benchmark_dollar_exposures e join benchmark_budget_calls c on c.id=e.call_id
      join benchmark_budget_accounts a on a.id=c.account_id where a.developer_project_id=p.id and c.legacy_mission_call_id is null)<grant_row.ceiling_microusd
  ),false) then raise exception 'Only an authorized, never-executed research checkpoint stranded by bounded commissioning failure can resume';end if;
  next_deadline:=case when saved.deadline<=now() then least(p.deadline,now()+(saved.deadline-saved.created_at)) else saved.deadline end;
  -- Renew only the unused internal execution window, never its parent's owner
  -- deadline or resource limits. No SMART contract is manufactured here.
  update agent_missions set status='running',deadline=next_deadline,detail=null,updated_at=now() where id=saved.id;
  update work_projects set status='running',active_mission_id=saved.id,
   detail='Resuming saved research after correction of commissioning; existing authorization, charges and failure history are preserved.',
   updated_at=now() where id=p.id;
  insert into project_events(project_id,event,data) values(p.id,'resume',jsonb_build_object(
   'text',p_text,'previous_status',p.status,'recovery','unstarted-research-commissioning',
   'checkpointMissionId',saved.id,'sourceMissionId',coordinator.id,'managerId',coordinator.project_evidence->>'organizationNodeId',
   'blockEventId',block_event.id,'authorizationEventId',grant_event.id,'priorMissionDeadline',saved.deadline,
   'missionDeadline',next_deadline,'parentDeadline',p.deadline,'additionalPaidInference',0));
  select * into strict p from work_projects where id=p.id;
  perform project_publish(p.id,p.detail);return to_jsonb(p);
 end if;

 if p_action='resume' and p.status='failed' then
  -- The outer control already holds the mission-state lock and authenticated
  -- actor/chat project row. No failure string alone is execution authority.
  select * into final_run from project_runs
   where project_id=p.id and kind='development' and outcome->>'head'=p.verified_sha
   order by ordinal desc limit 1;
  select * into development from agent_missions where id=final_run.mission_id;
  select * into implementation from mission_assignments
   where mission_id=development.id and role='development';
  select * into failure from project_events where project_id=p.id and event='failed'
   order by created_at desc,id desc limit 1;
  select md5(jsonb_build_object('phase',p.phase,'milestone',p.milestone_index,'mission',p.active_mission_id,'head',p.verified_sha,
   'completed',(select coalesce(jsonb_agg(jsonb_build_array(j.id,j.result) order by j.id),'[]') from mission_assignments j where j.mission_id=p.active_mission_id and j.status='completed'),
   'external',(select coalesce(jsonb_agg(jsonb_build_array(t.id,t.status,t.external->>'issueNumber',t.external->>'prNumber',t.external->>'runId',t.external->>'headSha') order by t.id),'[]') from agent_tasks t join mission_assignments j on j.id=t.id where j.mission_id=p.active_mission_id)
  )::text) into progress;
  if not coalesce((
   p.phase='assessment' and p.active_mission_id is null and p.lease is null and p.lease_until is null
   and p.deadline>now() and p.approved_hash is not null and p.approved_hash=p.approval_hash
   and jsonb_typeof(p.spec)='object' and jsonb_typeof(p.spec->'finalContract')='object'
   and p.milestone_index=jsonb_array_length(p.spec->'milestones') and p.milestone_index>0
   and p.verified_sha~'^[a-f0-9]{40}$'
   and p.impediment->>'kind'='failed' and p.impediment->>'step'=p.phase
   and p.detail like 'Project coordination error:%' and p.impediment->>'impediment'=p.detail
   and p.error_signature=md5(p.detail) and p.repeated_errors>=2 and p.progress_signature=progress
   and failure.data#>>'{cause,detail}'=p.detail
   and failure.data#>>'{cause,impediment,step}'=p.phase
   and failure.data->>'ownerAgentId'=p.completion_contract->>'ownerAgentId'
   and failure.created_at>=final_run.created_at
   and final_run.ordinal=(select max(r.ordinal) from project_runs r where r.project_id=p.id and r.kind='development')
   and development.project_id=p.id and development.project_kind='development' and development.status='completed'
   and (select count(*) from mission_assignments j where j.mission_id=development.id and j.role='development')=1
   and implementation.status='completed' and final_run.outcome->>'taskId'=implementation.id::text
   and final_run.outcome->'verification'=implementation.result->'verification'
   and final_run.binding->>'projectId'=p.id::text and final_run.binding->>'scopeHash'=p.approved_hash
   and final_run.binding->'contract'=p.spec->'finalContract'
   and final_run.binding->>'contractHash'=encode(sha256(convert_to(project_canonical(final_run.binding->'contract'),'UTF8')),'hex')
   and implementation.result#>>'{verification,observedHeadSha}'=p.verified_sha
   and implementation.result#>>'{verification,testedHeadSha}'=p.verified_sha
   and implementation.result#>>'{verification,reviewedHeadSha}'=p.verified_sha
   and implementation.result#>'{verification,projectAcceptance,passed}'='true'::jsonb
   and implementation.result#>>'{verification,projectAcceptance,projectId}'=p.id::text
   and implementation.result#>>'{verification,projectAcceptance,headSha}'=p.verified_sha
   and implementation.result#>>'{verification,projectAcceptance,contractHash}'=final_run.binding->>'contractHash'
   and jsonb_array_length(implementation.result#>'{verification,projectAcceptance,checks}')=jsonb_array_length(final_run.binding#>'{contract,scenarios}')
   and not exists(select 1 from jsonb_array_elements(implementation.result#>'{verification,projectAcceptance,checks}') with ordinality ck(v,n)
    where ck.v->'passed' is distinct from 'true'::jsonb or ck.v->>'name' is distinct from final_run.binding#>>array['contract','scenarios',(ck.n-1)::text,'name'])
   and p.preview->'immutable'='true'::jsonb and p.preview->>'headSha'=p.verified_sha
   and p.preview#>'{browserAcceptance,passed}'='true'::jsonb
   and p.preview#>>'{browserAcceptance,projectId}'=p.id::text
   and p.preview#>>'{browserAcceptance,headSha}'=p.verified_sha
   and p.preview#>>'{browserAcceptance,deploymentId}'=p.preview->>'deploymentId'
   and p.preview#>>'{browserAcceptance,statusId}'=p.preview->>'statusId'
   and p.preview#>>'{browserAcceptance,url}'=p.preview->>'url'
   and p.preview#>>'{browserAcceptance,contractHash}'=encode(sha256(convert_to(project_canonical(p.spec->'finalContract'),'UTF8')),'hex')
   and jsonb_array_length(p.preview#>'{browserAcceptance,checks}')=jsonb_array_length(p.spec#>'{finalContract,scenarios}')
   and not exists(select 1 from jsonb_array_elements(p.preview#>'{browserAcceptance,checks}') with ordinality ck(v,n)
    where ck.v->'passed' is distinct from 'true'::jsonb or ck.v->>'name' is distinct from p.spec#>>array['finalContract','scenarios',(ck.n-1)::text,'name'])
   -- A failed/superseded reviewer remains an attempted assessment even if a
   -- later preview update cleared the active pointer. Never purchase it again.
   and not exists(select 1 from project_runs r where r.project_id=p.id and r.kind='assessment' and r.ordinal>final_run.ordinal)
   and not exists(select 1 from agent_missions m where m.project_id=p.id and m.project_kind='assessment'
    and (m.created_at>=final_run.created_at or m.project_evidence->>'approvedScopeHash'=p.approved_hash
     and m.project_evidence#>>'{finalIntegratedEvidence,head}'=p.verified_sha))
   and not exists(select 1 from agent_missions m where m.project_id=p.id and m.status in('draft','running','awaiting_approval'))
   and not exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id
    where m.project_id=p.id and (j.lease is not null or j.lease_until is not null))
   and not exists(select 1 from agent_tasks t join mission_assignments j on j.id=t.id join agent_missions m on m.id=j.mission_id
    where m.project_id=p.id and t.status in('dispatching','submitted'))
   and not project_provider_request_pending(p.id)
   and (select count(*) from agent_missions where project_id=p.id)<p.max_missions
   and (select coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) from agent_missions where project_id=p.id)<p.token_allowance
  ),false) then raise exception 'Only an unstarted assessment with unchanged approved evidence and diagnosed coordinator failure can resume';end if;
  -- No attempt, counter, error signature, proof or grant is reset. Existing
  -- provider checkpoint authority must still be live after this status change;
  -- any failure rolls back the entire control operation.
  update work_projects set status='running',
   detail='Resuming the unstarted assessment after correction of its recorded coordinator defect; existing scope, history and allowances are unchanged.',
   updated_at=now() where id=p.id;
  if project_org_package_execution_required(p.id) then
   if not project_org_package_checkpoint_live(p.id) then raise exception 'Existing assessment checkpoint authority is unavailable';end if;
  elsif project_provider_mode(p.id) then
   raise exception 'Provider-managed assessment recovery requires existing checkpoint authority';
  elsif not exists(select 1 from agent_tasks t where t.id=implementation.id
   and t.status='ready' and t.kind='development' and t.agent_id=implementation.agent_id
   and t.repository_id=development.repository_id and development.repository_id=p.repository_id
   and t.repository_full_name=p.repository_full_name
   and t.initial_input=implementation.payload->>'development_input' and t.input=t.initial_input
   and exists(select 1 from jsonb_array_elements(development.team) member
    where member->>'id'=implementation.agent_id::text and member->'config'=t.snapshot
     and (member->>'version')::integer=t.definition_version)
   and exists(select 1 from managed_agents a where a.id=implementation.agent_id and a.actor_id=t.actor_id)
   and exists(select 1 from chats ch where ch.id=t.chat_id and ch.actor_id=t.actor_id)
   and t.external->'receipt'=implementation.result#>'{external,receipt}'
   and t.external#>>'{receipt,outcome}'='READY'
   and t.external#>>'{receipt,repository}'=t.repository_full_name
   and t.external#>>'{receipt,issue_number}'=t.external->>'issueNumber'
   and t.external#>>'{receipt,run_id}'~'^[1-9][0-9]*$'
   and t.external#>>'{receipt,tested_head_sha}'=p.verified_sha
   and t.external#>>'{receipt,reviewed_head_sha}'=p.verified_sha
   and t.external#>'{receipt,projectAcceptance}'=implementation.result#>'{verification,projectAcceptance}'
   and t.external#>>'{receipt,checks,build}'='success'
   and ((t.external#>>'{receipt,checks,repair}'='skipped'
     and t.external#>>'{receipt,checks,test}'='true' and t.external#>>'{receipt,checks,review}'='pass'
     and t.external#>>'{receipt,checks,retest}' in('','skipped') and t.external#>>'{receipt,checks,final_review}' in('','skipped'))
    or (t.external#>>'{receipt,checks,repair}'='success'
     and t.external#>>'{receipt,checks,retest}'='true' and t.external#>>'{receipt,checks,final_review}'='pass'))
  ) then
   raise exception 'Existing independently reviewed native source is unavailable';
  end if;
  insert into project_events(project_id,event,data) values(p.id,'resume',jsonb_build_object(
   'text',p_text,'approval_hash',p.approved_hash,'previous_status','failed',
   'recovery','unstarted-assessment-coordination','failureEventId',failure.id,
   'developmentMissionId',development.id,'taskId',implementation.id,'verifiedHead',p.verified_sha,
   'priorImpediment',p.impediment,'errorSignature',p.error_signature,'repeatedErrors',p.repeated_errors,
   'additionalPaidInference',0));
  select * into strict p from work_projects where id=p.id;
  perform project_publish(p.id,p.detail);
  return to_jsonb(p);
 end if;

 -- Non-scope notes are events, not clarifications. No lease, budget, mission,
 -- approved scope, existing research or verified implementation is changed.
 if p_action='note' and p.status not in ('completed','stopped') then
  if length(trim(p_text)) not between 1 and 4000 then raise exception 'Project note exceeds permitted length';end if;
  insert into project_events(project_id,event,data) values(p.id,'note',jsonb_build_object('text',p_text,'phase',p.phase,'status',p.status,'active_mission_id',p.active_mission_id));
  return to_jsonb(p);
 end if;
 -- Factual context provided after independently reviewed research only needs a
 -- revised specification, not another research mission. Never relax approvals.
 if p_action='context' and p.approved_hash is null and p.phase in ('specification','approval')
    and p.status in ('running','awaiting_input','awaiting_approval') then
  if length(trim(p_text)) not between 1 and 4000 or length(p.clarifications)+length(p_text)>8000 then
    raise exception 'Project context exceeds the approved context limit';
  end if;
  if not exists(
    select 1 from project_runs r join agent_missions m on m.id=r.mission_id
    where r.project_id=p.id and r.kind='research' and m.status='completed'
      and r.outcome is not null and coalesce((r.outcome->>'superseded')::boolean,false)=false
  ) then raise exception 'Reviewed research is required before context-only replanning';end if;
  if p.active_mission_id is not null then
   if exists(select 1 from agent_missions where id=p.active_mission_id and status in ('draft','running','awaiting_approval')) then
    perform control_mission(p.active_mission_id,'stop');
   end if;
   update project_runs set outcome=coalesce(outcome,'{}'::jsonb)||
     jsonb_build_object('superseded',true,'reason','Replanning with new factual context')
   where mission_id=p.active_mission_id;
  end if;
  update work_projects set clarifications=clarifications||E'\\nVERIFIED CONTEXT: '||p_text,
    spec=null,approval_hash=null,approved_hash=null,phase='specification',status='running',
    active_mission_id=null,lease=null,lease_until=null,
    detail=case when p.organization_version=1 and not public.project_provider_mode(p.id) and public.project_standing_authorization(p.id) is not null then 'Reviewed research retained. Replanning the specification using supplied context; the revised scope is decided under your standing authorization.' else 'Reviewed research retained. Replanning the specification using supplied context; explicit scope approval remains required.' end,
    updated_at=now() where id=p.id;
  insert into project_events(project_id,event,data) values(p.id,'context',jsonb_build_object('text',p_text,'preserved_phase','research'));
  select * into strict p from work_projects where id=p.id;
  perform project_publish(p.id,p.detail);
  return to_jsonb(p);
 end if;
 if p_action='amend' and p.status not in ('completed','stopped') then
  if length(trim(p_text)) not between 1 and 4000 or length(p.clarifications)+length(p_text)>8000 then raise exception 'Clarification exceeds project context limit';end if;
  if p.active_mission_id is not null then
   if exists(select 1 from agent_missions where id=p.active_mission_id and status in ('draft','running','awaiting_approval')) then perform control_mission(p.active_mission_id,'stop');end if;
   update project_runs set outcome=coalesce(outcome,'{}'::jsonb)||jsonb_build_object('superseded',true,'reason','Explicit user clarification requires revised scope approval') where mission_id=p.active_mission_id;
  end if;
  update work_projects set clarifications=clarifications||E'\nUSER AMENDMENT: '||p_text,approved_hash=null,approval_hash=null,spec=null,phase='research',status=case when p.status='paused' then 'paused' else 'running' end,active_mission_id=null,lease=null,lease_until=null,milestone_index=0,detail=case when p.organization_version=1 and not public.project_provider_mode(p.id) and public.project_standing_authorization(p.id) is not null then 'Your project clarification is saved. I will revise research/specification and decide the revised scope under your standing authorization; prior work and charges are preserved.' else 'Your project clarification is saved. I will revise research/specification and request a new scope approval; prior work and charges are preserved.' end||case when p.status='paused' then ' The project remains paused until you explicitly resume it.' else '' end,updated_at=now() where id=p.id;
 elsif p_action in ('pause','stop') and p.status not in ('completed','stopped') then
  update work_projects set status=case when p_action='pause' then 'paused' else 'stopped' end,lease=null,lease_until=null,detail='Project '||p_action||'d. An already admitted external dispatch may still finish; no new work will be authorized.',updated_at=now() where id=p.id;
  update mission_assignments set status=case when role='development' and exists(select 1 from agent_tasks where id=mission_assignments.id) then 'waiting_external' else 'queued' end,lease=null,lease_until=null where mission_id=p.active_mission_id and status='running';
 elsif p_action='resume' and p.status in ('paused','blocked') and p.deadline>now() then
  if p.active_mission_id is not null and exists(select 1 from agent_missions where id=p.active_mission_id and (status in ('blocked','stopped') or deadline<=now())) then raise exception 'This milestone is blocked or expired. Explain the blocker before asking for a revised project scope; budgets are not reset by resume';end if;
  update work_projects set status='running',failures=0,detail='Resuming the saved project and its existing budgets.',updated_at=now() where id=p.id;
 elsif p_action='approve' and p.status='awaiting_approval' and p_hash=p.approval_hash and p.repository_id is not null and p.baseline_sha~'^[a-f0-9]{40}$' and p.deadline>now() then
  update work_projects set approved_hash=approval_hash,status='running',phase='development',milestone_index=0,active_mission_id=null,detail='Approved scoped project. Successive isolated draft increments and preview verification are authorized; production merge is not.',updated_at=now() where id=p.id;
 elsif p_action='answer' and p.status in ('awaiting_input','awaiting_approval') and p.approved_hash is null then
  if length(trim(p_text)) not between 1 and 4000 or length(p.clarifications)+length(p_text)>8000 then raise exception 'Clarification exceeds project context limit';end if;
  if p_repository is not null and not exists(select 1 from repo_sync_runs where id=p_repository) then raise exception 'Connected repository unavailable';end if;
  if p.verified_sha is not null and p_repository is not null and p_repository is distinct from p.repository_id then raise exception 'A verified project cannot silently change target repository; start a separate project for porting';end if;
  update work_projects set clarifications=clarifications||E'\nUSER CLARIFICATION: '||p_text,repository_id=coalesce(p_repository,repository_id),status='running',phase=case when spec is not null and p_repository is not null and lower(trim(p_text))=(select lower(repository_full_name) from repo_sync_runs where id=p_repository) then 'approval' when spec is not null then 'specification' else 'research' end,active_mission_id=null,approval_hash=null,lease=null,lease_until=null,detail='Incorporating your clarification before scope approval.',updated_at=now() where id=p.id;
 else raise exception 'Project action is unavailable or approval is stale';end if;
 insert into project_events(project_id,event,data) values(p.id,p_action,jsonb_build_object('text',p_text,'approval_hash',p_hash,'previous_status',p.status));
 select * into strict p from work_projects where id=p.id;perform project_publish(p.id,coalesce(p.detail,p.status));return to_jsonb(p);
end $function$;

CREATE OR REPLACE FUNCTION public.create_mission(p_id uuid, p_objective text, p_agents uuid[], p_minutes integer DEFAULT 20, p_repository uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare m agent_missions; team_data jsonb; n integer;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 -- Serialize creation retries, including a retry racing the initial insert.
 perform pg_advisory_xact_lock(hashtextextended(p_id::text,0));
 select * into m from agent_missions where id=p_id;
 if found then
  if m.objective is distinct from p_objective or m.max_minutes is distinct from p_minutes or m.repository_id is distinct from p_repository
   or (select array_agg((v->>'id')::uuid order by v->>'id') from jsonb_array_elements(m.team) v) is distinct from (select array_agg(x order by x) from unnest(p_agents) x)
  then raise exception 'Mission identity conflict'; end if;
  return to_jsonb(m);
 end if;
 if cardinality(p_agents) not between 1 and 3 or cardinality(p_agents)<>(select count(distinct x) from unnest(p_agents) x) then raise exception 'Choose one to three distinct saved agents'; end if;
 select jsonb_agg(to_jsonb(a) order by array_position(p_agents,a.id)),count(*) into team_data,n from managed_agents a where id=any(p_agents) and not archived;
 if n<>cardinality(p_agents) then raise exception 'Agent unavailable'; end if;
 if exists(select 1 from jsonb_array_elements(team_data) a where length(p_objective)>(a->'config'->>'maxInputChars')::integer) then raise exception 'Objective exceeds saved agent input limit'; end if;
 if p_repository is not null and not exists(select 1 from repo_sync_runs where id=p_repository) then raise exception 'Repository unavailable'; end if;
 insert into agent_missions(id,objective,team,max_minutes,repository_id) values(p_id,p_objective,team_data,p_minutes,p_repository) returning * into m;
 insert into mission_assignments(mission_id,job_key,role,agent_id,instruction) values(m.id,'plan','plan',p_agents[1],'Decompose the objective into bounded assignments and verifiable deliverables.');
 return to_jsonb(m);
end $function$;

CREATE OR REPLACE FUNCTION public.developer_bind_assessment_account()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare a benchmark_budget_accounts;p work_projects;
begin
 if new.project_id is null or new.project_kind<>'assessment' then return new;end if;
 select account.* into a from benchmark_budget_accounts account join mission_assignments job on job.id=account.developer_task_id
 join project_runs run on run.mission_id=job.mission_id
 where account.developer_project_id=new.project_id order by run.milestone_index desc,run.created_at desc limit 1;
 if a.id is null then return new;end if;
 select * into p from work_projects where id=new.project_id;
 insert into benchmark_mission_bindings(mission_id,account_id,experiment_id,baseline_sha,developer_project_id)
 values(new.id,a.id,null,p.baseline_sha,p.id) on conflict(mission_id) do nothing;
 if not exists(select 1 from benchmark_mission_bindings where mission_id=new.id and account_id=a.id and developer_project_id=p.id) then raise exception 'Assessment canonical account binding differs';end if;
 return new;
end $function$;

CREATE OR REPLACE FUNCTION public.developer_current_mission_authority(p_mission uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
 select to_jsonb(a) from benchmark_mission_bindings b
 join benchmark_budget_accounts acct on acct.id=b.account_id and acct.arm='developer'
 join agent_missions m on m.id=b.mission_id
 join work_projects p on p.id=b.developer_project_id and p.id=m.project_id
 join benchmark_native_spending_approvals a on a.account_id=acct.id and a.developer_authority is not null
 where b.mission_id=p_mission and a.revoked_at is null and acct.frozen_at is null
 and p.status='running' and m.status='running' and p.active_mission_id=m.id
 and a.deadline>now() and p.deadline>now() and a.developer_authority->>'scopeHash'=p.approved_hash
 and p.approved_hash=p.approval_hash and standalone_verify_scope(a.owner_id,p.actor_id,p.chat_id)
 and a.developer_authority->'completionContract'=p.completion_contract
 and exists(select 1 from mission_assignments original_job join project_runs original_run on original_run.mission_id=original_job.mission_id where original_job.id=a.task_id and original_run.binding=a.developer_authority->'binding')
 and not exists(select 1 from benchmark_native_spending_approvals child where child.previous_developer_approval_id=a.id)
$function$;

CREATE OR REPLACE FUNCTION public.developer_standing_authorization(p_owner uuid, p_project uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 select s.id from public.developer_standing_authorizations s
  where s.owner_id=p_owner and s.revoked_at is null and p_project is not null
   and (s.project_id=p_project
    or (s.project_id is null and exists(select 1 from public.work_projects w where w.id=p_project and w.created_at>=s.granted_at)))
  order by (s.project_id is null),s.granted_at limit 1;
$function$;

CREATE OR REPLACE FUNCTION public.finish_work_project(p_id uuid, p_lease uuid, p_action text, p_data jsonb DEFAULT '{}'::jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare spec_raw text; spec_feedback text; spec_source_id text; spec_cont benchmark_full_continuations; spec_checkpoint_data jsonb; spec_source mission_assignments; spec_spent bigint; spec_required integer; spec_future integer; spec_milestones integer; spec_hash text; spec_recovery_key text; spec_block text; spec_mid uuid; spec_agents uuid[]; p work_projects; signature text; action text:=p_action; payload jsonb:=p_data; ok boolean; terminal_failure boolean:=false; stall_window interval:=interval '45 minutes';
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from work_projects where id=p_id for update;
 if not found or p.status<>'running' or p_lease is null or p.lease_until is null or p.lease is distinct from p_lease or p.lease_until<=now() or p.deadline<=now() then return false;end if;

 -- The existing lease/deadline gate above remains authoritative. Waiting for an
 -- owner decision is not execution inactivity: a database-proven owner wait
 -- suspends the clock, and the clock restarts when the wait ends.
 if action='wait' and (public.project_waiting_on_owner(p.id)
  or (public.project_initial_financial_wait(p)
   and not exists(select 1 from public.project_organization_authority where project_id=p.id))) then
  update public.work_projects set progress_signature=null,progress_since=null where id=p.id;
  return public.finish_work_project_lifecycle(p_id,p_lease,action,payload);
 end if;
 -- Existing engineering workflows can legitimately run for more than an hour.
 -- Preserve their two-hour reconciliation window; ordinary phase work is shorter.
 if exists(select 1 from agent_tasks t join mission_assignments j on j.id=t.id where j.mission_id=p.active_mission_id) then stall_window:=interval '2 hours';end if;
 -- Activity counters, polling timestamps and repeated analysis are not progress.
 -- Count completed artifacts and externally observed task transitions only.
 select md5((jsonb_build_object('phase',p.phase,'milestone',p.milestone_index,'mission',p.active_mission_id,'head',p.verified_sha,
  'completed',(select coalesce(jsonb_agg(jsonb_build_array(j.id,j.result) order by j.id),'[]') from mission_assignments j where j.mission_id=p.active_mission_id and j.status='completed'),
  'external',(select coalesce(jsonb_agg(jsonb_build_array(t.id,t.status,t.external->>'issueNumber',t.external->>'prNumber',t.external->>'runId',t.external->>'headSha') order by t.id),'[]') from agent_tasks t join mission_assignments j on j.id=t.id where j.mission_id=p.active_mission_id)
 )||public.project_native_progress(p.active_mission_id))::text) into signature;
 if p.progress_signature is distinct from signature or p.progress_since is null then
  update work_projects set progress_signature=signature,progress_since=now(),error_signature=null,repeated_errors=0 where id=p.id;
 elsif action='wait' and greatest(p.progress_since,
  coalesce(public.project_owner_wait_ended_at(p.id),p.progress_since),
  coalesce((select max(e.created_at) from public.project_events e where e.project_id=p.id and e.event='retained_package_transport_retry'
    and jsonb_typeof(e.data->'priorProject')='object' and e.data#>>'{priorProject,id}'=p.id::text
    and e.data->>'missionId'=p.active_mission_id::text
    and e.data#>>'{proof,scopeHash}'=p.approved_hash
    and exists(select 1 from mission_assignments recovered_job join project_events source
     on source.id::text=recovered_job.payload#>>'{deterministicPackageCommissioning,receiptId}'
     and source.project_id=p.id and source.event='resume' and source.data->>'recovery'='deterministic-package-commissioning'
     where recovered_job.id::text=e.data->>'assignmentId' and recovered_job.mission_id=p.active_mission_id
      and e.data->>'receiptId'=source.id::text and e.data->'proof'=source.data
      and source.data->>'operation'='native-package-resource-repair'
      and (e.data->>'priorAttempts'=recovered_job.attempts::text
       or e.data->>'priorAttempts'=(recovered_job.attempts::bigint-1)::text))),p.progress_since),

  coalesce((select max(e.created_at) from public.project_events e
   where e.project_id=p.id and (
   (e.event='resume' and
    (e.data->>'previous_status'='paused' or e.data->>'recovery'='management-context-preparation'
     or e.data->>'recovery'='deterministic-review-commissioning'
      and e.data->>'sourceMissionId'=p.active_mission_id::text
      and exists(select 1 from mission_assignments recovered_job where recovered_job.mission_id=p.active_mission_id
       and recovered_job.id::text=e.data->>'assignmentId'
       and recovered_job.payload->'deterministicReviewCommissioning'=jsonb_build_object(
        'assignmentId',e.data->>'reviewAssignmentId','checkpointMissionId',e.data->>'checkpointMissionId'))))
   or (e.event='research_resource_authorization'
    and e.data#>>'{priorMission,id}'=p.active_mission_id::text
    and exists(select 1 from project_execution_windows owner_window where owner_window.id::text=e.data->>'windowId'
     and owner_window.project_id=p.id and owner_window.owner_id::text=e.data->>'ownerId'
     and owner_window.cutoff=p.deadline))
   or (e.event='accepted_assessment_window_authorized' and p.phase='assessment'
    and e.data->>'authorizationId'=project_org_accepted_assessment_window(p.id)->>'authorizationId'
    and (p.active_mission_id is null or exists(select 1 from agent_missions assessment
     where assessment.id=p.active_mission_id and assessment.project_id=p.id and assessment.project_kind='assessment'
      and assessment.project_evidence->>'acceptedAssessmentAuthorizationId'=e.data->>'authorizationId')))
   or (e.event='package_visual_correction_activated'
    and e.data->>'authorizationId'=project_org_package_visual_correction_window(p.id)->>'authorizationId'
    and project_org_package_visual_correction_window(p.id)->'activated' IS NOT DISTINCT FROM 'true'::jsonb)
   or (e.event='mission_provider_availability_recovered'
    and e.data->'localAdmissionRecovery'='true'::jsonb
    and e.data->>'missionId'=p.active_mission_id::text
    and exists(select 1 from public.mission_assignments recovered_job
     where recovered_job.id::text=e.data->>'jobId'
      and recovered_job.mission_id=p.active_mission_id))
  )),p.progress_since))<=now()-stall_window then
  action:='block';
  payload:=jsonb_build_object('detail','No new completed artifact or external execution transition for '||stall_window||' in '||p.phase||'. Work is blocked; saved results and charges are retained.',
   'impediment',jsonb_build_object('kind','blocked','step',p.phase,'impediment','Saved execution has made no observable progress for '||stall_window||'.',
    'attempted',jsonb_build_array('Inspected persisted assignment artifacts and external task transitions; repeated polling is not execution.'),
    'minimumAction',case when p.phase in ('delivery','assessment') and p.verified_sha is not null
     then 'Restore the private Preview receipt for verified commit '||p.verified_sha||'; retain the approved acceptance contract.'
     else 'Restore the stalled worker or external workflow for saved mission '||coalesce(p.active_mission_id::text,'in project '||p.id)||', then resume within the existing authorization.' end));
 end if;
 if action='error' then
  if p.error_signature=md5(coalesce(payload->>'detail','')) and p.progress_signature=signature then
   update work_projects set repeated_errors=repeated_errors+1 where id=p.id;
   if p.repeated_errors>=1 then terminal_failure:=public.project_standing_authorization(p.id) is null;action:='block';end if;
  else update work_projects set error_signature=md5(coalesce(payload->>'detail','')),repeated_errors=1 where id=p.id;end if;
 end if;
 -- An unchanged failed repair is not permission for another coding cycle.
 if action='retry' then
  if jsonb_typeof(payload->'findings') is distinct from 'array' or jsonb_array_length(payload->'findings')=0 then
   raise exception 'A repair requires material failed acceptance evidence';
  end if;
  if exists(select 1 from project_events where project_id=p.id and event='retry' and data->'findings'=payload->'findings' and data->>'scopeHash'=p.approved_hash and (data->>'milestoneIndex')::integer=least(p.milestone_index,jsonb_array_length(p.spec->'milestones')-1)) then
   terminal_failure:=true;action:='block';payload:=payload||jsonb_build_object('detail','The same acceptance failure remains after targeted repair. Execution failed; no identical repair was started.');
  end if;
  payload:=payload||jsonb_build_object('scopeHash',p.approved_hash,'milestoneIndex',least(p.milestone_index,jsonb_array_length(p.spec->'milestones')-1));
 end if;


 if action='child' and payload->'evidence'->>'benchmarkContinuationId' is not null then
  select * into spec_cont from benchmark_full_continuations where id::text=payload->'evidence'->>'benchmarkContinuationId' and project_id=p.id;
  if not found or not benchmark_continuation_live(spec_cont.id,spec_cont.account_id,p.id) or
   spec_cont.plan_hash is distinct from payload->'evidence'->>'benchmarkContinuationPlanHash' or
   payload->>'kind' not in ('specification','development','assessment') then raise exception 'exact live continuation required';end if;
  if p.phase='specification' then
   
 if exists(select 1 from agent_missions where project_id=p.id and project_kind='specification' and project_evidence->>'benchmarkContinuationId'=spec_cont.id::text) then
  if not exists(select 1 from project_events e where e.project_id=p.id and e.event='uncharged_continuation_specification_replacement_prepared'
   and e.data->>'continuationId'=spec_cont.id::text and benchmark_uncharged_specification_source(p.id,spec_cont.id,(e.data->>'sourceMissionId')::uuid))
   or exists(select 1 from project_events where project_id=p.id and event='uncharged_continuation_specification_replacement_dispatched') then raise exception 'continuation specification already dispatched';end if;
 end if;


   if spec_cont.previous_continuation_id is not null then
    spec_checkpoint_data:=spec_cont.plan->'savedSpecificationCheckpoint';
    select j.* into spec_source from mission_assignments j join agent_missions sm on sm.id=j.mission_id
     where j.id::text=spec_checkpoint_data->>'sourceJobId' and sm.id=spec_cont.source_mission_id
      and sm.project_id=p.id and sm.project_kind='specification' and j.status='completed' and j.role in ('compose','revise');
    if not found or encode(sha256(convert_to(project_canonical((spec_source.result->>'text')::jsonb),'UTF8')),'hex')
      is distinct from spec_checkpoint_data->>'fullSpecificationHash' then raise exception 'Renewal checkpoint changed';end if;
    payload:=jsonb_set(payload,'{evidence,savedSpecificationCheckpoint}',spec_checkpoint_data);
   end if;
   spec_required:=(spec_cont.plan->>'specificationTokens')::integer;spec_future:=(spec_cont.plan->>'developmentTokens')::integer+(spec_cont.plan->>'assessmentTokens')::integer;
   select coalesce(sum(greatest(coalesce(actual_tokens,0),coalesce(reserved_tokens,0))),0) into spec_spent from agent_missions where project_id=p.id;
   if p.token_allowance-spec_spent<spec_required+spec_future or (select count(*) from project_runs where project_id=p.id)+3>p.max_missions then raise exception 'continuation project headroom changed';end if;
   if p.team[2] is null or p.team[2]=p.team[1] then raise exception 'independent reviewer required';end if;
   payload:=jsonb_set(payload,'{evidence}',payload->'evidence'||jsonb_build_object('specificationBudget',jsonb_build_object('version',2,'missionTokens',spec_required,'futureTokens',spec_future,'continuationId',spec_cont.id)));
  end if;
 elsif action='child' and exists(select 1 from benchmark_full_continuations where project_id=p.id) then
  raise exception 'continuation project cannot dispatch without explicit continuation identity';
 end if;
 if action='child' and p.phase='specification' and payload->>'kind'='specification' and spec_cont.id is null then

  spec_required:=120000; spec_milestones:=1;
  spec_checkpoint_data:=payload->'evidence'->'savedSpecificationCheckpoint';
  if spec_checkpoint_data is not null then
   select j.* into spec_source from mission_assignments j join agent_missions m on m.id=j.mission_id
    where j.id::text=spec_checkpoint_data->>'sourceJobId'
      and m.project_id=p.id and m.project_kind='specification' and j.status='completed'
      and j.role in ('compose','revise')
      and (not (spec_checkpoint_data ? 'text') or j.result->>'text'=spec_checkpoint_data->>'text');
   if not found then raise exception 'Saved specification checkpoint does not belong to this project lineage';end if;
   spec_hash:=encode(sha256(convert_to(project_canonical((spec_source.result->>'text')::jsonb),'UTF8')),'hex');
   if spec_hash is distinct from spec_checkpoint_data->>'fullSpecificationHash' then raise exception 'Saved specification checkpoint hash changed';end if;
   spec_milestones:=jsonb_array_length((spec_source.result->>'text')::jsonb->'milestones');
   if spec_milestones not between 1 and 6 then raise exception 'Saved specification milestone count invalid';end if;
   spec_required:=90000; -- review 24K + revision 40K + final review 24K + routing 2K
   -- Derive equivalence from locked authoritative state, never caller evidence.
   spec_recovery_key:=encode(sha256(convert_to(project_canonical(jsonb_build_object('sourceHash',spec_hash,'objective',p.objective,'clarifications',coalesce(p.clarifications,''))),'UTF8')),'hex');
   if exists(select 1 from project_events where project_id=p.id and event='specification_recovery_dispatched' and data->>'recoveryKey'=spec_recovery_key) then
    spec_block:='This exact saved specification and authoritative requirements already had a recovery attempt. No equivalent work was launched; prior artifacts and charges remain recorded.';
   end if;
  elsif exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id
    where m.project_id=p.id and m.project_kind='specification' and (j.result->>'text' is not null or j.result->>'rejectedSpecification' is not null) and j.role in ('compose','revise')) then
   spec_block:='Saved specification artifacts must be recovered or explicitly diagnosed; blank regeneration is not authorized.';
  end if;
  select coalesce(sum(greatest(coalesce(actual_tokens,0),coalesce(reserved_tokens,0))),0) into spec_spent from agent_missions where project_id=p.id;
  spec_future:=spec_milestones*120000+benchmark_project_assessment_cap(p.id); -- existing child ceiling: development + whole-project assessment
  if spec_block is null and p.token_allowance-spec_spent<spec_required+spec_future then
   spec_block:=format('Mandatory specification stages require %s tokens and remaining development/assessment headroom requires %s; %s remain of %s after %s charged. Owner resource approval is required; no mission was launched.',spec_required,spec_future,greatest(0,p.token_allowance-spec_spent),p.token_allowance,spec_spent);
  end if;
  if spec_block is null and (select count(*) from project_runs where project_id=p.id)+spec_milestones+2>p.max_missions then
   spec_block:='Mandatory specification, development and final assessment require additional mission slots. Owner resource approval is required; no mission was launched.';
  end if;
  if spec_block is not null then
   action:='block';payload:=jsonb_build_object('detail',spec_block,'impediment',jsonb_build_object('kind','blocked','step','specification','impediment',spec_block,
    'attempted',jsonb_build_array('Inspected saved specification lineage, prior attempts and aggregate max(actual,reserved) charges.'),
    'minimumAction','Resolve the recorded artifact/resource blocker and obtain any required owner authorization. Existing scope, charges and deadlines are unchanged.'));
  else
   -- Independent identities are checked against the resolved child roster below.
   payload:=jsonb_set(payload,'{evidence}',coalesce(payload->'evidence','{}')||jsonb_build_object('specificationBudget',jsonb_build_object('version',1,'missionTokens',spec_required,'futureTokens',spec_future,'sourceHash',spec_hash,'recoveryKey',spec_recovery_key)));
  end if;
 end if;

 if action='child' then
  payload:=jsonb_set(payload,'{evidence}',(case when jsonb_typeof(payload->'evidence')='object' then payload->'evidence' else '{}'::jsonb end)||jsonb_build_object('completionContract',
   jsonb_build_object('version',1,'ownerAgentId',p.completion_contract->>'ownerAgentId','scopeHash',p.approved_hash,'stoppingCondition',p.completion_contract->>'stoppingCondition')));
 end if;
 if action='complete' then
  -- The lifecycle below must still prove all original gates before publication.
  payload:=payload||jsonb_build_object('result','Completed: '||(p.spec->>'name')||E'.\n\nVerified commit: '||p.verified_sha||'. Independent implementation review and all '||jsonb_array_length(p.spec->'finalContract'->'scenarios')||E' approved deployed acceptance checks passed.\n\nVerified preview: '||(p.preview->>'url'));
 end if;
 ok:=finish_work_project_lifecycle(p_id,p_lease,action,payload);
 if not ok then return false;end if;
 if action='child' and spec_cont.id is not null then
  if p.phase='specification' and exists(select 1 from project_events where project_id=p.id and event='uncharged_continuation_specification_replacement_prepared') then
   insert into project_events(project_id,event,data) values(p.id,'uncharged_continuation_specification_replacement_dispatched',jsonb_build_object('continuationId',spec_cont.id,'replacementMissionId',(select active_mission_id from work_projects where id=p.id),'parentDeadline',spec_cont.deadline));
  end if;
  update agent_missions set deadline=least(deadline,spec_cont.deadline),
    token_allowance=case project_kind when 'specification' then (spec_cont.plan->>'specificationTokens')::integer when 'development' then (spec_cont.plan->>'developmentTokens')::integer when 'assessment' then (spec_cont.plan->>'assessmentTokens')::integer else token_allowance end
  where id=(select active_mission_id from work_projects where id=p.id)
   and project_evidence->>'benchmarkContinuationId'=spec_cont.id::text;
  if not found then raise exception 'continuation child provenance was not persisted';end if;
 end if;

 if action='child' and p.phase='assessment' then
  update agent_missions set token_allowance=least(token_allowance,benchmark_project_assessment_cap(p.id))
  where id=(select active_mission_id from work_projects where id=p.id);
 end if;

 if action='child' and p.phase='specification' then
  select active_mission_id into spec_mid from work_projects where id=p.id;
  if spec_mid is not null then
   select array[(m.team->0->>'id')::uuid,(m.team->1->>'id')::uuid] into spec_agents
    from agent_missions m where m.id=spec_mid and m.project_id=p.id and m.project_kind='specification';
   if spec_agents[1] is null or spec_agents[2] is null or spec_agents[1]=spec_agents[2]
    then raise exception 'Independent specification reviewer required';end if;
   update agent_missions set token_allowance=spec_required,deadline=least(deadline,p.deadline) where id=spec_mid;
   -- The phase contract is already known. Reuse the normal compose/review/revise
   -- lifecycle without paying another model to invent a task plan or research.
   update mission_assignments set status='completed',result=jsonb_build_object('output','Server-owned specification phase; no planning inference claimed.') where mission_id=spec_mid and job_key='plan';
   insert into mission_assignments(mission_id,job_key,role,agent_id,instruction,dependencies,payload) values
    (spec_mid,'compose','compose',spec_agents[1],'Produce the assigned specification. Reuse the saved checkpoint verbatim when present; preserve the original requirements.','{}','{}'),
    (spec_mid,'review','review',spec_agents[2],'Independently verify the complete specification against the original requirements, reviewed research and saved findings.',array['compose'],'{}');

   if spec_cont.id is not null then
    select d->>'candidate',d->>'validation_error',d->>'id' into spec_raw,spec_feedback,spec_source_id
     from jsonb_array_elements(coalesce(spec_cont.source_snapshot->'drafts','[]')) d
     where d->>'candidate' is not null order by d->>'created_at' desc,d->>'id' desc limit 1;
    if spec_raw is null then
     select j->'result'->>'rejectedSpecification',j->'result'->>'specificationValidationFeedback',j->>'id'
      into spec_raw,spec_feedback,spec_source_id from jsonb_array_elements(spec_cont.source_snapshot->'assignments') j
      where j->>'role' in ('compose','revise') and j->'result'->>'rejectedSpecification' is not null order by j->>'updated_at' desc,j->>'id' desc limit 1;
    end if;
    if spec_raw is not null then
     update mission_assignments set result=jsonb_build_object('rejectedSpecification',spec_raw,'specificationValidationFeedback',coalesce(spec_feedback,'Saved candidate requires fresh full validation and independent review'),'specificationCharacters',length(spec_raw),'sourceContinuationId',spec_cont.id,'sourceCandidateId',spec_source_id,'sourceCandidateHash',encode(sha256(convert_to(spec_raw,'UTF8')),'hex')) where mission_id=spec_mid and job_key='compose' and status='queued';
    end if;
   end if;
   insert into project_events(project_id,event,data) values(p.id,'specification_recovery_dispatched',jsonb_build_object('sourceHash',spec_hash,'recoveryKey',spec_recovery_key,'missionId',spec_mid,'missionTokens',spec_required,'futureTokens',spec_future));
  end if;
 end if;

 if terminal_failure then
  update work_projects set status='failed',detail=payload->>'detail',impediment=jsonb_build_object('kind','failed','step',p.phase,'impediment',payload->>'detail',
   'attempted',jsonb_build_array('Retried within the saved scope; the same failure recurred without new execution evidence.'),
   'minimumAction','Correct the recorded execution defect before starting a new attempt. Existing artifacts, permissions and charges remain recorded.') where id=p.id;
  insert into project_events(project_id,event,data) values(p.id,'failed',jsonb_build_object('ownerAgentId',p.completion_contract->>'ownerAgentId','cause',payload));
 elsif action in ('block','input','error') then
  update work_projects set impediment=coalesce(payload->'impediment',jsonb_build_object('kind','blocked','step',p.phase,'impediment',payload->>'detail',
   'attempted',jsonb_build_array('Inspected the saved phase and available execution receipts.'),'minimumAction','Resolve the recorded impediment before resuming the saved project.')) where id=p.id;
 elsif action<>'wait' then update work_projects set impediment=null where id=p.id;
 end if;
 -- The original conversation receives the actionable blocker, not merely a
 -- status label while the attempted work and required action stay hidden in DB.
 select * into strict p from work_projects where id=p_id;
 -- Input questions retain their exact saved text for authenticated short-answer
 -- binding in project-conversation; terminal blockers receive the full receipt.
 if p.status in ('blocked','failed') and p.impediment is not null then
  perform project_publish(p.id,case p.status when 'failed' then 'Failed' else 'Blocked' end||' at '||p.phase||': '||(p.impediment->>'impediment')||
   E'\n\nAttempted: '||(select string_agg(value,' ') from jsonb_array_elements_text(p.impediment->'attempted'))||
   E'\nRequired: '||(p.impediment->>'minimumAction'));
 end if;
 return true;
end $function$;

CREATE OR REPLACE FUNCTION public.finish_work_project_lifecycle(p_id uuid, p_lease uuid, p_action text, p_data jsonb DEFAULT '{}'::jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$ declare p work_projects;mid uuid;kind text;seq integer;contract jsonb;binding jsonb;dev uuid;lead uuid;reviewer uuid;goal text;scope_data jsonb;wp project_work_packages;agents uuid[];begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));select * into p from work_projects where id=p_id for update;
 if not found or p.status<>'running' or p.lease is distinct from p_lease or p.lease_until<=now() or p.deadline<=now() then return false;end if;
 if exists(select 1 from project_package_checkpoint_continuations where project_id=p.id) and project_org_package_visual_correction_window(p.id)->'activated' IS DISTINCT FROM 'true'::jsonb then
  if p_action in('child','advance','preview','browser','complete') and not project_org_package_checkpoint_live(p.id)
  and not (p_action='advance' and p.phase='development'
   and exists(select 1 from project_events e where e.project_id=p.id and e.event='single_package_development_completed'
    and e.data->>'missionId'=p.active_mission_id::text and e.data->>'head'=p_data->>'head'
    and e.data->>'assignmentId'=p_data->>'taskId')
   and project_org_package_nonbillable_release_live(p.id,p_data#>>'{consumedSinglePackageRuntime,release}',
    (p_data#>>'{consumedSinglePackageRuntime,generation}')::bigint,p_data#>>'{consumedSinglePackageRuntime,deployment}'))
  then raise exception 'Live checkpoint authority required';end if;
  if p_action='retry' then raise exception 'No regeneration or repair authorized by checkpoint continuation';end if;
  if p_action='advance' and not exists(select 1 from project_package_checkpoint_continuations c where c.project_id=p.id and c.mission_id=p.active_mission_id and c.proof->>'candidateSha'=p_data->>'head') then raise exception 'Exact retained candidate required';end if;
 end if;
 if p_action='retry' and project_org_package_visual_correction_window(p.id)->'activated' IS NOT DISTINCT FROM 'true'::jsonb
 then raise exception 'No automatic retry or sixth correction attempt is authorized';end if;
 if p_action='child' then
  if project_org_package_visual_correction_window(p.id)->'activated' IS NOT DISTINCT FROM 'true'::jsonb then
   if p_data->>'kind' IS DISTINCT FROM p.phase OR p.phase not in('development','assessment')
    or (p.phase='development' and (p.cycles<>4 or p.milestone_index<>0 or p.verified_sha IS DISTINCT FROM project_org_package_visual_correction_window(p.id)->>'sourceCandidateSha'
     or not exists(select 1 from project_work_packages w join project_package_checkpoint_continuations c on c.package_id=w.id
      where c.project_id=p.id and w.status='queued' and (select count(*) from project_work_package_attempts where package_id=w.id)=4)))
    or (p.phase='assessment' and (p.cycles<>5 or p.milestone_index<>1 or project_org_package_visual_correction_evidence(p.id) IS NULL
     or exists(select 1 from agent_missions where project_id=p.id and project_kind='assessment')))
   then raise exception 'Exact fifth visual correction or its first independent assessment required';end if;
   p_data:=p_data||jsonb_build_object('evidence',coalesce(p_data->'evidence','{}'::jsonb)||jsonb_build_object(
    'packageExecutionAuthorizationId',(select authorization_id from project_package_execution_receipts where project_id=p.id),
    'checkpointRecoveryAuthorizationId',(select authorization_id from project_package_checkpoint_continuations where project_id=p.id),
    'visualCorrectionAuthorizationId',project_org_package_visual_correction_window(p.id)->>'authorizationId',
    'visualCorrectionSource',project_org_package_visual_correction_window(p.id)->>'sourceCandidateSha',
    'visualCorrectionFindings',project_org_package_visual_correction_window(p.id)->'visualFailure'));
  end if;
  if exists(select 1 from project_package_checkpoint_continuations where project_id=p.id) and project_org_package_visual_correction_window(p.id)->'activated' IS DISTINCT FROM 'true'::jsonb then
   if p.phase<>'assessment' or p_data->>'kind' is distinct from 'assessment' or p.preview->'browserAcceptance'->>'passed' is distinct from 'true' or p.preview->>'headSha' is distinct from p.verified_sha
   or (select count(*) from agent_missions where project_id=p.id)>=p.max_missions
   or exists(select 1 from agent_missions m0 join project_package_checkpoint_continuations c on c.project_id=m0.project_id where c.project_id=p.id and m0.project_kind='assessment' and m0.created_at>=c.authorized_at)
   then raise exception 'Only one independent assessment of the deployed retained candidate is authorized';end if;
   p_data:=p_data||jsonb_build_object('evidence',coalesce(p_data->'evidence','{}'::jsonb)||jsonb_build_object('packageExecutionAuthorizationId',(select authorization_id from project_package_execution_receipts where project_id=p.id),'checkpointRecoveryAuthorizationId',(select authorization_id from project_package_checkpoint_continuations where project_id=p.id))
    ||case when project_org_accepted_assessment_window(p.id) IS NOT NULL then jsonb_build_object('acceptedAssessmentAuthorizationId',project_org_accepted_assessment_window(p.id)->>'authorizationId') else '{}'::jsonb end);
  elsif project_org_package_execution_required(p.id) and not (p.phase='assessment' and project_org_package_visual_correction_window(p.id)->'activated' IS NOT DISTINCT FROM 'true'::jsonb) then
   if not project_org_package_execution_live(p.id) or p_data->>'kind' is distinct from 'development'
   or (select count(*) from agent_missions where project_id=p.id)>=p.max_missions
   or not exists(select 1 from project_package_execution_receipts rr join project_work_packages ww on ww.id=rr.package_id where rr.project_id=p.id and ww.status='queued'
    and (select count(*) from project_work_package_attempts where package_id=ww.id)<project_org_package_completion_limit(p.id,'developmentAttempts',3))
   then raise exception 'Exact package execution authority required';end if;
   p_data:=p_data||jsonb_build_object('evidence',coalesce(p_data->'evidence','{}'::jsonb)||jsonb_build_object('packageExecutionAuthorizationId',(select authorization_id from project_package_execution_receipts where project_id=p.id)));
  end if;
  if p.active_mission_id is not null then raise exception 'A milestone is already bound';end if;
  seq:=(select count(*)+1 from project_runs where project_id=p.id);if seq>p.max_missions then update work_projects set status='blocked',detail='Project milestone allowance exhausted.' where id=p.id;else
   kind:=p_data->>'kind';goal:=p_data->>'objective';if kind is distinct from p.phase or kind not in ('research','specification','development','assessment') or length(goal) not between 1 and 12000 then raise exception 'Invalid project milestone';end if;
   if kind='development' and (p.approved_hash is distinct from p.approval_hash or p.approved_hash is null or p.cycles>=p.max_cycles or p.phase<>'development') then raise exception 'Approved coding allowance required';end if;
   agents:=p.team;
   -- The original default roster is not authority for unappointed workers.
   -- A direct two-worker organization supplies its actual capable identities.
   if p.organization_version=1 and kind in ('research','specification','assessment')
   and (select count(*) from project_organization_nodes where project_id=p.id and parent_id is not null)=2
   and not exists(select 1 from project_organization_nodes org where org.project_id=p.id and org.kind='manager') then
    select array[developer.agent_id,reviewer.agent_id] into agents
    from project_organization_nodes root
    join project_organization_nodes developer on developer.parent_id=root.id and developer.project_id=p.id
    join project_organization_nodes reviewer on reviewer.parent_id=root.id and reviewer.project_id=p.id and reviewer.id<>developer.id
    where root.project_id=p.id and root.kind='project_director' and root.status='active'
     and developer.kind='worker' and developer.status in ('active','accepted') and developer.deadline>now()
     and array['development','analysis']::text[]<@developer.tools
     and reviewer.kind='worker' and reviewer.status in ('active','accepted') and reviewer.deadline>now()
     and 'analysis'=any(reviewer.tools) and not 'development'=any(reviewer.tools);
    if agents is null then raise exception 'Direct project requires its appointed capable developer and independent reviewer';end if;
   end if;
   if kind='assessment' and exists(select 1 from project_package_checkpoint_continuations where project_id=p.id) then
    select array[(select agent_id from project_organization_nodes where id=w.writer_id),(select agent_id from project_organization_nodes where id=w.reviewer_id)] into agents from project_work_packages w join project_package_checkpoint_continuations c on c.package_id=w.id where c.project_id=p.id;
    if cardinality(agents)<>2 or agents[1] is null or agents[2] is null or agents[1]=agents[2] then raise exception 'Independent assessment workers required';end if;
   end if;
   if kind='development' and p.organization_version=1 then
    select * into wp from project_work_packages where project_id=p.id and milestone_index=p.milestone_index and status='queued' and scope_hash=p.approved_hash;
    if wp.id is null or (wp.deadline<=now() and project_org_package_visual_correction_window(p.id)->'activated' IS DISTINCT FROM 'true'::jsonb) or not exists(select 1 from project_organization_nodes org where id=wp.manager_id and org.kind in ('manager','project_director') and status='active')
    or exists(select 1 from project_work_package_dependencies d join project_work_packages x on x.id=d.depends_on where d.package_id=wp.id and x.status<>'accepted')
    then raise exception 'Director-commissioned executable package required';end if;
    if not project_provider_mode(p.id) and not exists(
     select 1 from project_organization_authority a where a.project_id=p.id and a.autonomous_execution
      and a.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex'))
    then raise exception 'Original autonomous package authority required';end if;
    if exists(select 1 from project_organization_nodes org where id in(wp.worker_id,wp.writer_id,wp.reviewer_id) and (parent_id<>wp.manager_id or org.kind<>'worker' or status not in ('active','accepted'))) then raise exception 'Package reporting authority changed';end if;
    agents:=array[(select agent_id from project_organization_nodes where id=wp.writer_id),(select agent_id from project_organization_nodes where id=wp.reviewer_id),(select agent_id from project_organization_nodes where id=wp.worker_id)];
    goal:=goal||E'\nDIRECTOR WORK PACKAGE (within approved milestone):\n'||wp.contract::text;
    if length(goal)>12000 then raise exception 'Work package exceeds bounded mission context';end if;
   end if;
   mid:=gen_random_uuid();
   if wp.id is not null and project_org_package_execution_required(p.id) then
    -- Deduplicate only the mission team. Preserve all three role positions.
    perform create_mission(mid,goal,ARRAY(SELECT x FROM unnest(agents) WITH ORDINALITY q(x,i) GROUP BY x ORDER BY min(i)),120,p.repository_id);
   else perform create_mission(mid,goal,array(select agent from unnest(agents) with ordinality selected(agent,position) group by agent order by min(position)),120,case when kind='development' then p.repository_id else null end);end if;
   if wp.id is not null then
    insert into project_work_package_attempts values(wp.id,(select count(*)+1 from project_work_package_attempts where package_id=wp.id),mid,coalesce(p.verified_sha,p.baseline_sha));
    update project_work_packages set status='running' where id=wp.id;
   end if;
   if length(coalesce((p_data->'evidence')::text,''))>30000 then raise exception 'Project evidence exceeds bounded context; narrow the acceptance package without dropping original requirements';end if;
   update agent_missions set token_allowance=case when project_provider_mode(p.id) then token_allowance else least(120000,p.token_allowance,coalesce(wp.token_limit-(project_package_usage(wp.id)->>'tokens')::bigint,120000))::int end,project_id=p.id,project_kind=kind,project_evidence=p_data->'evidence' where id=mid;update agent_missions m set project_evidence=coalesce(m.project_evidence,'{}'::jsonb)||
   jsonb_build_object('providerContinuationDecision',a.continuation_decision_id,'providerContinuationRelease',a.continuation_release_sha,'providerContinuationWindow',a.window_id)
   from project_provider_execution a where m.id=mid and m.project_id=p.id and a.project_id=p.id and project_provider_continued(p.id);
  perform control_mission(mid,'start');
   if kind='development' then
    contract:=p.spec->'milestones'->p.milestone_index->'contract';if contract is null then raise exception 'Approved milestone contract missing';end if;
    binding:=jsonb_build_object('version',1,'projectId',p.id,'baseSha',coalesce(p.verified_sha,p.baseline_sha),'baselineSha',p.baseline_sha,'allowedPaths',case when wp.id is null then p.spec->'allowedPaths' else (select sc.contract->'paths' from project_worker_contracts sc where sc.package_id=wp.id and sc.role='development') end,'contractHash',encode(sha256(convert_to(project_canonical(contract),'UTF8')),'hex'),'contract',contract,'scopeHash',p.approved_hash);
    if wp.id is not null then binding:=binding||jsonb_build_object('cumulativePaths',p.spec->'allowedPaths');end if;
    update agent_missions set deadline=case when project_org_package_visual_correction_window(p.id)->'activated' IS NOT DISTINCT FROM 'true'::jsonb then p.deadline else least(p.deadline,coalesce(wp.deadline,p.deadline)) end where id=mid;
    update mission_assignments set status='completed',result='{"output":"Server-owned approved project milestone; no planning inference was claimed."}' where mission_id=mid and job_key='plan';
    lead:=agents[1];reviewer:=agents[2];dev:=agents[3];
    insert into mission_assignments(mission_id,job_key,role,agent_id,instruction,dependencies,payload) values(mid,'implement','development',dev,'Implement the approved milestone in the full mission objective. Preserve all previous verified work. Run focused checks and satisfy the approved browser contract. Deliver an isolated draft PR only.','{}',case when wp.id is not null and not project_provider_mode(p.id)
     then '{"capability":"development","approved":true}'::jsonb
     else '{"capability":"development"}'::jsonb end),(mid,'compose','compose',lead,'Report the actual verified milestone result, draft PR, immutable commit and browser checks concisely. Do not reconstruct code or invent actions.',array['implement'],'{}'),(mid,'review','review',reviewer,'Verify the actual approved milestone against its original scope and immutable external evidence.',array['compose'],'{}');
    if wp.id is not null then update mission_assignments j set instruction=c.contract->>'instruction' from project_worker_contracts c where c.package_id=wp.id and c.role=j.role and j.mission_id=mid;end if;
    update work_projects set cycles=cycles+1 where id=p.id;
   elsif kind='assessment' and exists(select 1 from project_package_checkpoint_continuations where project_id=p.id) then
    update agent_missions set deadline=least(deadline,p.deadline) where id=mid;
    update mission_assignments set status='completed',result='{"output":"Server-owned assessment plan: independently verify the deployed retained candidate against the existing approved final contract."}' where mission_id=mid and job_key='plan';
    insert into mission_assignments(mission_id,job_key,role,agent_id,instruction,dependencies,payload)
     select mid,c.role,c.role,case c.role when 'compose' then agents[1] else agents[2] end,c.contract->>'instruction',case c.role when 'compose' then array['plan'] else array['compose'] end,'{}'::jsonb
     from project_worker_contracts c join project_package_checkpoint_continuations r on r.package_id=c.package_id where r.project_id=p.id and c.role in('compose','review');
   end if;
   insert into project_runs(project_id,mission_id,kind,ordinal,milestone_index,binding) values(p.id,mid,kind,seq,p.milestone_index,binding);
   update work_projects set active_mission_id=mid,detail='Working on '||kind||' milestone.',updated_at=now() where id=p.id;
  end if;
 elsif p_action='spec' then
  if p.verified_sha is not null and p_data->>'baseline' is distinct from p.baseline_sha then raise exception 'Verified cumulative project baseline cannot be replaced by current main';end if;
  if p.phase<>'approval' and not exists(select 1 from agent_missions where id=p.active_mission_id and status='completed') then raise exception 'Reviewed specification required';end if;
  if p.approved_hash is not null then raise exception 'Approved specification is immutable';end if;
  update project_runs set outcome=jsonb_build_object('specification_reviewed',true) where mission_id=p.active_mission_id and outcome is null;
  scope_data:=jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,'spec',p_data->'spec','repository',p.repository_id,'repository_name',(select repository_full_name from repo_sync_runs where id=p.repository_id),'baseline',p_data->>'baseline','max_cycles',p.max_cycles,'max_missions',p.max_missions,'token_allowance',p.token_allowance,'deadline',p.deadline);
  if project_provider_mode(p.id) then scope_data:=scope_data-'token_allowance';end if;
  update work_projects set spec=p_data->'spec',repository_full_name=(select repository_full_name from repo_sync_runs where id=p.repository_id),baseline_sha=p_data->>'baseline',approval_hash=encode(sha256(convert_to(project_canonical(scope_data),'UTF8')),'hex'),active_mission_id=null,status=case when repository_id is null then 'awaiting_input' else 'awaiting_approval' end,phase='approval',detail=p_data->>'detail' where id=p.id;
 elsif p_action='advance' then
  if p.organization_version=1 and p.phase='development' and not exists(select 1 from project_work_packages w join project_work_package_attempts a on a.package_id=w.id join mission_assignments j on j.mission_id=a.mission_id and j.role='development' where a.mission_id=p.active_mission_id and w.status='accepted' and w.evidence->>'head'=p_data->>'head' and w.evidence->>'assignmentId'=j.id::text and w.evidence->'result'=j.result) then raise exception 'Responsible director acceptance required before progression';end if;
  if not exists(select 1 from agent_missions where id=p.active_mission_id and status='completed') then raise exception 'Reviewed milestone completion required';end if;
  update project_runs set outcome=case when outcome is not null then p_data||jsonb_build_object('priorRecoveryOutcome',outcome) else p_data end where mission_id=p.active_mission_id and (outcome is null or exists(select 1 from project_package_checkpoint_continuations c where c.project_id=p.id and c.mission_id=p.active_mission_id));
  if p.phase='development' then
   if p_data->>'head'!~'^[a-f0-9]{40}$' or not exists(
    select 1 from mission_assignments j join project_runs r on r.mission_id=j.mission_id where j.mission_id=p.active_mission_id and j.role='development' and j.status='completed'
    and r.binding->>'scopeHash'=p.approved_hash and j.result->'verification'->>'testedHeadSha'=p_data->>'head' and j.result->'verification'->>'reviewedHeadSha'=p_data->>'head'
    and j.result->'verification'->>'observedHeadSha'=p_data->>'head'
    and j.result->'verification'->'projectAcceptance'->>'passed'='true'
    and j.result->'verification'->'projectAcceptance'->>'headSha'=p_data->>'head'
    and j.result->'verification'->'projectAcceptance'->>'contractHash'=r.binding->>'contractHash'
    and j.result->'verification'->'projectAcceptance'->>'projectId'=p.id::text
   ) then raise exception 'Immutable reviewed head and approved browser evidence required';end if;
   update work_projects set status=case when project_org_package_execution_required(p.id) and not exists(select 1 from project_package_checkpoint_continuations where project_id=p.id) then 'paused' else status end,verified_sha=p_data->>'head',milestone_index=milestone_index+1,phase=case when milestone_index+1>=jsonb_array_length(spec->'milestones') then 'delivery' else 'development' end,active_mission_id=null,detail='Verified coding increment saved.' where id=p.id;
  elsif p.phase='research' then update work_projects set phase='specification',active_mission_id=null,detail='Research reviewed. Developing the specification.' where id=p.id;
  else raise exception 'Unsupported milestone progression';end if;
 elsif p_action='preview' then
  if p.phase not in ('delivery','assessment') or p_data->>'immutable' is distinct from 'true' or p_data->>'headSha' is distinct from p.verified_sha or not exists(select 1 from project_runs r join agent_missions m on m.id=r.mission_id where r.project_id=p.id and r.kind='development' and m.status='completed' and r.outcome->>'head'=p.verified_sha) then raise exception 'Verified integrated preview required';end if;
  if p.active_mission_id is not null then update project_runs set outcome=jsonb_build_object('superseded',true,'reason','Deployment changed after assessment') where mission_id=p.active_mission_id and outcome is null;end if;
  update work_projects set preview=p_data,phase='browser_check',active_mission_id=null,detail='Same-head deployment found. Running the approved contract against the actual deployed application.' where id=p.id;
 elsif p_action='browser' then
  if p.phase<>'browser_check' or p.preview->>'immutable' is distinct from 'true' or p_data->>'passed' is distinct from 'true' or p_data->>'projectId' is distinct from p.id::text or p_data->>'headSha' is distinct from p.verified_sha or p_data->>'deploymentId' is distinct from p.preview->>'deploymentId' or p_data->>'statusId' is distinct from p.preview->>'statusId' or p_data->>'url' is distinct from p.preview->>'url' or p_data->>'contractHash' is distinct from encode(sha256(convert_to(project_canonical(p.spec->'finalContract'),'UTF8')),'hex') or jsonb_array_length(p_data->'checks') is distinct from jsonb_array_length(p.spec->'finalContract'->'scenarios') or exists(select 1 from jsonb_array_elements(p_data->'checks') with ordinality c(v,n) where c.v->>'passed' is distinct from 'true' or c.v->>'name' is distinct from p.spec->'finalContract'->'scenarios'->(c.n::int-1)->>'name') then raise exception 'Actual deployment-bound final browser acceptance required';end if;
  update work_projects set preview=preview||jsonb_build_object('browserAcceptance',p_data),phase='assessment',detail='Actual deployed browser contract passed. Performing independent whole-project assessment.' where id=p.id;
 elsif p_action='complete' then
  if exists(select 1 from project_events where project_id=p.id and event='accepted_assessment_window_authorized')
   and (project_org_accepted_assessment_window(p.id) IS NULL
    or not project_org_accepted_assessment_visual_receipt(p.id,p_data#>'{receipt,assessmentVisual}'))
  then raise exception 'Authenticated first-assessment visual receipt required';end if;
  if p.phase<>'assessment' or p.preview->>'immutable' is distinct from 'true' or p.preview->'browserAcceptance'->>'passed' is distinct from 'true' or p.preview->'browserAcceptance'->>'headSha' is distinct from p.verified_sha or p.preview->'browserAcceptance'->>'deploymentId' is distinct from p.preview->>'deploymentId' or p.preview->'browserAcceptance'->>'statusId' is distinct from p.preview->>'statusId' or p.preview->>'headSha' is distinct from p.verified_sha or not exists(select 1 from agent_missions where id=p.active_mission_id and status='completed' and length(result)>0) or exists(select 1 from project_runs r join agent_missions m on m.id=r.mission_id where r.project_id=p.id and r.kind='development' and r.outcome is null and m.status<>'blocked') then raise exception 'Independent integrated project assessment required';end if;
  update project_runs set outcome=p_data where mission_id=p.active_mission_id;update work_projects set status='completed',result=p_data->>'result',detail='Integrated result independently approved and delivered to the original chat.' where id=p.id;
 elsif p_action in ('block','input','retry','wait','error') then
  if p_action='retry' then
   if p.organization_version=1 then
    update project_work_packages w set status='queued' from project_work_package_attempts a where a.package_id=w.id and a.mission_id=p.active_mission_id and w.status='repair';
    if not found then raise exception 'Responsible director must authorize bounded repair';end if;
   end if;
   if p.cycles>=p.max_cycles then update work_projects set status='blocked',detail='Project coding-cycle allowance exhausted.' where id=p.id;else
    update project_runs set outcome=p_data where mission_id=p.active_mission_id and outcome is null;
    update work_projects set phase='development',milestone_index=least(milestone_index,jsonb_array_length(spec->'milestones')-1),active_mission_id=null,detail=p_data->>'detail' where id=p.id;
   end if;
  elsif p_action='error' then update work_projects set failures=failures+1,status=case when failures>=2 then 'blocked' else status end,detail=p_data->>'detail' where id=p.id;
  elsif p_action='input' then update work_projects set status='awaiting_input',detail=p_data->>'detail' where id=p.id;
  elsif p_action='block' then update work_projects set status='blocked',detail=p_data->>'detail' where id=p.id;
  else update work_projects set detail=coalesce(p_data->>'detail',detail) where id=p.id;end if;
 else raise exception 'Unknown project outcome';end if;
 insert into project_events(project_id,event,data) values(p.id,p_action,p_data);
 update work_projects set lease=null,lease_until=null,failures=case when p_action='error' then failures else 0 end,updated_at=now() where id=p.id;
 select * into strict p from work_projects where id=p.id;
 if p.status='awaiting_approval' and p.spec is not null then if public.developer_standing_approve_scope(p.id) is null then perform project_publish(p.id,project_scope_proposal(p.id));end if;elsif p_action<>'wait' or p.status<>'running' then perform project_publish(p.id,coalesce(p.result,p.detail,p.status));end if;
 return true;
end $function$;

CREATE OR REPLACE FUNCTION public.game_project_specialist_valid(p_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare p work_projects;b game_specialist_bindings;a managed_agents;
begin
 select * into p from work_projects where id=p_id;
 if not found then return false;end if;
 if p.profile<>'game' then return true;end if;
 select * into b from game_specialist_bindings where actor_id=p.actor_id;
 if not found or p.team[3]<>b.agent_id then return false;end if;
 select * into a from managed_agents where id=b.agent_id for share;
 return found and not a.archived and a.version=b.definition_version and encode(sha256(convert_to(project_canonical(a.config),'UTF8')),'hex')=b.config_hash;
end $function$;

CREATE OR REPLACE FUNCTION public.guard_game_project_mission()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
 if new.project_id is not null and not game_project_specialist_valid(new.project_id) then raise exception 'Pinned game specialist changed before mission admission';end if;
 return new;
end $function$;

CREATE OR REPLACE FUNCTION public.mission_call_capacity(p_id uuid, p_lease uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare j mission_assignments;m agent_missions;remaining bigint;parent_remaining bigint;shared_remaining bigint;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into j from mission_assignments where id=p_id;
 if not found then return jsonb_build_object('authorized',false,'remainingTokens',0,'callsRemaining',0,'routingCallsRemaining',0);end if;
 select * into m from agent_missions where id=j.mission_id;
 if m.status not in ('running','awaiting_approval') or benchmark_effective_mission_deadline(m.id)<=now() or j.status<>'running' or p_lease is null or j.lease is distinct from p_lease or j.lease_until is null or j.lease_until<=now() then return jsonb_build_object('authorized',false,'remainingTokens',0,'callsRemaining',0,'routingCallsRemaining',0);end if;
 remaining:=benchmark_effective_mission_allowance(m.id,benchmark_effective_mission_continuation(m.id))-greatest(m.reserved_tokens,m.actual_tokens);
 if m.project_id is not null then
  select benchmark_effective_project_cap(p.id)-(select coalesce(sum(greatest(a.reserved_tokens,a.actual_tokens)),0) from agent_missions a where a.project_id=p.id) into parent_remaining from work_projects p where p.id=m.project_id and p.status='running' and p.active_mission_id=m.id and p.deadline>now();
  if not found then return jsonb_build_object('authorized',false,'remainingTokens',0,'callsRemaining',0,'routingCallsRemaining',0);end if;
  remaining:=least(remaining,parent_remaining);
 end if;

 shared_remaining:=remaining;
 if exists(select 1 from work_projects p where p.id=m.project_id and p.organization_version=1) and m.project_kind<>'management' then
  select least(remaining,c.token_limit-coalesce((select sum(case when mc.status='completed' and mc.actual_tokens=0 then 0 else greatest(mc.reserved_tokens,coalesce(mc.actual_tokens,0)) end)
    from mission_calls mc join project_worker_admissions a on a.assignment_id=mc.job_id where a.contract_id=c.id),0)
   -coalesce((select sum(greatest(bc.reserved_tokens,coalesce(bc.actual_tokens,0))) from benchmark_budget_calls bc
    join benchmark_budget_accounts ba on ba.id=bc.account_id join project_worker_admissions a on a.assignment_id=ba.developer_task_id
    where a.contract_id=c.id and bc.legacy_mission_call_id is null),0)) into remaining
  from project_worker_admissions admission join project_worker_contracts c on c.id=admission.contract_id
  where admission.assignment_id=j.id;
  remaining:=coalesce(remaining,0);
 end if;

 if exists(select 1 from work_projects p where p.id=m.project_id and p.organization_version=1)
  and not project_provider_mode(m.project_id) then
  select least(remaining,project_org_remaining_tokens(n.id)) into remaining
   from project_organization_assignments binding join project_organization_nodes n on n.id=binding.node_id
   where binding.assignment_id=j.id and n.project_id=m.project_id and n.agent_id=j.agent_id;
  remaining:=coalesce(remaining,0);
 end if;
 return jsonb_build_object('authorized',true,'remainingTokens',greatest(0,remaining),'sharedRemainingTokens',greatest(0,shared_remaining),'callsRemaining',greatest(0,benchmark_effective_mission_call_limit(m.id,benchmark_effective_mission_continuation(m.id))-m.calls),'routingCallsRemaining',greatest(0,benchmark_effective_mission_call_limit(m.id,benchmark_effective_mission_continuation(m.id))*3-m.routing_calls));
end $function$;

CREATE OR REPLACE FUNCTION public.mission_claim_refused(p_job uuid, p_reason text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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

CREATE OR REPLACE FUNCTION public.project_canonical(v jsonb)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE STRICT
 SET search_path TO 'public'
AS $function$ declare t text;begin
 if jsonb_typeof(v)='object' then select '{'||coalesce(string_agg(to_jsonb(key)::text||':'||project_canonical(value),',' order by key),'')||'}' into t from jsonb_each(v);return t;
 elsif jsonb_typeof(v)='array' then select '['||coalesce(string_agg(project_canonical(value),',' order by n),'')||']' into t from jsonb_array_elements(v) with ordinality e(value,n);return t;end if;return v::text;end $function$;

CREATE OR REPLACE FUNCTION public.project_completion_contract()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
 -- Server-derived, never copied from worker instructions or approval flags.
 -- Team[1] is the saved project lead. Delegation never changes ownership.
 new.completion_contract:=jsonb_build_object('version',1,'ownerAgentId',new.team[1],
  'outcome',new.objective,'clarifications',new.clarifications,'scopeHash',new.approved_hash,
  'requirements',new.spec->'requirements','allowedPaths',new.spec->'allowedPaths',
  'acceptance',new.spec->'finalContract',
  'stoppingCondition','All approved milestones, immutable-head tests, independent review and deployed acceptance pass; then deliver to the originating conversation and stop.');
 if tg_op='UPDATE' and old.completion_contract is not null then
  new.completion_contract:=jsonb_set(new.completion_contract,'{ownerAgentId}',old.completion_contract->'ownerAgentId');
  -- Neither reviewers nor internal retries can mutate an approved contract.
  if old.approved_hash is not null and new.approved_hash=old.approved_hash and
     (new.spec is distinct from old.spec or new.objective is distinct from old.objective or new.clarifications is distinct from old.clarifications) then
   raise exception 'An approved completion contract requires an explicit scope amendment';
  end if;
 end if;
 return new;
end $function$;

CREATE OR REPLACE FUNCTION public.project_delivery_revision_check(p_job uuid, p_manager uuid, p_commands jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE source_id uuid; matches integer;
BEGIN
 SELECT m.id INTO source_id FROM mission_assignments manager_job
 JOIN agent_missions manager ON manager.id=manager_job.mission_id
 JOIN agent_missions m ON m.project_id=manager.project_id AND m.id::text=manager.project_evidence->>'previousMissionId'
 WHERE manager_job.id=p_job AND m.project_kind='development';
 IF source_id IS NULL OR NOT EXISTS(SELECT FROM public.project_delivery_revision_jobs(source_id)) THEN RETURN; END IF;
 SELECT count(DISTINCT j.job_key) INTO matches FROM jsonb_array_elements(p_commands) cmd
 JOIN public.project_delivery_revision_jobs(source_id) x ON x.assignment_id::text=cmd->>'assignmentId'
 JOIN mission_assignments j ON j.id=x.assignment_id
 WHERE x.manager_id=p_manager AND cmd->>'action'='authorize_assignment'
  AND NOT cmd ? 'expectedContractHash' AND NOT (cmd->'smart') ? 'previousContractHash'
  AND cmd#>>'{smart,instruction}'=j.instruction AND cmd#>>'{smart,capability}'='analysis'
  AND cmd#>>'{smart,tokens}'='30000' AND cmd#>>'{smart,maxAssignments}'='1' AND cmd#>'{smart,paths}'='[]'::jsonb;
 IF NOT public.project_delivery_revision_pending(source_id) OR matches<>2
  OR (SELECT count(*) FROM jsonb_array_elements(p_commands) cmd WHERE cmd->>'action' IS DISTINCT FROM 'ready')<>2
  OR jsonb_array_length(p_commands)>3
 THEN RAISE EXCEPTION 'The Director must commission both unchanged review follow-ups within the approved limits'; END IF;
END
$function$;

CREATE OR REPLACE FUNCTION public.project_delivery_revision_jobs(p_mission uuid)
 RETURNS TABLE(project_id uuid, manager_id uuid, worker_id uuid, assignment_id uuid)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT p.id,w.manager_id,worker.id,j.id
 FROM agent_missions m
 JOIN work_projects p ON p.id=m.project_id
 JOIN project_work_package_attempts t ON t.mission_id=m.id
 JOIN project_work_packages w ON w.id=t.package_id AND w.project_id=p.id
 JOIN benchmark_mission_bindings b ON b.mission_id=m.id AND b.developer_project_id=p.id
 JOIN benchmark_budget_accounts acct ON acct.id=b.account_id AND acct.arm='developer' AND acct.frozen_at IS NULL
 JOIN mission_assignments dev ON dev.mission_id=m.id AND dev.role='development' AND dev.status='completed'
 JOIN benchmark_native_spending_approvals a ON a.account_id=acct.id AND a.project_id=p.id
   AND a.task_id=dev.id AND a.mission_assignment_id=dev.id
 JOIN benchmark_lifecycle_decisions d ON d.developer_approval_id=a.id AND d.proposal_id=a.developer_proposal_id
   AND d.owner_id=a.owner_id AND d.decision='approved'
 JOIN benchmark_lifecycle_proposals o ON o.id=d.proposal_id AND o.owner_id=a.owner_id
   AND o.project_id=p.id AND o.task_id=dev.id
 JOIN project_organization_nodes director ON director.id=w.manager_id AND director.project_id=p.id
   AND director.kind='project_director' AND director.parent_id IS NULL
 JOIN mission_assignments draft ON draft.mission_id=m.id AND draft.job_key='compose' AND draft.role='compose'
 JOIN mission_assignments review ON review.mission_id=m.id AND review.job_key='review' AND review.role='review'
 JOIN mission_assignments j ON j.mission_id=m.id AND j.job_key IN ('revision','review_again')
 JOIN project_organization_nodes worker ON worker.id=CASE j.job_key WHEN 'revision' THEN w.writer_id ELSE w.reviewer_id END
   AND worker.agent_id=j.agent_id AND worker.project_id=p.id AND worker.kind='worker' AND worker.parent_id=director.id
 JOIN project_organization_assignments binding ON binding.assignment_id=j.id AND binding.node_id=worker.id
   AND binding.contract_hash=encode(sha256(convert_to(project_canonical(worker.acceptance),'UTF8')),'hex')
 WHERE m.id=p_mission AND m.project_kind='development' AND m.status='running' AND m.deadline>now()
   AND p.organization_version=1 AND p.status='running' AND p.phase='development' AND p.deadline>now()
   AND NOT project_provider_mode(p.id) AND p.approved_hash=p.approval_hash AND p.approved_hash=w.scope_hash
   AND w.status='running' AND w.deadline>now() AND w.milestone_index=p.milestone_index
   AND w.reviewer_id<>w.writer_id AND w.reviewer_id<>w.worker_id AND draft.agent_id<>review.agent_id
   AND a.consumed_at IS NOT NULL AND a.revoked_at IS NULL AND a.deadline>now()
   AND a.developer_authority->>'scopeHash'=p.approved_hash
   AND a.developer_authority->'completionContract'=p.completion_contract
   AND NOT EXISTS(SELECT FROM benchmark_native_spending_approvals child WHERE child.previous_developer_approval_id=a.id)
   AND o.proposal#>>'{evidence,0,kind}'='delegated-review-capacity-v1'
   AND o.proposal#>>'{evidence,0,plan,version}'='delivery-capacity-v2'
   AND o.proposal#>>'{evidence,0,packageId}'=w.id::text
   AND draft.status='completed' AND review.status='completed'
   AND review.result->>'verdict'='changes_requested'
   AND jsonb_typeof(review.result->'findings')='array'
   AND EXISTS(SELECT FROM jsonb_array_elements_text(review.result->'findings') finding WHERE btrim(finding)<>'')
   AND (SELECT count(DISTINCT mc.job_id) FROM mission_calls mc
      JOIN benchmark_budget_calls bc ON bc.legacy_mission_call_id=mc.id AND bc.account_id=acct.id
      JOIN project_worker_admissions ad ON ad.assignment_id=mc.job_id
      JOIN project_worker_contracts orig ON orig.id=ad.contract_id AND orig.package_id=w.id AND orig.project_id=p.id
       AND orig.role=CASE mc.job_id WHEN draft.id THEN 'compose' ELSE 'review' END
      WHERE mc.job_id IN (draft.id,review.id) AND mc.status='completed' AND bc.state='settled'
       AND bc.actual_tokens=mc.actual_tokens AND bc.actual_tokens>0 AND bc.provider_request_id IS NOT NULL)=2
   AND NOT j.payload ?| ARRAY['development_input','reviewModelCheckpoint']
   AND ((j.job_key='revision' AND j.role='revise' AND j.agent_id=draft.agent_id AND j.dependencies=ARRAY['review']
     AND j.instruction='Resolve these substantive independent findings: '||
      array_to_string(ARRAY(SELECT jsonb_array_elements_text(review.result->'findings')),chr(10)))
    OR (j.job_key='review_again' AND j.role='review' AND j.agent_id=review.agent_id
     AND j.dependencies=ARRAY['revision'] AND j.instruction=review.instruction))
$function$;

CREATE OR REPLACE FUNCTION public.project_followup_event_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
 if (tg_op<>'INSERT' and old.event='project_change_requested')
  or (tg_op<>'DELETE' and new.event='project_change_requested') then
  if tg_op<>'INSERT' then raise exception 'Project change source is immutable';end if;
  if current_user<>'postgres' then raise exception 'Project changes require the authenticated creation RPC';end if;
 end if;
 if tg_op='DELETE' then return old;end if;return new;
end $function$;

CREATE OR REPLACE FUNCTION public.project_followup_insert_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
 if new.status not in ('completed','stopped','failed') and
  (tg_op='INSERT' or old.status in ('completed','stopped','failed') or new.chat_id is distinct from old.chat_id) then
  perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
  if current_user<>'postgres' and exists(select 1 from work_projects where chat_id=new.chat_id and status not in ('completed','stopped','failed'))
  then raise exception 'An existing active project requires authenticated follow-up creation';end if;
 end if;
 return new;
end $function$;

CREATE OR REPLACE FUNCTION public.project_management_context_checkpoint_clock(p_project uuid, p_manager uuid, p_checkpoint uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE p work_projects; manager agent_missions; saved agent_missions; job mission_assignments;
 n project_organization_nodes; blocked project_events; authority project_organization_authority;
 next_deadline timestamptz; worker_deadline timestamptz; remaining interval;
BEGIN
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 SELECT * INTO manager FROM agent_missions WHERE id=p_manager AND project_id=p.id;
 SELECT * INTO saved FROM agent_missions WHERE id=p_checkpoint AND project_id=p.id;
 SELECT * INTO job FROM mission_assignments WHERE mission_id=manager.id;
 SELECT * INTO n FROM project_organization_nodes WHERE id::text=manager.project_evidence->>'organizationNodeId' AND project_id=p.id;
 SELECT * INTO authority FROM project_organization_authority WHERE project_id=p.id;
 SELECT * INTO blocked FROM project_events WHERE project_id=p.id AND event='block' AND created_at=p.updated_at ORDER BY id LIMIT 1;
 IF NOT coalesce((p.status='blocked' AND p.phase='specification' AND p.profile='game' AND p.organization_version=1
  AND p.active_mission_id=manager.id AND manager.project_evidence->>'previousMissionId'=saved.id::text
  AND project_management_context_preparation_failed(manager.id) AND job.attempts=1
  AND p.lease IS NULL AND p.lease_until IS NULL AND p.spec IS NULL AND p.approved_hash IS NULL AND p.approval_hash IS NULL AND p.cycles=0
  AND n.status='active' AND n.deadline>now() AND manager.deadline>now() AND manager.deadline<=p.deadline
  AND authority.autonomous_execution AND authority.ceiling_microusd>0 AND authority.per_call_microusd>0
  AND standalone_authorize_scope(authority.owner_id,p.actor_id,p.chat_id)
  AND authority.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
  AND p.deadline>now()+interval '180 seconds' AND saved.deadline<=now()+interval '180 seconds'
  AND blocked.id IS NOT NULL AND (SELECT count(*) FROM project_events WHERE project_id=p.id AND event='block' AND created_at=p.updated_at)=1
  AND blocked.data=jsonb_build_object('detail','Management evidence could not be prepared within its existing input limit. Saved work and unused inference authority are preserved.')
  AND p.detail=blocked.data->>'detail' AND p.impediment->>'impediment'=p.detail AND p.impediment->>'step'=p.phase
  AND blocked.created_at>=manager.updated_at AND blocked.created_at>=job.updated_at
  AND blocked.created_at>=saved.created_at AND blocked.created_at>=authority.created_at
  AND saved.deadline>blocked.created_at AND saved.deadline<=p.deadline AND saved.max_minutes>0
  AND saved.deadline-blocked.created_at<=make_interval(mins=>saved.max_minutes)
  AND saved.result IS NULL AND saved.repository_id IS NULL
  AND (saved.status='running' AND saved.detail IS NULL AND saved.updated_at<=blocked.created_at
   OR saved.status='blocked' AND saved.deadline<=now() AND saved.detail='Mission deadline reached. Inspect partial results; no new work will start.')
  AND (SELECT count(*) FROM mission_assignments WHERE mission_id=saved.id)=5
  AND EXISTS(SELECT 1 FROM mission_assignments WHERE mission_id=saved.id AND role='plan' AND job_key='plan' AND status='completed' AND attempts=0)
  AND EXISTS(
SELECT 1 FROM mission_assignments target
 JOIN project_organization_assignments binding ON binding.assignment_id=target.id
 JOIN project_organization_nodes worker ON worker.id=binding.node_id
 JOIN mission_assignments candidate ON candidate.mission_id=target.mission_id AND candidate.job_key='compose' AND candidate.role='compose'
 JOIN mission_assignments first_review ON first_review.mission_id=target.mission_id AND first_review.job_key='review' AND first_review.role='review'
 WHERE target.mission_id=saved.id AND saved.project_id=p.id AND saved.project_kind='specification' AND saved.status IN ('running','blocked') AND saved.deadline>blocked.created_at
  AND saved.project_evidence->>'projectProfile'='game' AND saved.project_evidence#>>'{specificationBudget,version}'='1'
  AND position(E'\nExecutive source handoff: use the verified source reports supplied in projectEvidence.executiveSources.' in saved.objective)=0
  AND NOT (saved.objective ~* '(^|[^a-z0-9_])audit([^a-z0-9_]|$)' AND saved.objective ~* '(^|[^a-z0-9_])(workflow|operational|assignment histor|execution record)')
  AND CASE WHEN jsonb_typeof(saved.project_evidence#>'{specificationRecovery,priorReviews}')='array'
   THEN jsonb_array_length(saved.project_evidence#>'{specificationRecovery,priorReviews}')=0 ELSE true END
  AND target.status='queued' AND target.attempts=0 AND target.result IS NULL AND target.lease IS NULL AND target.lease_until IS NULL
  AND target.payload='{}'::jsonb AND worker.project_id=p.id AND worker.parent_id=n.id
  AND worker.kind='worker' AND worker.status='active' AND worker.deadline>now() AND 'analysis'=ANY(worker.tools)
  AND worker.agent_id=target.agent_id AND binding.contract_hash=encode(sha256(convert_to(project_canonical(worker.acceptance),'UTF8')),'hex')
  AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE target_assignment=target.id)
  AND NOT EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=target.id)
  AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=target.id)
  AND candidate.status='completed' AND candidate.agent_id<>first_review.agent_id
  AND candidate.result#>>'{specificationNormalization,operation}'='canonical-validation-and-contract-expansion'
  AND candidate.result#>>'{specificationNormalization,expandedHash}'=encode(sha256(convert_to(candidate.result->>'text','UTF8')),'hex')
  AND candidate.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb
  AND EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=candidate.id)
  AND first_review.status='completed' AND first_review.dependencies=ARRAY['compose']::text[]
  AND first_review.result->>'verdict'='changes_requested' AND jsonb_typeof(first_review.result->'findings')='array'
  AND first_review.result#>'{clarification,essential}' IS DISTINCT FROM 'true'::jsonb
  AND jsonb_array_length(CASE WHEN jsonb_typeof(first_review.result->'findings')='array' THEN first_review.result->'findings' ELSE '[]'::jsonb END)>0
  AND jsonb_array_length(CASE WHEN jsonb_typeof(first_review.result->'checks')='array' THEN first_review.result->'checks' ELSE '[]'::jsonb END)=6
  AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['requirement:assigned-outcome','criterion:1','criterion:2','overall-objective','factual-support','prior-findings']) expected(id)
   WHERE (SELECT count(*) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(first_review.result->'checks')='array' THEN first_review.result->'checks' ELSE '[]'::jsonb END) check_row
    WHERE check_row->>'id'=expected.id AND jsonb_typeof(check_row->'passed')='boolean' AND jsonb_typeof(check_row->'evidence')='string')<>1)
  AND EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(first_review.result->'checks')='array' THEN first_review.result->'checks' ELSE '[]'::jsonb END) check_row WHERE check_row->'passed'='false'::jsonb)
  AND (SELECT count(*) FROM mission_assignments stage WHERE stage.mission_id=saved.id AND stage.job_key IN ('compose','review','revision','review_again'))=4
  AND EXISTS(SELECT 1 FROM mission_assignments second_review WHERE second_review.mission_id=saved.id AND second_review.job_key='review_again'
   AND second_review.role='review' AND second_review.agent_id=first_review.agent_id AND second_review.dependencies=ARRAY['revision']::text[])

  AND EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=first_review.id)
  AND EXISTS(SELECT 1 FROM mission_calls call WHERE call.job_id=first_review.id AND call.status='completed' AND call.actual_tokens>0
   AND call.provider_receipt->>'version'='1' AND call.provider_receipt#>>'{receipt,operation}'='execution'
   AND call.provider_receipt#>>'{receipt,responseStatus}'='completed' AND length(call.provider_receipt#>>'{receipt,id}')>0
   AND length(call.provider_receipt#>>'{receipt,requestId}')>0)
  AND (
   target.role='revise' AND target.job_key='revision' AND target.dependencies=ARRAY['review']::text[] AND target.agent_id=candidate.agent_id
   OR target.role='review' AND target.job_key='review_again' AND target.dependencies=ARRAY['revision']::text[]
    AND target.agent_id=first_review.agent_id AND NOT 'development'=ANY(worker.tools)
    AND EXISTS(SELECT 1 FROM mission_assignments revision JOIN project_worker_admissions admission ON admission.assignment_id=revision.id
     WHERE revision.mission_id=saved.id AND revision.role='revise' AND revision.job_key='revision' AND revision.status='completed'
      AND revision.agent_id=candidate.agent_id AND revision.dependencies=ARRAY['review']::text[]
      AND revision.result#>>'{specificationNormalization,operation}'='canonical-validation-and-contract-expansion'
      AND revision.result#>>'{specificationNormalization,expandedHash}'=encode(sha256(convert_to(revision.result->>'text','UTF8')),'hex')
      AND revision.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb)))
  AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(saved.team) member WHERE NOT EXISTS(SELECT 1 FROM managed_agents a
   WHERE a.id::text=member->>'id' AND NOT a.archived AND member->'config'=a.config AND (member->>'version')::integer=a.version))
  AND NOT EXISTS(SELECT 1 FROM mission_assignments j JOIN agent_missions m ON m.id=j.mission_id WHERE m.project_id=p.id
   AND (j.created_at>blocked.created_at OR j.updated_at>blocked.created_at OR j.lease IS NOT NULL OR j.lease_until IS NOT NULL OR j.status IN ('running','waiting_external')))
  AND NOT EXISTS(SELECT 1 FROM mission_calls c JOIN mission_assignments j ON j.id=c.job_id JOIN agent_missions m ON m.id=j.mission_id
   WHERE m.project_id=p.id AND (c.created_at>blocked.created_at OR c.status<>'completed' OR c.actual_tokens IS NULL OR c.organization_exposure_microusd IS NULL
    OR (c.provider_receipt->>'observedAt')::timestamptz>blocked.created_at))
  AND NOT EXISTS(SELECT 1 FROM project_worker_admissions a JOIN mission_assignments j ON j.id=a.assignment_id JOIN agent_missions m ON m.id=j.mission_id
   WHERE m.project_id=p.id AND a.created_at>blocked.created_at)
  AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE project_id=p.id AND created_at>blocked.created_at)
  AND NOT EXISTS(SELECT 1 FROM project_organization_decisions WHERE project_id=p.id AND created_at>blocked.created_at)
  AND NOT EXISTS(SELECT 1 FROM project_organization_nodes WHERE project_id=p.id AND created_at>blocked.created_at)
  AND NOT EXISTS(SELECT 1 FROM project_organization_contract_changes WHERE project_id=p.id AND changed_at>blocked.created_at)
  AND NOT EXISTS(SELECT 1 FROM project_organization_plans plan JOIN project_organization_nodes node ON node.id=plan.node_id WHERE node.project_id=p.id AND plan.updated_at>blocked.created_at)
  AND NOT EXISTS(SELECT 1 FROM project_events WHERE project_id=p.id AND event='resume' AND data->>'recovery'='management-context-preparation' AND data->>'assignmentId'=job.id::text)
  AND NOT EXISTS(SELECT 1 FROM agent_tasks task JOIN mission_assignments j ON j.id=task.id JOIN agent_missions m ON m.id=j.mission_id
   WHERE m.project_id=p.id AND task.status IN ('dispatching','submitted'))
  AND NOT EXISTS(SELECT 1 FROM benchmark_budget_accounts WHERE developer_project_id=p.id)
  AND NOT project_provider_mode(p.id) AND NOT project_provider_request_pending(p.id)
 ),false) THEN RETURN NULL;END IF;
 SELECT min(worker.deadline) INTO worker_deadline FROM mission_assignments j
  JOIN project_organization_assignments binding ON binding.assignment_id=j.id JOIN project_organization_nodes worker ON worker.id=binding.node_id
  WHERE j.mission_id=saved.id AND j.role IN ('compose','review','revise');
 remaining:=saved.deadline-blocked.created_at;
 next_deadline:=least(p.deadline,manager.deadline,n.deadline,worker_deadline,now()+remaining,now()+make_interval(mins=>saved.max_minutes));
 IF worker_deadline IS NULL OR next_deadline<=now()+interval '180 seconds' OR next_deadline<=saved.deadline THEN RETURN NULL;END IF;
 RETURN jsonb_build_object('checkpointMissionId',saved.id,'blockEventId',blocked.id,'previousDeadline',saved.deadline,
  'deadline',next_deadline,'unusedMilliseconds',extract(epoch FROM remaining)*1000);
END $function$;

CREATE OR REPLACE FUNCTION public.project_management_context_preparation_failed(p_mission uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
 select exists(select 1 from agent_missions m
  join mission_assignments j on j.mission_id=m.id
  join project_organization_assignments binding on binding.assignment_id=j.id
  join project_organization_nodes n on n.id=binding.node_id
  join managed_agents agent on agent.id=n.agent_id
  where m.id=p_mission and m.project_kind='management' and m.status='blocked'
   and not project_provider_mode(m.project_id)
   and m.detail='Required management decision evidence exceeds bounded context; do not omit current contracts, unresolved exceptions, or necessary assignment results.'
   and m.calls=0 and m.routing_calls=0 and m.actual_tokens=0 and m.reserved_tokens=0 and m.result is null
   and (select count(*) from mission_assignments other where other.mission_id=m.id)=1
   and j.role='work' and j.status='failed' and j.attempts between 1 and 2
   and j.detail=m.detail and j.result=jsonb_build_object('detail',m.detail,
    'diagnostic',jsonb_build_object('stage','work','errorType','Error','acceptedIssue',false))
   and j.lease is null and j.lease_until is null
   and n.project_id=m.project_id and n.kind in ('project_director','manager') and n.status='active'
   and n.agent_id=j.agent_id and m.project_evidence->>'organizationNodeId'=n.id::text
   and j.payload=jsonb_build_object('organizationNodeId',n.id)
   and binding.contract_hash=encode(sha256(convert_to(project_canonical(n.acceptance),'UTF8')),'hex')
   and exists(select 1 from jsonb_array_elements(m.team) member where member->>'id'=agent.id::text
    and member->'config'=agent.config and (member->>'version')::integer=agent.version and not agent.archived)
   and not exists(select 1 from mission_calls c join mission_assignments call_job on call_job.id=c.job_id where call_job.mission_id=m.id)
   -- Provider-controlled projects are excluded above. Ordinary inference and
   -- routing use mission_calls, whose complete absence is checked here. Native
   -- accounts/dispatches reference agent_tasks, so their absent parent also
   -- rules out native execution without exposing private provider tables.
   and not exists(select 1 from agent_tasks task where task.id=j.id)
   and not exists(select 1 from project_organization_decisions decision where decision.assignment_id=j.id)
   and not exists(select 1 from project_worker_contracts contract where contract.decision_assignment=j.id));
$function$;

CREATE OR REPLACE FUNCTION public.project_management_failures_since(p_project uuid, p_node uuid)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 select greatest(
  coalesce((select max(m.created_at) from public.agent_missions m
   where m.project_id=p_project and m.project_kind='management' and m.status='completed'
    and m.project_evidence->>'organizationNodeId'=p_node::text),'-infinity'::timestamptz),
  coalesce((select max(e.created_at) from public.project_events e
   where e.project_id=p_project and e.event='standing_management_retry'
    and e.data->>'managerId'=p_node::text),'-infinity'::timestamptz));
$function$;

CREATE OR REPLACE FUNCTION public.project_native_progress(p_mission uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
 settled jsonb;
 checkpoints jsonb;
 evidence regclass := to_regclass('public.developer_checkpoint_evidence');
begin
 if p_mission is null then return '{}'::jsonb; end if;
 select jsonb_agg(jsonb_build_array(x.task_id, x.settled) order by x.task_id) into settled
 from (
  select t.id as task_id, count(*) as settled
  from mission_assignments j
  join agent_tasks t on t.id=j.id
  join mission_calls mc on mc.job_id=j.id
  join benchmark_execution_grants g on g.id=mc.lease and g.mission_assignment_id=j.id
  join benchmark_budget_calls c on c.legacy_mission_call_id=mc.id and c.state='settled'
  where j.mission_id=p_mission
  group by t.id) x;
 if evidence is not null and (select count(*) from pg_attribute
   where attrelid=evidence and attname in ('task_id','checkpoint_sha') and attnum>0 and not attisdropped)=2 then
  begin
   execute format($query$
    select jsonb_agg(jsonb_build_array(x.task_id, x.recorded) order by x.task_id)
    from (select j.id as task_id, count(*) as recorded
     from %s e join public.mission_assignments j on j.id=e.task_id
     where j.mission_id=$1 and e.checkpoint_sha is not null group by j.id) x$query$, evidence)
    into checkpoints using p_mission;
  exception when others then
   checkpoints := null;
  end;
 end if;
 if settled is null and checkpoints is null then return '{}'::jsonb; end if;
 return jsonb_strip_nulls(jsonb_build_object('nativeSettledCalls',settled,'nativeCheckpoints',checkpoints));
end
$function$;

CREATE OR REPLACE FUNCTION public.project_org_accepted_assessment_assignment(p_job uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT EXISTS(SELECT 1 FROM mission_assignments j JOIN agent_missions m ON m.id=j.mission_id
 JOIN work_projects p ON p.id=m.project_id AND p.active_mission_id=m.id
 JOIN project_package_checkpoint_continuations c ON c.project_id=p.id
 JOIN project_work_packages w ON w.id=c.package_id
 JOIN project_organization_nodes n ON n.id=CASE j.role WHEN 'compose' THEN w.writer_id WHEN 'review' THEN w.reviewer_id END
 CROSS JOIN LATERAL (SELECT project_org_accepted_assessment_window(p.id) value) authorized
 WHERE j.id=p_job AND authorized.value IS NOT NULL AND p.status='running' AND p.phase='assessment'
 AND m.project_kind='assessment' AND m.status IN('running','completed')
 AND m.deadline>clock_timestamp() AND m.deadline<=(authorized.value->>'cutoff')::timestamptz
 AND j.role IN('compose','review') AND j.job_key=j.role AND j.attempts BETWEEN 0 AND 1
 AND n.project_id=p.id AND n.kind='worker' AND n.agent_id=j.agent_id AND n.status IN('active','accepted')
 AND m.project_evidence->>'acceptedAssessmentAuthorizationId'=authorized.value->>'authorizationId'
 AND m.project_evidence->>'checkpointRecoveryAuthorizationId'=c.authorization_id::text
 AND m.project_evidence->>'approvedScopeHash'=p.approved_hash
 AND m.project_evidence->'approvedFinalContract'=p.spec->'finalContract'
 AND m.project_evidence->'preview'=p.preview
 AND m.project_evidence#>>'{finalIntegratedEvidence,head}'=p.verified_sha
 AND m.project_evidence#>>'{finalIntegratedEvidence,taskId}'=c.assignment_id::text
 AND (SELECT count(*) FROM agent_missions WHERE project_id=p.id AND project_kind='assessment' AND created_at>=c.authorized_at)=1)
$function$;

CREATE OR REPLACE FUNCTION public.project_org_accepted_assessment_event_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF (TG_OP<>'INSERT' AND OLD.event='accepted_assessment_window_authorized')
  OR (TG_OP<>'DELETE' AND NEW.event='accepted_assessment_window_authorized') THEN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Accepted assessment owner receipt is immutable'; END IF;
  IF current_user<>'postgres' THEN RAISE EXCEPTION 'Authenticated owner window procedure required'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.project_org_bind_assignment()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n project_organization_nodes; begin
 if exists(select 1 from project_work_packages w join project_work_package_attempts a on a.package_id=w.id where a.mission_id=new.mission_id and
 (new.role not in ('plan','development','compose','review','revise') or new.agent_id is distinct from (select agent_id from project_organization_nodes where id=case when new.role='development' then w.worker_id when new.role='review' then w.reviewer_id else w.writer_id end))) then raise exception 'Assignment cannot bypass commissioned package ownership';end if;
 select x.* into n from project_organization_nodes x join agent_missions m on m.project_id=x.project_id where m.id=new.mission_id and x.agent_id=new.agent_id and x.kind='worker';
 if n.id is null and exists(select 1 from agent_missions m join work_projects p on p.id=m.project_id where m.id=new.mission_id and m.project_kind<>'management' and p.organization_version=1) then raise exception 'Assignment lacks appointed execution owner';end if;
 if n.id is not null then
 if (n.deadline<=now() and not (
  TG_OP='UPDATE' AND new.id=old.id
   AND ROW(new.mission_id,new.agent_id,new.role,new.job_key) IS NOT DISTINCT FROM ROW(old.mission_id,old.agent_id,old.role,old.job_key)
   AND new.attempts BETWEEN old.attempts AND 1
   AND project_org_package_visual_correction_assignment(old.id)
 ) and not exists(
  select 1 from agent_missions m join work_projects p on p.id=m.project_id
  join project_package_checkpoint_continuations c on c.project_id=p.id join project_work_packages w on w.id=c.package_id
  where m.id=new.mission_id and m.project_kind in('development','assessment') and p.active_mission_id is null
   and p.status='running' and p.phase=m.project_kind
   and project_org_package_visual_correction_window(p.id)->'activated' IS NOT DISTINCT FROM 'true'::jsonb
   and m.project_evidence->>'visualCorrectionAuthorizationId'=project_org_package_visual_correction_window(p.id)->>'authorizationId'
   and new.attempts=0 and (new.role='development' and new.job_key='implement'
    or new.role in('compose','review') and new.job_key=new.role)
   and n.id=case new.role when 'development' then w.worker_id when 'compose' then w.writer_id when 'review' then w.reviewer_id end
 ) and not exists(
  select 1 from agent_missions m join work_projects p on p.id=m.project_id
  join project_package_checkpoint_continuations c on c.project_id=p.id
  join project_work_packages w on w.id=c.package_id
  where m.id=new.mission_id and m.project_kind='assessment' and m.status in('draft','running')
   and p.status='running' and p.phase='assessment' and p.active_mission_id is null
   and m.project_evidence->>'acceptedAssessmentAuthorizationId'=project_org_accepted_assessment_window(p.id)->>'authorizationId'
   and m.project_evidence->>'checkpointRecoveryAuthorizationId'=c.authorization_id::text
   and m.project_evidence->>'approvedScopeHash'=p.approved_hash
   and m.project_evidence->'approvedFinalContract'=p.spec->'finalContract'
   and new.role in('compose','review') and new.job_key=new.role and new.attempts=0
   and n.id=case new.role when 'compose' then w.writer_id else w.reviewer_id end
   and not exists(select 1 from agent_missions other where other.project_id=p.id and other.project_kind='assessment' and other.id<>m.id)
 )) or ((new.payload->>'capability' in ('analysis','writing') or new.role in ('plan','compose','revise','review')) and not 'analysis'=any(n.tools)) or (new.role='development' and not 'development'=any(n.tools)) or (new.payload->>'capability'='research' and not 'research'=any(n.tools)) or (new.payload->>'capability'='repository_review' and not 'repository_review'=any(n.tools)) then raise exception 'Assignment exceeds delegated execution authority';end if;
 if exists(with recursive ancestors(id,parent_id) as(select n.id,n.parent_id union all select x.id,x.parent_id from project_organization_nodes x join ancestors a on x.id=a.parent_id) select 1 from project_organization_dependencies d join project_organization_nodes dependency on dependency.id=d.depends_on where d.node_id in(select id from ancestors) and dependency.status<>'accepted') then raise exception 'Unaccepted organizational dependency';end if;
 if new.role='development' and not exists(select 1 from work_projects p join project_organization_scope_grants g on g.node_id=n.id and g.scope_hash=p.approved_hash where p.id=n.project_id and p.approved_hash=p.approval_hash and not exists(select 1 from jsonb_array_elements_text(coalesce((select to_jsonb(w.paths) from project_work_packages w join project_work_package_attempts a on a.package_id=w.id where a.mission_id=new.mission_id),p.spec->'allowedPaths')) path where not exists(select 1 from unnest(g.paths) prefix where path=prefix or right(prefix,1)='/' and starts_with(path,prefix)))) then raise exception 'Coding scope not delegated to worker';end if;
 update project_organization_nodes set status='active',evidence=null where id in (with recursive ancestors(id,parent_id) as(select n.id,n.parent_id union all select x.id,x.parent_id from project_organization_nodes x join ancestors a on x.id=a.parent_id) select id from ancestors);
 insert into project_organization_assignments values(new.id,n.id,encode(sha256(convert_to(project_canonical(n.acceptance),'UTF8')),'hex'),now()) on conflict do nothing;
 end if;return new;
end $function$;

CREATE OR REPLACE FUNCTION public.project_org_call_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n project_organization_nodes; used bigint; authority project_organization_authority; price model_registry; exposure numeric; total numeric; manager boolean; begin
 select x.* into n from project_organization_assignments b join project_organization_nodes x on x.id=b.node_id where b.assignment_id=new.job_id;
 if n.id is null then return new;end if;
 manager:=n.kind<>'worker';
 if manager and (exists(select 1 from mission_assignments j where j.id=new.job_id and j.payload ? 'deterministicPackageCommissioning')
  or exists(select 1 from project_events e join agent_missions m on m.project_id=e.project_id
   join mission_assignments j on j.mission_id=m.id where j.id=new.job_id and m.project_kind='management'
    and m.created_at>=e.created_at and e.event='resume' and e.data->>'recovery'='deterministic-package-commissioning'
    and not exists(select 1 from project_work_packages package where package.project_id=e.project_id))) then
  raise exception 'Deterministic package commissioning cannot purchase inference';
 end if;

 IF manager AND project_org_initial_development_scope(n.project_id,(SELECT mission_id FROM mission_assignments WHERE id=new.job_id)) IS NOT NULL
 THEN RAISE EXCEPTION 'Deterministic initial developer scope grant cannot purchase management inference';END IF;

 IF manager AND project_org_completed_specification_handoff(n.project_id,(SELECT mission_id FROM mission_assignments WHERE id=new.job_id)) IS NOT NULL
 THEN RAISE EXCEPTION 'Deterministic completed specification handoff cannot purchase management inference';END IF;

 IF manager AND EXISTS(SELECT 1 FROM mission_assignments manager_job JOIN agent_missions manager_mission ON manager_mission.id=manager_job.mission_id
  JOIN agent_missions saved ON saved.id::text=manager_mission.project_evidence->>'previousMissionId'
  JOIN work_projects p ON p.id=saved.project_id
  WHERE manager_job.id=new.job_id AND manager_mission.project_kind='management' AND manager_mission.project_id=p.id
   AND p.phase='specification' AND NOT project_provider_mode(p.id) AND EXISTS(
SELECT 1 FROM mission_assignments target
 JOIN project_organization_assignments binding ON binding.assignment_id=target.id
 JOIN project_organization_nodes worker ON worker.id=binding.node_id
 JOIN mission_assignments candidate ON candidate.mission_id=target.mission_id AND candidate.job_key='compose' AND candidate.role='compose'
 JOIN mission_assignments first_review ON first_review.mission_id=target.mission_id AND first_review.job_key='review' AND first_review.role='review'
 WHERE target.mission_id=saved.id AND saved.project_id=p.id AND saved.project_kind='specification' AND saved.status='running' AND saved.deadline>now()
  AND saved.project_evidence->>'projectProfile'='game' AND saved.project_evidence#>>'{specificationBudget,version}'='1'
  AND position(E'\nExecutive source handoff: use the verified source reports supplied in projectEvidence.executiveSources.' in saved.objective)=0
  AND NOT (saved.objective ~* '(^|[^a-z0-9_])audit([^a-z0-9_]|$)' AND saved.objective ~* '(^|[^a-z0-9_])(workflow|operational|assignment histor|execution record)')
  AND CASE WHEN jsonb_typeof(saved.project_evidence#>'{specificationRecovery,priorReviews}')='array'
   THEN jsonb_array_length(saved.project_evidence#>'{specificationRecovery,priorReviews}')=0 ELSE true END
  AND target.status='queued' AND target.attempts=0 AND target.result IS NULL AND target.lease IS NULL AND target.lease_until IS NULL
  AND target.payload='{}'::jsonb AND worker.project_id=p.id AND worker.parent_id=n.id
  AND worker.kind='worker' AND worker.status='active' AND worker.deadline>now() AND 'analysis'=ANY(worker.tools)
  AND worker.agent_id=target.agent_id AND binding.contract_hash=encode(sha256(convert_to(project_canonical(worker.acceptance),'UTF8')),'hex')
  AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE target_assignment=target.id)
  AND NOT EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=target.id)
  AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=target.id)
  AND candidate.status='completed' AND candidate.agent_id<>first_review.agent_id
  AND candidate.result#>>'{specificationNormalization,operation}'='canonical-validation-and-contract-expansion'
  AND candidate.result#>>'{specificationNormalization,expandedHash}'=encode(sha256(convert_to(candidate.result->>'text','UTF8')),'hex')
  AND candidate.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb
  AND EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=candidate.id)
  AND first_review.status='completed' AND first_review.dependencies=ARRAY['compose']::text[]
  AND first_review.result->>'verdict'='changes_requested' AND jsonb_typeof(first_review.result->'findings')='array'
  AND first_review.result#>'{clarification,essential}' IS DISTINCT FROM 'true'::jsonb
  AND jsonb_array_length(CASE WHEN jsonb_typeof(first_review.result->'findings')='array' THEN first_review.result->'findings' ELSE '[]'::jsonb END)>0
  AND jsonb_array_length(CASE WHEN jsonb_typeof(first_review.result->'checks')='array' THEN first_review.result->'checks' ELSE '[]'::jsonb END)=6
  AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['requirement:assigned-outcome','criterion:1','criterion:2','overall-objective','factual-support','prior-findings']) expected(id)
   WHERE (SELECT count(*) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(first_review.result->'checks')='array' THEN first_review.result->'checks' ELSE '[]'::jsonb END) check_row
    WHERE check_row->>'id'=expected.id AND jsonb_typeof(check_row->'passed')='boolean' AND jsonb_typeof(check_row->'evidence')='string')<>1)
  AND EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(first_review.result->'checks')='array' THEN first_review.result->'checks' ELSE '[]'::jsonb END) check_row WHERE check_row->'passed'='false'::jsonb)
  AND (SELECT count(*) FROM mission_assignments stage WHERE stage.mission_id=saved.id AND stage.job_key IN ('compose','review','revision','review_again'))=4
  AND EXISTS(SELECT 1 FROM mission_assignments second_review WHERE second_review.mission_id=saved.id AND second_review.job_key='review_again'
   AND second_review.role='review' AND second_review.agent_id=first_review.agent_id AND second_review.dependencies=ARRAY['revision']::text[])

  AND EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=first_review.id)
  AND EXISTS(SELECT 1 FROM mission_calls call WHERE call.job_id=first_review.id AND call.status='completed' AND call.actual_tokens>0
   AND call.provider_receipt->>'version'='1' AND call.provider_receipt#>>'{receipt,operation}'='execution'
   AND call.provider_receipt#>>'{receipt,responseStatus}'='completed' AND length(call.provider_receipt#>>'{receipt,id}')>0
   AND length(call.provider_receipt#>>'{receipt,requestId}')>0)
  AND (
   target.role='revise' AND target.job_key='revision' AND target.dependencies=ARRAY['review']::text[] AND target.agent_id=candidate.agent_id
   OR target.role='review' AND target.job_key='review_again' AND target.dependencies=ARRAY['revision']::text[]
    AND target.agent_id=first_review.agent_id AND NOT 'development'=ANY(worker.tools)
    AND EXISTS(SELECT 1 FROM mission_assignments revision JOIN project_worker_admissions admission ON admission.assignment_id=revision.id
     WHERE revision.mission_id=saved.id AND revision.role='revise' AND revision.job_key='revision' AND revision.status='completed'
      AND revision.agent_id=candidate.agent_id AND revision.dependencies=ARRAY['review']::text[]
      AND revision.result#>>'{specificationNormalization,operation}'='canonical-validation-and-contract-expansion'
      AND revision.result#>>'{specificationNormalization,expandedHash}'=encode(sha256(convert_to(revision.result->>'text','UTF8')),'hex')
      AND revision.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb)))) THEN
  RAISE EXCEPTION 'Deterministic specification correction commissioning cannot purchase management inference';
 END IF;

 if manager and exists(select 1 from mission_assignments manager_job join agent_missions manager_mission on manager_mission.id=manager_job.mission_id
  join agent_missions saved on saved.id::text=manager_mission.project_evidence->>'previousMissionId'
  join work_projects p on p.id=saved.project_id join mission_assignments review on review.mission_id=saved.id
  join project_organization_assignments binding on binding.assignment_id=review.id join project_organization_nodes worker on worker.id=binding.node_id
  where manager_job.id=new.job_id and manager_mission.project_kind='management' and manager_mission.project_id=p.id
   and p.phase='specification' and not project_provider_mode(p.id) and saved.project_kind='specification' and saved.status='running'
   and saved.project_evidence->>'projectProfile'='game' and saved.project_evidence#>>'{specificationBudget,version}'='1'
   and position(E'\nExecutive source handoff: use the verified source reports supplied in projectEvidence.executiveSources.' in saved.objective)=0
   and not (saved.objective ~* '(^|[^a-z0-9_])audit([^a-z0-9_]|$)'
    and saved.objective ~* '(^|[^a-z0-9_])(workflow|operational|assignment histor|execution record)')
   and case when jsonb_typeof(saved.project_evidence#>'{specificationRecovery,priorReviews}')='array'
    then jsonb_array_length(saved.project_evidence#>'{specificationRecovery,priorReviews}')=0 else true end
   and review.role='review' and review.job_key='review' and review.status='queued' and review.attempts=0 and review.result is null
   and review.dependencies=array['compose']::text[] and worker.parent_id=n.id and worker.agent_id=review.agent_id
   and worker.kind='worker' and 'analysis'=any(worker.tools) and not 'development'=any(worker.tools)
   and not exists(select 1 from project_worker_contracts where target_assignment=review.id)
   and not exists(select 1 from mission_assignments where mission_id=saved.id and (role='revise' or role='review' and id<>review.id))
   and exists(select 1 from mission_assignments candidate join project_worker_admissions admission on admission.assignment_id=candidate.id
    where candidate.mission_id=saved.id and candidate.role='compose' and candidate.job_key='compose' and candidate.status='completed'
     and candidate.agent_id<>review.agent_id and candidate.result#>>'{specificationNormalization,expandedHash}'=encode(sha256(convert_to(candidate.result->>'text','UTF8')),'hex')
     and candidate.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb)) then
  raise exception 'Deterministic initial specification review cannot purchase management inference';
 end if;

 if manager and (exists(select 1 from mission_assignments j where j.id=new.job_id and j.payload ? 'deterministicSpecificationCommissioning')
  or exists(select 1 from project_events e join agent_missions m on m.project_id=e.project_id
   join mission_assignments j on j.mission_id=m.id join mission_assignments target on target.id::text=e.data->>'assignmentId'
   where j.id=new.job_id and m.project_kind='management' and m.created_at>=e.created_at and e.event='resume'
    and e.data->>'recovery'='deterministic-specification-commissioning'
    and e.data->>'checkpointMissionId'=m.project_evidence->>'previousMissionId'
    and target.status='queued' and target.attempts=0
    and not exists(select 1 from project_worker_contracts where target_assignment=target.id))) then
  raise exception 'Deterministic specification commissioning cannot purchase inference';
 end if;

 if manager and (exists(select 1 from mission_assignments j where j.id=new.job_id
  and j.payload ? 'deterministicReviewCommissioning')
  or exists(select 1 from project_events e where e.project_id=n.project_id and e.event='resume'
   and e.data->>'recovery'='deterministic-review-commissioning' and e.data->>'assignmentId'=new.job_id::text)) then
  raise exception 'Deterministic reviewer commissioning cannot purchase inference';
 end if;

 if not exists(select 1 from work_projects p join mission_assignments j on j.mission_id=p.active_mission_id where p.id=n.project_id and j.id=new.job_id and p.status='running' and p.deadline>now() and p.organization_version=1) then raise exception 'Active project authority required';end if;
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into authority from project_organization_authority where project_id=n.project_id;
 if strpos(new.model,':')>0 then
 select * into price from model_registry where provider_name=split_part(new.model,':',1) and model_id=substr(new.model,strpos(new.model,':')+1);
 else
 -- The existing native OpenAI adapter records its approved model without a
 -- provider prefix. Admit that spelling only with its actual account binding.
 select r.* into price from model_registry r where r.provider_name='openai' and r.model_id=new.model and not manager
 and exists(select 1 from mission_assignments j join benchmark_mission_bindings b on b.mission_id=j.mission_id join benchmark_native_spending_approvals a on a.account_id=b.account_id where j.id=new.job_id and a.project_id=n.project_id and a.model=new.model and a.revoked_at is null and a.deadline>now());
 end if;
 if authority.project_id is null or price.model_id is null or price.pricing_status<>'verified' or price.pricing_verified_at is null or price.pricing_verified_at<now()-interval '24 hours' or price.pricing_verified_at>now() or price.pricing_input_per_1m is null or price.pricing_output_per_1m is null
 or (manager and (price.provider_name not in ('openai','anthropic') or price.reasoning_tier is distinct from 'high' or price.capability_status is distinct from 'verified' or price.capability_verified_at is null or price.capability_verified_at<now()-interval '24 hours' or price.capability_verified_at>now() or not price.is_active or price.routing_eligibility is distinct from 'verified'))
 then raise exception 'Verified authorized management model and pricing required';end if;
 exposure:=new.reserved_tokens*greatest(price.pricing_input_per_1m,price.pricing_output_per_1m);
 select coalesce(sum(c.organization_exposure_microusd),0) into total from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=n.project_id;
 total:=total+(select coalesce(sum(e.exposure_microusd),0) from benchmark_dollar_exposures e join benchmark_budget_calls c on c.id=e.call_id join benchmark_budget_accounts a on a.id=c.account_id where a.developer_project_id=n.project_id and c.legacy_mission_call_id is null);
 if exposure>authority.per_call_microusd or total+exposure>authority.ceiling_microusd then raise exception 'Organization monetary ceiling exceeded';end if;
 new.organization_exposure_microusd:=exposure;
 new.organization_unit_microusd:=greatest(price.pricing_input_per_1m,price.pricing_output_per_1m);
 loop
 select coalesce(sum(case when c.status='completed' and c.actual_tokens=0 then 0 else greatest(c.reserved_tokens,coalesce(c.actual_tokens,0)) end),0) into used from mission_calls c join project_organization_assignments b on b.assignment_id=c.job_id
 where b.node_id in (with recursive tree(id) as (select n.id union all select x.id from project_organization_nodes x join tree on x.parent_id=tree.id) select id from tree);
 used:=used+(select coalesce(sum(greatest(c.reserved_tokens,coalesce(c.actual_tokens,0))),0) from benchmark_budget_calls c join benchmark_budget_accounts a on a.id=c.account_id join mission_assignments j on j.id=a.developer_task_id where a.developer_project_id=n.project_id and c.legacy_mission_call_id is null and j.agent_id in(with recursive tree(id,agent_id) as(select n.id,n.agent_id union all select x.id,x.agent_id from project_organization_nodes x join tree on x.parent_id=tree.id) select agent_id from tree));
 if used+new.reserved_tokens>n.token_limit or n.deadline<=now() or n.status<>'active' then raise exception 'Delegated resource authority exhausted';end if;
 exit when n.parent_id is null;select * into n from project_organization_nodes where id=n.parent_id;
 end loop;return new;
end $function$;

CREATE OR REPLACE FUNCTION public.project_org_change_allowed(p_node uuid, p_project uuid, p_parent uuid, p_old_deadline timestamp with time zone, p_deadline timestamp with time zone, p_old_tools text[], p_tools text[])
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 select exists(
  select 1 from project_organization_contract_changes c
  left join project_execution_windows w on w.id=c.window_id and w.project_id=c.project_id
  left join project_organization_decisions d on d.id=c.decision_id and d.project_id=c.project_id and d.node_id=p_parent
  left join project_hierarchy_recovery_receipts r on r.authorization_id=c.window_id and r.project_id=c.project_id
  where c.node_id=p_node and c.project_id=p_project and c.transaction_id=txid_current()
    and c.prior_deadline=p_old_deadline and c.deadline=p_deadline
    and c.prior_tools=p_old_tools and c.tools=p_tools
    and (
      (w.id is not null and w.cutoff=p_deadline and w.prior_cutoff=p_old_deadline and p_tools=p_old_tools)
      or (w.id is not null and r.authorization_id=w.id and r.cutoff=p_deadline
          and r.transaction_id=txid_current() and r.owner_id=w.owner_id and r.release_sha=w.release_sha
          and r.decision_id=w.decision_id and r.prior_cutoff=w.prior_cutoff
          and p_tools=p_old_tools)
      or d.id is not null
    )
 );
$function$;

CREATE OR REPLACE FUNCTION public.project_org_closure_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE w project_work_packages; c project_package_checkpoint_continuations;
 m agent_missions; composer mission_assignments; reviewer mission_assignments; e jsonb; direct_event jsonb;
 composed project_package_paid_responses; reviewed project_package_paid_responses;
 compose_body jsonb; review_body jsonb;
BEGIN
 IF new.organization_version=1 AND new.status='completed' AND old.status IS DISTINCT FROM 'completed' THEN
  IF EXISTS(SELECT 1 FROM project_events WHERE project_id=new.id AND event='package_visual_correction_authorized') THEN
   e:=project_org_package_visual_correction_closure(new.id);
   IF e IS NULL OR new.verified_sha IS DISTINCT FROM e->>'head'
    OR NOT EXISTS(SELECT 1 FROM project_runs r WHERE r.project_id=new.id AND r.mission_id=new.active_mission_id
     AND r.kind='assessment' AND r.outcome->>'result'=new.result
     AND r.outcome#>>'{receipt,projectId}'=new.id::text AND r.outcome#>>'{receipt,verifiedSha}'=new.verified_sha
     AND r.outcome#>>'{receipt,approvedScopeHash}'=new.approved_hash
     AND r.outcome#>>'{receipt,taskId}'=e#>>'{technical,assignmentId}')
   THEN RAISE EXCEPTION 'Actual independently verified visual correction and first assessment required';END IF;
   INSERT INTO project_events(project_id,event,data) VALUES(new.id,'visual_correction_project_accepted',e);
   RETURN new;
  END IF;


  e:=project_org_direct_package_evidence(new.id);
  IF e IS NOT NULL THEN
   SELECT * INTO m FROM agent_missions WHERE id=new.active_mission_id;
   -- Ordinary bounded review may legitimately revise once. Select the actual
   -- final pass and its target, not the superseded initial composition.
   SELECT * INTO reviewer FROM mission_assignments WHERE mission_id=m.id AND role='review'
    AND job_key IN('review','review_again')
    ORDER BY CASE job_key WHEN 'review_again' THEN 0 ELSE 1 END LIMIT 1;
   SELECT * INTO composer FROM mission_assignments WHERE mission_id=m.id
    AND job_key=CASE reviewer.job_key WHEN 'review_again' THEN 'revision' ELSE 'compose' END;
   IF NOT COALESCE((
    new.verified_sha=e->>'head' AND new.approved_hash=e->>'approvedScopeHash'
    AND new.spec->'finalContract'=e->'finalContract'
    AND m.project_id=new.id AND m.project_kind='assessment' AND m.status='completed'
    AND composer.status='completed' AND composer.role=CASE reviewer.job_key WHEN 'review_again' THEN 'revise' ELSE 'compose' END
    AND composer.agent_id::text=e->>'writerAgentId' AND reviewer.agent_id::text=e->>'reviewerAgentId'
    AND composer.agent_id<>reviewer.agent_id AND composer.job_key=ANY(reviewer.dependencies)
    AND jsonb_typeof(composer.result->'text')='string' AND length(btrim(composer.result->>'text'))>0
    AND m.result=composer.result->>'text'
    AND reviewer.status='completed' AND reviewer.result->>'verdict'='pass' AND jsonb_array_length(reviewer.result->'checks')=6
    AND (NOT reviewer.result ? 'clarification' OR reviewer.result->'clarification'='null'::jsonb
     OR jsonb_typeof(reviewer.result->'clarification')='object'
      AND jsonb_typeof(reviewer.result#>'{clarification,question}')='string'
      AND length(btrim(reviewer.result#>>'{clarification,question}'))>0
      AND jsonb_typeof(reviewer.result#>'{clarification,missingFact}')='string'
      AND length(btrim(reviewer.result#>>'{clarification,missingFact}'))>0
      AND reviewer.result#>'{clarification,essential}'='false'::jsonb)
    AND (SELECT count(DISTINCT x->>'id') FROM jsonb_array_elements(reviewer.result->'checks') x)=6
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(reviewer.result->'checks') x
     WHERE x->'passed' IS DISTINCT FROM 'true'::jsonb
      OR x->>'id' NOT IN('requirement:assigned-outcome','criterion:1','criterion:2','overall-objective','factual-support','prior-findings')
      OR jsonb_typeof(x->'evidence') IS DISTINCT FROM 'string' OR length(btrim(coalesce(x->>'evidence','')))=0)
    AND NOT EXISTS(SELECT 1 FROM mission_assignments WHERE mission_id=m.id AND status<>'completed')
    AND NOT EXISTS(SELECT 1 FROM unnest(array[composer.id,reviewer.id]) selected(id) WHERE NOT EXISTS(
     SELECT 1 FROM mission_calls call JOIN benchmark_budget_calls paid ON paid.legacy_mission_call_id=call.id
      JOIN benchmark_mission_bindings binding ON binding.mission_id=m.id AND binding.account_id=paid.account_id
     WHERE call.job_id=selected.id AND call.status='completed' AND call.actual_tokens IS NOT NULL
      AND binding.developer_project_id=new.id AND paid.state='settled'
      AND paid.actual_tokens=call.actual_tokens AND paid.model=call.model
      AND call.model='openai:'||(CASE selected.id WHEN composer.id THEN composer.result ELSE reviewer.result END->>'model')
      AND length(coalesce(paid.provider_request_id,''))>0 AND paid.provider_namespace='openai-responses'
      AND paid.provider_usage IS NOT NULL AND paid.pricing_snapshot IS NOT NULL AND paid.provider_receipt_at IS NOT NULL))
    AND NOT project_provider_request_pending(new.id)
   ),false) THEN RAISE EXCEPTION 'Actual independent direct-package final assessment required'; END IF;
   IF EXISTS(SELECT 1 FROM mission_calls call JOIN mission_assignments j ON j.id=call.job_id
      JOIN agent_missions mm ON mm.id=j.mission_id WHERE mm.project_id=new.id AND call.status<>'completed')
    OR EXISTS(SELECT 1 FROM benchmark_budget_calls paid JOIN benchmark_budget_accounts account ON account.id=paid.account_id
      WHERE account.developer_project_id=new.id AND paid.state<>'settled')
   THEN RAISE EXCEPTION 'Closure evidence or financial position changed'; END IF;
   INSERT INTO project_events(project_id,event,data) VALUES(new.id,'single_package_project_accepted',e||jsonb_build_object(
    'source','actual independent whole-project assessment of accepted direct package',
    'assessmentMissionId',m.id,'composeAssignmentId',composer.id,'reviewAssignmentId',reviewer.id,
    'review',reviewer.result,'assessmentResult',m.result,
    'assessmentCallIds',(SELECT jsonb_agg(id ORDER BY id) FROM mission_calls WHERE job_id IN(composer.id,reviewer.id)),
    'browserAcceptance',new.preview->'browserAcceptance','historicalHierarchyUnchanged',true));
   RETURN new;
  END IF;
  SELECT * INTO c FROM project_package_checkpoint_continuations WHERE project_id=new.id;
  SELECT * INTO w FROM project_work_packages WHERE id=c.package_id;
  SELECT data INTO direct_event FROM project_events WHERE project_id=new.id AND event='single_package_development_completed'
   AND data->>'assignmentId'=c.assignment_id::text AND data->>'head'=new.verified_sha;
  IF direct_event IS NOT NULL THEN
   e:=project_development_review_settlement(c.assignment_id);
   SELECT * INTO m FROM agent_missions WHERE id=new.active_mission_id;
   SELECT * INTO composer FROM mission_assignments WHERE mission_id=m.id AND role='compose';
   SELECT * INTO reviewer FROM mission_assignments WHERE mission_id=m.id AND role='review';
   SELECT * INTO composed FROM project_package_paid_responses WHERE request_id=project_org_package_durable_response_id(composer.id);
   SELECT * INTO reviewed FROM project_package_paid_responses WHERE request_id=project_org_package_durable_response_id(reviewer.id);
   BEGIN
    compose_body:=regexp_replace(regexp_replace(btrim(composed.response->>'text'),'^\x60\x60\x60(json)?[[:space:]]*',''),'[[:space:]]*\x60\x60\x60$','')::jsonb;
    review_body:=regexp_replace(regexp_replace(btrim(reviewed.response->>'text'),'^\x60\x60\x60(json)?[[:space:]]*',''),'[[:space:]]*\x60\x60\x60$','')::jsonb;
   EXCEPTION WHEN invalid_text_representation THEN RAISE EXCEPTION 'Durable final assessment response is not valid JSON'; END;
   IF NOT COALESCE((
    jsonb_array_length(new.spec->'milestones')=1 AND (SELECT count(*) FROM project_work_packages WHERE project_id=new.id)=1
    AND new.spec->'milestones'->0->'contract'=new.spec->'finalContract'
    AND w.contract->'milestone'->'contract'=new.spec->'finalContract'
    AND w.status='accepted' AND w.scope_hash=new.approved_hash AND w.evidence->>'receiptId'=e->>'receiptId'
    AND w.evidence->>'source'='consumed-independent-native-review-and-deployed-browser'
    AND new.verified_sha=e->>'candidateSha'
    AND (c.cutoff=new.deadline AND c.cutoff>now()
     OR project_org_accepted_assessment_window(new.id) IS NOT NULL
      AND new.deadline=(project_org_accepted_assessment_window(new.id)->>'cutoff')::timestamptz
      AND project_org_accepted_assessment_visual_receipt(new.id,(SELECT outcome#>'{receipt,assessmentVisual}' FROM project_runs WHERE project_id=new.id AND mission_id=m.id)))
    AND m.project_id=new.id AND m.project_kind='assessment' AND m.status='completed'
    AND m.project_evidence->>'checkpointRecoveryAuthorizationId'=c.authorization_id::text
    AND m.created_at>=c.authorized_at
    AND (SELECT count(*) FROM agent_missions WHERE project_id=new.id AND project_kind='assessment' AND created_at>=c.authorized_at)=1
    AND composer.status='completed' AND reviewer.status='completed' AND composer.attempts=1 AND reviewer.attempts=1
    AND composed.response->>'status'='completed' AND reviewed.response->>'status'='completed'
    AND jsonb_typeof(compose_body)='object' AND (SELECT count(*) FROM jsonb_object_keys(compose_body))=2
    AND jsonb_typeof(compose_body->'deliverable')='string' AND jsonb_typeof(compose_body->'composerNotes')='string'
    AND length(compose_body->>'deliverable')>0 AND composer.result->>'text'=compose_body->>'deliverable'
    AND composer.result->>'composerNotes'=compose_body->>'composerNotes' AND m.result=composer.result->>'text'
    AND composer.result->>'model'=composed.response->>'model' AND reviewer.result->>'model'=reviewed.response->>'model'
    -- Match the existing validator: a revise verdict with all six checks true
    -- is optional advice, while an essential clarification remains blocking.
    AND review_body->>'verdict' IN('approve','revise') AND jsonb_typeof(review_body->'findings')='string'
    AND length(btrim(review_body->>'findings'))>0
    AND (NOT review_body ? 'clarification' OR review_body->'clarification'='null'::jsonb
     OR jsonb_typeof(review_body->'clarification')='object'
      AND jsonb_typeof(review_body#>'{clarification,question}')='string'
      AND length(btrim(review_body#>>'{clarification,question}'))>0
      AND jsonb_typeof(review_body#>'{clarification,missingFact}')='string'
      AND length(btrim(review_body#>>'{clarification,missingFact}'))>0
      AND review_body#>'{clarification,essential}'='false'::jsonb)
    AND review_body->'checks'=reviewer.result->'checks'
    AND composer.agent_id=(SELECT agent_id FROM project_organization_nodes WHERE id=w.writer_id)
    AND reviewer.agent_id=(SELECT agent_id FROM project_organization_nodes WHERE id=w.reviewer_id)
    AND reviewer.agent_id<>composer.agent_id
    AND reviewer.agent_id<>(SELECT agent_id FROM project_organization_nodes WHERE id=w.worker_id)
    AND reviewer.result->>'verdict'='pass' AND jsonb_array_length(reviewer.result->'checks')=6
    AND (SELECT count(DISTINCT x->>'id') FROM jsonb_array_elements(reviewer.result->'checks') x)=6
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(reviewer.result->'checks') x WHERE x->'passed' IS DISTINCT FROM 'true'::jsonb
     OR x->>'id' NOT IN('requirement:assigned-outcome','criterion:1','criterion:2','overall-objective','factual-support','prior-findings')
     OR jsonb_typeof(x->'evidence') IS DISTINCT FROM 'string' OR length(btrim(coalesce(x->>'evidence','')))=0)
    AND composed.project_id=new.id AND reviewed.project_id=new.id AND composed.mission_id=m.id AND reviewed.mission_id=m.id
    AND NOT project_provider_request_pending(new.id)
   ),false) THEN RAISE EXCEPTION 'Actual independent single-package final assessment required'; END IF;
   IF EXISTS(SELECT 1 FROM mission_calls x JOIN mission_assignments j ON j.id=x.job_id JOIN agent_missions mm ON mm.id=j.mission_id WHERE mm.project_id=new.id AND x.status<>'completed')
    OR EXISTS(SELECT 1 FROM benchmark_budget_calls x JOIN benchmark_budget_accounts a ON a.id=x.account_id WHERE a.developer_project_id=new.id AND x.state<>'settled')
   THEN RAISE EXCEPTION 'Closure evidence or financial position changed'; END IF;
   INSERT INTO project_events(project_id,event,data) VALUES(new.id,'single_package_project_accepted',jsonb_build_object(
    'source','actual independent whole-project assessment of consumed source and browser evidence',
    'authorizationId',c.authorization_id,'receiptId',e->>'receiptId','packageId',w.id,
    'developmentMissionId',c.mission_id,'assignmentId',c.assignment_id,'assessmentMissionId',m.id,
    'composeAssignmentId',composer.id,'reviewAssignmentId',reviewer.id,'review',reviewer.result,
    'composeProviderRequestId',composed.request_id,'reviewProviderRequestId',reviewed.request_id,
    'approvedScopeHash',new.approved_hash,'head',new.verified_sha,'finalContract',new.spec->'finalContract',
    'browserAcceptance',new.preview->'browserAcceptance','historicalHierarchyUnchanged',true));
   RETURN new;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM project_organization_closures x JOIN project_organization_nodes n ON n.id=x.director_id
   WHERE x.project_id=new.id AND n.kind='project_director' AND x.scope_hash=new.approved_hash AND x.head_sha=new.verified_sha)
  THEN RAISE EXCEPTION 'Project Director closure authorization required'; END IF;
  IF EXISTS(SELECT 1 FROM project_organization_nodes WHERE project_id=new.id AND parent_id IS NOT NULL AND status<>'accepted')
   OR EXISTS(SELECT 1 FROM project_organization_exceptions WHERE project_id=new.id AND status<>'resolved')
   OR EXISTS(SELECT 1 FROM mission_calls x JOIN mission_assignments j ON j.id=x.job_id JOIN agent_missions mm ON mm.id=j.mission_id WHERE mm.project_id=new.id AND x.status<>'completed')
   OR EXISTS(SELECT 1 FROM benchmark_budget_calls x JOIN benchmark_budget_accounts a ON a.id=x.account_id WHERE a.developer_project_id=new.id AND x.state<>'settled')
  THEN RAISE EXCEPTION 'Closure evidence or financial position changed'; END IF;
 END IF;
 RETURN new;
END $function$;

CREATE OR REPLACE FUNCTION public.project_org_coding_capacity_commands(p_job uuid, p_lease uuid, p_commands jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r project_coding_capacity_receipts; n uuid; cmd jsonb; actions integer;
BEGIN
 IF EXISTS(SELECT 1 FROM project_package_execution_receipts x JOIN agent_missions m ON m.project_id=x.project_id JOIN mission_assignments j ON j.mission_id=m.id WHERE j.id=p_job) THEN
  PERFORM project_org_package_execution_commands(p_job,p_lease,p_commands); RETURN;
 END IF;
 SELECT receipt.* INTO r FROM project_coding_capacity_authority receipt JOIN agent_missions m ON m.project_id=receipt.project_id
 JOIN mission_assignments j ON j.mission_id=m.id WHERE j.id=p_job;
 IF NOT FOUND THEN RETURN; END IF;
 IF NOT project_org_coding_capacity_assignment(p_job,false)
 OR NOT EXISTS(SELECT 1 FROM mission_assignments j JOIN agent_missions m ON m.id=j.mission_id
   JOIN project_provider_requests q ON q.assignment_id=j.id AND q.mission_id=m.id AND q.execution_attempt=p_lease::text
   WHERE j.id=p_job AND j.lease=p_lease AND m.calls=1 AND q.operation='inference' AND q.resolved_at IS NOT NULL AND q.provider_receipt IS NOT NULL)
 OR project_provider_request_pending(r.project_id) OR jsonb_typeof(p_commands) IS DISTINCT FROM 'array'
 THEN RAISE EXCEPTION 'Current bounded commissioning lease and settled inference required'; END IF;
 SELECT (m.project_evidence->>'organizationNodeId')::uuid INTO n FROM agent_missions m JOIN mission_assignments j ON j.mission_id=m.id WHERE j.id=p_job;
 SELECT count(*) INTO actions FROM jsonb_array_elements(p_commands) c WHERE c->>'action' IS DISTINCT FROM 'ready';
 IF actions=0 THEN RAISE EXCEPTION 'Commissioning requires a substantive implementation decision'; END IF;
 IF r.historical_missions IN (102,103) AND (n IS DISTINCT FROM r.manager_id OR actions<>1
  OR jsonb_array_length(p_commands)>2 OR NOT project_org_coding_capacity_final_roles_valid(r.project_id)
  OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_commands) c WHERE c->>'action' IS DISTINCT FROM 'ready'
   AND (c->>'action' IS DISTINCT FROM 'commission_package' OR c->'milestoneIndex' IS DISTINCT FROM '0'::jsonb
    OR c->>'workerId' IS DISTINCT FROM '08e792df-1046-4282-89dc-83994a8a6b7e'
    OR c->>'writerId' IS DISTINCT FROM '08e792df-1046-4282-89dc-83994a8a6b7e'
    OR c->>'reviewerId' IS DISTINCT FROM '1cf12044-d9ba-4e8b-9ef4-8b7e5aa004a5')))
 THEN RAISE EXCEPTION 'Final signed commissioning permits only the existing authorized coder, writer and reviewer package'; END IF;
 IF n=r.director_id THEN
  IF actions<>1 OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_commands) c WHERE c->>'action' IS DISTINCT FROM 'ready'
    AND (c->>'action' IS DISTINCT FROM 'reject' OR c->>'nodeId' IS DISTINCT FROM r.manager_id::text))
  OR EXISTS(SELECT 1 FROM project_organization_nodes WHERE id=r.manager_id AND decision_needed)
  THEN RAISE EXCEPTION 'Delivery Director must hand off to its existing authorized manager'; END IF;
 ELSIF n=r.manager_id THEN
  FOR cmd IN SELECT value FROM jsonb_array_elements(p_commands) LOOP
   CASE cmd->>'action'
    WHEN 'ready' THEN NULL;
    WHEN 'appoint' THEN
     IF cmd->>'kind' IS DISTINCT FROM 'worker' OR coalesce(cmd->>'managementLevel','worker')<>'worker'
      OR jsonb_typeof(cmd->'tools') IS DISTINCT FROM 'array' OR NOT ((cmd->'tools')?'analysis')
      OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(cmd->'tools') t WHERE t NOT IN ('analysis','development','repository_review'))
     THEN RAISE EXCEPTION 'Only bounded direct implementation workers may be appointed'; END IF;
    WHEN 'grant_scope' THEN
     IF NOT EXISTS(SELECT 1 FROM project_organization_nodes x WHERE x.id::text=cmd->>'nodeId' AND x.project_id=r.project_id
        AND x.parent_id=n AND x.kind='worker' AND NOT x.id=ANY(r.original_node_ids))
     THEN RAISE EXCEPTION 'Grant only newly appointed direct workers their approved scope'; END IF;
    WHEN 'commission_package' THEN
     IF cmd->>'milestoneIndex' IS DISTINCT FROM '0' OR EXISTS(SELECT 1 FROM unnest(ARRAY[cmd->>'workerId',cmd->>'writerId',cmd->>'reviewerId']) wid
        WHERE NOT EXISTS(SELECT 1 FROM project_organization_nodes x WHERE x.id::text=wid AND x.project_id=r.project_id
         AND x.parent_id=n AND x.kind='worker' AND NOT x.id=ANY(r.original_node_ids)))
     THEN RAISE EXCEPTION 'Package must use newly authorized direct implementation workers'; END IF;
    ELSE RAISE EXCEPTION 'Action outside one-time commissioning purpose';
   END CASE;
  END LOOP;
 ELSE RAISE EXCEPTION 'No commissioning authority for this leader'; END IF;
END
$function$;

CREATE OR REPLACE FUNCTION public.project_org_coding_capacity_finish(p_job uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r project_coding_capacity_receipts; pkg uuid; used integer;
BEGIN
 IF EXISTS(SELECT 1 FROM project_package_execution_receipts x JOIN agent_missions m ON m.project_id=x.project_id JOIN mission_assignments j ON j.mission_id=m.id WHERE j.id=p_job) THEN RETURN; END IF;
 SELECT receipt.* INTO r FROM project_coding_capacity_authority receipt JOIN agent_missions m ON m.project_id=receipt.project_id
 JOIN mission_assignments j ON j.mission_id=m.id WHERE j.id=p_job;
 IF NOT FOUND THEN RETURN; END IF;
 IF r.cutoff<=clock_timestamp() THEN RAISE EXCEPTION 'Commissioning owner cutoff expired before decision commit'; END IF;
 IF (SELECT count(*) FROM project_organization_nodes WHERE project_id=r.project_id AND NOT id=ANY(r.original_node_ids))>3
 OR (SELECT count(*) FROM project_organization_nodes WHERE project_id=r.project_id AND NOT id=ANY(r.original_node_ids) AND 'development'=ANY(tools))>1
 THEN RAISE EXCEPTION 'Bounded commissioning worker limit exceeded'; END IF;
 SELECT id INTO pkg FROM project_work_packages WHERE project_id=r.project_id AND milestone_index=0 AND status='queued';
 SELECT count(*) INTO used FROM agent_missions WHERE project_id=r.project_id;
 IF pkg IS NOT NULL OR used>=r.approved_max_missions THEN
  UPDATE work_projects SET status=CASE WHEN pkg IS NOT NULL THEN 'paused' ELSE 'blocked' END,
   detail=CASE WHEN pkg IS NOT NULL THEN 'Owner-authorized commissioning complete; development package queued; further execution requires separate approval.'
    ELSE 'Approved commissioning mission limit reached; no package created.' END,
   lease=NULL,lease_until=NULL,updated_at=clock_timestamp()
   WHERE id=r.project_id AND active_mission_id IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Commissioning completion could not stop atomically'; END IF;
  INSERT INTO project_events(project_id,event,data) VALUES(r.project_id,'coding_capacity_finished',jsonb_build_object(
   'authorizationId',r.authorization_id,'packageId',pkg,'usedMissions',used,'maxMissions',r.approved_max_missions));
 END IF;
END
$function$;

CREATE OR REPLACE FUNCTION public.project_org_coding_capacity_resource_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF OLD.id='fe9d2658-41e3-44c1-ae8e-a0cba98371fe'::uuid
 AND ((OLD.max_missions=96 AND (SELECT count(*) FROM agent_missions WHERE project_id=OLD.id)>=96)
   OR EXISTS(SELECT 1 FROM project_coding_capacity_receipts WHERE project_id=OLD.id))
 AND (NEW.max_missions IS DISTINCT FROM OLD.max_missions OR NEW.token_allowance IS DISTINCT FROM OLD.token_allowance OR NEW.deadline IS DISTINCT FROM OLD.deadline)
 AND NOT (OLD.max_missions=96 AND OLD.status='blocked' AND OLD.detail='Approved project mission limit reached'
  AND NEW.token_allowance=OLD.token_allowance AND NEW.deadline=OLD.deadline
  AND EXISTS(SELECT 1 FROM project_coding_capacity_receipts r WHERE r.project_id=OLD.id AND NEW.max_missions=r.approved_max_missions))
 AND NOT (OLD.max_missions=100 AND NEW.max_missions=101 AND OLD.status='blocked'
  AND NEW.token_allowance=OLD.token_allowance AND NEW.deadline=OLD.deadline
  AND EXISTS(SELECT 1 FROM project_coding_capacity_resume_receipts s WHERE s.project_id=OLD.id
   AND s.authorization_txid=txid_current() AND s.source_mission_id=OLD.active_mission_id
   AND s.prior_max_missions=OLD.max_missions AND s.approved_max_missions=NEW.max_missions))
 AND NOT (OLD.max_missions=101 AND NEW.max_missions=102 AND OLD.status='blocked'
  AND NEW.token_allowance=OLD.token_allowance AND NEW.deadline=OLD.deadline
  AND EXISTS(SELECT 1 FROM project_coding_capacity_resume_receipts s WHERE s.project_id=OLD.id
   AND s.historical_missions=99 AND s.authorization_txid=txid_current() AND s.source_mission_id=OLD.active_mission_id
   AND s.prior_max_missions=OLD.max_missions AND s.approved_max_missions=NEW.max_missions))
 AND NOT (OLD.max_missions=102 AND NEW.max_missions=103 AND OLD.status='blocked'
  AND NEW.token_allowance=OLD.token_allowance AND NEW.deadline=OLD.deadline
  AND EXISTS(SELECT 1 FROM project_coding_capacity_resume_receipts s WHERE s.project_id=OLD.id
   AND s.historical_missions=102 AND s.authorization_txid=txid_current() AND s.source_mission_id=OLD.active_mission_id
   AND s.prior_max_missions=OLD.max_missions AND s.approved_max_missions=NEW.max_missions))
 AND NOT (OLD.max_missions=103 AND NEW.max_missions=104 AND OLD.status='blocked'
  AND NEW.token_allowance=OLD.token_allowance AND NEW.deadline=OLD.deadline
  AND EXISTS(SELECT 1 FROM project_coding_capacity_resume_receipts s WHERE s.project_id=OLD.id
   AND s.historical_missions=103 AND s.authorization_txid=txid_current() AND s.source_mission_id=OLD.active_mission_id
   AND s.prior_max_missions=OLD.max_missions AND s.approved_max_missions=NEW.max_missions))
 AND NOT (OLD.status='paused' AND OLD.max_missions=104 AND NEW.max_missions=112 AND OLD.active_mission_id is null
 AND NEW.token_allowance=OLD.token_allowance AND NEW.deadline=OLD.deadline
 AND EXISTS(SELECT 1 FROM project_package_execution_receipts x WHERE x.project_id=OLD.id AND x.authorization_txid=txid_current()))
 AND NOT (OLD.status='blocked' AND OLD.max_missions=112 AND NEW.max_missions=118 AND OLD.max_cycles=3 AND NEW.max_cycles=5
 AND NEW.token_allowance=OLD.token_allowance AND NEW.deadline=OLD.deadline
 AND EXISTS(select 1 from project_package_completion_receipts s where s.project_id=OLD.id and s.authorization_txid=txid_current()
  and s.failed_mission_id=OLD.active_mission_id and s.terms=project_org_package_completion_terms()))
 AND NOT (OLD.status='blocked' AND OLD.max_missions=118 AND NEW.max_missions=124 AND OLD.active_mission_id IS NULL
  AND NEW.token_allowance=OLD.token_allowance AND NEW.max_cycles=OLD.max_cycles AND NEW.cycles=OLD.cycles
  AND EXISTS(select 1 from project_package_checkpoint_continuations c where c.project_id=OLD.id and c.authorization_txid=txid_current() and c.prior_cutoff=OLD.deadline and c.cutoff=NEW.deadline and c.mission_id=NEW.active_mission_id and c.terms=project_org_package_checkpoint_terms()))
 
 AND NOT (OLD.status='failed' AND OLD.phase='assessment' AND OLD.active_mission_id IS NULL
  AND (to_jsonb(NEW)-ARRAY['deadline','updated_at'])=(to_jsonb(OLD)-ARRAY['deadline','updated_at'])
  AND EXISTS(SELECT 1 FROM project_events e JOIN project_execution_windows x
    ON x.id=(e.data->>'authorizationId')::uuid AND x.project_id=OLD.id
    WHERE e.project_id=OLD.id AND e.event='accepted_assessment_window_authorized'
    AND e.data->>'authorizationTxid'=txid_current()::text
    AND e.data->'snapshot'->'project'=to_jsonb(OLD) AND e.data->'window'=to_jsonb(x)
    AND x.prior_cutoff=OLD.deadline AND x.cutoff=NEW.deadline))

 AND NOT (OLD.status='failed' AND OLD.phase='assessment' AND OLD.active_mission_id IS NULL
  AND NEW.status='running' AND NEW.phase='development' AND NEW.milestone_index=0 AND NEW.active_mission_id IS NULL
  AND (to_jsonb(NEW)-ARRAY['status','phase','milestone_index','active_mission_id','deadline','detail','updated_at'])
   =(to_jsonb(OLD)-ARRAY['status','phase','milestone_index','active_mission_id','deadline','detail','updated_at'])
  AND EXISTS(SELECT 1 FROM project_events e JOIN project_execution_windows x ON x.id=(e.data->>'authorizationId')::uuid
   WHERE e.project_id=OLD.id AND e.event='package_visual_correction_activated'
   AND e.data->>'authorizationTxid'=txid_current()::text AND e.data->'priorProject'=to_jsonb(OLD)
   AND x.project_id=OLD.id AND x.prior_cutoff=OLD.deadline AND x.cutoff=NEW.deadline))
THEN RAISE EXCEPTION 'Original commissioning resources require the exact one-time owner receipt'; END IF;
 RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.project_org_completed_specification_handoff(p_project uuid, p_manager uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE p work_projects; manager agent_missions; saved agent_missions; job mission_assignments;
 n project_organization_nodes; authority project_organization_authority; candidate mission_assignments; review mission_assignments;
BEGIN
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 SELECT * INTO manager FROM agent_missions WHERE id=p_manager AND project_id=p.id;
 SELECT * INTO saved FROM agent_missions WHERE id::text=manager.project_evidence->>'previousMissionId' AND project_id=p.id;
 SELECT * INTO job FROM mission_assignments WHERE mission_id=manager.id;
 SELECT node.* INTO n FROM project_organization_nodes node JOIN project_organization_assignments binding ON binding.node_id=node.id
  WHERE binding.assignment_id=job.id AND binding.contract_hash=encode(sha256(convert_to(project_canonical(node.acceptance),'UTF8')),'hex');
 SELECT * INTO authority FROM project_organization_authority WHERE project_id=p.id;
 IF NOT coalesce((p.organization_version=1 AND p.profile='game' AND p.phase='specification' AND p.status IN ('running','blocked','paused')
  AND p.active_mission_id=manager.id AND p.spec IS NULL AND p.approved_hash IS NULL AND p.approval_hash IS NULL AND p.cycles=0
  AND p.deadline>now() AND manager.deadline>now() AND manager.deadline<=p.deadline
  AND manager.project_kind='management' AND manager.project_evidence->>'organizationNodeId'=n.id::text
  AND manager.calls=0 AND manager.routing_calls=0 AND manager.actual_tokens=0 AND manager.reserved_tokens=0 AND manager.result IS NULL
  AND (project_management_context_preparation_failed(manager.id) AND job.attempts=1 AND p.status IN ('blocked','paused') AND p.lease IS NULL AND p.lease_until IS NULL
   OR p.status='running' AND manager.status='running' AND job.status IN ('queued','running') AND job.attempts BETWEEN 0 AND 2)
  AND (SELECT count(*) FROM mission_assignments WHERE mission_id=manager.id)=1
  AND job.role='work' AND job.agent_id=n.agent_id AND job.payload=jsonb_build_object('organizationNodeId',n.id)
  AND n.project_id=p.id AND n.kind='project_director' AND n.parent_id IS NULL AND n.status='active' AND n.deadline>now()
  AND EXISTS(SELECT 1 FROM project_organization_plans plan WHERE plan.node_id=n.id
   AND plan.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
   AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements_text(plan.organizations) required(area_key)
    WHERE NOT EXISTS(SELECT 1 FROM project_organization_nodes appointed WHERE appointed.parent_id=n.id AND appointed.kind='manager' AND appointed.area=required.area_key)))
  AND EXISTS(SELECT 1 FROM managed_agents a JOIN LATERAL jsonb_array_elements(manager.team) member ON member->>'id'=a.id::text
   WHERE a.id=n.agent_id AND NOT a.archived AND member->'config'=a.config AND (member->>'version')::integer=a.version)
  AND authority.autonomous_execution AND authority.ceiling_microusd>0 AND authority.per_call_microusd>0
  AND authority.per_call_microusd<=authority.ceiling_microusd AND standalone_authorize_scope(authority.owner_id,p.actor_id,p.chat_id)
  AND authority.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
  AND EXISTS(SELECT 1 FROM project_events e WHERE e.project_id=p.id AND e.event='organization_financial_authority' AND e.created_at=authority.created_at
   AND e.data=jsonb_build_object('owner',authority.owner_id,'objectiveHash',authority.objective_hash,'ceilingMicrousd',authority.ceiling_microusd,
    'perCallMicrousd',authority.per_call_microusd,'autonomousExecution',true,'terms',jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,
     'repositoryId',p.repository_id,'repository',p.repository_full_name,'deadline',e.data#>>'{terms,deadline}',
     'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance)))
   AND (e.data#>>'{terms,deadline}')::timestamptz=p.deadline)
  AND saved.project_kind='specification' AND saved.status='completed' AND saved.repository_id IS NULL AND length(saved.result)>0
  AND saved.project_evidence->>'projectProfile'='game' AND saved.project_evidence#>>'{specificationBudget,version}'='1'
  AND position(E'\nExecutive source handoff: use the verified source reports supplied in projectEvidence.executiveSources.' in saved.objective)=0
  AND NOT (saved.objective ~* '(^|[^a-z0-9_])audit([^a-z0-9_]|$)' AND saved.objective ~* '(^|[^a-z0-9_])(workflow|operational|assignment histor|execution record)')
  AND CASE WHEN jsonb_typeof(saved.project_evidence#>'{specificationRecovery,priorReviews}')='array'
   THEN jsonb_array_length(saved.project_evidence#>'{specificationRecovery,priorReviews}')=0 ELSE true END
  AND EXISTS(SELECT 1 FROM project_runs r WHERE r.project_id=p.id AND r.mission_id=saved.id AND r.kind='specification' AND r.binding IS NULL AND r.outcome IS NULL)
  AND NOT EXISTS(SELECT 1 FROM mission_assignments j WHERE j.mission_id=saved.id AND (j.status<>'completed' OR j.lease IS NOT NULL OR j.lease_until IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM mission_calls c WHERE c.job_id=job.id)
  AND NOT EXISTS(SELECT 1 FROM project_organization_decisions WHERE assignment_id=job.id)
  AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE decision_assignment=job.id)
  AND NOT EXISTS(SELECT 1 FROM mission_assignments j JOIN agent_missions m ON m.id=j.mission_id WHERE m.project_id=p.id AND j.id<>job.id
   AND (j.lease IS NOT NULL OR j.lease_until IS NOT NULL OR j.status IN ('running','waiting_external')))
  AND NOT EXISTS(SELECT 1 FROM mission_calls c JOIN mission_assignments j ON j.id=c.job_id JOIN agent_missions m ON m.id=j.mission_id
   WHERE m.project_id=p.id AND (c.status<>'completed' OR c.actual_tokens IS NULL OR c.organization_exposure_microusd IS NULL))
  AND NOT EXISTS(SELECT 1 FROM agent_tasks task JOIN mission_assignments j ON j.id=task.id JOIN agent_missions m ON m.id=j.mission_id WHERE m.project_id=p.id)
  AND NOT EXISTS(SELECT 1 FROM benchmark_budget_accounts WHERE developer_project_id=p.id)
  AND NOT project_provider_mode(p.id) AND NOT project_provider_request_pending(p.id)
 ),false) THEN RETURN NULL;END IF;
 SELECT r.* INTO review FROM mission_assignments r WHERE r.mission_id=saved.id AND r.role='review'
  AND ((r.job_key='review' AND r.dependencies=ARRAY['compose']::text[] AND NOT EXISTS(SELECT 1 FROM mission_assignments WHERE mission_id=saved.id AND role='revise'))
   OR r.job_key='review_again' AND r.dependencies=ARRAY['revision']::text[]);
 SELECT * INTO candidate FROM mission_assignments WHERE mission_id=saved.id AND job_key=review.dependencies[1]
  AND (job_key='compose' AND role='compose' OR job_key='revision' AND role='revise' AND dependencies=ARRAY['review']::text[]);
 IF NOT coalesce((candidate.status='completed' AND review.status='completed' AND candidate.agent_id<>review.agent_id
  AND candidate.attempts BETWEEN 1 AND 2 AND review.attempts BETWEEN 1 AND 2
  AND candidate.result->>'text'=saved.result
  AND candidate.result#>>'{specificationNormalization,operation}'='canonical-validation-and-contract-expansion'
  AND candidate.result#>>'{specificationNormalization,expandedHash}'=encode(sha256(convert_to(saved.result,'UTF8')),'hex')
  AND candidate.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb
  AND review.result->>'verdict'='pass' AND review.result#>'{clarification,essential}' IS DISTINCT FROM 'true'::jsonb
  AND jsonb_array_length(CASE WHEN jsonb_typeof(review.result->'checks')='array' THEN review.result->'checks' ELSE '[]'::jsonb END)=6
  AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['requirement:assigned-outcome','criterion:1','criterion:2','overall-objective','factual-support','prior-findings']) expected(id)
   WHERE (SELECT count(*) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(review.result->'checks')='array' THEN review.result->'checks' ELSE '[]'::jsonb END) check_row
    WHERE check_row->>'id'=expected.id AND check_row->'passed'='true'::jsonb AND jsonb_typeof(check_row->'evidence')='string' AND length(btrim(check_row->>'evidence'))>0)<>1)
  AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY[candidate.id,review.id]) target(id) WHERE NOT EXISTS(
   SELECT 1 FROM mission_assignments j JOIN project_worker_admissions admission ON admission.assignment_id=j.id
   JOIN project_worker_contracts contract ON contract.id=admission.contract_id
   JOIN project_organization_nodes worker ON worker.id=contract.worker_id
   JOIN project_organization_assignments binding ON binding.assignment_id=j.id AND binding.node_id=worker.id
   JOIN managed_agents agent ON agent.id=worker.agent_id
   WHERE j.id=target.id AND contract.project_id=p.id AND contract.target_assignment=j.id AND contract.role=j.role
    AND contract.manager_id=n.id AND worker.project_id=p.id AND worker.parent_id=n.id AND worker.kind='worker' AND worker.agent_id=j.agent_id
    AND worker.status IN ('active','accepted') AND 'analysis'=ANY(worker.tools) AND (j.id<>review.id OR NOT 'development'=ANY(worker.tools))
    AND contract.agent_version=agent.version AND NOT agent.archived AND contract.scope_hash IS NULL AND contract.contract->>'instruction'=j.instruction
    AND contract.parent_hash=encode(sha256(convert_to(n.objective,'UTF8')),'hex')
    AND binding.contract_hash=encode(sha256(convert_to(project_canonical(worker.acceptance),'UTF8')),'hex')
    AND admission.fingerprint=encode(sha256(convert_to(jsonb_build_object('mission',j.mission_id,'worker',j.agent_id,'role',j.role,'instruction',j.instruction,
     'payload',j.payload-'development_input'-'reviewModelCheckpoint','dependencies',j.dependencies)::text,'UTF8')),'hex')
    AND EXISTS(SELECT 1 FROM jsonb_array_elements(saved.team) member WHERE member->>'id'=agent.id::text AND member->'config'=agent.config AND (member->>'version')::integer=agent.version)
    AND EXISTS(SELECT 1 FROM mission_calls call WHERE call.job_id=j.id AND call.status='completed' AND call.actual_tokens>0 AND call.reserved_tokens>0
     AND call.organization_exposure_microusd IS NOT NULL AND call.provider_receipt->>'version'='1'
     AND call.provider_receipt#>>'{receipt,operation}'='execution' AND call.provider_receipt#>>'{receipt,responseStatus}'='completed'
     AND length(call.provider_receipt#>>'{receipt,id}')>0 AND length(call.provider_receipt#>>'{receipt,requestId}')>0
     AND call.model=(call.provider_receipt#>>'{receipt,provider}')||':'||(call.provider_receipt#>>'{receipt,model}')
     AND call.provider_receipt#>>'{receipt,model}'=j.result->>'model'
     AND (j.id<>candidate.id OR call.provider_receipt#>>'{receipt,provider}'=j.result->>'provider')
     AND call.provider_receipt#>'{receipt,usage,total_tokens}'=to_jsonb(call.actual_tokens)
     AND EXISTS(SELECT 1 FROM mission_calls routing WHERE routing.job_id=j.id AND routing.lease=call.lease AND routing.created_at<=call.created_at
      AND routing.status='completed' AND routing.actual_tokens>0 AND routing.reserved_tokens>0 AND routing.organization_exposure_microusd IS NOT NULL
      AND routing.provider_receipt->>'version'='1' AND routing.provider_receipt#>>'{receipt,operation}'='routing'
      AND routing.provider_receipt#>>'{receipt,responseStatus}'='completed' AND length(routing.provider_receipt#>>'{receipt,id}')>0
      AND length(routing.provider_receipt#>>'{receipt,requestId}')>0
      AND routing.model=(routing.provider_receipt#>>'{receipt,provider}')||':'||(routing.provider_receipt#>>'{receipt,model}')
      AND routing.provider_receipt#>'{receipt,usage,total_tokens}'=to_jsonb(routing.actual_tokens)))))
 ),false) THEN RETURN NULL;END IF;
 RETURN jsonb_build_object('projectId',p.id,'managerMissionId',manager.id,'checkpointMissionId',saved.id,
  'candidateAssignmentId',candidate.id,'reviewAssignmentId',review.id,'candidateHash',encode(sha256(convert_to(saved.result,'UTF8')),'hex'));
END $function$;

CREATE OR REPLACE FUNCTION public.project_org_component_fingerprint(p_node uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
 with recursive subtree as (
 select id,parent_id,agent_id,kind,status,evidence,management_contract from project_organization_nodes where parent_id=p_node
 union all select x.id,x.parent_id,x.agent_id,x.kind,x.status,x.evidence,x.management_contract from project_organization_nodes x join subtree t on x.parent_id=t.id
 ) select encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(subtree) order by id),'[]'::jsonb)::text,'UTF8')),'hex') from subtree
$function$;

CREATE OR REPLACE FUNCTION public.project_org_decide(p_job uuid, p_lease uuid, p_commands jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE proof jsonb;
BEGIN
 IF EXISTS(SELECT 1 FROM mission_assignments WHERE id=p_job AND payload ? 'deterministicPackageCommissioning') THEN
  proof:=project_org_retained_package_commands(p_job,p_lease);
  IF proof IS NULL OR proof->'commands' IS DISTINCT FROM (CASE WHEN proof->>'operation'='native-package-resource-repair'
   AND jsonb_array_length(p_commands)=1 THEN jsonb_set(p_commands,'{0,resources}',(p_commands#>'{0,resources}')-'proposalId') ELSE p_commands END) THEN RAISE EXCEPTION 'Retained package command or authenticated source changed';END IF;
 END IF;
 RETURN project_org_decide_before_retained_package(p_job,p_lease,p_commands);
END $function$;

CREATE OR REPLACE FUNCTION public.project_org_decide_before_director_recovery(p_job uuid, p_lease uuid, p_commands jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare c jsonb;forward jsonb:='[]';n project_organization_nodes;begin
 n:=project_org_principal(p_job,p_lease);
 if jsonb_typeof(p_commands)<>'array' or jsonb_array_length(p_commands) not between 1 and 16 then raise exception 'Bounded management commands required';end if;
 if exists(select 1 from jsonb_array_elements(p_commands) command where command->>'action' in ('commission_package','evaluate_package','repair_package')) and exists(select 1 from jsonb_array_elements(p_commands) command where command->>'action' not in ('commission_package','evaluate_package','repair_package','ready')) then raise exception 'Package decisions require a separate management turn after hierarchy changes';end if;
 if exists(select 1 from jsonb_array_elements(p_commands) cmd where cmd->>'action'='authorize_assignment') then
  perform public.project_delivery_revision_check(p_job,n.id,p_commands);
 end if;
 for c in select value from jsonb_array_elements(p_commands) loop
 if c->>'action' in ('commission_package','evaluate_package','repair_package') then
 perform project_package_command(p_job,p_lease,c);forward:=forward||jsonb_build_array(jsonb_build_object('action','ready'));
 else
 if c->>'action' in ('reorganize','replace_leader') and exists(select 1 from project_work_packages w where w.status<>'accepted' and (w.manager_id=(c->>'nodeId')::uuid or (c->>'nodeId')::uuid in(w.worker_id,w.writer_id,w.reviewer_id))) then raise exception 'Outstanding package responsibility cannot be reorganized';end if;
 if c->>'action' in ('certify','submit_component') and exists(with recursive tree(id) as(select case when c->>'action'='certify' then (c->>'nodeId')::uuid else n.id end union all select x.id from project_organization_nodes x join tree t on x.parent_id=t.id) select 1 from project_work_packages w where (w.manager_id in(select id from tree) or w.worker_id in(select id from tree)) and w.status<>'accepted') then raise exception 'Unaccepted work packages prevent component certification';end if;
 forward:=forward||jsonb_build_array(c);
 end if;
 end loop;
 perform project_org_decide_hierarchy(p_job,p_lease,forward);
 update project_organization_decisions set decision=p_commands where assignment_id=p_job;
 return true;
end $function$;

CREATE OR REPLACE FUNCTION public.project_org_decide_before_exception_recovery(p_job uuid, p_lease uuid, p_commands jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare r project_director_recoveries; decided boolean;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 if exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id join project_provider_execution a on a.project_id=m.project_id
 where j.id=p_job and a.window_id is not null) and not project_provider_continued_assignment(p_job) then raise exception 'Current owner execution window required'; end if;
 select recovery.* into r from project_director_recoveries recovery
 join agent_missions m on m.project_id=recovery.project_id
 join mission_assignments j on j.mission_id=m.id where j.id=p_job;
 if not found or project_provider_continued_assignment(p_job) then return project_org_decide_before_director_recovery(p_job,p_lease,p_commands);end if;
 if r.assignment_id<>p_job or r.cutoff<=clock_timestamp() or not exists(
  select 1 from project_provider_requests where assignment_id=p_job and operation='inference'
  and execution_attempt=p_lease::text and resolved_at is not null)
 then raise exception 'Live one-shot Director authority and resolved inference required';end if;
 if jsonb_typeof(p_commands) is distinct from 'array' or exists(select 1 from jsonb_array_elements(p_commands) command
  where coalesce(command->>'action','') not in ('plan','appoint','ready')
  or command->>'action'='appoint' and (command->>'kind' is distinct from 'manager'
   or coalesce(command->>'managementLevel','functional_director')<>'functional_director'))
 then raise exception 'Recovery permits planning and Functional Director appointments only';end if;
 decided:=project_org_decide_before_director_recovery(p_job,p_lease,p_commands);
 update work_projects set status='blocked',lease=null,lease_until=null,updated_at=now(),
  detail='Project Director recovery decision recorded; downstream execution remains paused.' where id=r.project_id;
 return decided;
end $function$;

CREATE OR REPLACE FUNCTION public.project_org_decide_before_retained_package(p_job uuid, p_lease uuid, p_commands jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare n project_organization_nodes;
 mission79_final_limit timestamptz;
 mission79_result boolean;
begin
 n:=project_org_principal(p_job,p_lease);
 PERFORM project_org_coding_capacity_commands(p_job,p_lease,p_commands);
 if p_job='85e229aa-e571-43ef-9d4a-5cb64f4efcd1'::uuid then
  -- Capture the real original lease and immutable owner cutoff BEFORE the
  -- inherited decision clears the worker lease on successful completion.
  select least(j.lease_until,q.cutoff,p.deadline,m.deadline,n.deadline)
   into mission79_final_limit
   from mission_assignments j
   join agent_missions m on m.id=j.mission_id
   join work_projects p on p.id=m.project_id
   join project_retest_future_window_receipts q on q.project_id=p.id
   where j.id=p_job and j.lease=p_lease and p_lease is not null
    and m.id='b7c2e557-83e1-41cb-b174-bdb0d77d12e5'::uuid
    and p.id='fe9d2658-41e3-44c1-ae8e-a0cba98371fe'::uuid
    and q.mission_id=m.id and q.assignment_id=j.id
    and p.active_mission_id=m.id and p.status='running'
    and m.status='running' and j.status='running'
    and j.lease_until is not null and q.cutoff is not null
    and p.deadline is not null and m.deadline is not null
    and n.deadline is not null;
  if mission79_final_limit is null or mission79_final_limit<=clock_timestamp()
  then raise exception 'Mission79 management authority expired at decision start';end if;
 end if;
 if jsonb_typeof(p_commands)='array' then
  if jsonb_array_length(p_commands)>0
   and not exists(select 1 from jsonb_array_elements(p_commands) c where (c->>'action') is distinct from 'ready')
   and exists(select 1 from project_organization_exceptions where project_id=n.project_id and owner_id=n.id and status='open')
   and NOT (p_commands='[{"action":"ready"}]'::jsonb AND project_org_completed_specification_handoff(n.project_id,
    (select mission_id from mission_assignments where id=p_job)) IS NOT NULL)
  then raise exception 'Ready-only response cannot abandon an owned open exception';end if;
 end if;
 mission79_result:=project_org_decide_before_exception_recovery(p_job,p_lease,p_commands);
 -- All preceding SQL mutations are in the SAME PostgreSQL transaction.
 -- Any intervening row-lock wait beyond deadline fails and rolls them back.
 if p_job='85e229aa-e571-43ef-9d4a-5cb64f4efcd1'::uuid
  and (mission79_final_limit is null or mission79_final_limit<=clock_timestamp())
 then raise exception 'Mission79 management result expired before commit';end if;
 PERFORM project_org_coding_capacity_finish(p_job);
 return mission79_result;
end $function$;

CREATE OR REPLACE FUNCTION public.project_org_decide_hierarchy(p_job uuid, p_lease uuid, p_commands jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n project_organization_nodes; p work_projects; c jsonb; ch project_organization_nodes; a jsonb;
 allocated bigint; mid uuid; eid uuid; ev jsonb; did uuid; sibling uuid; evidence_id uuid;
begin
 n:=project_org_principal(p_job,p_lease);select * into p from work_projects where id=n.project_id;
 if exists(select 1 from mission_assignments where id=p_job and payload ? 'deterministicPackageCommissioning')
  and (p_commands is distinct from '[{"action":"ready"}]'::jsonb
   or not (exists(select 1 from project_work_packages w where w.commissioned_by=p_job
    and (select count(*) from project_worker_contracts c where c.package_id=w.id)=3)
   OR EXISTS(SELECT 1 FROM project_events amendment JOIN project_events receipt ON receipt.project_id=amendment.project_id
    JOIN mission_assignments marked ON marked.id=p_job AND marked.payload#>>'{deterministicPackageCommissioning,receiptId}'=receipt.id::text
    JOIN benchmark_native_spending_approvals fresh ON fresh.project_id=amendment.project_id
     AND fresh.developer_authority#>>'{packageResourceAmendment,decisionAssignmentId}'=p_job::text
    WHERE amendment.project_id=p.id AND amendment.event='worker_resource_amended'
     AND amendment.data->>'kind'='ordinary-package-native-capacity-v1' AND amendment.data->>'decisionAssignmentId'=p_job::text
     AND receipt.event='resume' AND receipt.data->>'recovery'='deterministic-package-commissioning'
     AND receipt.data->>'operation'='native-package-resource-repair'
     AND amendment.data->>'assignmentId'=receipt.data->>'taskId' AND fresh.task_id::text=receipt.data->>'taskId'
     AND amendment.data->>'sourceStateHash'=receipt.data->>'capacitySourceStateHash'))) then
  raise exception 'Retained package continuation only completes its established delegation';
 end if;

 if jsonb_typeof(p_commands)<>'array' or jsonb_array_length(p_commands) not between 1 and 16 then raise exception 'Bounded management commands required';end if;
 insert into project_organization_decisions(project_id,node_id,assignment_id,decision) values(p.id,n.id,p_job,p_commands) returning id into did;
 for c in select value from jsonb_array_elements(p_commands) loop
 -- Direct worker delegation authenticates the same immediate management owner.
 -- Reporting, SMART contracts and execution identity remain independently guarded.
 if c->>'action'='plan' then
 if length(coalesce(c->>'purpose','')) not between 1 and 8000 or length(coalesce(c->>'direction','')) not between 1 and 8000
 or jsonb_typeof(c->'outcomes') is distinct from 'array' or jsonb_array_length(c->'outcomes')<1
 or jsonb_typeof(c->'milestones') is distinct from 'array' or jsonb_array_length(c->'milestones')<1
 or jsonb_typeof(c->'organizations') is distinct from 'array'
 or exists(select 1 from jsonb_array_elements(c->'outcomes') o where length(coalesce(o->>'criterion',''))=0 or length(coalesce(o->>'verification',''))=0)
 or exists(select 1 from jsonb_array_elements_text(c->'organizations') x where length(coalesce(x,''))=0)
 or (select count(distinct x) from jsonb_array_elements_text(c->'organizations') x)<>jsonb_array_length(c->'organizations')
 or exists(select 1 from jsonb_array_elements(c->'milestones') x where length(coalesce(x->>'objective',''))=0)
 then raise exception 'Purpose, direction and measurable success criteria required';end if;
 insert into project_organization_plans values(n.id,encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex'),c->>'purpose',c->>'direction',c->'outcomes',c->'milestones',c->'organizations',now())
 on conflict(node_id) do update set objective_hash=excluded.objective_hash,purpose=excluded.purpose,direction=excluded.direction,outcomes=excluded.outcomes,milestones=excluded.milestones,organizations=excluded.organizations,updated_at=now();
 elsif c->>'action'='amend_delegation' then perform project_org_amend_delegation(n.id,did,c); elsif c->>'action'='appoint' then
 if c->>'kind' is null or c->>'kind' not in ('manager','worker') or length(coalesce(c->>'name','')) not between 1 and 80 or length(coalesce(c->>'objective','')) not between 1 and 8000
 or jsonb_typeof(c->'acceptance') is distinct from 'array' or jsonb_array_length(c->'acceptance') not between 1 and 30
 or coalesce(c->>'tokens','')!~'^[1-9][0-9]{0,11}$' or jsonb_typeof(c->'tools') is distinct from 'array' or jsonb_typeof(c->'paths') is distinct from 'array'
 then raise exception 'Invalid appointment contract';end if;
 if (c->>'deadline')::timestamptz>least(n.deadline,p.deadline) or (c->>'deadline')::timestamptz<=now() or c->>'deadline' is null
 then raise exception 'Organizational or deadline limit exceeded';end if;
 select coalesce(sum(token_limit),0) into allocated from project_organization_nodes where parent_id=n.id;
 if not project_provider_mode(p.id) and allocated+(c->>'tokens')::bigint+(select coalesce(sum(greatest(call.reserved_tokens,coalesce(call.actual_tokens,0))),0) from mission_calls call join project_organization_assignments b on b.assignment_id=call.job_id where b.node_id=n.id)>n.token_limit then raise exception 'Child resources exceed parent';end if;
 if exists(select 1 from jsonb_array_elements_text(c->'tools') t where not t=any(n.tools))
 or exists(select 1 from jsonb_array_elements_text(c->'tools') t where t is null) or exists(select 1 from jsonb_array_elements_text(c->'paths') x where x is null or x~'(^|/)\.\.?(/|$)' or x~'^/')
 or exists(select 1 from jsonb_array_elements_text(c->'paths') x where not exists(select 1 from unnest(case when n.kind='project_director' then coalesce(array(select jsonb_array_elements_text(p.spec->'allowedPaths')),n.scope_paths) else coalesce((select g.paths from project_organization_scope_grants g where g.node_id=n.id and g.scope_hash=p.approved_hash),n.scope_paths) end) prefix where x=prefix or right(prefix,1)='/' and starts_with(x,prefix)))
 then raise exception 'Child authority exceeds parent';end if;
 if ((c->>'area' in ('quality_assurance','independent_qa')) or exists(with recursive ancestors(id,parent_id,area) as(select n.id,n.parent_id,n.area union all select x.id,x.parent_id,x.area from project_organization_nodes x join ancestors a on x.id=a.parent_id) select 1 from ancestors where area in ('quality_assurance','independent_qa'))) and (c->'tools')?'development' then raise exception 'Independent QA cannot inherit implementation authority';end if;

 if c->>'reuseAgentId' is not null then
 if c->>'kind'<>'worker' or not (c->>'reuseAgentId')::uuid=any(p.team) then raise exception 'Only existing execution team may be reused';end if;
 a:=jsonb_build_object('id',c->>'reuseAgentId');
 else
 a:=save_managed_agent(null,jsonb_build_object('name',c->>'name','instructions',c->>'objective','research',c->>'kind'='worker' and (c->'tools')?'research','development',c->>'kind'='worker' and (c->'tools')?'development','attachments',false,'reviewMode','always','maxActiveTasks',1,'maxInputChars',16000),false);
 end if;
 insert into project_organization_nodes(project_id,parent_id,agent_id,kind,name,objective,acceptance,scope_paths,tools,token_limit,deadline,depth,scope_hash,decision_needed,area,management_contract,management_level)
 values(p.id,n.id,(a->>'id')::uuid,c->>'kind',c->>'name',c->>'objective',c->'acceptance',array(select jsonb_array_elements_text(c->'paths')),array(select jsonb_array_elements_text(c->'tools')),(c->>'tokens')::bigint,(c->>'deadline')::timestamptz,n.depth+1,p.approved_hash,c->>'kind'='manager',coalesce(c->>'area',n.area),jsonb_build_object('purpose',coalesce(c->>'purpose',c->>'objective'),'objectives',jsonb_build_array(c->>'objective'),'deliverables',coalesce(c->'deliverables',c->'acceptance'),'acceptance',c->'acceptance','interfaces',coalesce(c->'interfaces','[]'::jsonb),'reporting',coalesce(c->>'reporting','Certify verified outcomes and escalate material exceptions to the immediate superior')),coalesce(c->>'managementLevel',case when c->>'kind'='worker' then 'worker' when n.kind='project_director' then 'functional_director' else 'manager' end));
 elsif c->>'action' in ('replace_leader','reorganize') then
 if length(coalesce(c->>'reason','')) not between 1 and 2000 then raise exception 'Management change requires a recorded reason';end if;
 perform project_org_restructure(n.id,c);
 elsif c->>'action'='reject' then
 select * into ch from project_organization_nodes where id=(c->>'nodeId')::uuid and parent_id=n.id;
 if ch.id is null or length(coalesce(c->>'findings','')) not between 1 and 4000 then raise exception 'Rejection requires a direct component and objective findings';end if;
 update project_organization_nodes set status='active',evidence=null,decision_needed=(kind<>'worker') where id=ch.id;
 insert into project_organization_exceptions(project_id,origin_id,owner_id,reason,detail) values(p.id,ch.id,case when ch.kind='worker' then n.id else ch.id end,'routine',c->>'findings');
 elsif c->>'action'='grant_scope' then
 select * into ch from project_organization_nodes where id=(c->>'nodeId')::uuid and parent_id=n.id and project_id=p.id;
 if ch.id is null or p.approved_hash is null or p.approved_hash is distinct from p.approval_hash or jsonb_typeof(c->'paths') is distinct from 'array' or jsonb_array_length(c->'paths')<1
 or exists(select 1 from jsonb_array_elements_text(c->'paths') path where path is null or path~'(^|/)\.\.?(/|$)' or not exists(select 1 from project_organization_scope_grants g,unnest(g.paths) prefix where g.node_id=n.id and g.scope_hash=p.approved_hash and (path=prefix or right(prefix,1)='/' and starts_with(path,prefix))))
 then raise exception 'Scope grant exceeds approved parent';end if;
 insert into project_organization_scope_grants values(ch.id,p.approved_hash,array(select jsonb_array_elements_text(c->'paths')),n.id);
 update project_organization_nodes set decision_needed=kind<>'worker',status='active',evidence=null where id=ch.id;
 elsif c->>'action'='authorize_assignment' then
 if (c->'smart') ? 'previousContractHash' or c ? 'expectedContractHash' and coalesce(c->>'expectedContractHash','')!~'^[a-f0-9]{64}$' then raise exception 'Resource amendment requires exact prior contract hash on the command';end if;
 select x.* into ch from project_organization_nodes x join mission_assignments j on j.agent_id=x.agent_id join agent_missions m on m.id=j.mission_id where j.id=(c->>'assignmentId')::uuid and x.parent_id=n.id and x.project_id=p.id and m.project_id=p.id and x.kind='worker';
 if ch.id is null then raise exception 'Immediate worker reporting required';end if;
 perform project_smart_contract(p_job,p_lease,ch.id,(select role from mission_assignments where id=(c->>'assignmentId')::uuid),(c->'smart') || case when c ? 'expectedContractHash' then jsonb_build_object('previousContractHash',c->>'expectedContractHash') else '{}'::jsonb end,null,null,(c->>'assignmentId')::uuid);
 update mission_assignments set instruction=c->'smart'->>'instruction',status='queued' where id=(c->>'assignmentId')::uuid and status in ('queued','awaiting_approval') and lease is null and not exists(select 1 from project_worker_admissions admission where admission.assignment_id=mission_assignments.id);
 elsif c->>'action'='assign' then
 select * into ch from project_organization_nodes where id=(c->>'nodeId')::uuid and parent_id=n.id and kind='worker' and deadline>now();
 if ch.id is null or c->>'capability' is null or c->>'capability' not in ('analysis','research','writing','repository_review')
 or not (case when c->>'capability'='writing' then 'analysis' else c->>'capability' end)=any(ch.tools)
 then raise exception 'Worker assignment outside delegated authority';end if;
 if exists(select 1 from project_organization_work where node_id=ch.id and status in ('queued','running')) then raise exception 'Worker already has outstanding work';end if;
 insert into project_organization_work(project_id,node_id,decision_id,capability,instruction) values(p.id,ch.id,did,c->>'capability',c->'smart'->>'instruction') returning id into eid;
 perform project_smart_contract(p_job,p_lease,ch.id,'work',c->'smart',null,eid);
 update project_organization_nodes set status='active',evidence=null where id=ch.id;
 elsif c->>'action'='dependency' then
 select * into ch from project_organization_nodes where id=(c->>'nodeId')::uuid and parent_id=n.id;
 select id into sibling from project_organization_nodes where id=(c->>'dependsOn')::uuid and parent_id=n.id;
 if ch.id is null or sibling is null or ch.id=sibling then raise exception 'Dependencies require direct sibling organizations';end if;
 if exists(with recursive edges(id) as (select sibling union select d.depends_on from project_organization_dependencies d join edges e on d.node_id=e.id) select 1 from edges where id=ch.id) then raise exception 'Circular dependency';end if;
 insert into project_organization_dependencies values(p.id,ch.id,sibling) on conflict do nothing;
 if project_org_dependencies_cyclic(p.id) then raise exception 'Circular inherited dependency';end if;
 elsif c->>'action'='exception' then
 -- Routine problems stay local. Escalation moves exactly one reporting level.
 insert into project_organization_exceptions(project_id,origin_id,owner_id,reason,detail)
 values(p.id,n.id,case when c->>'reason'='routine' then n.id else coalesce(n.parent_id,n.id) end,c->>'reason',c->>'detail');
 if c->>'reason'<>'routine' and n.parent_id is not null then update project_organization_nodes set decision_needed=true where id=n.parent_id;end if;
 elsif c->>'action'='resolve' then
 if not exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id join project_organization_assignments b on b.assignment_id=j.id
 where j.id=(c->>'assignmentId')::uuid and j.status='completed' and m.status='completed' and m.project_id=p.id and j.result is not null and b.node_id in(with recursive tree(id) as(select n.id union all select x.id from project_organization_nodes x join tree t on x.parent_id=t.id) select id from tree)) then raise exception 'Exception resolution requires authenticated subordinate evidence';end if;
 update project_organization_exceptions set status='resolved',resolution=c->>'evidence' where id=(c->>'exceptionId')::uuid and owner_id=n.id and status='open' and length(coalesce(c->>'evidence','')) between 1 and 2000;
 if not found then raise exception 'Exception belongs to another manager or lacks evidence';end if;
 elsif c->>'action'='escalate' then
 update project_organization_exceptions set owner_id=coalesce(n.parent_id,n.id),status=case when n.parent_id is null then 'owner_required' else 'open' end
 where id=(c->>'exceptionId')::uuid and owner_id=n.id and status='open' and reason<>'routine';
 if not found then raise exception 'Escalation outside reporting line';end if;
 if n.parent_id is not null then update project_organization_nodes set decision_needed=true where id=n.parent_id;end if;
 elsif c->>'action' in ('certify','submit_component') then
 if c->>'action'='submit_component' then
 if n.kind<>'manager' or c->>'nodeId' is not null then raise exception 'Only the responsible Functional Director may submit its own component';end if;
 select * into ch from project_organization_nodes where id=n.id;
 else
 select * into ch from project_organization_nodes where id=(c->>'nodeId')::uuid and parent_id=n.id and project_id=p.id;
 end if;
 if ch.id is null or exists(select 1 from project_organization_nodes where parent_id=ch.id and status<>'accepted')
 or exists(select 1 from project_organization_dependencies d join project_organization_nodes x on x.id=d.depends_on where d.node_id=ch.id and x.status<>'accepted') then raise exception 'Component or dependency incomplete';end if;
 evidence_id:=(c->>'assignmentId')::uuid;
 select jsonb_build_object('assignmentId',j.id,'result',j.result,'scopeHash',p.approved_hash,'head',p.verified_sha) into ev
 from mission_assignments j join agent_missions m on m.id=j.mission_id
 join project_organization_assignments b on b.assignment_id=j.id
 where j.id=evidence_id and exists(select 1 from project_organization_nodes source where source.id=b.node_id and source.kind='worker') and j.status='completed' and m.project_id=p.id and m.status='completed'
 and b.node_id in (with recursive tree(id) as (select ch.id union all select x.id from project_organization_nodes x join tree on x.parent_id=tree.id) select id from tree) and (ch.kind<>'worker' or b.contract_hash=encode(sha256(convert_to(project_canonical(ch.acceptance),'UTF8')),'hex')) and j.result is not null and (p.approved_hash is null or exists(select 1 from project_runs r where r.mission_id=m.id and r.binding->>'scopeHash'=p.approved_hash and (p.verified_sha is null or r.outcome->>'head'=p.verified_sha or m.project_kind<>'development')) or (m.project_kind in ('organization_work','assessment') and m.project_evidence->>'approvedScopeHash'=p.approved_hash and (m.project_kind<>'assessment' or m.project_evidence->'preview'=p.preview)));
 if ev is null then raise exception 'Authenticated component evidence required';end if;
 if jsonb_typeof(c->'checks') is distinct from 'array' or jsonb_array_length(c->'checks')<>jsonb_array_length(ch.acceptance)
 or exists(select 1 from jsonb_array_elements_text(ch.acceptance) criterion where not exists(select 1 from jsonb_array_elements(c->'checks') check_item where check_item->>'criterion'=criterion and check_item->>'passed'='true' and check_item->>'assignmentId'=evidence_id::text and length(coalesce(check_item->>'evaluation',''))>0))
 then raise exception 'Every original delegated criterion requires an evidence-backed evaluation';end if;
 ev:=ev||jsonb_build_object('checks',c->'checks','contractHash',encode(sha256(convert_to(project_canonical(ch.management_contract),'UTF8')),'hex'));
 if c->>'action'='submit_component' then
 if not exists(select 1 from project_organization_nodes where parent_id=ch.id) then raise exception 'Directorate submission requires accepted subordinate deliverables';end if;
 update project_organization_nodes set completion_submission=ev||jsonb_build_object('leaderId',n.agent_id,'decisionId',did,'subtreeHash',project_org_component_fingerprint(ch.id)) where id=ch.id;
 update project_organization_nodes set decision_needed=true where id=n.parent_id;
 else
 if ch.kind='manager' and (ch.completion_submission is null
 or ch.completion_submission->>'leaderId' is distinct from ch.agent_id::text
 or ch.completion_submission->>'contractHash' is distinct from ev->>'contractHash'
 or ch.completion_submission->>'assignmentId' is distinct from evidence_id::text
 or ch.completion_submission->'result' is distinct from ev->'result'
 or ch.completion_submission->>'scopeHash' is distinct from p.approved_hash
 or ch.completion_submission->>'head' is distinct from p.verified_sha
 or ch.completion_submission->>'subtreeHash' is distinct from project_org_component_fingerprint(ch.id))
 then raise exception 'Current responsible director component submission required before superior acceptance';end if;
 if ch.kind='manager' then ev:=ev||jsonb_build_object('directorSubmission',ch.completion_submission);end if;
 update project_organization_nodes set status='accepted',evidence=ev,decision_needed=false where id=ch.id;
 end if;
 elsif c->>'action'='close' then
 if n.kind<>'project_director' or p.phase<>'assessment' or p.approved_hash is null or p.approved_hash is distinct from p.approval_hash or p.verified_sha is null then raise exception 'Only the Project Director may authorize closure';end if;
 if exists(select 1 from project_organization_nodes where project_id=p.id and parent_id is not null and status<>'accepted')
 or not exists(select 1 from project_organization_nodes where parent_id=n.id and kind='manager' and area in ('quality_assurance','independent_qa') and status='accepted')
 or exists(select 1 from project_organization_exceptions where project_id=p.id and status<>'resolved') then raise exception 'Organizations or exceptions remain incomplete';end if;
 select (m.project_evidence->>'previousMissionId')::uuid into mid from agent_missions m join mission_assignments j on j.mission_id=m.id where j.id=p_job;
 if not exists(select 1 from agent_missions m join mission_assignments j on j.mission_id=m.id
 where m.id=mid and m.project_id=p.id and m.project_kind='assessment' and m.status='completed'
 and m.project_evidence->>'approvedScopeHash'=p.approved_hash and m.project_evidence->'approvedFinalContract'=p.spec->'finalContract'
 and m.project_evidence->'preview'=p.preview and j.role='review' and j.status='completed' and j.result->>'verdict'='pass'
 and jsonb_array_length(j.result->'checks')=6 and (select count(distinct x->>'id') from jsonb_array_elements(j.result->'checks') x)=6 and not exists(select 1 from jsonb_array_elements(j.result->'checks') x where x->>'passed' is distinct from 'true')
 and exists(select 1 from project_organization_nodes qa where qa.parent_id=n.id and qa.area in ('quality_assurance','independent_qa') and qa.kind='manager' and qa.status='accepted'
 and qa.evidence->>'assignmentId'=j.id::text and qa.evidence->>'head'=p.verified_sha and qa.evidence->>'scopeHash'=p.approved_hash
 and exists(select 1 from project_organization_assignments b where b.assignment_id=j.id and b.node_id in(with recursive tree(id) as(select qa.id union all select x.id from project_organization_nodes x join tree t on x.parent_id=t.id) select id from tree)))
 and exists(select 1 from mission_assignments writer where writer.mission_id=m.id and writer.role='compose' and writer.agent_id<>j.agent_id and writer.status='completed'))
 then raise exception 'Independent original-requirement QA evidence required';end if;
 if not project_provider_mode(p.id) then
 if exists(select 1 from mission_calls call join mission_assignments j on j.id=call.job_id join agent_missions m on m.id=j.mission_id where m.project_id=p.id and (call.status<>'completed' or call.actual_tokens is null or call.organization_exposure_microusd is null)) then raise exception 'Unresolved project financial exposure';end if;
 if exists(select 1 from benchmark_budget_calls c join benchmark_budget_accounts a on a.id=c.account_id where a.developer_project_id=p.id and c.state<>'settled') then raise exception 'Unresolved native financial exposure';end if;
 if exists(select 1 from benchmark_budget_calls c join benchmark_budget_accounts a on a.id=c.account_id left join benchmark_dollar_exposures e on e.call_id=c.id where a.developer_project_id=p.id and e.call_id is null) then raise exception 'Missing financial exposure evidence';end if;
 end if;
 insert into project_organization_closures(project_id,director_id,decision_id,scope_hash,head_sha,receipt)
 values(p.id,n.id,did,p.approved_hash,p.verified_sha,jsonb_build_object('assessmentMissionId',mid,'components',(select jsonb_agg(jsonb_build_object('nodeId',id,'evidence',evidence)) from project_organization_nodes where project_id=p.id and parent_id is not null))||case when project_provider_mode(p.id) then jsonb_build_object('usageBasis','Provider observations; no internal cost reconciliation required') else jsonb_build_object('missionTokens',(select coalesce(sum(c.actual_tokens),0) from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=p.id),'settledMissionCostUpperBoundMicrousd',(select coalesce(sum(c.organization_exposure_microusd),0) from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=p.id),'nativeRecordedExposureMicrousd',(select coalesce(sum(e.exposure_microusd),0) from benchmark_dollar_exposures e join benchmark_budget_calls c on c.id=e.call_id join benchmark_budget_accounts a on a.id=e.account_id where a.developer_project_id=p.id and c.legacy_mission_call_id is null),'unsettledCalls',0,'costBasis','Mission amounts are conservative verified-price bounds, not supplier invoice amounts') end) on conflict do nothing;
 elsif c->>'action'='ready' then
 if n.kind='project_director' and not project_org_plan_ready(n.id) then raise exception 'Director must establish its purpose and justified functional organizations';end if;
 else raise exception 'Unsupported management action';end if;
 end loop;
 update project_organization_nodes set decision_needed=(kind='project_director' and not project_org_plan_ready(n.id)) where id=n.id;
 if n.kind='project_director' and n.status='active' and p.phase='development'
 and p.approved_hash is not null and p.approved_hash=p.approval_hash
 and jsonb_array_length(p.spec->'milestones')=1
 and p.spec->'milestones'->0->'contract'=p.spec->'finalContract'
 and 'development'=any(n.tools)
 and exists(select 1 from project_organization_scope_grants g where g.node_id=n.id and g.scope_hash=p.approved_hash and cardinality(g.paths)>0)
 and not exists(select 1 from project_work_packages w where w.project_id=p.id and w.milestone_index=p.milestone_index)
 and exists(select 1 from project_organization_nodes w where w.parent_id=n.id and w.kind='worker' and w.status='active' and w.deadline>now() and 'development'=any(w.tools))
 and exists(select 1 from jsonb_array_elements(p_commands) cmd where
  (cmd->>'action'='appoint' and cmd->>'kind'='worker' and ((cmd->'tools')?'development' or (cmd->'tools')?'analysis'))
  or (cmd->>'action'='grant_scope' and exists(select 1 from project_organization_nodes w where w.id::text=cmd->>'nodeId' and w.parent_id=n.id and w.kind='worker' and 'development'=any(w.tools))))
 then update project_organization_nodes set decision_needed=true where id=n.id;end if;
 -- A separate package command is required after hierarchy changes. Retain
 -- this manager's next decision only after real, accepted worker prework.
 IF project_provider_mode(p.id) AND p.phase='development'
  AND p.approved_hash IS NOT NULL AND p.approved_hash=p.approval_hash
  AND n.kind='manager' AND n.status='active' AND 'development'=ANY(n.tools)
  AND EXISTS(SELECT 1 FROM project_organization_scope_grants g
    WHERE g.node_id=n.id AND g.scope_hash=p.approved_hash AND cardinality(g.paths)>0)
  AND NOT EXISTS(SELECT 1 FROM project_work_packages w
    WHERE w.project_id=p.id AND w.milestone_index=p.milestone_index)
  AND EXISTS(SELECT 1 FROM project_organization_nodes x
    WHERE x.project_id=p.id AND x.parent_id=n.id AND x.kind='worker'
     AND x.status='active' AND 'development'=ANY(x.tools) AND x.deadline>now())
  AND EXISTS(SELECT 1 FROM jsonb_array_elements(p_commands) cmd WHERE
    (cmd->>'action'='appoint' AND cmd->>'kind'='worker'
      AND ((cmd->'tools')?'development' OR (cmd->'tools')?'analysis'))
    OR (cmd->>'action'='grant_scope' AND EXISTS(
      SELECT 1 FROM project_organization_nodes x
      WHERE x.id::text=cmd->>'nodeId' AND x.project_id=p.id
        AND x.parent_id=n.id AND x.kind='worker' AND 'development'=ANY(x.tools))))
 THEN UPDATE project_organization_nodes SET decision_needed=true WHERE id=n.id; END IF;

 if n.parent_id is not null and exists(select 1 from project_organization_nodes where parent_id=n.id) and not exists(select 1 from project_organization_nodes where parent_id=n.id and status<>'accepted') then
 update project_organization_nodes set decision_needed=true where id=n.parent_id;
 end if;
 select mission_id into mid from mission_assignments where id=p_job;
 update mission_assignments set status='completed',result=jsonb_build_object('decisionId',did,'output','Management decision recorded'),lease=null,lease_until=null where id=p_job;
 update agent_missions set status='completed',result='Management decisions committed' where id=mid;
 update work_projects set active_mission_id=(select (project_evidence->>'previousMissionId')::uuid from agent_missions where id=mid) where id=p.id;
 return true;
end $function$;

CREATE OR REPLACE FUNCTION public.project_org_delivery_amendment_allowed(p_old jsonb, p_new jsonb)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
 select current_user not in ('service_role','anon','authenticated')
  and (p_new-'token_limit')=(p_old-'token_limit')
  and exists(
   select 1 from project_events e
   join benchmark_lifecycle_decisions d on d.proposal_id=e.data->>'proposalId' and d.decision='approved'
   join benchmark_lifecycle_proposals o on o.id=d.proposal_id and o.project_id=e.project_id and o.owner_id=d.owner_id
   join benchmark_native_spending_approvals a on a.id=d.developer_approval_id and a.id::text=e.data->>'approvalId'
    and a.owner_id=d.owner_id and a.project_id=e.project_id and a.task_id=o.task_id and a.developer_proposal_id=o.id
   where e.project_id=(p_old->>'project_id')::uuid and e.event='worker_resource_amended'
    and e.data->>'kind'='delivery-authorization-v1' and e.data->>'newOwnerConsent'='true'
    and e.data->>'transactionId'=txid_current()::text
    and a.developer_authority#>>'{deliveryAuthorization,transactionId}'=txid_current()::text
    and a.developer_authority#>>'{deliveryAuthorization,proposalId}'=o.id
    and o.proposal->>'authorization'='delivery-authorization-v1'
    and e.data->>'ownerId'=d.owner_id::text and e.data->>'assignmentId'=a.task_id::text
    and exists(select 1 from jsonb_array_elements(o.proposal->'amendments') m
     where m->>'ledger'='node.tokenLimit' and m->>'id'=p_old->>'id'
      and (m->>'prior')::numeric=(p_old->>'token_limit')::numeric
      and (m->>'next')::numeric=(p_new->>'token_limit')::numeric)
    and exists(select 1 from jsonb_array_elements(e.data->'nodeChanges') c where c->'prior'=p_old and c->'next'=p_new));
$function$;

CREATE OR REPLACE FUNCTION public.project_org_dependencies_ready(p_node uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
 with recursive ancestors(id,parent_id) as(select id,parent_id from project_organization_nodes where id=p_node union all select x.id,x.parent_id from project_organization_nodes x join ancestors a on x.id=a.parent_id)
 select not exists(select 1 from project_organization_dependencies d join project_organization_nodes n on n.id=d.depends_on where d.node_id in(select id from ancestors) and n.status<>'accepted')
$function$;

CREATE OR REPLACE FUNCTION public.project_org_execution_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
 if exists(select 1 from project_organization_leadership where agent_id=new.agent_id) then
 if tg_table_name='agent_tasks' then raise exception 'Management agents cannot create execution tasks';end if;
 if not exists(select 1 from agent_missions m join work_projects p on p.id=m.project_id
 join project_organization_nodes n on n.project_id=p.id and n.agent_id=new.agent_id and n.kind<>'worker'
 where m.id=new.mission_id and m.project_kind='management' and p.active_mission_id=m.id
 and new.role='work' and new.payload->>'organizationNodeId'=n.id::text)
 then raise exception 'Management agents cannot execute technical assignments';end if;
 end if;return new;
end $function$;

CREATE OR REPLACE FUNCTION public.project_org_identity_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
 if tg_op='DELETE' or (new.project_id,new.kind,new.scope_paths,new.objective,new.acceptance,new.area,new.management_contract)
 is distinct from (old.project_id,old.kind,old.scope_paths,old.objective,old.acceptance,old.area,old.management_contract)
 then raise exception 'Organizational identity and delegated authority are immutable'; end if;
 if (new.parent_id,new.agent_id,new.depth) is distinct from (old.parent_id,old.agent_id,old.depth) and current_user in ('service_role','anon','authenticated') then raise exception 'Reporting and leadership changes require a management decision';end if;
 if new.parent_id is distinct from old.parent_id and (not exists(select 1 from project_organization_nodes where id=new.parent_id and project_id=new.project_id and kind<>'worker') or exists(with recursive chain(id,parent_id) as(select id,parent_id from project_organization_nodes where id=new.parent_id union all select x.id,x.parent_id from project_organization_nodes x join chain c on x.id=c.parent_id) select 1 from chain where id=new.id)) then raise exception 'Circular or invalid reporting relationship';end if;
 if (new.deadline,new.tools) is distinct from (old.deadline,old.tools)
 and not project_org_change_allowed(old.id,old.project_id,old.parent_id,old.deadline,new.deadline,old.tools,new.tools)
 then raise exception 'Delegation amendment requires exact authenticated authorization';end if;
 if new.token_limit is distinct from old.token_limit and not (current_user not in ('service_role','anon','authenticated') and exists(select 1 from project_events e where e.project_id=old.project_id and e.event='research_resource_authorization' and e.data->>'transactionId'=txid_current()::text and exists(select 1 from jsonb_array_elements(e.data->'nodeChanges') x where x->'prior'=to_jsonb(old) and x->'next'=to_jsonb(new)))) and not (
  current_user not in ('service_role','anon','authenticated') AND
  (to_jsonb(new)-'token_limit')=(to_jsonb(old)-'token_limit') AND EXISTS(
   SELECT 1 FROM project_events e
   JOIN benchmark_lifecycle_decisions d ON d.proposal_id=e.data->>'proposalId' AND d.decision='approved'
   JOIN benchmark_lifecycle_proposals o ON o.id=d.proposal_id AND o.project_id=e.project_id AND o.owner_id=d.owner_id
   JOIN benchmark_native_spending_approvals a ON a.id=d.developer_approval_id AND a.id::text=e.data->>'approvalId'
    AND a.owner_id=d.owner_id AND a.project_id=e.project_id AND a.task_id=o.task_id
   WHERE e.project_id=old.project_id AND e.event='worker_resource_amended'
   AND e.data->>'newOwnerConsent'='true' AND e.data->>'transactionId'=txid_current()::text
   AND ((e.data->>'kind'='authenticated-retained-wip-capacity-v1'
         AND o.checkpoint#>>'{latestFailure,kind}'='authenticated-rejected-checkpoint')
     OR (e.data->>'kind'='delegated-review-capacity-v1'
         AND o.proposal#>>'{evidence,0,kind}'='delegated-review-capacity-v1'
         AND o.checkpoint->>'kind'='native-unverified-wip' AND o.checkpoint=a.developer_authority->'checkpoint'
         AND o.checkpoint->>'approvalId'=a.previous_developer_approval_id::text AND a.developer_proposal_id=o.id
         AND o.checkpoint->>'completedCheckpointSha'=o.proposal#>>'{evidence,0,candidate}'
         AND e.data->>'assignmentId'=a.task_id::text AND e.data->>'ownerId'=d.owner_id::text
         AND new.token_limit-old.token_limit=(o.proposal#>>'{additions,tokens}')::bigint+
   CASE WHEN o.proposal#>>'{evidence,0,plan,version}'='delivery-capacity-v2'
         AND o.checkpoint->>'runId'='49810453834' AND e.data->'plan'=o.proposal#>'{evidence,0,plan}'
    THEN CASE WHEN old.parent_id IS NULL THEN (o.proposal#>>'{evidence,0,plan,directorTokens}')::bigint
              ELSE -(o.proposal#>>'{additions,assessmentTokens}')::bigint END
    ELSE 0 END
         AND ((old.parent_id IS NULL AND old.kind='project_director' AND old.id::text=e.data#>>'{parentAmendment,root,id}')
           OR (old.kind='worker' AND old.parent_id::text=e.data#>>'{parentAmendment,root,id}' AND old.id::text=e.data#>>'{parentAmendment,worker,id}')))
     OR (e.data->>'kind'='native-parent-capacity-v1' AND old.parent_id IS NULL AND old.kind='project_director'
         AND old.token_limit=1950309 AND new.token_limit=2115558
         AND o.checkpoint->>'runId'='49347552887' AND o.checkpoint=a.developer_authority->'checkpoint'
         AND o.checkpoint->>'approvalId'=a.previous_developer_approval_id::text AND a.developer_proposal_id=o.id
         AND o.proposal#>>'{evidence,0,kind}'='native-parent-capacity-v1'
         AND o.proposal#>>'{evidence,0,holdId}'=e.data->>'holdId'
         AND o.proposal#>'{evidence,0,ownerExceptionHandoff}'=e.data->'ownerExceptionHandoff'
         AND a.developer_authority->>'parentCapacityProposal'=o.id))
   AND o.proposal#>'{evidence,0,parentAmendment}'=e.data->'parentAmendment'
   AND EXISTS(SELECT 1 FROM jsonb_array_elements(e.data->'nodeChanges') c WHERE c->'prior'=to_jsonb(old) AND c->'next'=to_jsonb(new))
   AND EXISTS(SELECT 1 FROM jsonb_array_elements(jsonb_build_array(e.data#>'{parentAmendment,root}',e.data#>'{parentAmendment,worker}')) v
    WHERE v->>'id'=old.id::text AND (v->>'current')::bigint=old.token_limit AND (v->>'proposed')::bigint=new.token_limit)
  )
 ) and not public.project_org_delivery_amendment_allowed(to_jsonb(old),to_jsonb(new))
 and (current_user in ('service_role','anon','authenticated') or not exists(
  select 1 from public.project_events e join public.project_organization_decisions d on d.id::text=e.data->>'decisionId'
   and d.project_id=e.project_id and d.node_id=old.parent_id
  where e.project_id=old.project_id and e.event='worker_allocation_rebalanced'
   and e.data->>'nodeId'=old.id::text and e.data->>'parentId'=old.parent_id::text
   and e.data->>'transactionId'=txid_current()::text
   and e.data->'priorGrant'=to_jsonb(old) and e.data->'grant'=to_jsonb(new)
   and e.data->>'assignmentId'=d.assignment_id::text))
 then raise exception 'Token allocation amendment requires its exact authenticated immutable receipt';end if;
 return new;
end $function$;

CREATE OR REPLACE FUNCTION public.project_org_initial_development_scope(p_project uuid, p_manager uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE p work_projects; manager agent_missions; job mission_assignments; n project_organization_nodes;
 coder project_organization_nodes; reviewer project_organization_nodes; authority project_organization_authority;
 parent_scope project_organization_scope_grants;
BEGIN
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 SELECT * INTO manager FROM agent_missions WHERE id=p_manager AND project_id=p.id;
 SELECT * INTO job FROM mission_assignments WHERE mission_id=manager.id;
 SELECT node.* INTO n FROM project_organization_nodes node JOIN project_organization_assignments binding ON binding.node_id=node.id
  WHERE binding.assignment_id=job.id AND binding.contract_hash=encode(sha256(convert_to(project_canonical(node.acceptance),'UTF8')),'hex');
 SELECT * INTO authority FROM project_organization_authority WHERE project_id=p.id;
 SELECT * INTO parent_scope FROM project_organization_scope_grants WHERE node_id=n.id AND scope_hash=p.approved_hash AND parent_id IS NULL;
 SELECT * INTO coder FROM project_organization_nodes WHERE project_id=p.id AND parent_id=n.id AND kind='worker' AND 'development'=ANY(tools);
 SELECT * INTO reviewer FROM project_organization_nodes WHERE project_id=p.id AND parent_id=n.id AND kind='worker' AND NOT 'development'=ANY(tools);
 IF NOT coalesce((p.organization_version=1 AND p.phase='development' AND p.status IN ('running','blocked','paused')
  AND p.active_mission_id=manager.id AND p.cycles=0 AND p.milestone_index=0 AND p.verified_sha IS NULL
  AND p.repository_id IS NOT NULL AND p.baseline_sha~'^[a-f0-9]{40}$' AND p.deadline>now()
  AND p.approved_hash IS NOT NULL AND p.approved_hash=p.approval_hash
  AND p.approved_hash=encode(sha256(convert_to(project_canonical(jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,
   'spec',p.spec,'repository',p.repository_id,'repository_name',p.repository_full_name,'baseline',p.baseline_sha,
   'max_cycles',p.max_cycles,'max_missions',p.max_missions,'token_allowance',p.token_allowance,'deadline',p.deadline)),'UTF8')),'hex')
  AND EXISTS(SELECT 1 FROM repo_sync_runs repository WHERE repository.id=p.repository_id AND repository.repository_full_name=p.repository_full_name)
  AND EXISTS(SELECT 1 FROM project_events approval WHERE approval.project_id=p.id AND approval.event='approve'
   AND approval.data->>'approval_hash'=p.approved_hash AND approval.data->>'previous_status'='awaiting_approval'
   AND approval.created_at>=authority.created_at AND approval.created_at<=manager.created_at)
  AND jsonb_typeof(p.spec->'milestones')='array' AND jsonb_array_length(p.spec->'milestones')=1
  AND p.spec->'finalContract' IS NOT NULL AND p.spec->'finalContract'<>'null'::jsonb AND p.spec#>'{milestones,0,contract}'=p.spec->'finalContract'
  AND jsonb_typeof(p.spec->'allowedPaths')='array' AND jsonb_array_length(p.spec->'allowedPaths')>0
  AND cardinality(parent_scope.paths)>0 AND parent_scope.paths=ARRAY(SELECT jsonb_array_elements_text(p.spec->'allowedPaths'))
  AND manager.project_kind='management' AND manager.project_evidence->>'organizationNodeId'=n.id::text
  AND manager.project_evidence->>'previousMissionId' IS NULL AND manager.deadline>now() AND manager.deadline<=p.deadline
  AND manager.calls=0 AND manager.routing_calls=0 AND manager.actual_tokens=0 AND manager.reserved_tokens=0 AND manager.result IS NULL
  AND (project_management_context_preparation_failed(manager.id) AND job.attempts=1 AND p.status IN ('blocked','paused') AND p.lease IS NULL AND p.lease_until IS NULL
   OR p.status='running' AND manager.status='running' AND job.status IN ('queued','running') AND job.attempts BETWEEN 0 AND 2)
  AND (SELECT count(*) FROM mission_assignments WHERE mission_id=manager.id)=1
  AND job.role='work' AND job.agent_id=n.agent_id AND job.payload=jsonb_build_object('organizationNodeId',n.id)
  AND n.project_id=p.id AND n.kind='project_director' AND n.parent_id IS NULL AND n.status='active' AND n.deadline>now()
  AND array['manage','development','analysis']::text[]<@n.tools
  AND EXISTS(SELECT 1 FROM project_organization_plans plan WHERE plan.node_id=n.id
   AND plan.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex') AND plan.organizations='[]'::jsonb)
  AND EXISTS(SELECT 1 FROM managed_agents a JOIN LATERAL jsonb_array_elements(manager.team) member ON member->>'id'=a.id::text
   WHERE a.id=n.agent_id AND NOT a.archived AND member->'config'=a.config AND (member->>'version')::integer=a.version)
  AND authority.autonomous_execution AND authority.ceiling_microusd>0 AND authority.per_call_microusd>0
  AND authority.per_call_microusd<=authority.ceiling_microusd AND standalone_authorize_scope(authority.owner_id,p.actor_id,p.chat_id)
  AND authority.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
  AND EXISTS(SELECT 1 FROM project_events e WHERE e.project_id=p.id AND e.event='organization_financial_authority' AND e.created_at=authority.created_at
   AND e.data=jsonb_build_object('owner',authority.owner_id,'objectiveHash',authority.objective_hash,'ceilingMicrousd',authority.ceiling_microusd,
    'perCallMicrousd',authority.per_call_microusd,'autonomousExecution',true,'terms',jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,
     'repositoryId',p.repository_id,'repository',e.data#>'{terms,repository}','deadline',e.data#>>'{terms,deadline}',
     'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance)))
   AND (e.data#>'{terms,repository}'='null'::jsonb OR e.data#>>'{terms,repository}'=p.repository_full_name)
   AND (e.data#>>'{terms,deadline}')::timestamptz=p.deadline)
  AND (SELECT count(*) FROM project_organization_nodes WHERE project_id=p.id)=3
  AND coder.id<>reviewer.id AND coder.agent_id<>reviewer.agent_id AND coder.status='active' AND reviewer.status='active'
  AND coder.deadline>now() AND reviewer.deadline>now() AND 'analysis'=ANY(coder.tools) AND 'analysis'=ANY(reviewer.tools)
  -- Committed immediate appointments are execution authority; the project's
  -- original default roster need not contain subsequently appointed workers.
  AND EXISTS(SELECT 1 FROM managed_agents WHERE id=coder.agent_id AND NOT archived AND config->>'development'='true')
  AND EXISTS(SELECT 1 FROM managed_agents WHERE id=reviewer.agent_id AND NOT archived)
  AND NOT EXISTS(SELECT 1 FROM project_organization_scope_grants WHERE node_id=coder.id)
  AND NOT EXISTS(SELECT 1 FROM project_work_packages WHERE project_id=p.id)
  AND NOT EXISTS(SELECT 1 FROM project_organization_work WHERE project_id=p.id AND status IN ('queued','running'))
  AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=job.id)
  AND NOT EXISTS(SELECT 1 FROM project_organization_decisions WHERE assignment_id=job.id)
  AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE decision_assignment=job.id)
  AND NOT EXISTS(SELECT 1 FROM mission_assignments j JOIN agent_missions m ON m.id=j.mission_id WHERE m.project_id=p.id AND j.id<>job.id
   AND (j.lease IS NOT NULL OR j.lease_until IS NOT NULL OR j.status IN ('running','waiting_external')))
  AND NOT EXISTS(SELECT 1 FROM mission_calls c JOIN mission_assignments j ON j.id=c.job_id JOIN agent_missions m ON m.id=j.mission_id
   WHERE m.project_id=p.id AND (c.status<>'completed' OR c.actual_tokens IS NULL OR c.organization_exposure_microusd IS NULL))
  AND NOT EXISTS(SELECT 1 FROM agent_tasks task JOIN mission_assignments j ON j.id=task.id JOIN agent_missions m ON m.id=j.mission_id WHERE m.project_id=p.id)
  AND NOT EXISTS(SELECT 1 FROM benchmark_budget_accounts WHERE developer_project_id=p.id)
  AND NOT project_provider_mode(p.id) AND NOT project_provider_request_pending(p.id)
 ),false) THEN RETURN NULL;END IF;
 RETURN jsonb_build_object('projectId',p.id,'managerMissionId',manager.id,'principalId',n.id,'workerId',coder.id,'scopeHash',p.approved_hash,'paths',parent_scope.paths);
END $function$;

CREATE OR REPLACE FUNCTION public.project_org_invalidate_submission()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
 if new.status='active' or new.parent_id is distinct from old.parent_id or new.agent_id is distinct from old.agent_id or new.scope_hash is distinct from old.scope_hash then new.completion_submission:=null;end if;
 return new;
end $function$;

CREATE OR REPLACE FUNCTION public.project_org_mission_binding()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare p work_projects;j mission_assignments;n project_organization_nodes;begin
 if new.project_id is null or new.project_kind='management' then return new;end if;
 select * into p from work_projects where id=new.project_id;
 if p.organization_version<>1 then return new;end if;
 for j in select * from mission_assignments where mission_id=new.id loop
 select * into n from project_organization_nodes where project_id=p.id and agent_id=j.agent_id and kind='worker' and status in ('active','accepted') and (deadline>now() or
  (new.project_kind='assessment' and p.phase='assessment' and p.active_mission_id is null
   and new.project_evidence->>'acceptedAssessmentAuthorizationId'=project_org_accepted_assessment_window(p.id)->>'authorizationId'
   and j.role='plan' and j.job_key='plan' and j.attempts=0
   and id=(select w.writer_id from project_work_packages w join project_package_checkpoint_continuations c on c.package_id=w.id where c.project_id=p.id)
   and not exists(select 1 from agent_missions other where other.project_id=p.id and other.project_kind='assessment' and other.id<>new.id)));
 if n.id is null and new.project_kind in('development','assessment') and p.active_mission_id is null
  and new.project_evidence->>'visualCorrectionAuthorizationId'=project_org_package_visual_correction_window(p.id)->>'authorizationId'
  and project_org_package_visual_correction_window(p.id)->'activated' IS NOT DISTINCT FROM 'true'::jsonb
  and j.role='plan' and j.job_key='plan' and j.attempts=0 then
  select x.* into n from project_organization_nodes x join project_work_packages w on w.writer_id=x.id
   join project_package_checkpoint_continuations c on c.package_id=w.id
   where c.project_id=p.id and x.project_id=p.id and x.agent_id=j.agent_id and x.kind='worker' and x.status in('active','accepted');
 end if;
 if n.id is null then raise exception 'Execution mission requires appointed workers';end if;
 if ((j.role in ('plan','compose','revise','review') or j.payload->>'capability' in ('analysis','writing')) and not 'analysis'=any(n.tools)) or (j.role='development' and not 'development'=any(n.tools)) then raise exception 'Worker lacks delegated coding authority';end if;
 if exists(select 1 from project_organization_dependencies d join project_organization_nodes x on x.id=d.depends_on where d.node_id in (n.id,n.parent_id) and x.status<>'accepted') then raise exception 'Organization dependency not accepted';end if;
 insert into project_organization_assignments values(j.id,n.id,encode(sha256(convert_to(project_canonical(n.acceptance),'UTF8')),'hex'),now()) on conflict do nothing;
 end loop;return new;
end $function$;

CREATE OR REPLACE FUNCTION public.project_org_native_owner_proposal_pending(p_project uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
 select public.project_waiting_on_owner(p_project);
$function$;

CREATE OR REPLACE FUNCTION public.project_org_nonbillable_release_event_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF (TG_OP<>'INSERT' AND OLD.event IN('package_nonbillable_release_transition','package_nonbillable_release_qualified'))
  OR (TG_OP<>'DELETE' AND NEW.event IN('package_nonbillable_release_transition','package_nonbillable_release_qualified')) THEN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Nonbillable release evidence is immutable'; END IF;
  IF current_user<>'postgres' THEN RAISE EXCEPTION 'Only the existing release operator records release evidence'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.project_org_package_completion_limit(p_project uuid, p_key text, p_original integer)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 select coalesce((select (c.terms->>p_key)::int from project_package_checkpoint_continuations c where c.project_id=p_project and (c.cutoff>clock_timestamp() or project_org_accepted_assessment_window(p_project) IS NOT NULL or project_org_package_visual_correction_window(p_project)->'activated' IS NOT DISTINCT FROM 'true'::jsonb)),(select (s.terms->>p_key)::int
  from project_package_completion_receipts s
  join project_package_execution_receipts r on r.project_id=s.project_id
  join project_package_corrective_receipts root on root.receipt_id=s.root_authorization_id and root.ordinal=0
  where s.project_id=p_project and s.package_id=r.package_id and s.owner_id=r.owner_id
   and s.cutoff=r.cutoff and s.original_terms=r.terms and s.terms=project_org_package_completion_terms()
   and root.project_id=s.project_id and root.package_id=r.package_id and root.owner_id=r.owner_id
   and root.terms=r.terms and root.corrective_terms=project_org_package_corrective_terms()
   and s.cutoff>clock_timestamp()),p_original)
$function$;

CREATE OR REPLACE FUNCTION public.project_org_package_completion_terms()
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
 select jsonb_build_object('maxMissions',118,'developmentAttempts',5,'codingDispatches',5,'managerMissions',9,
  'nativeInferencePerDispatch',12,'nativeInferenceLimit',60,'compositionLimit',5,'reviewLimit',5,'paidInferenceLimit',80,
  'additionalPaidRetries',1,'automaticRetries',0,'nativeAutomaticRepairs',0,'tokenAllowance',600000,'additionalTokens',0,
  'spendMode','provider-account','dollarCeilingMicrousd',null,'stopAt','package-acceptance')
$function$;

CREATE OR REPLACE FUNCTION public.project_org_package_corrective_terms()
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
 select jsonb_build_object('maxCorrectiveReleases',6,'preProviderRetestsOnly',true,
 'additionalPaidRetries',0,'qualifiedReleasesOnly',true,'samePackageOnly',true)
$function$;

CREATE OR REPLACE FUNCTION public.project_org_package_execution_required(p_project uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 select exists(select 1 from project_package_execution_receipts where project_id=p_project)
$function$;

CREATE OR REPLACE FUNCTION public.project_org_package_visual_correction_assignment(p_job uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT EXISTS(SELECT 1 FROM mission_assignments j JOIN agent_missions m ON m.id=j.mission_id
 JOIN work_projects p ON p.id=m.project_id AND p.active_mission_id=m.id
 JOIN project_package_checkpoint_continuations c ON c.project_id=p.id
 JOIN project_work_packages w ON w.id=c.package_id
 JOIN project_organization_nodes n ON n.id=CASE j.role WHEN 'development' THEN w.worker_id WHEN 'compose' THEN w.writer_id WHEN 'review' THEN w.reviewer_id END
 CROSS JOIN LATERAL (SELECT project_org_package_visual_correction_window(p.id) value) authority
 WHERE j.id=p_job AND authority.value->'activated' IS NOT DISTINCT FROM 'true'::jsonb
 AND p.status='running' AND m.status='running' AND m.deadline>clock_timestamp()
 AND m.deadline<=(authority.value->>'cutoff')::timestamptz
 AND m.created_at>=(authority.value->>'activatedAt')::timestamptz
 AND project_provider_continued_assignment(j.id)
 AND j.attempts BETWEEN 0 AND 1 AND n.project_id=p.id AND n.kind='worker'
 AND n.agent_id=j.agent_id AND n.status IN('active','accepted')
 AND j.role IN('development','compose','review')
 AND (j.role='development' AND j.job_key='implement' OR j.role IN('compose','review') AND j.job_key=j.role)
 AND m.project_evidence->>'visualCorrectionAuthorizationId'=authority.value->>'authorizationId'
 AND m.project_evidence->>'packageExecutionAuthorizationId'=(SELECT authorization_id::text FROM project_package_execution_receipts WHERE project_id=p.id)
 AND (m.project_kind='development' AND p.phase='development' AND p.milestone_index=0
   AND w.status IN('running','review') AND p.cycles=5
   AND EXISTS(SELECT 1 FROM project_work_package_attempts a WHERE a.package_id=w.id AND a.mission_id=m.id
    AND a.attempt=5 AND a.base_sha=authority.value->>'sourceCandidateSha')
   OR m.project_kind='assessment' AND p.phase='assessment' AND p.milestone_index=1 AND p.cycles=5
    AND j.role IN('compose','review') AND w.status='accepted'
    AND w.evidence->>'source'='owner-authorized-visual-correction'
    AND w.evidence->>'authorizationId'=authority.value->>'authorizationId'
    AND w.evidence->>'head'=p.verified_sha
    AND m.project_evidence->>'approvedScopeHash'=p.approved_hash
    AND m.project_evidence->'approvedFinalContract'=p.spec->'finalContract'
    AND m.project_evidence->'preview'=p.preview
    AND m.project_evidence#>>'{finalIntegratedEvidence,head}'=p.verified_sha
    AND m.project_evidence#>>'{finalIntegratedEvidence,taskId}'=w.evidence->>'assignmentId'
    AND (SELECT count(*) FROM agent_missions WHERE project_id=p.id AND project_kind='assessment')=1))
$function$;

CREATE OR REPLACE FUNCTION public.project_org_package_visual_correction_event_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF (TG_OP<>'INSERT' AND OLD.event IN('package_visual_correction_authorized','package_visual_correction_activated'))
  OR (TG_OP<>'DELETE' AND NEW.event IN('package_visual_correction_authorized','package_visual_correction_activated')) THEN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Visual correction owner receipts are immutable'; END IF;
  IF current_user<>'postgres' THEN RAISE EXCEPTION 'Authenticated visual correction controller required'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.project_org_package_visual_correction_window(p_project uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE e project_events;activated project_events;x project_execution_windows;p work_projects;a project_provider_execution;
 c project_package_checkpoint_continuations;g project_retest_production_release_gate;child work_projects;o jsonb;active boolean;
BEGIN
 SELECT * INTO e FROM project_events WHERE project_id=p_project AND event='package_visual_correction_authorized';
 IF e.id IS NULL THEN RETURN NULL; END IF;
 o:=e.data->'offer';
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 SELECT * INTO a FROM project_provider_execution WHERE project_id=p_project;
 SELECT * INTO c FROM project_package_checkpoint_continuations WHERE project_id=p_project;
 SELECT * INTO x FROM project_execution_windows WHERE id=(e.data->>'authorizationId')::uuid AND project_id=p_project;
 SELECT * INTO g FROM project_retest_production_release_gate WHERE project_id=p_project;
 SELECT * INTO child FROM work_projects WHERE id=(o#>>'{visualCorrection,waitForProjectId}')::uuid;
 SELECT * INTO activated FROM project_events WHERE project_id=p_project AND event='package_visual_correction_activated';
 active:=activated.id IS NOT NULL;
 IF NOT coalesce((x.owner_id=c.owner_id AND x.cutoff>clock_timestamp() AND x.prior_cutoff=c.cutoff
  AND e.data->'window'=to_jsonb(x) AND (o->>'cutoff')::timestamptz=x.cutoff
  AND o->>'projectId'=p_project::text AND o->>'packageId'=c.package_id::text
  AND o->>'priorAuthorizationId'=c.authorization_id::text AND o#>>'{visualCorrection,checkpointAuthorizationId}'=c.authorization_id::text
  AND o#>'{visualCorrection,terms}'=project_org_package_visual_correction_terms((o#>>'{visualCorrection,renewalHours}')::integer)
  AND o->>'contractFingerprint'=c.renewed_fingerprint AND project_org_package_execution_fingerprint(c.package_id)=c.renewed_fingerprint
  AND p.approved_hash=o->>'scopeHash' AND p.approved_hash=p.approval_hash AND a.approved_scope=p.approved_hash
  AND p.max_missions=124 AND p.token_allowance=600000 AND p.max_cycles=5 AND p.cycles BETWEEN 4 AND 5
  AND child.actor_id=p.actor_id AND child.chat_id=p.chat_id AND child.repository_id=p.repository_id
  AND child.deadline=x.cutoff AND EXISTS(SELECT 1 FROM project_execution_windows cw WHERE cw.id=(o#>>'{visualCorrection,childWindowId}')::uuid
   AND cw.project_id=child.id AND cw.owner_id=x.owner_id AND cw.cutoff=x.cutoff)
  AND g.state='active' AND g.alias_name='katie-mu.vercel.app' AND g.release_sha=o->>'releaseSha'
  AND g.generation=(o->>'releaseGeneration')::bigint AND g.deployment_id=o->>'deploymentId'
  AND EXISTS(SELECT 1 FROM project_events qualification WHERE qualification.project_id=p_project
   AND qualification.event='package_nonbillable_release_qualified' AND qualification.data->>'releaseSha'=g.release_sha
   AND qualification.data->>'generation'=g.generation::text AND qualification.data->>'deploymentId'=g.deployment_id
   AND qualification.data->'checkpoint'=e.data#>'{snapshot,checkpoint}'
   AND qualification.data#>'{qualification,visualFailure}'=o#>'{visualCorrection,visualFailure}'
   AND qualification.data#>>'{qualification,conclusion}'='success')
  AND (NOT active AND to_jsonb(p)=e.data#>'{snapshot,project}' AND to_jsonb(a)=e.data#>'{snapshot,providerAuthority}'
    AND EXISTS(SELECT 1 FROM project_work_packages WHERE id=c.package_id AND to_jsonb(project_work_packages)=e.data#>'{snapshot,package}')
   OR active AND activated.data->>'authorizationId'=x.id::text AND activated.data->>'sourceChildProjectId'=child.id::text
    AND p.deadline=x.cutoff AND a.deadline=x.cutoff AND a.window_id=x.id
    AND x.release_sha=a.continuation_release_sha AND x.decision_id=a.continuation_decision_id
    AND p.status IN('running','blocked','failed','completed') AND p.phase IN('development','delivery','browser_check','assessment')
    AND p.milestone_index BETWEEN 0 AND 1 AND child.status='completed')
 ),false) THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('authorizationId',x.id,'checkpointAuthorizationId',c.authorization_id,'cutoff',x.cutoff,
  'releaseSha',g.release_sha,'releaseGeneration',g.generation,'deploymentId',g.deployment_id,'packageId',c.package_id,
  'settlementId',o#>>'{visualCorrection,settlementId}','sourceCandidateSha',o#>>'{visualCorrection,candidateSha}',
  'scopeHash',p.approved_hash,'contractFingerprint',c.renewed_fingerprint,'sourceChildProjectId',child.id,
  'visualFailure',o#>'{visualCorrection,visualFailure}','activated',active,'terms',o#>'{visualCorrection,terms}',
  'authorizedAt',e.created_at,'activatedAt',activated.created_at);
END $function$;

CREATE OR REPLACE FUNCTION public.project_org_plan_ready(p_node uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
 select exists(select 1 from project_organization_plans plan join project_organization_nodes n on n.id=plan.node_id join work_projects p on p.id=n.project_id where n.id=p_node and plan.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
 and not exists(select 1 from jsonb_array_elements_text(plan.organizations) as required(area_key) where not exists(select 1 from project_organization_nodes child where child.parent_id=n.id and child.kind='manager' and child.area=required.area_key)))
$function$;

CREATE OR REPLACE FUNCTION public.project_org_remaining_tokens(p_node uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n project_organization_nodes;used bigint;remaining bigint:=9223372036854775807;begin
 select * into n from project_organization_nodes where id=p_node;
 if n.id is null then return 0;end if;
 loop
 with recursive tree(id,agent_id) as(select n.id,n.agent_id union all select x.id,x.agent_id from project_organization_nodes x join tree t on x.parent_id=t.id)
 select coalesce((select sum(case when c.status='completed' and c.actual_tokens=0 then 0 else greatest(c.reserved_tokens,coalesce(c.actual_tokens,0)) end) from mission_calls c join project_organization_assignments b on b.assignment_id=c.job_id where b.node_id in(select id from tree)),0)+coalesce((select sum(greatest(c.reserved_tokens,coalesce(c.actual_tokens,0))) from benchmark_budget_calls c join benchmark_budget_accounts a on a.id=c.account_id join mission_assignments j on j.id=a.developer_task_id where a.developer_project_id=n.project_id and c.legacy_mission_call_id is null and j.agent_id in(select agent_id from tree)),0) into used;
 if n.status<>'active' or n.deadline<=now() then return 0;end if;
 remaining:=least(remaining,n.token_limit-used);
 exit when n.parent_id is null;select * into n from project_organization_nodes where id=n.parent_id;
 end loop;return greatest(0,remaining);
end $function$;

CREATE OR REPLACE FUNCTION public.project_org_reporting_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare parent project_organization_nodes;begin
 if tg_op='UPDATE' and new.management_level is distinct from old.management_level then raise exception 'Management level is immutable';end if;
 select * into parent from project_organization_nodes where id=new.parent_id;
 -- Backward-compatible structural defaults, never names or model claims.
 if new.management_level is null then new.management_level:=case when new.kind='project_director' then 'project_director' when new.kind='worker' then 'worker' when parent.kind='project_director' then 'functional_director' else 'manager' end;end if;
 if new.kind<>'project_director' and (parent.id is null or parent.project_id<>new.project_id or parent.kind='worker'
 or parent.kind='project_director' and new.kind='manager' and new.management_level<>'functional_director'
 or parent.management_level='manager' and new.management_level='functional_director'
 or parent.management_level='supervisor' and new.kind<>'worker') then raise exception 'Reporting level violation: Project Director commissions workers or Functional Directors; supervisors commission workers only';end if;
 return new;
end $function$;

CREATE OR REPLACE FUNCTION public.project_org_retained_native_build_wait(p_project uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT EXISTS(
 SELECT 1 FROM work_projects p
 JOIN project_organization_authority org ON org.project_id=p.id
 JOIN agent_missions m ON m.id=p.active_mission_id AND m.project_id=p.id
 JOIN mission_assignments j ON j.mission_id=m.id
 JOIN agent_tasks t ON t.id=j.id
 JOIN benchmark_native_spending_approvals a ON a.id::text=t.external->>'developerApprovalId'
   AND a.task_id=t.id AND a.mission_assignment_id=j.id AND a.project_id=p.id
 JOIN benchmark_budget_accounts b ON b.id=a.account_id
 JOIN benchmark_lifecycle_proposals o ON o.id=a.developer_proposal_id
   AND o.task_id=t.id AND o.project_id=p.id AND o.owner_id=a.owner_id
 JOIN benchmark_lifecycle_decisions d ON d.proposal_id=o.id AND d.developer_approval_id=a.id
   AND d.owner_id=a.owner_id AND d.decision='approved'
 JOIN benchmark_execution_grants g ON g.developer_approval_id=a.id AND g.account_id=b.id
 CROSS JOIN LATERAL (SELECT CASE
   WHEN o.checkpoint->>'kind'='authenticated-retained-wip-capacity'
    AND o.checkpoint->>'version'='1'
    AND o.checkpoint=a.developer_authority->'retainedCapacityEvidence'
    AND a.developer_authority#>>'{retainedCapacityAmendment,version}'='authenticated-retained-wip-capacity-v1'
    AND a.developer_authority#>>'{retainedCapacityAmendment,proposalId}'=o.id
    AND a.developer_authority#>>'{retainedCapacityAmendment,capacitySourceStateHash}'=o.checkpoint->>'capacitySourceStateHash'
   THEN o.checkpoint->'retainedWip'
   WHEN o.checkpoint->>'kind'='native-unverified-wip' THEN o.checkpoint
   ELSE NULL END AS wip) retained
 JOIN benchmark_execution_grants source ON source.id::text=retained.wip->>'grantId'
   AND source.account_id=b.id AND source.developer_approval_id::text=retained.wip->>'approvalId'
 WHERE p.id=p_project AND p.status='running' AND p.phase='development' AND p.organization_version>0
 AND p.deadline>now() AND p.approved_hash IS NOT NULL AND p.approved_hash=p.approval_hash
 AND org.owner_id=a.owner_id AND org.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
 AND m.project_kind='development' AND m.status='blocked'
 AND j.role='development' AND j.status='failed' AND j.lease IS NULL AND j.lease_until IS NULL
 AND t.status='blocked' AND t.external#>>'{receipt,outcome}'='BLOCKED'
 AND t.external#>>'{receipt,checks,build}'='failure'
 AND t.external#>>'{receipt,run_id}' ~ '^[0-9]+$'
 AND t.external#>>'{receipt,run_id}'<>retained.wip->>'runId'
 AND t.external#>>'{receipt,reviewed_head_sha}' IS NULL
 AND t.external#>>'{receipt,tested_head_sha}' IS NULL
 AND a.previous_developer_approval_id IS NOT NULL AND a.trial_id IS NULL
 AND a.revoked_at IS NULL AND a.consumed_at IS NOT NULL AND a.deadline>now()
 AND a.actor_id=p.actor_id AND a.chat_id=p.chat_id
 AND a.developer_authority#>>'{binding,scopeHash}'=p.approved_hash
 AND b.arm='developer' AND b.developer_project_id=p.id AND b.developer_task_id=t.id
 AND b.owner_actor_id=p.actor_id AND b.frozen_at IS NULL
 AND g.revoked_at IS NULL AND source.revoked_at IS NULL
 AND o.proposal->>'version'='lifecycle-owner-proposal-v1'
 AND o.proposal->>'kind'='proposal_not_authorization'
 AND retained.wip=a.developer_authority->'checkpoint'
 AND retained.wip->>'kind'='native-unverified-wip'
 AND retained.wip->>'authorityKind'='ordinary-developer'
 AND retained.wip->>'verification'='unverified'
 AND retained.wip->>'taskId'=t.id::text AND retained.wip->>'projectId'=p.id::text
 AND retained.wip->>'scopeHash'=p.approved_hash AND retained.wip->>'approvedScopeHash'=p.approved_hash
 AND retained.wip->>'checkpointSha' ~ '^[a-f0-9]{40}$'
 AND o.proposal->>'checkpointSha'=retained.wip->>'checkpointSha'
 AND NOT EXISTS(SELECT 1 FROM benchmark_native_spending_approvals successor WHERE successor.previous_developer_approval_id=a.id)
 );
$function$;

CREATE OR REPLACE FUNCTION public.project_org_schedule(p_project uuid, p_lease uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare r jsonb; recovered uuid;
begin
 -- Preserve the original scheduler's lease, phase, dependency, mission-cap and
 -- one-shot behavior before considering the stranded state.

 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 PERFORM public.project_org_supersede_exceptions(p_project);

 IF project_org_retained_native_build_wait(p_project) AND NOT project_org_native_owner_proposal_pending(p_project) THEN
  IF NOT EXISTS(SELECT 1 FROM work_projects WHERE id=p_project AND lease=p_lease AND p_lease IS NOT NULL
   AND lease_until>now() AND status='running' AND deadline>now()) THEN RAISE EXCEPTION 'Project lease required'; END IF;
  RETURN jsonb_build_object('waiting',true,'detail','Retained native build failed; authenticated recovery evidence is required before management scheduling.');
 END IF;
 IF project_org_native_owner_proposal_pending(p_project) THEN
  IF NOT EXISTS(SELECT 1 FROM work_projects WHERE id=p_project AND lease=p_lease AND p_lease IS NOT NULL
   AND lease_until>now() AND status='running' AND deadline>now()) THEN RAISE EXCEPTION 'Project lease required'; END IF;
  RETURN jsonb_build_object('waiting',true,'detail','Native development is awaiting the owner decision on its saved lifecycle proposal.');
 END IF;

 IF project_org_direct_package_evidence(p_project) IS NOT NULL THEN
  IF NOT EXISTS(SELECT 1 FROM work_projects WHERE id=p_project AND lease=p_lease AND p_lease IS NOT NULL
   AND lease_until>now() AND status='running' AND deadline>now()) THEN RAISE EXCEPTION 'Project lease required'; END IF;
  IF NOT EXISTS(SELECT 1 FROM work_projects WHERE id=p_project AND active_mission_id IS NOT NULL
    AND project_smart_pending(active_mission_id)) THEN RETURN NULL; END IF;
 END IF;
 IF project_org_package_execution_required(p_project) THEN RETURN project_org_package_execution_schedule(p_project,p_lease); END IF;
 IF EXISTS(SELECT 1 FROM project_coding_capacity_authority WHERE project_id=p_project) THEN
  IF NOT EXISTS(SELECT 1 FROM work_projects WHERE id=p_project AND status='running' AND lease=p_lease AND p_lease IS NOT NULL AND lease_until>now())
   THEN RAISE EXCEPTION 'Project lease required'; END IF;
  IF NOT project_org_coding_capacity_live(p_project) THEN RETURN jsonb_build_object('blocked','One-time commissioning authority is no longer live'); END IF;
  IF EXISTS(SELECT 1 FROM work_projects p JOIN agent_missions m ON m.id=p.active_mission_id
   JOIN mission_assignments j ON j.mission_id=m.id WHERE p.id=p_project
   AND (m.status IN ('blocked','stopped','failed') OR (j.status='queued' AND j.attempts>0)))
   THEN RETURN jsonb_build_object('blocked','Commissioning assignment failed; automatic retries are not authorized'); END IF;
  IF EXISTS(SELECT 1 FROM work_projects p JOIN project_coding_capacity_authority c ON c.project_id=p.id
    WHERE p.id=p_project AND p.active_mission_id IS NULL AND
     ((SELECT count(*) FROM agent_missions WHERE project_id=p.id)>=c.approved_max_missions
      OR NOT EXISTS(SELECT 1 FROM project_organization_nodes n WHERE n.id IN(c.director_id,c.manager_id) AND (c.historical_missions=96 OR n.id=c.manager_id) AND n.status='active'
       AND n.decision_needed AND n.deadline>now() AND project_org_dependencies_ready(n.id))))
   THEN RETURN jsonb_build_object('blocked','Approved commissioning capacity exhausted or no authorized implementation decision is pending'); END IF;
 END IF;
 r:=project_org_schedule_before_exception_recovery(p_project,p_lease);
 IF EXISTS(SELECT 1 FROM project_coding_capacity_authority WHERE project_id=p_project) THEN
  IF r->>'missionId' IS NOT NULL THEN
   UPDATE agent_missions m SET project_evidence=m.project_evidence||jsonb_build_object('codingCapacityAuthorizationId',c.authorization_id)
    FROM project_coding_capacity_authority c WHERE c.project_id=p_project AND m.id::text=r->>'missionId' AND m.project_id=c.project_id
     AND m.project_kind='management' AND NOT m.id=ANY(c.historical_mission_ids)
     AND m.project_evidence->>'organizationNodeId' IN(c.director_id::text,c.manager_id::text) AND (c.historical_missions=96 OR m.project_evidence->>'organizationNodeId'=c.manager_id::text);
   IF NOT FOUND THEN RAISE EXCEPTION 'Scheduler proposed work outside commissioning authorization'; END IF;
  END IF;
  RETURN coalesce(r,jsonb_build_object('blocked','No authorized commissioning work remains'));
 END IF;

 if r->>'detail' is distinct from 'Functional Director must commission the next approved coding package.' then return r;end if;
 -- A wait can come from the ordinary fallback even when provider continuation
 -- membership is invalid. Require the existing authority predicate before our
 -- new mutation; projects without provider-controlled authority remain ordinary.
 if exists(select 1 from project_provider_execution where project_id=p_project)
  and not project_provider_continued(p_project) then return r;end if;
 select n.id into recovered from project_organization_nodes n
 join work_projects p on p.id=n.project_id
 join lateral (
  select j.id,j.status,m.status mission_status from project_organization_assignments a
  join mission_assignments j on j.id=a.assignment_id
  join agent_missions m on m.id=j.mission_id and m.project_id=n.project_id
  where a.node_id=n.id
  order by m.created_at desc,j.created_at desc,a.created_at desc,j.id desc limit 1
 ) latest on latest.status='completed' and latest.mission_status='completed'
 join project_organization_decisions d on d.assignment_id=latest.id and d.node_id=n.id and d.project_id=p.id
 where p.id=p_project and p.status='running' and p.phase='development' and p.active_mission_id is null
 and p.lease=p_lease and p_lease is not null and p.lease_until>now() and p.deadline>now()
 and n.kind<>'worker' and n.status='active' and not n.decision_needed and n.deadline>now()
 and jsonb_typeof(d.decision)='array' and jsonb_array_length(d.decision)>0
 and not exists(select 1 from jsonb_array_elements(d.decision) c where (c->>'action') is distinct from 'ready')
 and exists(select 1 from project_organization_exceptions e where e.project_id=p.id and e.owner_id=n.id and e.status='open' and e.created_at<=d.created_at)
 order by n.depth desc,n.created_at,n.id limit 1;
 if recovered is null then return r;end if;
 update project_organization_nodes set decision_needed=true where id=recovered;
 -- The newly scheduled assignment supersedes the old ready decision. Failure
 -- retries/escalation remain bounded by the existing historical failure counts.
 return project_org_schedule_before_exception_recovery(p_project,p_lease);
end $function$;

CREATE OR REPLACE FUNCTION public.project_org_schedule_before_director_recovery(p_project uuid, p_lease uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare p work_projects;w project_work_packages;r jsonb;begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from work_projects where id=p_project and lease=p_lease and p_lease is not null and lease_until>now() and status='running' and deadline>now();
 if p.id is null then raise exception 'Project lease required';end if;
 select x.* into w from project_work_packages x join project_work_package_attempts a on a.package_id=x.id where a.mission_id=p.active_mission_id;
 if w.id is not null then
 if w.status='repair' then
 perform finish_work_project(p.id,p_lease,'retry',jsonb_build_object('findings',w.findings,'detail','Responsible Functional Director commissioned bounded correction; all prior records retained.'));
 return jsonb_build_object('handled',true);
 end if;
 if w.status in ('running','review','rejected') and exists(select 1 from agent_missions where id=p.active_mission_id and status in ('completed','blocked','stopped')) then
 update project_work_packages set status='review' where id=w.id and status='running';
 update project_organization_nodes set decision_needed=true where id=w.manager_id;
 -- Existing scheduler runs the lowest responsible manager and restores this
 -- exact execution mission after the management decision. Root is not involved.
 end if;
 end if;
 r:=project_org_schedule_hierarchy(p_project,p_lease);
 if r is null and p.organization_version=1 and p.phase='development' and p.active_mission_id is null
 and not exists(select 1 from project_work_packages where project_id=p.id and milestone_index=p.milestone_index and status='queued')
 then return jsonb_build_object('waiting',true,'detail','Functional Director must commission the next approved coding package.');end if;
 return r;
end $function$;

CREATE OR REPLACE FUNCTION public.project_org_schedule_before_exception_recovery(p_project uuid, p_lease uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare r project_director_recoveries; continuation_result jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into r from project_director_recoveries where project_id=p_project;
 if not found and not project_provider_continued(p_project) then return project_org_schedule_before_director_recovery(p_project,p_lease);end if;
 if project_provider_continued(p_project) then
  continuation_result:=project_org_schedule_before_director_recovery(p_project,p_lease);
  if continuation_result->>'missionId' is not null then
   update agent_missions m set project_evidence=coalesce(m.project_evidence,'{}'::jsonb)||
    jsonb_build_object('providerContinuationDecision',a.continuation_decision_id,'providerContinuationRelease',a.continuation_release_sha,'providerContinuationWindow',a.window_id)
   from project_provider_execution a where m.id=(continuation_result->>'missionId')::uuid
    and m.project_id=p_project and a.project_id=p_project and m.id is distinct from r.mission_id;
  end if;
  return continuation_result;
 end if;
 if r.cutoff>clock_timestamp() and exists(select 1 from agent_missions m where m.id=r.mission_id and m.status='running')
 then
  update work_projects set lease=null,lease_until=null,updated_at=now()
   where id=p_project and lease=p_lease and lease_until>now() and status='running';
 else
  update work_projects set status='blocked',lease=null,lease_until=null,updated_at=now(),
   detail='One-shot Project Director recovery ended; downstream execution remains paused.'
   where id=p_project and lease=p_lease and lease_until>now() and status='running';
 end if;
 return jsonb_build_object('handled',true);
end $function$;

CREATE OR REPLACE FUNCTION public.project_org_schedule_hierarchy(p_project uuid, p_lease uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare p work_projects; n project_organization_nodes; mid uuid; j uuid; previous_mid uuid; w project_organization_work; begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from work_projects where id=p_project and lease=p_lease and p_lease is not null and lease_until>now() and status='running' and deadline>now();
 if p.id is null then raise exception 'Project lease required';end if;
 if p.organization_version=0 then return null;end if;
 -- Provider availability is infrastructure state, not a management decision.
 -- Preserve the actual blocked mission so its existing one-shot recovery can
 -- recheck the same authorized assignment without another management call.
 if not project_provider_mode(p.id) and p.approved_hash is null and exists(select 1 from agent_missions m
  join mission_assignments j on j.mission_id=m.id
  where m.id=p.active_mission_id and m.project_id=p.id and m.status='blocked'
   and m.project_kind in ('research','specification') and j.status='failed'
   and (j.result->>'providerFailure'='true'
    or jsonb_typeof(j.result#>'{diagnostic,providerAvailability}')='array'
     and jsonb_array_length(j.result#>'{diagnostic,providerAvailability}')>0)) then
  return jsonb_build_object('blocked','Provider unavailable; saved work and authorization are preserved. '||
   coalesce((select detail from agent_missions where id=p.active_mission_id),'Inspect the saved provider failure.'));
 end if;
 if p.active_mission_id is not null then
 if exists(select 1 from agent_missions where id=p.active_mission_id and project_kind='management') then
 if exists(select 1 from agent_missions where id=p.active_mission_id and status in ('blocked','stopped')) then
 -- No model call was admitted. Do not consume a management decision retry or
 -- commission another mission while deterministic preparation remains broken.
 if project_management_context_preparation_failed(p.active_mission_id) then
  return jsonb_build_object('blocked','Management evidence could not be prepared within its existing input limit. Saved work and unused inference authority are preserved.');
 end if;

 select * into n from project_organization_nodes where id=(select (project_evidence->>'organizationNodeId')::uuid from agent_missions where id=p.active_mission_id);
 if (select count(*) from agent_missions where project_id=p.id and project_kind='management' and project_evidence->>'organizationNodeId'=n.id::text and status in ('blocked','stopped') and created_at>public.project_management_failures_since(p.id,n.id) and (case when project_provider_mode(p.id) then
  (p.phase<>'development' or p.approved_hash is null or created_at>=coalesce((select max(s.approved_at) from project_scope_ratification_approvals s where s.project_id=p.id and s.scope_hash=p.approved_hash),'-infinity'::timestamptz))
  else (p.phase<>'development' or p.approved_hash is null or created_at>=coalesce((select min(e.created_at) from project_events e
   where e.project_id=p.id and e.event='approve' and e.data->>'approval_hash'=p.approved_hash and p.approved_hash=p.approval_hash
    and e.data->>'previous_status'='awaiting_approval'),'-infinity'::timestamptz)) end)
 and (project_provider_mode(p.id) or not project_management_context_preparation_failed(agent_missions.id))
 and (project_provider_mode(p.id) or not exists(
  select 1 from agent_missions current_manager
  join project_work_package_attempts attempt on attempt.mission_id::text=current_manager.project_evidence->>'previousMissionId'
  join project_work_packages package on package.id=attempt.package_id
  join agent_missions target on target.id=attempt.mission_id and target.project_id=p.id and target.project_kind='development'
  where current_manager.id=p.active_mission_id and current_manager.project_id=p.id
   and package.project_id=p.id and package.manager_id=n.id and package.scope_hash=p.approved_hash
   and p.phase='development' and p.approved_hash=p.approval_hash
   and exists(select 1 from benchmark_budget_accounts account join mission_assignments job on job.id=account.developer_task_id
    where account.developer_project_id=p.id and account.arm='developer' and account.owner_actor_id=p.actor_id
     and job.mission_id=target.id and job.role='development')
 ) or project_evidence->>'previousMissionId'=(select project_evidence->>'previousMissionId' from agent_missions where id=p.active_mission_id)) and created_at>=coalesce((select max(e.created_at) from project_events e where e.project_id=p.id and e.event='resume'
  and e.data->>'recovery'='unstarted-research-commissioning' and e.data->>'managerId'=n.id::text
  and e.data->>'checkpointMissionId'=(select project_evidence->>'previousMissionId' from agent_missions where id=p.active_mission_id)),'-infinity'::timestamptz))>=(case when (select max(e.created_at) from project_events e where e.project_id=p.id and e.event='resume'
  and e.data->>'recovery'='unstarted-research-commissioning' and e.data->>'managerId'=n.id::text
  and e.data->>'checkpointMissionId'=(select project_evidence->>'previousMissionId' from agent_missions where id=p.active_mission_id)) is null then 2 else 1 end) then
 if n.parent_id is null then return jsonb_build_object('blocked','Project management cannot achieve its objective within bounded retry authority');end if;
 insert into project_organization_exceptions(project_id,origin_id,owner_id,reason,detail) values(p.id,n.id,n.parent_id,'objective','Management session failed twice; saved decisions and charges retained.');
 update project_organization_nodes set decision_needed=(id=n.parent_id) where id in(n.id,n.parent_id);
 else update project_organization_nodes set decision_needed=true where id=n.id;end if;
 update work_projects set active_mission_id=(select (project_evidence->>'previousMissionId')::uuid from agent_missions where id=p.active_mission_id) where id=p.id;
 end if;return jsonb_build_object('waiting',true);end if;
 if exists(select 1 from agent_missions where id=p.active_mission_id and project_kind='organization_work') then
 if exists(select 1 from agent_missions where id=p.active_mission_id and status in ('completed','blocked','stopped')) then
 update project_organization_work set status=case when (select status from agent_missions where id=p.active_mission_id)='completed' then 'completed' else 'blocked' end where mission_id=p.active_mission_id returning * into w;
 update project_organization_nodes set decision_needed=true where id=(select parent_id from project_organization_nodes where id=w.node_id);
 update work_projects set active_mission_id=(select (project_evidence->>'previousMissionId')::uuid from agent_missions where id=p.active_mission_id) where id=p.id;
 end if;return jsonb_build_object('waiting',true);end if;
 if not exists(select 1 from agent_missions where id=p.active_mission_id and status in ('completed','blocked')) and not project_smart_pending(p.active_mission_id) then return null;end if;
 previous_mid:=p.active_mission_id;
 end if;
 if p.phase='assessment' and previous_mid is not null and not exists(select 1 from project_organization_closures where project_id=p.id) then update project_organization_nodes set decision_needed=true where project_id=p.id and kind='project_director';end if;
 select * into n from project_organization_nodes where project_id=p.id and kind<>'worker' and status='active' and decision_needed and deadline>now() and project_org_dependencies_ready(id)
 and (not exists(select 1 from project_coding_capacity_authority c where c.project_id=p.id)
  or exists(select 1 from project_coding_capacity_authority c where c.project_id=p.id and project_organization_nodes.id in(c.director_id,c.manager_id) AND (c.historical_missions=96 OR project_organization_nodes.id=c.manager_id)))
 order by case when kind='project_director' and not project_org_plan_ready(id) then 0 else 1 end,
 -- Before the first/current package exists, service already-pending, scoped
 -- implementation management before QA of a candidate not yet built. Root
 -- prework retains priority. No decision flag, capacity, lease or retry rule
 -- is changed by selection; an unavailable manager is never synthesized.
 case when project_provider_mode(p.id) and p.phase='development'
   and p.approved_hash is not null and p.approved_hash=p.approval_hash
   and not exists(select 1 from project_work_packages pkg where pkg.project_id=p.id and pkg.milestone_index=p.milestone_index)
 then case when kind='project_director' then 0
   when kind='manager' and 'development'=any(tools)
    and exists(select 1 from project_organization_scope_grants g where g.node_id=project_organization_nodes.id and g.scope_hash=p.approved_hash and cardinality(g.paths)>0)
   then 1 else 2 end else 0 end,case when p.phase='development' and p.approved_hash is not null and not exists(select 1 from project_work_packages pkg where pkg.project_id=p.id and pkg.milestone_index=p.milestone_index) then depth else -depth end,created_at,id limit 1;
 if n.id is null then
 select * into w from project_organization_work where project_id=p.id and status='queued' and project_org_dependencies_ready(node_id) order by created_at,id limit 1;
 if w.id is null then
 if exists(select 1 from project_organization_nodes where project_id=p.id and kind<>'worker' and status='active' and decision_needed) or exists(select 1 from project_organization_work where project_id=p.id and status='queued') then return jsonb_build_object('waiting',true,'detail','Organizations are coordinating their accepted dependencies.');end if;
 return null;end if;
 select * into n from project_organization_nodes where id=w.node_id;
 end if;
 -- Planning uses the existing project authorization, never an implicit new allowance.
 -- A covered project receives that authorization on the owner's standing authorization, through the ordinary decision.
 if not project_provider_mode(p.id) and not exists(select 1 from project_organization_authority where project_id=p.id and objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')) then perform public.developer_standing_authorize_project(p.id);end if;
 if not project_provider_mode(p.id) and not exists(select 1 from project_organization_authority where project_id=p.id and objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')) then return jsonb_build_object('waiting',true,'detail','Project financial authority is required before management inference');end if;
 if not project_provider_mode(p.id) and n.token_limit<10000 then return jsonb_build_object('blocked','Delegated management capacity unavailable');end if;
 if (select count(*) from agent_missions where project_id=p.id)>=p.max_missions and public.project_standing_authorization(p.id) is null then return jsonb_build_object('blocked','Approved project mission limit reached');end if;
 if exists(select 1 from project_organization_dependencies d join project_organization_nodes x on x.id=d.depends_on where d.node_id in(n.id,n.parent_id) and x.status<>'accepted') then return jsonb_build_object('blocked','Delegated organization dependency is incomplete');end if;
 mid:=gen_random_uuid();
 if n.kind='worker' then
 perform create_mission(mid,w.instruction,array[n.agent_id],20,case when w.capability='repository_review' then p.repository_id else null end);
 update work_projects set active_mission_id=mid where id=p.id;
 update agent_missions set project_id=p.id,project_kind='organization_work',project_evidence=jsonb_build_object('organizationNodeId',n.id,'previousMissionId',previous_mid,'approvedScopeHash',p.approved_hash),token_allowance=case when project_provider_mode(p.id) then token_allowance else least(60000,n.token_limit)::int end,deadline=least(p.deadline,n.deadline),status='running' where id=mid;
 -- Fixed assignment: the manager already planned this work; no worker may appoint agents.
 update mission_assignments set role='work',payload=jsonb_build_object('capability',w.capability),instruction=w.instruction where mission_id=mid;
 update project_organization_work set mission_id=mid,status='running' where id=w.id;
 return jsonb_build_object('missionId',mid,'nodeId',n.id);
 end if;
 -- create_mission validates definitions/capacity; create its plan as an execution identity first,
 -- then bind the management-only assignment after the project lease owns this mission.
 perform create_mission(mid,n.objective,array[p.team[1]],20,null);
 update work_projects set active_mission_id=mid where id=p.id;
 update agent_missions set project_id=p.id,project_kind='management',project_evidence=jsonb_build_object('organizationNodeId',n.id,'previousMissionId',previous_mid),team=jsonb_build_array((select to_jsonb(a) from managed_agents a where a.id=n.agent_id)),token_allowance=case when project_provider_mode(p.id) then token_allowance else least(60000,n.token_limit)::int end,deadline=least(p.deadline,n.deadline),status='running' where id=mid;
 update mission_assignments set role='work',agent_id=n.agent_id,payload=jsonb_build_object('organizationNodeId',n.id),instruction='Make bounded management decisions. Delegate all technical execution.' where mission_id=mid returning id into j;
 insert into project_organization_assignments values(j,n.id,encode(sha256(convert_to(project_canonical(n.acceptance),'UTF8')),'hex'),now());
 update mission_assignments assignment set payload=assignment.payload||jsonb_build_object('deterministicPackageCommissioning',
  jsonb_build_object('receiptId',e.id,'sourceAssignmentId',e.data->>'sourceAssignmentId'))
 from project_events e
 where assignment.id=j and e.project_id=p.id and e.event='resume' and e.data->>'recovery'='deterministic-package-commissioning'
  and e.data->>'principalId'=n.id::text
  and ((e.data->>'operation' IS NULL AND previous_mid IS NULL AND NOT EXISTS(SELECT 1 FROM project_work_packages WHERE project_id=p.id))
   OR (e.data->>'operation'='native-package-resource-repair' AND previous_mid::text=e.data->>'developmentMissionId'
    AND EXISTS(SELECT 1 FROM project_work_packages package WHERE package.id::text=e.data->>'packageId'
     AND package.project_id=p.id AND package.manager_id=n.id AND package.scope_hash=p.approved_hash AND package.status IN ('review','rejected'))))
  and not exists(select 1 from mission_assignments old where old.id<>j and old.payload#>>'{deterministicPackageCommissioning,receiptId}'=e.id::text);

 update mission_assignments assignment set payload=assignment.payload||jsonb_build_object('deterministicSpecificationCommissioning',
  jsonb_build_object('assignmentId',e.data->>'assignmentId','checkpointMissionId',previous_mid))
 from project_events e join mission_assignments target on target.id::text=e.data->>'assignmentId'
 where assignment.id=j and e.project_id=p.id and e.event='resume' and e.data->>'recovery'='deterministic-specification-commissioning'
  and e.data->>'checkpointMissionId'=previous_mid::text and target.mission_id=previous_mid
  and target.status='queued' and target.attempts=0 and target.lease is null and target.lease_until is null
  and not exists(select 1 from project_worker_contracts where target_assignment=target.id)
  and not exists(select 1 from mission_calls where job_id=target.id);

 return jsonb_build_object('missionId',mid,'nodeId',n.id);
end $function$;

CREATE OR REPLACE FUNCTION public.project_org_supersede_exceptions(p_project uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
 pass jsonb;
 closures jsonb := '[]'::jsonb;
begin
 if p_project is null then return 0; end if;
 -- Every caller that changes mission state already holds this lock; taking it
 -- here keeps a standalone call from interleaving with a management decision.
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 if not exists(select 1 from project_organization_exceptions
  where project_id=p_project and status<>'resolved') then return 0; end if;
 begin
  -- R1: keep only the newest row of each identical group.
  with superseded as (
   select e.id, newest.id as evidence_id, newest.created_at as evidence_at
   from project_organization_exceptions e
   join lateral (
    select x.id, x.created_at from project_organization_exceptions x
    where x.project_id=e.project_id and x.origin_id=e.origin_id and x.reason=e.reason and x.detail=e.detail
     and (x.created_at, x.id)>(e.created_at, e.id)
    order by x.created_at desc, x.id desc limit 1) newest on true
   where e.project_id=p_project and e.status<>'resolved'
  ), closed as (
   update project_organization_exceptions e
   set status='resolved',
    resolution=format('superseded:R1 duplicate; evidence exception %s at %s', s.evidence_id,
     to_char(s.evidence_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
   from superseded s
   where e.id=s.id and e.status<>'resolved'
   returning e.id, s.evidence_id, s.evidence_at
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'rule','R1','evidence',
    jsonb_build_object('kind','exception','id',evidence_id,'at',evidence_at)) order by id),'[]'::jsonb)
   into pass from closed;
  closures := closures || pass;

  -- R2: the worker that raised a routine row later completed real work.
  -- Server-owned completions (no attempt was ever made) prove nothing.
  with superseded as (
   select e.id, done.id as evidence_id, done.completed_at as evidence_at
   from project_organization_exceptions e
   join project_organization_nodes origin on origin.id=e.origin_id and origin.project_id=e.project_id
    and origin.kind='worker'
   join lateral (
    select j.id, greatest(j.updated_at, coalesce(j.heartbeat_at, j.updated_at)) as completed_at
    from project_organization_assignments b
    join mission_assignments j on j.id=b.assignment_id
    join agent_missions m on m.id=j.mission_id and m.project_id=e.project_id
    where b.node_id=e.origin_id and j.status='completed' and j.result is not null and j.attempts>0
     and greatest(j.updated_at, coalesce(j.heartbeat_at, j.updated_at))>e.created_at
    order by greatest(j.updated_at, coalesce(j.heartbeat_at, j.updated_at)), j.id limit 1) done on true
   where e.project_id=p_project and e.status<>'resolved' and e.reason='routine'
  ), closed as (
   update project_organization_exceptions e
   set status='resolved',
    resolution=format('superseded:R2 origin progressed; evidence assignment %s completed at %s', s.evidence_id,
     to_char(s.evidence_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
   from superseded s
   where e.id=s.id and e.status<>'resolved'
   returning e.id, s.evidence_id, s.evidence_at
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'rule','R2','evidence',
    jsonb_build_object('kind','assignment','id',evidence_id,'at',evidence_at)) order by id),'[]'::jsonb)
   into pass from closed;
  closures := closures || pass;

  -- R3: the worker's native task existed when the row was raised and was
  -- claimed for dispatch again afterwards under a committed approval.
  with superseded as (
   select e.id, claim.id as evidence_id, claim.created_at as evidence_at, claim.approval_id
   from project_organization_exceptions e
   join project_organization_nodes origin on origin.id=e.origin_id and origin.project_id=e.project_id
    and origin.kind='worker'
   join lateral (
    select ev.id, ev.created_at, a.id as approval_id
    from project_events ev
    join mission_assignments j on j.id::text=ev.data->>'taskId'
    join project_organization_assignments b on b.assignment_id=j.id and b.node_id=e.origin_id
    join agent_tasks t on t.id=j.id
    join benchmark_native_spending_approvals a on a.id::text=ev.data->>'approvalId'
     and a.task_id=j.id and a.project_id=e.project_id
    where ev.project_id=e.project_id and ev.event='developer_native_dispatch_claimed'
     and ev.created_at>e.created_at and j.created_at<=e.created_at
    order by ev.created_at, ev.id limit 1) claim on true
   where e.project_id=p_project and e.status<>'resolved' and e.reason='routine'
  ), closed as (
   update project_organization_exceptions e
   set status='resolved',
    resolution=format('superseded:R3 retried; evidence dispatch claim event %s at %s under approval %s', s.evidence_id,
     to_char(s.evidence_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), s.approval_id)
   from superseded s
   where e.id=s.id and e.status<>'resolved'
   returning e.id, s.evidence_id, s.evidence_at, s.approval_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'rule','R3','evidence',
    jsonb_build_object('kind','dispatch_claim_event','id',evidence_id,'at',evidence_at,'approvalId',approval_id)) order by id),'[]'::jsonb)
   into pass from closed;
  closures := closures || pass;

  -- R4: the owner committed an authorization for the project after the row.
  with superseded as (
   select e.id, answer.kind, answer.ref, answer.at
   from project_organization_exceptions e
   join lateral (
    select x.kind, x.ref, x.at from (
     select 'lifecycle_decision'::text as kind, d.proposal_id::text as ref, d.created_at as at
     from benchmark_lifecycle_decisions d
     join benchmark_lifecycle_proposals o on o.id=d.proposal_id
     where o.project_id=e.project_id and d.decision='approved' and d.owner_id=o.owner_id
      and d.created_at>e.created_at
     union all
     select 'financial_authority_event'::text, ev.id::text, ev.created_at
     from project_events ev
     where ev.project_id=e.project_id and ev.event='organization_financial_authority'
      and ev.created_at>e.created_at
    ) x order by x.at, x.kind, x.ref limit 1) answer on true
   where e.project_id=p_project and e.status<>'resolved' and e.reason in ('resources','authority')
  ), closed as (
   update project_organization_exceptions e
   set status='resolved',
    resolution=format('superseded:R4 owner authorization; evidence %s %s at %s',
     case s.kind when 'lifecycle_decision' then 'approved lifecycle decision on proposal' else 'financial authority event' end,
     s.ref, to_char(s.at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
   from superseded s
   where e.id=s.id and e.status<>'resolved'
   returning e.id, s.kind, s.ref, s.at
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'rule','R4','evidence',
    jsonb_build_object('kind',kind,'id',ref,'at',at)) order by id),'[]'::jsonb)
   into pass from closed;
  closures := closures || pass;

  -- R5: the approved scope hash is granted to the row's origin or below it,
  -- and the grant is provably later than the row: grants carry no time, so
  -- either the hash itself was approved after the row or the granting
  -- management decision was recorded after it.
  with superseded as (
   select e.id, granted.node_id, granted.scope_hash, granted.kind, granted.ref, granted.at
   from project_organization_exceptions e
   join work_projects p on p.id=e.project_id and p.approved_hash is not null and p.approved_hash=p.approval_hash
   join lateral (
    select g.node_id, g.scope_hash, proof.kind, proof.ref, proof.at
    from project_organization_scope_grants g
    join project_organization_nodes holder on holder.id=g.node_id and holder.project_id=e.project_id
    join lateral (
     select x.kind, x.ref, x.at from (
      select 'grant_decision'::text as kind, d.id::text as ref, d.created_at as at
      from project_organization_decisions d
      where d.project_id=e.project_id and d.created_at>e.created_at and jsonb_typeof(d.decision)='array'
       and exists(select 1 from jsonb_array_elements(d.decision) c
        where c->>'action'='grant_scope' and c->>'nodeId'=g.node_id::text)
      union all
      select 'scope_approval_event'::text, ev.id::text, ev.created_at
      from project_events ev
      where ev.project_id=e.project_id and ev.event='approve' and ev.data->>'approval_hash'=p.approved_hash
       and ev.created_at>e.created_at
      union all
      select 'scope_ratification'::text, r.proposal_id::text, r.approved_at
      from project_scope_ratification_approvals r
      where r.project_id=e.project_id and r.scope_hash=p.approved_hash and r.approved_at>e.created_at
     ) x order by x.at, x.kind, x.ref limit 1) proof on true
    where g.scope_hash=p.approved_hash
     and g.node_id in (
      with recursive tree(id) as (
       select e.origin_id
       union all
       select child.id from project_organization_nodes child join tree on child.parent_id=tree.id
      ) select id from tree)
    order by proof.at, g.node_id limit 1) granted on true
   where e.project_id=p_project and e.status<>'resolved' and e.reason='scope'
  ), closed as (
   update project_organization_exceptions e
   set status='resolved',
    resolution=format('superseded:R5 scope granted; evidence scope grant node %s hash %s; %s %s at %s',
     s.node_id, s.scope_hash,
     case s.kind when 'grant_decision' then 'grant decision' when 'scope_approval_event' then 'scope approval event'
      else 'scope ratification' end,
     s.ref, to_char(s.at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
   from superseded s
   where e.id=s.id and e.status<>'resolved'
   returning e.id, s.node_id, s.scope_hash, s.kind, s.ref, s.at
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'rule','R5','evidence',
    jsonb_build_object('kind','scope_grant','nodeId',node_id,'scopeHash',scope_hash,'proof',kind,'id',ref,'at',at)) order by id),'[]'::jsonb)
   into pass from closed;
  closures := closures || pass;

  -- R6: a row that only restates other exceptions of this project is closed
  -- once every exception it quotes is resolved. Repeat until nothing changes
  -- so that chains of such rows close in one run.
  loop
   with quoted as (
    select e.id, array_agg(distinct x.id order by x.id) as cited, bool_and(x.status='resolved') as all_resolved
    from project_organization_exceptions e
    cross join lateral regexp_matches(lower(e.detail),
     '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}','g') as hit(match)
    join project_organization_exceptions x on x.project_id=e.project_id and x.id::text=hit.match[1] and x.id<>e.id
    where e.project_id=p_project and e.status<>'resolved'
     and e.reason not in ('dependency','security','objective')
    group by e.id
   ), closed as (
    update project_organization_exceptions e
    set status='resolved',
     resolution=format('superseded:R6 meta; evidence quoted exceptions all resolved: %s', array_to_string(q.cited, ', '))
    from quoted q
    where e.id=q.id and q.all_resolved and e.status<>'resolved'
    returning e.id, q.cited
   )
   select coalesce(jsonb_agg(jsonb_build_object('id',id,'rule','R6','evidence',
     jsonb_build_object('kind','exceptions','ids',to_jsonb(cited))) order by id),'[]'::jsonb)
    into pass from closed;
   exit when jsonb_array_length(pass)=0;
   closures := closures || pass;
  end loop;

  if jsonb_array_length(closures)>0 then
   insert into project_events(project_id,event,data) values(p_project,'exceptions_superseded',
    jsonb_build_object('count',jsonb_array_length(closures),
     'rules',(select jsonb_object_agg(s.rule,s.n) from (
       select c->>'rule' as rule, count(*) as n from jsonb_array_elements(closures) c group by 1) s),
     'closed',closures,
     'remainingUnresolved',(select count(*) from project_organization_exceptions
       where project_id=p_project and status<>'resolved')));
  end if;
 exception when others then
  -- Exception hygiene must never break scheduling, a dispatch claim, an
  -- assignment commit or an owner decision. On any failure nothing is closed
  -- (the block above is rolled back), which is the conservative outcome.
  raise warning 'project_org_supersede_exceptions(%) closed nothing: % %', p_project, sqlstate, sqlerrm;
  return 0;
 end;
 return jsonb_array_length(closures);
end
$function$;

CREATE OR REPLACE FUNCTION public.project_org_version_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
 if new.organization_version is distinct from old.organization_version then raise exception 'Organization enforcement cannot be disabled';end if;return new;
end $function$;

CREATE OR REPLACE FUNCTION public.project_org_visual_correction_evidence_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF (TG_OP<>'INSERT' AND OLD.event IN('visual_correction_package_accepted','visual_correction_project_accepted'))
  OR (TG_OP<>'DELETE' AND NEW.event IN('visual_correction_package_accepted','visual_correction_project_accepted')) THEN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Visual correction evidence is immutable';END IF;
  IF current_user<>'postgres' THEN RAISE EXCEPTION 'Native visual correction evidence settlement required';END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.project_org_worker_outcome()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n project_organization_nodes; duplicates jsonb;begin
 if new.status is not distinct from old.status or new.status not in ('completed','failed') then return new;end if;
 select x.* into n from project_organization_assignments b join project_organization_nodes x on x.id=b.node_id where b.assignment_id=new.id and x.kind='worker';
 if n.id is not null then
 update project_organization_nodes set decision_needed=true where id=n.parent_id;
 if new.status='failed' then
  with fresh as (
   insert into project_organization_exceptions(project_id,origin_id,owner_id,reason,detail)
   values(n.project_id,n.id,n.parent_id,'routine',coalesce(new.detail,'Worker failed; inspect saved evidence before bounded repair'))
   returning id,project_id,origin_id,reason,detail,created_at
  ), closed as (
   update project_organization_exceptions older
   set status='resolved',
    resolution=format('superseded:R1 duplicate; evidence exception %s at %s',fresh.id,
     to_char(fresh.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
   from fresh
   where older.project_id=fresh.project_id and older.origin_id=fresh.origin_id and older.reason=fresh.reason
    and older.detail=fresh.detail and older.status<>'resolved'
    and (older.created_at,older.id)<(fresh.created_at,fresh.id)
   returning older.id,fresh.id as newest,fresh.created_at as newest_at
  )
  select jsonb_agg(jsonb_build_object('id',closed.id,'rule','R1','evidence',
    jsonb_build_object('kind','exception','id',closed.newest,'at',closed.newest_at)) order by closed.id)
   into duplicates from closed;
  if duplicates is not null then
   insert into project_events(project_id,event,data) values(n.project_id,'exceptions_superseded',
    jsonb_build_object('count',jsonb_array_length(duplicates),
     'rules',jsonb_build_object('R1',jsonb_array_length(duplicates)),'closed',duplicates,
     'remainingUnresolved',(select count(*) from project_organization_exceptions
       where project_id=n.project_id and status<>'resolved')));
  end if;
 else
  perform public.project_org_supersede_exceptions(n.project_id);
 end if;
 end if;return new;
end $function$;

CREATE OR REPLACE FUNCTION public.project_owner_wait_ended_at(p_project uuid)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 select max(coalesce(decision.created_at, offered.expires_at))
 from benchmark_lifecycle_proposals offered
 left join benchmark_lifecycle_decisions decision on decision.proposal_id=offered.id
 where offered.project_id=p_project
  and coalesce(decision.created_at, offered.expires_at)<=now();
$function$;

CREATE OR REPLACE FUNCTION public.project_package_command(p_job uuid, p_lease uuid, c jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n project_organization_nodes;p work_projects;w project_work_packages;x project_organization_nodes;
 package_paths text[];wid uuid;contract jsonb;dep uuid;mid uuid;j mission_assignments;v jsonb;checks jsonb;
begin
 n:=project_org_principal(p_job,p_lease);select * into p from work_projects where id=n.project_id;
 if exists(select 1 from mission_assignments where id=p_job and payload ? 'deterministicPackageCommissioning') then
  declare retained jsonb;
  begin
   retained:=project_org_retained_package_commands(p_job,p_lease);
   if retained is null or retained->'commands' is distinct from jsonb_build_array(CASE WHEN retained->>'operation'='native-package-resource-repair'
    THEN jsonb_set(c,'{resources}',(c->'resources')-'proposalId') ELSE c END) then
    raise exception 'Retained package command or authenticated source changed';end if;
  end;
 end if;

 if n.kind not in ('manager','project_director') then raise exception 'Only the immediate management owner may commission or evaluate execution packages';end if;
 if n.kind='project_director' and c->>'action'='commission_package' and (
  jsonb_typeof(p.spec->'milestones') is distinct from 'array'
  or jsonb_array_length(p.spec->'milestones')<>1
  or (c->>'milestoneIndex')::integer is distinct from 0
  or p.spec->'finalContract' is null or p.spec->'finalContract'='null'::jsonb
  or p.spec->'milestones'->0->'contract' is distinct from p.spec->'finalContract')
 then raise exception 'Direct Project Director package must cover the single approved whole-goal contract';end if;
 if c->>'action'='commission_package' then
 if p.approved_hash is null or p.approved_hash is distinct from p.approval_hash or (not project_provider_mode(p.id) and not exists(select 1 from project_organization_authority where project_id=p.id and autonomous_execution))
 then raise exception 'Original approved scope and autonomous authority required';end if;
 if (c->>'milestoneIndex')::integer<p.milestone_index or (c->>'milestoneIndex')::integer>=jsonb_array_length(p.spec->'milestones')
 or length(coalesce(c->>'objective','')) not between 1 and 8000
 or jsonb_typeof(c->'deliverables') is distinct from 'array' or jsonb_array_length(c->'deliverables')<1
 or jsonb_typeof(c->'interfaces') is distinct from 'array'
 or jsonb_typeof(c->'acceptance') is distinct from 'array' or jsonb_array_length(c->'acceptance')<1
 or exists(select 1 from jsonb_array_elements_text(c->'acceptance') a where length(a)=0)
 or jsonb_typeof(c->'dependencies') is distinct from 'array'
 then raise exception 'Complete approved work package contract required';end if;
 package_paths:=array(select jsonb_array_elements_text(c->'paths'));
 if cardinality(package_paths)=0 or exists(select 1 from unnest(package_paths) path where path is null or path~'(^|/)\.\.?(/|$)' or path~'^/') or not exists(select 1 from project_organization_scope_grants g where g.node_id=n.id and g.scope_hash=p.approved_hash
 and not exists(select 1 from unnest(package_paths) path where not exists(select 1 from unnest(g.paths) prefix where path=prefix or right(prefix,1)='/' and starts_with(path,prefix))))
 then raise exception 'Package exceeds delegated scope';end if;
 -- Workers must be immediate reports, including technical composition/review.
 if (c->>'workerId')=(c->>'reviewerId') or (c->>'writerId')=(c->>'reviewerId') then raise exception 'Independent technical reviewer required';end if;
 foreach wid in array array[(c->>'workerId')::uuid,(c->>'writerId')::uuid,(c->>'reviewerId')::uuid] loop
 select * into x from project_organization_nodes where id=wid and project_id=p.id and parent_id=n.id and kind='worker' and status in ('active','accepted');
 if x.id is null or x.deadline<(c->>'deadline')::timestamptz or (wid=(c->>'workerId')::uuid and not 'development'=any(x.tools))
 or (wid in ((c->>'writerId')::uuid,(c->>'reviewerId')::uuid) and not 'analysis'=any(x.tools)) then raise exception 'Package requires immediately delegated capable workers';end if;
 if wid=(c->>'workerId')::uuid and not exists(select 1 from project_organization_scope_grants g where g.node_id=x.id and g.scope_hash=p.approved_hash
 and not exists(select 1 from unnest(package_paths) path where not exists(select 1 from unnest(g.paths) prefix where path=prefix or right(prefix,1)='/' and starts_with(path,prefix)))) then raise exception 'Package exceeds worker scope';end if;
 end loop;
 if n.kind='project_director' and (
  (select count(*) from project_organization_nodes where project_id=p.id and parent_id is not null)<>2
  or c->>'writerId' is distinct from c->>'workerId'
  or exists(select 1 from project_organization_nodes where project_id=p.id and kind='manager')
  or exists(select 1 from project_organization_nodes where id=(c->>'reviewerId')::uuid and 'development'=any(tools)))
 then raise exception 'Direct Project Director package requires exactly its developer/composer and an analysis-only independent reviewer';end if;
 if (not project_provider_mode(p.id) and (c->>'tokens' is null or c->>'ceilingMicrousd' is null or (c->>'tokens')::bigint<=60000 or (c->>'tokens')::bigint+coalesce((select sum(token_limit) from project_work_packages where manager_id=n.id),0)>n.token_limit
 or (c->>'ceilingMicrousd')::numeric<=0 or (c->>'ceilingMicrousd')::numeric>(select ceiling_microusd from project_organization_authority where project_id=p.id)))
 or (c->>'deadline')::timestamptz>least(n.deadline,p.deadline) or (c->>'deadline')::timestamptz<=now()
 or (c->>'maxAttempts')::integer not between 1 and p.max_cycles then raise exception 'Package resources exceed delegated authority';end if;
 contract:=jsonb_build_object('objective',c->'objective','deliverables',c->'deliverables','interfaces',c->'interfaces','acceptance',c->'acceptance',
 'milestone',p.spec->'milestones'->(c->>'milestoneIndex')::integer,'paths',c->'paths','dependencies',c->'dependencies',
 'tokens',c->'tokens','ceilingMicrousd',c->'ceilingMicrousd','deadline',c->'deadline','maxAttempts',c->'maxAttempts');
 insert into project_work_packages(project_id,manager_id,worker_id,writer_id,reviewer_id,milestone_index,scope_hash,contract,contract_hash,paths,token_limit,ceiling_microusd,deadline,max_attempts,commissioned_by)
 values(p.id,n.id,(c->>'workerId')::uuid,(c->>'writerId')::uuid,(c->>'reviewerId')::uuid,(c->>'milestoneIndex')::integer,p.approved_hash,contract,
 encode(sha256(convert_to(project_canonical(contract),'UTF8')),'hex'),package_paths,case when not project_provider_mode(p.id) then (c->>'tokens')::bigint end,case when not project_provider_mode(p.id) then (c->>'ceilingMicrousd')::numeric end,(c->>'deadline')::timestamptz,(c->>'maxAttempts')::integer,p_job) returning * into w;
 perform project_smart_contract(p_job,p_lease,w.worker_id,'development',c->'tasks'->'development',w.id);
 perform project_smart_contract(p_job,p_lease,w.writer_id,'compose',c->'tasks'->'compose',w.id);
 perform project_smart_contract(p_job,p_lease,w.reviewer_id,'review',c->'tasks'->'review',w.id);
 for dep in select value::uuid from jsonb_array_elements_text(c->'dependencies') loop
 if not exists(select 1 from project_work_packages where id=dep and project_id=p.id and scope_hash=p.approved_hash and milestone_index<w.milestone_index) then raise exception 'Package dependency must precede its consumer within the approved project';end if;
 insert into project_work_package_dependencies values(w.id,dep);
 end loop;
 else
 select * into w from project_work_packages where id=(c->>'packageId')::uuid and manager_id=n.id and project_id=p.id and scope_hash=p.approved_hash for update;
 if w.id is null or not exists(select 1 from project_organization_nodes where id=w.worker_id and parent_id=n.id) then raise exception 'Immediate package ownership required';end if;
 select mission_id into mid from project_work_package_attempts where package_id=w.id order by attempt desc limit 1;
 select * into j from mission_assignments where mission_id=mid and role='development';
 if c->>'action'='evaluate_package' then
 if w.status<>'review' or (c->>'assignmentId')::uuid is distinct from j.id then raise exception 'Current package attempt evidence required';end if;
 if c->>'accepted'='false' then
 if jsonb_typeof(c->'findings') is distinct from 'array' or jsonb_array_length(c->'findings')<1 then raise exception 'Rejection requires actionable findings';end if;
 update project_work_packages set status='rejected',findings=c->'findings',evidence=jsonb_build_object('assignmentId',j.id,'result',j.result,'decisionAssignment',p_job) where id=w.id;
 else
 v:=j.result->'verification';checks:=c->'checks';
 if c->>'accepted' is distinct from 'true' or (not project_provider_mode(p.id) and ((project_package_usage(w.id)->>'tokens')::bigint>w.token_limit or (project_package_usage(w.id)->>'cost')::numeric>w.ceiling_microusd)) or j.status<>'completed' or not exists(select 1 from agent_missions where id=mid and status='completed')
 or (not project_provider_mode(p.id) and (exists(select 1 from mission_calls call join mission_assignments job on job.id=call.job_id where job.mission_id=mid and (call.status<>'completed' or call.actual_tokens is null))
 or exists(select 1 from benchmark_budget_calls call join benchmark_budget_accounts acct on acct.id=call.account_id join mission_assignments job on job.id=acct.developer_task_id where job.mission_id=mid and call.state<>'settled')))
 or v->>'testedHeadSha'!~'^[a-f0-9]{40}$' or v->>'testedHeadSha' is null or v->>'testedHeadSha' is distinct from v->>'reviewedHeadSha' or v->>'testedHeadSha' is distinct from v->>'observedHeadSha'
 or v->'projectAcceptance'->>'passed' is distinct from 'true' or v->'projectAcceptance'->>'headSha' is distinct from v->>'testedHeadSha'
 or v->'projectAcceptance'->>'projectId' is distinct from p.id::text
 or v->'projectAcceptance'->>'contractHash' is distinct from (select binding->>'contractHash' from project_runs where mission_id=mid)
 or v->'packageDelta'->>'baseSha' is distinct from (select base_sha from project_work_package_attempts where mission_id=mid)
 or v->'packageDelta'->>'headSha' is distinct from v->>'testedHeadSha'
 or jsonb_typeof(v->'packageDelta'->'changedFiles') is distinct from 'array' or jsonb_array_length(v->'packageDelta'->'changedFiles')<1
 or exists(select 1 from jsonb_array_elements(v->'packageDelta'->'changedFiles') f where not exists(select 1 from unnest(w.paths) prefix where f->>'path'=prefix or right(prefix,1)='/' and starts_with(f->>'path',prefix)))
 or jsonb_typeof(v->'projectAcceptance'->'checks') is distinct from 'array'
 or jsonb_array_length(v->'projectAcceptance'->'checks')<>jsonb_array_length(w.contract->'milestone'->'contract'->'scenarios')
 or exists(select 1 from jsonb_array_elements(v->'projectAcceptance'->'checks') with ordinality ck(v,i) where ck.v->>'passed' is distinct from 'true' or ck.v->>'name' is distinct from w.contract->'milestone'->'contract'->'scenarios'->(ck.i::int-1)->>'name')
 or jsonb_typeof(checks) is distinct from 'array' or jsonb_array_length(checks)<>jsonb_array_length(w.contract->'acceptance')
 or exists(select 1 from jsonb_array_elements_text(w.contract->'acceptance') criterion where not exists(select 1 from jsonb_array_elements(checks) ck where ck->>'criterion'=criterion and ck->>'passed'='true' and ck->>'assignmentId'=j.id::text and length(coalesce(ck->>'evaluation',''))>0))
 then raise exception 'Verified original package acceptance required';end if;
 update project_work_packages set status='accepted',evidence=jsonb_build_object('assignmentId',j.id,'result',j.result,'checks',checks,'head',v->>'testedHeadSha','decisionAssignment',p_job,'contractHash',w.contract_hash) where id=w.id;
 end if;
 elsif c->>'action'='repair_package' then
 IF c ? 'resources' THEN PERFORM project_org_repair_native_package(p_job,p_lease,c);RETURN;END IF;

 if w.status<>'rejected' or (not project_provider_mode(p.id) and ((project_package_usage(w.id)->>'tokens')::bigint>=w.token_limit or (project_package_usage(w.id)->>'cost')::numeric>=w.ceiling_microusd)) or w.deadline<=now() or (select count(*) from project_work_package_attempts where package_id=w.id)>=project_org_package_completion_limit(p.id,'developmentAttempts',w.max_attempts) or p.cycles>=p.max_cycles
 then raise exception 'Bounded package repair unavailable';end if;
 if not project_provider_mode(p.id) and exists(select 1 from benchmark_budget_calls call join benchmark_budget_accounts a on a.id=call.account_id join mission_assignments job on job.id=a.developer_task_id where job.mission_id=mid and call.state<>'settled')
 then raise exception 'Unsettled package exposure prevents repair';end if;
 update project_work_packages set status='repair' where id=w.id;
 else raise exception 'Unknown package command';end if;
 end if;
end $function$;

CREATE OR REPLACE FUNCTION public.project_package_usage(p_package uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
 select jsonb_build_object('tokens',coalesce(sum(tokens),0),'cost',coalesce(sum(cost),0)) from (
 select greatest(c.reserved_tokens,coalesce(c.actual_tokens,0)) tokens,c.organization_exposure_microusd cost
 from mission_calls c join mission_assignments j on j.id=c.job_id join project_work_package_attempts a on a.mission_id=j.mission_id where a.package_id=p_package
 union all
 select greatest(c.reserved_tokens,coalesce(c.actual_tokens,0)),e.exposure_microusd
 from benchmark_budget_calls c join benchmark_budget_accounts b on b.id=c.account_id join mission_assignments j on j.id=b.developer_task_id
 join project_work_package_attempts a on a.mission_id=j.mission_id left join benchmark_dollar_exposures e on e.call_id=c.id
 where a.package_id=p_package and c.legacy_mission_call_id is null) charges;
$function$;

CREATE OR REPLACE FUNCTION public.project_provider_continued(p_project uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 select exists(select 1 from project_provider_execution a
 join project_organization_decisions d on d.id=a.continuation_decision_id and d.project_id=a.project_id
 join project_organization_nodes n on n.id=d.node_id and n.project_id=a.project_id and n.kind='project_director' and n.parent_id is null
 join mission_assignments j on j.id=d.assignment_id and j.status='completed'
 join agent_missions m on m.id=j.mission_id and m.project_id=a.project_id and m.status='completed'
 left join project_director_recoveries r on r.project_id=a.project_id and r.owner_id=a.owner_id
 left join project_execution_windows w on w.id=a.window_id and w.project_id=a.project_id and w.owner_id=a.owner_id
  and w.decision_id=d.id and (w.release_sha=a.continuation_release_sha or (project_org_scoped_retry_release(w.id,a.continuation_release_sha) or (project_org_management_resume_release(w.id,a.continuation_release_sha) or project_org_blocked_owner_release(w.id,a.continuation_release_sha)))) and w.cutoff=a.deadline
 where a.project_id=p_project and a.continued_at is not null and a.continuation_release_sha ~ '^[0-9a-f]{40}$'
 and ((r.project_id is not null and d.assignment_id=r.assignment_id) or w.id is not null)
 and (a.window_id is null or w.id is not null));
$function$;

CREATE OR REPLACE FUNCTION public.project_provider_continued_assignment(p_job uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 select exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id
 join project_provider_execution a on a.project_id=m.project_id
 left join project_director_recoveries r on r.project_id=a.project_id
 where j.id=p_job and j.id is distinct from r.assignment_id and m.project_evidence->>'providerContinuationDecision'=a.continuation_decision_id::text
 and m.project_evidence->>'providerContinuationRelease'=a.continuation_release_sha
 and (case when m.id='b7c2e557-83e1-41cb-b174-bdb0d77d12e5'::uuid
  and exists(select 1 from project_retest_future_window_receipts new_window where new_window.project_id=a.project_id)
  then j.id='85e229aa-e571-43ef-9d4a-5cb64f4efcd1'::uuid
   and public.project_org_retest_renewed_assignment(m.id,j.id)
  else ((m.project_evidence->>'providerContinuationWindow') is not distinct from a.window_id::text
   or public.project_org_retest_renewed_assignment(m.id,j.id)
   or (j.id='bd8de51d-0195-4c5f-9c88-9dc39e228636'::uuid
     and m.id='18819669-d4cf-4010-a455-19f5bcbf93cb'::uuid
     and public.project_org_bounded_recovery_window_valid(a.project_id))) end)
  and public.project_provider_continued(a.project_id));
$function$;

CREATE OR REPLACE FUNCTION public.project_provider_mode(p_project uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
 select exists(select 1 from project_provider_execution where project_id=p_project)
$function$;

CREATE OR REPLACE FUNCTION public.project_provider_request_pending(p_project uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
 select exists(select 1 from project_provider_requests where project_id=p_project and resolved_at is null)
$function$;

CREATE OR REPLACE FUNCTION public.project_provider_scope_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare a project_provider_execution; c jsonb;
begin
 select * into a from project_provider_execution where project_id=new.id;
 if not found then return new;end if;
 if new.deadline is distinct from a.deadline or new.repository_id is distinct from old.repository_id
 or encode(sha256(convert_to(new.objective||new.clarifications,'UTF8')),'hex') is distinct from a.objective_hash
 or (new.approved_hash is not null and new.approved_hash is distinct from a.approved_scope)
 then raise exception 'Trial objective, repository, deadline and owner-approved scope are immutable';end if;
 if new.spec is not null and new.spec is distinct from old.spec then
  if exists(select 1 from jsonb_array_elements_text(new.spec->'allowedPaths') path
    where path !~ '^(app|lib|tests)/milestone-3-tic-tac-toe/([a-zA-Z0-9_./-]+)?$'
      or path ~ '(^|/)\.\.?(/|$)')
  or jsonb_array_length(new.spec->'milestones')<>1 then
   raise exception 'Trial requires one coding milestone in the isolated tic-tac-toe paths';
  end if;
  for c in select value->'contract' from jsonb_array_elements(new.spec->'milestones') union all select new.spec->'finalContract' loop
   if c->>'path' is distinct from '/milestone-3-tic-tac-toe'
   or exists(select 1 from jsonb_array_elements(c->'scenarios') s cross join lateral jsonb_array_elements(s->'steps') step
     where step->>'action'='goto' and step->>'path' is distinct from '/milestone-3-tic-tac-toe')
   then raise exception 'Trial browser checks must target the isolated tic-tac-toe route';end if;
  end loop;
 end if;
 return new;
end $function$;

CREATE OR REPLACE FUNCTION public.project_restore_mission_window(p_project uuid, p_mission uuid, p_stopped timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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

CREATE OR REPLACE FUNCTION public.project_review_settlement_consumption_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE protected_events text[]:=array['development_review_settlement_consumed','single_package_development_completed','single_package_project_accepted'];
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.event=ANY(protected_events) AND current_user<>'postgres' THEN
   RAISE EXCEPTION 'Retained review consumption requires its authenticated definer';
  END IF;
  RETURN NEW;
 END IF;
 IF OLD.event=ANY(protected_events) OR (TG_OP='UPDATE' AND NEW.event=ANY(protected_events))
 THEN RAISE EXCEPTION 'Retained review consumption history is append-only'; END IF;
 RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END $function$;

CREATE OR REPLACE FUNCTION public.project_smart_admit(p_job uuid, p_tokens bigint DEFAULT 0)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare j mission_assignments;m agent_missions;p work_projects;c project_worker_contracts;w project_organization_nodes;a managed_agents;used bigint;begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into j from mission_assignments where id=p_job;select * into m from agent_missions where id=j.mission_id;
 select * into p from work_projects where id=m.project_id;
 if p.id is null or p.organization_version<>1 or m.project_kind='management' then return;end if;
 select x.* into c from project_worker_contracts x where x.id=(select contract_id from project_worker_admissions where assignment_id=j.id);
 if c.id is null then
 if j.payload ?| array['development_input','reviewModelCheckpoint'] then raise exception 'Preseeded SMART execution metadata is forbidden';end if;
 if m.project_kind='development' and j.job_key in ('revision','review_again')
   and exists(select 1 from public.project_delivery_revision_jobs(m.id) z where z.assignment_id=j.id) then
  select x.* into c from project_worker_contracts x
   join public.project_delivery_revision_jobs(m.id) z on z.assignment_id=x.target_assignment
    and z.project_id=x.project_id and z.manager_id=x.manager_id and z.worker_id=x.worker_id
   join project_organization_decisions d on d.assignment_id=x.decision_assignment
    and d.project_id=x.project_id and d.node_id=x.manager_id
   join mission_assignments decision_job on decision_job.id=d.assignment_id
   join agent_missions manager on manager.id=decision_job.mission_id and manager.project_id=p.id
    and manager.project_kind='management' and manager.project_evidence->>'previousMissionId'=m.id::text
   where x.target_assignment=j.id and x.project_id=p.id and x.role=j.role
    and x.max_assignments=1 and x.token_limit=30000 and x.package_id is null and x.work_id is null
    and exists(select 1 from jsonb_array_elements(d.decision) cmd where cmd->>'action'='authorize_assignment'
     and cmd->>'assignmentId'=j.id::text and cmd->'smart'=x.contract);
 else
 select x.* into c from project_worker_contracts x left join project_work_package_attempts t on t.package_id=x.package_id
 left join project_organization_work ow on ow.id=x.work_id where x.role=j.role and (t.mission_id=m.id or ow.mission_id=m.id or x.target_assignment=j.id or (m.project_kind='assessment' and j.role in('compose','review') and exists(select 1 from project_package_checkpoint_continuations r where r.project_id=p.id and r.package_id=x.package_id and m.project_evidence->>'checkpointRecoveryAuthorizationId'=r.authorization_id::text and project_org_package_execution_assignment(j.id))));
 end if;
 if c.id is null then raise exception 'Immediate manager SMART admission required before worker execution';end if;
 if (select count(*) from project_worker_admissions where contract_id=c.id)>=(case when c.package_id=(select s.package_id from project_package_completion_receipts s where s.project_id=p.id) then project_org_package_completion_limit(p.id,'developmentAttempts',c.max_assignments) else c.max_assignments end) then raise exception 'SMART assignment capacity exhausted';end if;
 if (case when j.role='development' then 'development' when j.role in ('plan','compose','review','revise') then 'analysis' else case when j.payload->>'capability'='writing' then 'analysis' else j.payload->>'capability' end end) is distinct from (case when c.role='development' then 'development' when c.role in ('plan','compose','review','revise') then 'analysis' else case when c.contract->>'capability'='writing' then 'analysis' else c.contract->>'capability' end end) then raise exception 'SMART runtime capability mismatch';end if;
 if j.instruction is distinct from c.contract->>'instruction' then raise exception 'Worker instruction differs from SMART contract';end if;
 insert into project_worker_admissions values(j.id,c.id,project_smart_fingerprint(j),now());
 end if;
 select * into w from project_organization_nodes where id=c.worker_id;select * into a from managed_agents where id=w.agent_id;
 if not coalesce((case when j.role='development' then 'development' when j.role in ('plan','compose','review','revise') then 'analysis' when j.payload->>'capability'='writing' then 'analysis' else j.payload->>'capability' end)=any(w.tools),false) then raise exception 'Current delegated worker capability required';end if;
 if c.project_id is distinct from p.id or w.agent_id is distinct from j.agent_id or w.kind<>'worker' or w.parent_id is distinct from c.manager_id
 or w.status not in ('active','accepted') or c.scope_hash is distinct from p.approved_hash
 or c.agent_version is distinct from a.version
 or ((c.deadline<=now() or w.deadline<=now()) and not (project_org_accepted_assessment_assignment(j.id) or project_org_package_visual_correction_assignment(j.id)))
 or (c.contract->'estimate'->>'seconds')::bigint>extract(epoch from
  (case when (project_org_accepted_assessment_assignment(j.id) or project_org_package_visual_correction_assignment(j.id)) then least(m.deadline,p.deadline) else least(c.deadline,w.deadline,p.deadline) end)-now())
 or c.parent_hash is distinct from (select encode(sha256(convert_to(objective,'UTF8')),'hex') from project_organization_nodes where id=c.manager_id and kind in ('manager','project_director') and status in ('active','accepted'))
 or (select fingerprint from project_worker_admissions where assignment_id=j.id) is distinct from project_smart_fingerprint(j)
 then raise exception 'SMART authority changed or expired';end if;
 if project_provider_mode(p.id) then return;end if;
 select coalesce(sum(tokens),0) into used from (
 select case when mc.status='completed' and mc.actual_tokens=0 then 0 else greatest(mc.reserved_tokens,coalesce(mc.actual_tokens,0)) end tokens from mission_calls mc join project_worker_admissions b on b.assignment_id=mc.job_id where b.contract_id=c.id
 union all select greatest(bc.reserved_tokens,coalesce(bc.actual_tokens,0)) from benchmark_budget_calls bc join benchmark_budget_accounts ba on ba.id=bc.account_id join project_worker_admissions b on b.assignment_id=ba.developer_task_id where b.contract_id=c.id and bc.legacy_mission_call_id is null) usage;
 if used+p_tokens>c.token_limit then raise exception 'SMART cumulative token authority exhausted';end if;
end $function$;

CREATE OR REPLACE FUNCTION public.project_smart_assignment_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
 if tg_op='UPDATE' and exists(select 1 from project_worker_admissions where assignment_id=old.id) and project_smart_fingerprint(new) is distinct from project_smart_fingerprint(old) then raise exception 'Admitted SMART assignment is immutable';end if;
 if new.status='running' and (tg_op='INSERT' or old.status is distinct from new.status or old.lease is distinct from new.lease) then perform project_smart_admit(new.id);end if;
 return new;
end $function$;

CREATE OR REPLACE FUNCTION public.project_smart_call_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare job uuid;begin
 if tg_table_name='mission_calls' then job:=new.job_id;
 else select developer_task_id into job from benchmark_budget_accounts where id=new.account_id;
 -- Linked native reservations are already charged by mission admission.
 if new.legacy_mission_call_id is not null then select job_id into job from mission_calls where id=new.legacy_mission_call_id;perform project_smart_admit(job);return new;end if;
 end if;
 perform project_smart_admit(job,new.reserved_tokens);return new;
end $function$;

CREATE OR REPLACE FUNCTION public.project_smart_contract(p_job uuid, p_lease uuid, p_worker uuid, p_role text, c jsonb, p_package uuid DEFAULT NULL::uuid, p_work uuid DEFAULT NULL::uuid, p_target uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n project_organization_nodes;w project_organization_nodes;p work_projects;a managed_agents;v uuid;
 existing project_worker_contracts; amendment boolean:=false; expected_hash text; target mission_assignments; target_mission agent_missions; budget bigint;seconds bigint;context_chars bigint;paths text[];capability text;pkg project_work_packages;
begin
 n:=project_org_principal(p_job,p_lease);select * into p from work_projects where id=n.project_id;
 select * into w from project_organization_nodes where id=p_worker and parent_id=n.id and kind='worker';
 if n.kind not in ('manager','project_director') or w.id is null then raise exception 'SMART requires the immediate management owner';end if;

 -- project_org_principal has acquired the shared mission-state transaction
 -- lock and authenticated the current management lease. Reconcile before
 -- activation or additive allocation: replay is not a new reservation.
 if num_nonnulls(p_package,p_work,p_target)<>1 then
  raise exception 'Exactly one SMART execution binding required';
 end if;
 select * into existing from project_worker_contracts x
 where (p_target is not null and x.target_assignment=p_target)
    or (p_package is not null and x.package_id=p_package and x.role=p_role)
    or (p_work is not null and x.work_id=p_work and x.role=p_role)
 for update;

 expected_hash:=c->>'previousContractHash';c:=c-'previousContractHash';
 if expected_hash is not null then
  select * into target from mission_assignments where id=p_target for update;
  select * into target_mission from agent_missions where id=target.mission_id for update;
  if not coalesce((existing.id is not null and not project_provider_mode(p.id)
   and p_package is null and p_work is null and p_target is not null
   and p_role in ('plan','work','compose','review','revise')
   and expected_hash=encode(sha256(convert_to(project_canonical(existing.contract),'UTF8')),'hex')
   and ((c-'tokens'-'deadline')#-'{estimate,tokens}')=((existing.contract-'tokens'-'deadline')#-'{estimate,tokens}')
   and c is distinct from existing.contract
   and target.status in ('queued','failed','awaiting_approval') and target.lease is null and target.lease_until is null
   and target.result is null),false) then
   -- Failed admission retains its diagnostic result; only an exact local
   -- pre-dispatch rejection, with no provider ledger entry, is amendable.
   if not coalesce((existing.id is not null and not project_provider_mode(p.id)
    and p_package is null and p_work is null and p_target is not null
    and (p_role='work' or project_worker_request_correction(target.id) is not null) and target.status='failed' and target.lease is null and target.lease_until is null
    and expected_hash=encode(sha256(convert_to(project_canonical(existing.contract),'UTF8')),'hex')
    and ((c-'tokens'-'deadline')#-'{estimate,tokens}')=((existing.contract-'tokens'-'deadline')#-'{estimate,tokens}')
    and c is distinct from existing.contract
    and (project_worker_request_correction(target.id) is not null or target.detail in ('Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Verified authorized management model and pricing required"}',
     'Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"SMART cumulative token authority exhausted"}'))
    and target.result->>'detail'=target.detail),false) then raise exception 'Resource amendment requires unchanged unexecuted assignment and exact prior contract';end if;
  end if;
  if target_mission.project_id is distinct from p.id or target_mission.project_kind not in ('research','specification','assessment')
   or target_mission.project_kind is distinct from p.phase
   or target_mission.status not in ('running','blocked')
   or not exists(select 1 from agent_missions manager where manager.id=p.active_mission_id and manager.project_kind='management'
    and manager.project_evidence->>'previousMissionId'=target_mission.id::text)
   or (exists(select 1 from mission_calls where job_id=target.id) and project_worker_request_correction(target.id) is null)
   or exists(select 1 from agent_tasks where id=target.id)
   or project_provider_request_pending(p.id)
   or exists(select 1 from mission_assignments j where j.mission_id=target_mission.id and (j.lease is not null or j.lease_until is not null or j.status in ('running','waiting_external')))
   or coalesce(c->>'tokens','')!~'^[1-9][0-9]{0,8}$'
   or coalesce(c#>>'{estimate,tokens}','')!~'^[1-9][0-9]{0,8}$'
   or (c->>'tokens')::bigint<existing.token_limit
   or (c#>>'{estimate,tokens}')::bigint*existing.max_assignments>(c->>'tokens')::bigint
   or nullif(c->>'deadline','') is null or (c->>'deadline')::timestamptz<=now()
   or (c->>'deadline')::timestamptz<existing.deadline
   or (c->>'deadline')::timestamptz>least(p.deadline,n.deadline,w.deadline)
   or (c#>>'{estimate,seconds}')::bigint*existing.max_assignments>extract(epoch from (c->>'deadline')::timestamptz-now())
   or (c->>'tokens')::bigint+coalesce((select sum(token_limit) from project_worker_contracts where worker_id=w.id and id<>existing.id),0)>w.token_limit
   or project_worker_unspent_commitments(w.id,existing.id,(c->>'tokens')::bigint)>project_org_remaining_tokens(w.id)
   or (c->>'capability'='research' and (c->>'tokens')::bigint<=11000)
  then raise exception 'Resource amendment exceeds existing authority or has execution evidence';end if;
  amendment:=true;
 end if;
 if existing.id is not null then
  select * into a from managed_agents where id=w.agent_id;
  capability:=case when p_role='development' then 'development' when p_role in ('compose','review','revise') then 'analysis' else case when c->>'capability'='writing' then 'analysis' else c->>'capability' end end;
  if existing.project_id is distinct from p.id
   or existing.manager_id is distinct from n.id
   or existing.worker_id is distinct from w.id
   or existing.package_id is distinct from p_package
   or existing.work_id is distinct from p_work
   or existing.target_assignment is distinct from p_target
   or existing.role is distinct from p_role
   or (not amendment and existing.contract is distinct from c)
   or existing.scope_hash is distinct from p.approved_hash
   or existing.parent_hash is distinct from encode(sha256(convert_to(n.objective,'UTF8')),'hex')
   or existing.agent_version is distinct from a.version
   or a.archived or w.deadline<=now() or (not amendment and existing.deadline<=now())
   or existing.deadline>least(w.deadline,n.deadline,p.deadline)
   or capability is null or not capability=any(w.tools)
   or p_target is not null and not exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id
    where j.id=p_target and j.agent_id=w.agent_id and m.project_id=p.id and j.role=p_role and j.instruction=existing.contract->>'instruction')
   or p_work is not null and not exists(select 1 from project_organization_work ow
    where ow.id=p_work and ow.node_id=w.id and ow.capability=c->>'capability')
   or p_package is not null and not exists(select 1 from project_work_packages package
    where package.id=p_package and package.manager_id=n.id and existing.deadline<=package.deadline
     and existing.max_assignments<=package.max_attempts
     and not exists(select 1 from jsonb_array_elements_text(existing.contract->'paths') path
      where not exists(select 1 from unnest(package.paths) prefix where path=prefix or right(prefix,1)='/' and starts_with(path,prefix))))
   or exists(select 1 from jsonb_array_elements_text(existing.contract->'paths') path
    where not exists(select 1 from unnest(coalesce((select g.paths from project_organization_scope_grants g where g.node_id=w.id and g.scope_hash=p.approved_hash),w.scope_paths)) prefix
     where path=prefix or right(prefix,1)='/' and starts_with(path,prefix))) then
   raise exception using errcode='22023',message='Existing SMART contract conflicts with requested commissioning',
    detail='Retained contract '||existing.id::text||'; conflicting commissioning was rejected. Inspect the retained authority before issuing a separately authorized assignment decision. No authority or history was overwritten.';
  end if;

  if amendment then
   insert into project_events(project_id,event,data) values(p.id,'worker_resource_amended',jsonb_build_object(
    'assignmentId',p_target,'decisionAssignmentId',p_job,'priorContract',to_jsonb(existing),'contract',c,
    'priorAssignment',to_jsonb(target),'priorMission',to_jsonb(target_mission),'paidInference',0));
   update project_worker_contracts set contract=c,token_limit=(c->>'tokens')::bigint,deadline=(c->>'deadline')::timestamptz,
    decision_assignment=p_job where id=existing.id;
   -- The immutable instruction/fingerprint, attempts, admission and result stay.
   update mission_assignments set status='queued',available_at=now() where id=p_target;
   update agent_missions set status='running',deadline=greatest(deadline,(c->>'deadline')::timestamptz),updated_at=now()
    where id=target_mission.id;
  end if;
  return existing.id;
 end if;
 update project_organization_nodes set status='active',evidence=null where id in (with recursive ancestors(id,parent_id) as(select w.id,w.parent_id union all select x.id,x.parent_id from project_organization_nodes x join ancestors t on x.id=t.parent_id) select id from ancestors);
 select * into a from managed_agents where id=w.agent_id;
 capability:=case when p_role='development' then 'development' when p_role in ('compose','review','revise') then 'analysis' else case when c->>'capability'='writing' then 'analysis' else c->>'capability' end end;
 if c is null or jsonb_typeof(c) is distinct from 'object'
 or length(trim(coalesce(c->>'objective',''))) not between 1 and 2000
 or length(trim(coalesce(c->>'deliverable',''))) not between 1 and 500
 or length(trim(coalesce(c->>'instruction',''))) not between 1 and 5000
 or c->>'objective' in (p.objective,n.objective)
 or c->>'parentObjective' is distinct from n.objective
 or jsonb_typeof(c->'acceptance') is distinct from 'array' or jsonb_array_length(c->'acceptance')<1
 or exists(select 1 from jsonb_array_elements(c->'acceptance') x where length(trim(coalesce(x->>'criterion','')))=0 or length(trim(coalesce(x->>'evidence','')))=0)
 or jsonb_typeof(c->'inventory') is distinct from 'array' or jsonb_array_length(c->'inventory')<1
 or exists(select 1 from jsonb_array_elements(c->'inventory') x where length(trim(coalesce(x->>'item','')))=0 or coalesce(x->>'contextChars','')!~'^[0-9]{1,7}$')
 or c->'estimate'->>'basis' is distinct from 'declared_inventory'
 or length(trim(coalesce(c->'estimate'->>'rationale','')))=0 or length(trim(coalesce(c->'estimate'->>'uncertainty','')))=0
 or coalesce(c->'estimate'->>'tokens','')!~'^[1-9][0-9]{0,8}$' or coalesce(c->'estimate'->>'seconds','')!~'^[1-9][0-9]{0,6}$'
 or coalesce(c->>'tokens','')!~'^[1-9][0-9]{0,8}$' or coalesce(c->>'maxAssignments','')!~'^[1-9][0-9]{0,3}$'
 or c->>'deadline' is null or capability is null or not capability=any(w.tools)
 then raise exception 'Specific measurable single-worker SMART contract and traceable sizing estimate required';end if;
 budget:=(c->>'tokens')::bigint;seconds:=(c->'estimate'->>'seconds')::bigint;
 context_chars:=length(c::text)+(select coalesce(sum((x->>'contextChars')::bigint),0) from jsonb_array_elements(c->'inventory') x);

 if context_chars>(case when p_package is not null and p_target is null and p_work is null
  and not project_provider_mode(p.id) and p.phase='development' and p.status='running' and p.deadline>now()
  and p.approved_hash is not null and p.approved_hash=p.approval_hash
  and p_role in ('compose','review')
  and exists(select 1 from project_work_packages package where package.id=p_package and package.project_id=p.id
   and package.manager_id=n.id and package.scope_hash=p.approved_hash and package.commissioned_by=p_job
   and package.deadline<=p.deadline and package.deadline>now() and package.status='queued'
   and package.milestone_index=p.milestone_index
   and package.contract->'milestone'=p.spec->'milestones'->package.milestone_index
   and ((p_role='compose' and package.writer_id=w.id and capability='analysis')
    or (p_role='review' and package.reviewer_id=w.id and package.reviewer_id<>package.worker_id
     and package.reviewer_id<>package.writer_id and capability in ('analysis','repository_review'))))
  then case when p_role='review' and p.profile='game' and jsonb_typeof(p.spec->'game')='object' then 96000 else 48000 end
  when p_target is not null and p_package is null and p_work is null
  and p.status='running' and p.deadline>now()
  and exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id
   where j.id=p_target and j.agent_id=w.agent_id and j.role=p_role
    and m.project_id=p.id
    and exists(select 1 from mission_assignments manager_job join agent_missions manager_mission on manager_mission.id=manager_job.mission_id
     where manager_job.id=p_job and manager_mission.id=p.active_mission_id
      and manager_mission.project_kind='management' and manager_mission.project_id=p.id
      and manager_mission.project_evidence->>'previousMissionId'=m.id::text)
    and m.project_kind=p.phase and m.project_kind in ('research','specification','assessment')
    and m.status='running' and m.deadline>now() and j.status in ('queued','awaiting_approval')
    and j.lease is null and j.lease_until is null
    and exists(select 1 from project_organization_assignments binding where binding.assignment_id=j.id
     and binding.node_id=w.id and binding.contract_hash=encode(sha256(convert_to(project_canonical(w.acceptance),'UTF8')),'hex'))
    and not exists(select 1 from project_worker_admissions admission where admission.assignment_id=j.id)
    and (j.role in ('plan','compose','review','revise') and capability='analysis'
      or j.role='work' and j.payload->>'capability' in ('analysis','research','writing','repository_review')
       and capability=case when j.payload->>'capability'='writing' then 'analysis' else j.payload->>'capability' end)
    and not j.payload ?| array['development_input','reviewModelCheckpoint']
    and exists(select 1 from jsonb_array_elements(m.team) member where member->>'id'=w.agent_id::text
      and (member->>'version')::integer=a.version))
  then 48000
  when p_target is not null and p_package is null and p_work is null and capability='analysis'
   and exists(select 1 from mission_assignments j
    cross join lateral public.project_delivery_revision_jobs(j.mission_id) x
    where j.id=p_target and x.assignment_id=j.id and j.role=p_role and j.instruction=c->>'instruction'
     and x.project_id=p.id and x.manager_id=n.id and x.worker_id=w.id
     and j.status='queued' and j.lease is null and j.lease_until is null
     and exists(select 1 from agent_missions m, jsonb_array_elements(m.team) member
      where m.id=j.mission_id and member->>'id'=j.agent_id::text and (member->>'version')::int=a.version))
  then case when p_role='review' and p.profile='game' and jsonb_typeof(p.spec->'game')='object' then 96000 else 48000 end
  else coalesce((a.config->>'maxInputChars')::bigint,16000) end)
 or (c->'estimate'->>'tokens')::bigint*(c->>'maxAssignments')::int>budget
 or seconds*(c->>'maxAssignments')::int>extract(epoch from (least(w.deadline,n.deadline,p.deadline,(c->>'deadline')::timestamptz)-now()))
 or (c->>'deadline')::timestamptz>least(w.deadline,n.deadline,p.deadline)
 or (not project_provider_mode(p.id) and (budget+coalesce((select sum(token_limit) from project_worker_contracts where worker_id=w.id),0)>w.token_limit
 or project_worker_unspent_commitments(w.id,null,budget)>project_org_remaining_tokens(w.id)))
 then raise exception 'SMART estimated workload exceeds single-worker context, resources or execution window; decompose before dispatch';end if;
 if jsonb_typeof(c->'paths') is distinct from 'array' then raise exception 'Explicit SMART scope required';end if;
 paths:=array(select jsonb_array_elements_text(c->'paths'));
 if exists(select 1 from unnest(paths) x where x is null or x='' or x~'(^|/)\.\.?(/|$)' or x~'^/' or x~'[*?]' or right(x,1)='/')
 or exists(select 1 from unnest(paths) x where not exists(select 1 from unnest(coalesce((select g.paths from project_organization_scope_grants g where g.node_id=w.id and g.scope_hash=p.approved_hash),w.scope_paths)) prefix where x=prefix or right(prefix,1)='/' and starts_with(x,prefix)))
 or (p_role='development' and cardinality(paths)=0) then raise exception 'SMART requires an explicit bounded file inventory within worker scope';end if;
 if p_package is not null then
 select * into pkg from project_work_packages where id=p_package and manager_id=n.id;
 if pkg.id is null or (c->>'deadline')::timestamptz>pkg.deadline or (c->>'maxAssignments')::int>pkg.max_attempts
 or (not project_provider_mode(p.id) and (budget+coalesce((select sum(token_limit) from project_worker_contracts where package_id=pkg.id),0)>pkg.token_limit))
 or exists(select 1 from unnest(paths) x where not exists(select 1 from unnest(pkg.paths) prefix where x=prefix or right(prefix,1)='/' and starts_with(x,prefix))) then raise exception 'SMART contract exceeds package authority';end if;
 elsif p_target is not null then
 if not exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id where j.id=p_target and j.agent_id=w.agent_id and m.project_id=p.id and j.role=p_role and j.status in ('queued','awaiting_approval') and not exists(select 1 from project_worker_admissions where assignment_id=j.id)) then raise exception 'Only unadmitted direct-worker assignments may be commissioned';end if;
 elsif not exists(select 1 from project_organization_work ow where ow.id=p_work and ow.node_id=w.id and ow.capability=c->>'capability') then raise exception 'SMART work binding missing';end if;
 insert into project_worker_contracts(project_id,manager_id,worker_id,decision_assignment,package_id,work_id,target_assignment,role,contract,scope_hash,parent_hash,agent_version,token_limit,deadline,max_assignments)
 values(p.id,n.id,w.id,p_job,p_package,p_work,p_target,p_role,c,p.approved_hash,encode(sha256(convert_to(n.objective,'UTF8')),'hex'),a.version,budget,(c->>'deadline')::timestamptz,(c->>'maxAssignments')::int) returning id into v;
 return v;
end $function$;

CREATE OR REPLACE FUNCTION public.project_smart_metadata_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
 if current_user in ('service_role','authenticated','anon') and exists(select 1 from agent_missions m join work_projects p on p.id=m.project_id where m.id=new.mission_id and p.organization_version=1)
 and (new.payload->'development_input' is distinct from old.payload->'development_input' or new.payload->'reviewModelCheckpoint' is distinct from old.payload->'reviewModelCheckpoint' or new.payload->'managementModelCheckpoint' is distinct from old.payload->'managementModelCheckpoint' or new.payload->'deterministicPackageCommissioning' is distinct from old.payload->'deterministicPackageCommissioning') then raise exception 'SMART execution metadata requires authenticated preparation or checkpoint RPC';end if;
 return new;
end $function$;

CREATE OR REPLACE FUNCTION public.project_smart_mission_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
 if exists(select 1 from mission_assignments j join project_worker_admissions a on a.assignment_id=j.id where j.mission_id=old.id)
 and (new.project_id is distinct from old.project_id or new.project_kind is distinct from old.project_kind or new.objective is distinct from old.objective or new.project_evidence is distinct from old.project_evidence or new.repository_id is distinct from old.repository_id or new.team is distinct from old.team)
 and not (new.project_id is not distinct from old.project_id and new.project_kind is not distinct from old.project_kind and new.objective is not distinct from old.objective and new.repository_id is not distinct from old.repository_id and new.team is not distinct from old.team and old.status='blocked' and new.status='running'
  and exists(select 1 from project_package_checkpoint_continuations c where c.mission_id=old.id and c.project_id=old.project_id and c.authorization_txid=txid_current() and new.deadline=c.cutoff and old.deadline=c.prior_cutoff
   and new.project_evidence=old.project_evidence||jsonb_build_object('providerContinuationWindow',c.authorization_id,'checkpointRecoveryAuthorizationId',c.authorization_id)))
 then raise exception 'Admitted SMART mission context is immutable';end if;
 if new.project_id is not null and new.project_kind<>'management' and (new.project_id is distinct from old.project_id or new.project_kind is distinct from old.project_kind) then
 perform project_smart_admit(j.id) from mission_assignments j where j.mission_id=new.id and j.status in ('running','waiting_external');end if;
 return new;
end $function$;

CREATE OR REPLACE FUNCTION public.project_smart_pending(p_mission uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare pending_count integer;begin
 update project_organization_nodes leader set decision_needed=true,status='active' where leader.id in (
 select worker.parent_id from mission_assignments j join agent_missions m on m.id=j.mission_id
 join project_organization_nodes worker on worker.agent_id=j.agent_id and worker.project_id=m.project_id and worker.kind='worker'
 where m.id=p_mission and m.project_kind<>'management' and j.status in ('queued','awaiting_approval')
 and j.lease is null and j.lease_until is null
 and not exists(select 1 from project_worker_admissions admission where admission.assignment_id=j.id)
 and not exists(select 1 from unnest(j.dependencies) dependency
  where not exists(select 1 from mission_assignments predecessor
   where predecessor.mission_id=j.mission_id and predecessor.job_key=dependency
    and predecessor.status='completed'))

 and not exists(select 1 from project_worker_contracts c left join project_work_package_attempts a on a.package_id=c.package_id left join project_organization_work ow on ow.id=c.work_id
 where c.role=j.role and (a.mission_id=m.id or ow.mission_id=m.id or c.target_assignment=j.id)));
 get diagnostics pending_count = row_count;
 return pending_count>0;
end $function$;

CREATE OR REPLACE FUNCTION public.project_standing_authorization(p_project uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 select covered.id from public.work_projects w
  cross join lateral (select distinct s.owner_id from public.developer_standing_authorizations s where s.revoked_at is null) owner
  cross join lateral (select public.developer_standing_authorization(owner.owner_id,w.id) id) covered
  where w.id=p_project and covered.id is not null
   and public.standalone_verify_scope(owner.owner_id,w.actor_id,w.chat_id)
  order by covered.id limit 1;
$function$;

CREATE OR REPLACE FUNCTION public.project_standing_resume(p_project uuid, p_evidence jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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

CREATE OR REPLACE FUNCTION public.project_waiting_on_owner(p_project uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 select exists(
  select 1
  from work_projects p
  join agent_missions m on m.id=p.active_mission_id and m.project_id=p.id
  join mission_assignments j on j.mission_id=m.id
  join agent_tasks t on t.id=j.id
  join lateral (
   select offered.id, offered.created_at, offered.expires_at
   from benchmark_lifecycle_proposals offered
   where offered.project_id=p.id and offered.task_id=t.id
   order by offered.created_at desc, offered.id desc limit 1) offer on true
  where p.id=p_project
   and m.project_kind='development' and j.role='development'
   and t.status='blocked'
   and offer.created_at<=now() and offer.expires_at>now()
   and not exists(select 1 from benchmark_lifecycle_decisions decision where decision.proposal_id=offer.id)
 );
$function$;

CREATE OR REPLACE FUNCTION public.project_worker_request_correction(p_target uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare j mission_assignments;m agent_missions;c project_worker_contracts;
 charged bigint;requested bigint;remaining bigint;proposal bigint;
begin
 select * into j from mission_assignments where id=p_target;
 select * into m from agent_missions where id=j.mission_id;
 select contract.* into c from project_worker_contracts contract
  join project_worker_admissions admission on admission.contract_id=contract.id
  where admission.assignment_id=j.id and contract.target_assignment=j.id
   and admission.fingerprint=project_smart_fingerprint(j);
 if not coalesce((j.status='failed' and j.role in ('plan','work','compose','review','revise') and j.lease is null and j.lease_until is null
  and j.attempts>0 and m.project_kind in ('research','specification','assessment') and c.project_id=m.project_id
  and not project_provider_mode(m.project_id)
  and (j.role='work' and m.project_kind='research' and c.contract->>'capability'='research'
   or j.role in ('plan','compose','review','revise') and c.contract->>'capability' in ('analysis','writing'))
  and c.package_id is null and c.work_id is null and c.max_assignments=1
  and c.deadline>now() and c.contract->>'instruction'=j.instruction
  and not j.payload ?| array['development_input','reviewModelCheckpoint']
  and j.detail='No eligible model request fits the remaining mission allowance. Saved work and all usage are preserved.'
  and j.result->>'detail'=j.detail and j.result->'admissionDenied'='true'::jsonb
  and j.result->'diagnostic'=jsonb_build_object('stage',j.role,'errorType','MissionModelFailure','acceptedIssue',false)
  and not j.result ?| array['text','partialText','output','rejectedDeliverableResponse','providerOutcomeUnresolved']
  and jsonb_typeof(j.result->'requestedTokens')='number' and j.result->>'requestedTokens'~'^[1-9][0-9]{0,8}$'
  and jsonb_typeof(j.result->'remainingTokens')='number' and j.result->>'remainingTokens'~'^[0-9]{1,9}$'
  and jsonb_typeof(j.result->'attemptedModels')='array'
  and jsonb_array_length(j.result->'attemptedModels')>0
  and not exists(select 1 from agent_tasks where id=j.id)
  and not exists(select 1 from benchmark_budget_accounts where developer_task_id=j.id)
  and exists(select 1 from mission_calls where job_id=j.id)
  and not exists(select 1 from mission_calls mc where mc.job_id=j.id and coalesce((
   mc.status<>'completed' or mc.actual_tokens is null or mc.organization_exposure_microusd is null
   or mc.provider_receipt->>'version'<>'1'
   or mc.provider_receipt#>>'{receipt,operation}'<>'routing'
   or length(mc.provider_receipt#>>'{receipt,id}')=0
   or mc.model is distinct from (mc.provider_receipt#>>'{receipt,provider}')||':'||(mc.provider_receipt#>>'{receipt,model}')
   or mc.actual_tokens::text is distinct from mc.provider_receipt#>>'{receipt,usage,total_tokens}'
   or mc.created_at>j.updated_at
  ),true))
 ),false) then return null;end if;
 select coalesce(sum(greatest(mc.reserved_tokens,coalesce(mc.actual_tokens,0))),0) into charged
  from mission_calls mc join project_worker_admissions a on a.assignment_id=mc.job_id where a.contract_id=c.id;
 requested:=(j.result->>'requestedTokens')::bigint;remaining:=(j.result->>'remainingTokens')::bigint;
 if requested<=remaining or remaining<>c.token_limit-charged
  or j.result->>'admissionReason' is distinct from format('Model request requires %s reserved tokens; %s remain in the authorized allowance.',requested,remaining)
 then return null;end if;
 -- Keep all charged routing usage and reserve the observed routing allowance
 -- for the retry as well as the request that was refused. Existing allocation
 -- and deadline checks independently govern the actual amendment.
 proposal:=c.token_limit+requested-remaining+charged;
 return jsonb_build_object('assignmentId',j.id,'workerId',c.worker_id,'contractId',c.id,
  'expectedContractHash',encode(sha256(convert_to(project_canonical(c.contract),'UTF8')),'hex'),
  'resources',jsonb_build_object('tokens',proposal,'estimatedTokens',greatest(requested,(c.contract#>>'{estimate,tokens}')::bigint),'deadline',c.contract->>'deadline'));
end $function$;

CREATE OR REPLACE FUNCTION public.project_worker_unspent_commitments(p_worker uuid, p_replace uuid DEFAULT NULL::uuid, p_tokens bigint DEFAULT 0)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT coalesce(sum(greatest(
  case when c.id=p_replace then p_tokens else c.token_limit end-coalesce(usage.tokens,0),0)),0)
  +case when p_replace is null then p_tokens else 0 end
 FROM project_worker_contracts c
 LEFT JOIN LATERAL (
  SELECT sum(tokens) tokens FROM (
   SELECT case when mc.status='completed' and mc.actual_tokens=0 then 0
    else greatest(mc.reserved_tokens,coalesce(mc.actual_tokens,0)) end tokens
   FROM mission_calls mc JOIN project_worker_admissions a ON a.assignment_id=mc.job_id
   WHERE a.contract_id=c.id
   UNION ALL
   SELECT greatest(bc.reserved_tokens,coalesce(bc.actual_tokens,0))
   FROM benchmark_budget_calls bc JOIN benchmark_budget_accounts ba ON ba.id=bc.account_id
   JOIN project_worker_admissions a ON a.assignment_id=ba.developer_task_id
   WHERE a.contract_id=c.id AND bc.legacy_mission_call_id IS NULL
  ) charged
 ) usage ON true
 WHERE c.worker_id=p_worker
$function$;

CREATE OR REPLACE FUNCTION public.valid_managed_agent_config(p_config jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE STRICT
 SET search_path TO 'public'
AS $function$
begin
 if jsonb_typeof(p_config) <> 'object' or (select count(*) from jsonb_object_keys(p_config)) <> 8
 or not p_config ?& array['name','instructions','research','attachments','development','maxActiveTasks','maxInputChars','reviewMode']
 or jsonb_typeof(p_config->'name') <> 'string' or length(trim(p_config->>'name')) not between 1 and 80
 or jsonb_typeof(p_config->'instructions') <> 'string' or length(trim(p_config->>'instructions')) not between 1 and 12000
 or jsonb_typeof(p_config->'research') <> 'boolean' or p_config->'attachments' <> 'false'::jsonb
 or jsonb_typeof(p_config->'reviewMode') <> 'string' or p_config->>'reviewMode' not in ('always','adaptive')
 or jsonb_typeof(p_config->'development') <> 'boolean'
 or jsonb_typeof(p_config->'maxActiveTasks') <> 'number' or jsonb_typeof(p_config->'maxInputChars') <> 'number'
 or (p_config->>'maxActiveTasks') !~ '^[1-4]$' or (p_config->>'maxInputChars') !~ '^[0-9]+$'
 or (p_config->>'maxInputChars')::integer not between 100 and 16000 then return false; end if;
 return true;
end $function$;


-- Tables, as the release defines them.
CREATE TABLE public.benchmark_lifecycle_proposals (
    id text NOT NULL,
    owner_id uuid NOT NULL,
    task_id uuid NOT NULL,
    project_id uuid NOT NULL,
    snapshot_hash text NOT NULL,
    fingerprint text NOT NULL,
    proposal jsonb NOT NULL,
    checkpoint jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT benchmark_lifecycle_proposals_check CHECK ((expires_at > created_at)),
    CONSTRAINT benchmark_lifecycle_proposals_id_check CHECK ((id ~ '^[a-f0-9]{64}$'::text))
);
CREATE TABLE public.benchmark_native_spending_approvals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    owner_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    chat_id uuid NOT NULL,
    trial_id uuid,
    account_id uuid NOT NULL,
    repository text NOT NULL,
    model text NOT NULL,
    protocol_digest text NOT NULL,
    max_tokens bigint NOT NULL,
    deadline timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    consumed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    project_id uuid,
    mission_assignment_id uuid,
    task_id uuid,
    continuation_id uuid,
    developer_authority jsonb,
    previous_developer_approval_id uuid,
    developer_proposal_id text,
    CONSTRAINT benchmark_native_spending_approvals_max_tokens_check CHECK ((max_tokens > 0)),
    CONSTRAINT benchmark_native_spending_approvals_protocol_digest_check CHECK ((protocol_digest ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT spending_approval_authority_kind CHECK ((((developer_authority IS NULL) AND (trial_id IS NOT NULL) AND (previous_developer_approval_id IS NULL) AND (developer_proposal_id IS NULL)) OR ((developer_authority IS NOT NULL) AND (trial_id IS NULL) AND (continuation_id IS NULL) AND (project_id IS NOT NULL) AND (task_id IS NOT NULL) AND (mission_assignment_id IS NOT NULL) AND (mission_assignment_id = task_id) AND (jsonb_typeof(developer_authority) = 'object'::text) AND (NOT ((developer_authority ->> 'version'::text) IS DISTINCT FROM 'ordinary-developer-v1'::text)))))
);
CREATE TABLE public.work_projects (
    id uuid NOT NULL,
    request_id text NOT NULL,
    actor_id uuid NOT NULL,
    chat_id uuid NOT NULL,
    objective text NOT NULL,
    clarifications text DEFAULT ''::text NOT NULL,
    repository_id uuid,
    team uuid[] NOT NULL,
    status text DEFAULT 'running'::text NOT NULL,
    phase text DEFAULT 'research'::text NOT NULL,
    repository_full_name text,
    spec jsonb,
    approval_hash text,
    approved_hash text,
    baseline_sha text,
    verified_sha text,
    preview jsonb,
    milestone_index integer DEFAULT 0 NOT NULL,
    cycles integer DEFAULT 0 NOT NULL,
    max_cycles integer DEFAULT 8 NOT NULL,
    max_missions integer DEFAULT 64 NOT NULL,
    token_allowance integer DEFAULT 600000 NOT NULL,
    active_mission_id uuid,
    lease uuid,
    lease_until timestamp with time zone,
    failures integer DEFAULT 0 NOT NULL,
    deadline timestamp with time zone DEFAULT (now() + '72:00:00'::interval) NOT NULL,
    detail text,
    result text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    profile text DEFAULT 'software'::text NOT NULL,
    estimated_tokens bigint,
    estimate_rationale text,
    estimate_updated_at timestamp with time zone,
    budget_authorization_source text DEFAULT 'legacy_default'::text NOT NULL,
    completion_contract jsonb,
    impediment jsonb,
    progress_signature text,
    progress_since timestamp with time zone,
    error_signature text,
    repeated_errors integer DEFAULT 0 NOT NULL,
    organization_version integer DEFAULT 1 NOT NULL,
    CONSTRAINT work_projects_authorization_source_valid CHECK ((budget_authorization_source = ANY (ARRAY['legacy_default'::text, 'user_approved'::text, 'policy'::text]))),
    CONSTRAINT work_projects_estimate_positive CHECK (((estimated_tokens IS NULL) OR (estimated_tokens > 0))),
    CONSTRAINT work_projects_estimate_rationale_size CHECK (((estimate_rationale IS NULL) OR (length(estimate_rationale) <= 16000))),
    CONSTRAINT work_projects_max_cycles_check CHECK (((max_cycles >= 1) AND (max_cycles <= 8))),
    CONSTRAINT work_projects_max_missions_check CHECK (((max_missions >= 1) AND ((organization_version = 1) OR (max_missions <= 16)))),
    CONSTRAINT work_projects_objective_check CHECK (((length(objective) >= 1) AND (length(objective) <= 8000))),
    CONSTRAINT work_projects_organization_version_check CHECK ((organization_version = ANY (ARRAY[0, 1]))),
    CONSTRAINT work_projects_profile_check CHECK ((profile = ANY (ARRAY['software'::text, 'game'::text]))),
    CONSTRAINT work_projects_status_check CHECK ((status = ANY (ARRAY['running'::text, 'awaiting_input'::text, 'awaiting_approval'::text, 'paused'::text, 'blocked'::text, 'stopped'::text, 'completed'::text, 'failed'::text]))),
    CONSTRAINT work_projects_token_allowance_check CHECK (((token_allowance >= 60000) AND (token_allowance <= 2000000000) AND ((token_allowance <= 600000) OR (budget_authorization_source = 'user_approved'::text))))
);
CREATE TABLE public.project_organization_nodes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    parent_id uuid,
    agent_id uuid NOT NULL,
    kind text NOT NULL,
    area text DEFAULT 'general'::text NOT NULL,
    name text NOT NULL,
    objective text NOT NULL,
    acceptance jsonb NOT NULL,
    scope_paths text[] DEFAULT '{}'::text[] NOT NULL,
    tools text[] DEFAULT '{}'::text[] NOT NULL,
    token_limit bigint NOT NULL,
    deadline timestamp with time zone NOT NULL,
    depth integer DEFAULT 0 NOT NULL,
    decision_needed boolean DEFAULT true NOT NULL,
    scope_hash text,
    status text DEFAULT 'active'::text NOT NULL,
    evidence jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    management_contract jsonb DEFAULT '{}'::jsonb NOT NULL,
    completion_submission jsonb,
    management_level text NOT NULL,
    CONSTRAINT project_management_level CHECK ((((kind = 'project_director'::text) AND (management_level = 'project_director'::text)) OR ((kind = 'worker'::text) AND (management_level = 'worker'::text)) OR ((kind = 'manager'::text) AND (management_level = ANY (ARRAY['functional_director'::text, 'manager'::text, 'supervisor'::text]))))),
    CONSTRAINT project_organization_nodes_acceptance_check CHECK (((jsonb_typeof(acceptance) = 'array'::text) AND ((jsonb_array_length(acceptance) >= 1) AND (jsonb_array_length(acceptance) <= 30)))),
    CONSTRAINT project_organization_nodes_check CHECK (((kind = 'project_director'::text) = (parent_id IS NULL))),
    CONSTRAINT project_organization_nodes_kind_check CHECK ((kind = ANY (ARRAY['project_director'::text, 'manager'::text, 'worker'::text]))),
    CONSTRAINT project_organization_nodes_objective_check CHECK (((length(objective) >= 1) AND (length(objective) <= 8000))),
    CONSTRAINT project_organization_nodes_status_check CHECK ((status = ANY (ARRAY['active'::text, 'accepted'::text, 'blocked'::text]))),
    CONSTRAINT project_organization_nodes_token_limit_check CHECK ((token_limit > 0))
);
CREATE TABLE public.mission_assignments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    mission_id uuid NOT NULL,
    job_key text NOT NULL,
    role text NOT NULL,
    agent_id uuid NOT NULL,
    instruction text NOT NULL,
    dependencies text[] DEFAULT '{}'::text[] NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    lease uuid,
    lease_until timestamp with time zone,
    heartbeat_at timestamp with time zone,
    available_at timestamp with time zone DEFAULT now() NOT NULL,
    result jsonb,
    detail text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT mission_assignments_instruction_check CHECK (((length(instruction) >= 1) AND (length(instruction) <= 5000))),
    CONSTRAINT mission_assignments_job_key_check CHECK (((length(job_key) >= 1) AND (length(job_key) <= 50))),
    CONSTRAINT mission_assignments_role_check CHECK ((role = ANY (ARRAY['plan'::text, 'work'::text, 'compose'::text, 'review'::text, 'revise'::text, 'development'::text]))),
    CONSTRAINT mission_assignments_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'running'::text, 'waiting_external'::text, 'awaiting_approval'::text, 'completed'::text, 'failed'::text, 'stopped'::text])))
);
CREATE TABLE public.actors (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    system_prompt text NOT NULL,
    parent_actor_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    routing_profile jsonb,
    review_mode text DEFAULT 'adaptive'::text NOT NULL,
    actor_kind text DEFAULT 'standard'::text NOT NULL,
    operating_instruction_mode text DEFAULT 'legacy'::text NOT NULL,
    CONSTRAINT actors_actor_kind_check CHECK ((actor_kind = ANY (ARRAY['standard'::text, 'executive'::text]))),
    CONSTRAINT actors_operating_instruction_mode_check CHECK ((operating_instruction_mode = ANY (ARRAY['legacy'::text, 'modular'::text]))),
    CONSTRAINT actors_review_mode_check CHECK ((review_mode = ANY (ARRAY['adaptive'::text, 'always'::text, 'off'::text])))
);
CREATE TABLE public.agent_missions (
    id uuid NOT NULL,
    objective text NOT NULL,
    team jsonb NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    max_calls integer DEFAULT 12 NOT NULL,
    token_allowance integer DEFAULT 60000 NOT NULL,
    reserved_tokens integer DEFAULT 0 NOT NULL,
    calls integer DEFAULT 0 NOT NULL,
    actual_tokens integer DEFAULT 0 NOT NULL,
    max_minutes integer DEFAULT 20 NOT NULL,
    deadline timestamp with time zone,
    result text,
    detail text,
    repository_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    project_id uuid,
    project_kind text,
    project_evidence jsonb,
    routing_calls integer DEFAULT 0 NOT NULL,
    CONSTRAINT agent_missions_max_calls_check CHECK (((max_calls >= 2) AND (max_calls <= 20))),
    CONSTRAINT agent_missions_max_minutes_check CHECK (((max_minutes >= 5) AND (max_minutes <= 120))),
    CONSTRAINT agent_missions_objective_check CHECK (((length(TRIM(BOTH FROM objective)) >= 1) AND (length(TRIM(BOTH FROM objective)) <= 12000))),
    CONSTRAINT agent_missions_routing_calls_check CHECK ((routing_calls >= 0)),
    CONSTRAINT agent_missions_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'running'::text, 'awaiting_approval'::text, 'completed'::text, 'blocked'::text, 'stopped'::text]))),
    CONSTRAINT agent_missions_team_check CHECK (((jsonb_typeof(team) = 'array'::text) AND ((jsonb_array_length(team) >= 1) AND (jsonb_array_length(team) <= 3)))),
    CONSTRAINT agent_missions_token_allowance_check CHECK (((token_allowance >= 10000) AND (token_allowance <= 120000)))
);
CREATE TABLE public.agent_tasks (
    id uuid NOT NULL,
    agent_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    chat_id uuid NOT NULL,
    snapshot jsonb NOT NULL,
    definition_version integer NOT NULL,
    kind text NOT NULL,
    initial_input text NOT NULL,
    input text NOT NULL,
    repository_id uuid,
    repository_full_name text,
    request_id text NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    details text,
    external jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    execution_request_id text,
    execution_claimed_at timestamp with time zone,
    CONSTRAINT agent_tasks_initial_input_check CHECK (((length(initial_input) >= 1) AND (length(initial_input) <= 16000))),
    CONSTRAINT agent_tasks_input_check CHECK (((length(input) >= 1) AND (length(input) <= 16000))),
    CONSTRAINT agent_tasks_kind_check CHECK ((kind = ANY (ARRAY['general'::text, 'development'::text]))),
    CONSTRAINT agent_tasks_snapshot_check CHECK (public.valid_managed_agent_config(snapshot)),
    CONSTRAINT agent_tasks_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'running'::text, 'pending'::text, 'completed'::text, 'failed'::text, 'blocked'::text, 'dispatching'::text, 'submitted'::text, 'ready'::text])))
);
CREATE TABLE public.benchmark_budget_accounts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    experiment_id uuid,
    arm text NOT NULL,
    owner_actor_id uuid NOT NULL,
    cap_tokens bigint NOT NULL,
    spent_tokens bigint DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    frozen_at timestamp with time zone,
    trial_id uuid,
    developer_task_id uuid,
    developer_project_id uuid,
    CONSTRAINT benchmark_budget_accounts_arm_check CHECK ((arm = ANY (ARRAY['direct'::text, 'orchestrated'::text, 'native'::text, 'thin'::text, 'full'::text, 'developer'::text]))),
    CONSTRAINT benchmark_budget_accounts_cap_tokens_check CHECK ((cap_tokens > 0)),
    CONSTRAINT benchmark_budget_accounts_spent_tokens_check CHECK ((spent_tokens >= 0)),
    CONSTRAINT budget_account_authority_kind CHECK ((((arm = 'developer'::text) AND (developer_task_id IS NOT NULL) AND (developer_project_id IS NOT NULL) AND (trial_id IS NULL) AND (experiment_id IS NULL)) OR ((arm <> 'developer'::text) AND (developer_task_id IS NULL) AND (developer_project_id IS NULL) AND (experiment_id IS NOT NULL))))
);
CREATE TABLE public.benchmark_budget_calls (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    request_key text NOT NULL,
    model text NOT NULL,
    reserved_tokens bigint NOT NULL,
    actual_tokens bigint,
    state text DEFAULT 'reserved'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    provider_request_id text,
    provider_namespace text,
    legacy_mission_call_id uuid,
    provider_usage jsonb,
    pricing_snapshot jsonb,
    provider_receipt_at timestamp with time zone,
    continuation_id uuid,
    CONSTRAINT benchmark_budget_calls_actual_tokens_check CHECK ((actual_tokens >= 0)),
    CONSTRAINT benchmark_budget_calls_reserved_tokens_check CHECK ((reserved_tokens > 0)),
    CONSTRAINT benchmark_budget_calls_state_check CHECK ((state = ANY (ARRAY['reserved'::text, 'settled'::text, 'unresolved'::text, 'overrun'::text])))
);
CREATE TABLE public.benchmark_development_renewals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    continuation_id uuid NOT NULL,
    approval_id uuid NOT NULL,
    previous_approval_id uuid NOT NULL,
    task_id uuid NOT NULL,
    mission_id uuid NOT NULL,
    scope_hash text NOT NULL,
    prior_run bigint NOT NULL,
    receipt jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.benchmark_development_resource_amendments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    task_id uuid NOT NULL,
    mission_id uuid NOT NULL,
    successor_id uuid,
    old_grant_id uuid,
    renewal_id uuid NOT NULL,
    approval_id uuid NOT NULL,
    continuation_id uuid NOT NULL,
    failed_run bigint NOT NULL,
    receipt jsonb NOT NULL,
    release_sha text NOT NULL,
    runtime_version text NOT NULL,
    development_limit integer NOT NULL,
    call_limit integer NOT NULL,
    deadline timestamp with time zone NOT NULL,
    plan_hash text NOT NULL,
    source_snapshot jsonb NOT NULL,
    source_snapshot_hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    capacity_renewal boolean DEFAULT false NOT NULL,
    lifecycle_proposal_id text,
    CONSTRAINT benchmark_amendment_limits CHECK ((((lifecycle_proposal_id IS NULL) AND (successor_id IS NOT NULL) AND (old_grant_id IS NOT NULL) AND ((capacity_renewal AND (development_limit = 448279) AND (call_limit = 32)) OR ((NOT capacity_renewal) AND (development_limit = ANY (ARRAY[170000, 373279])) AND (call_limit = 24)))) OR ((lifecycle_proposal_id IS NOT NULL) AND (development_limit > 0) AND (call_limit > 0)))),
    CONSTRAINT benchmark_development_resource_amendments_release_sha_check CHECK ((release_sha ~ '^[a-f0-9]{40}$'::text)),
    CONSTRAINT benchmark_development_resource_amendments_runtime_version_check CHECK ((runtime_version = 'provider-input-count-v1'::text))
);
CREATE TABLE public.benchmark_dollar_exposures (
    call_id uuid NOT NULL,
    account_id uuid NOT NULL,
    reserved_microusd numeric NOT NULL,
    exposure_microusd numeric NOT NULL,
    price_per_million numeric NOT NULL,
    basis text NOT NULL,
    price_evidence jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT benchmark_dollar_exposures_basis_check CHECK ((basis = ANY (ARRAY['historical-verified'::text, 'historical-provision'::text, 'reserved'::text, 'receipt-provision'::text]))),
    CONSTRAINT benchmark_dollar_exposures_exposure_microusd_check CHECK ((exposure_microusd >= (0)::numeric)),
    CONSTRAINT benchmark_dollar_exposures_price_per_million_check CHECK (((price_per_million > (0)::numeric) AND (price_per_million <= (28)::numeric))),
    CONSTRAINT benchmark_dollar_exposures_reserved_microusd_check CHECK ((reserved_microusd >= (0)::numeric))
);
CREATE TABLE public.benchmark_execution_grants (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    token_digest text NOT NULL,
    trial_id uuid,
    account_id uuid NOT NULL,
    owner_actor_id uuid NOT NULL,
    protocol_digest text NOT NULL,
    repository text NOT NULL,
    model text NOT NULL,
    execution_epoch bigint NOT NULL,
    deadline timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    stopped_at timestamp with time zone,
    project_id uuid,
    mission_assignment_id uuid,
    continuation_id uuid,
    developer_approval_id uuid,
    CONSTRAINT benchmark_execution_grants_execution_epoch_check CHECK ((execution_epoch > 0)),
    CONSTRAINT benchmark_execution_grants_protocol_digest_check CHECK ((protocol_digest ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT benchmark_execution_grants_token_digest_check CHECK ((token_digest ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT execution_grant_authority_kind CHECK ((((developer_approval_id IS NULL) AND (trial_id IS NOT NULL)) OR ((developer_approval_id IS NOT NULL) AND (trial_id IS NULL) AND (continuation_id IS NULL) AND (project_id IS NOT NULL) AND (mission_assignment_id IS NOT NULL))))
);
CREATE TABLE public.benchmark_full_continuations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    owner_id uuid NOT NULL,
    project_id uuid NOT NULL,
    trial_id uuid NOT NULL,
    account_id uuid NOT NULL,
    source_mission_id uuid NOT NULL,
    source_snapshot jsonb NOT NULL,
    source_snapshot_hash text NOT NULL,
    plan jsonb NOT NULL,
    plan_hash text NOT NULL,
    spent_at_approval bigint NOT NULL,
    additional_token_cap integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    deadline timestamp with time zone NOT NULL,
    previous_continuation_id uuid,
    CONSTRAINT benchmark_continuation_bounded_plan CHECK ((((((((previous_continuation_id IS NULL) AND (additional_token_cap = 270000)) OR ((previous_continuation_id IS NOT NULL) AND (additional_token_cap = 240000) AND (COALESCE((plan ->> 'kind'::text), 'specification'::text) = 'specification'::text)) OR ((previous_continuation_id IS NOT NULL) AND ((plan ->> 'kind'::text) = 'development-renewal'::text) AND ((additional_token_cap >= 1) AND (additional_token_cap <= 180000)) AND (additional_token_cap = (((plan ->> 'developmentRemainingTokens'::text))::integer + ((plan ->> 'assessmentTokens'::text))::integer))) OR ((previous_continuation_id IS NOT NULL) AND ((plan ->> 'kind'::text) = 'development-renewal'::text) AND ((plan ->> 'resourceAmendment'::text) = 'true'::text) AND ((plan ->> 'version'::text) = '5'::text) AND (additional_token_cap = 354059) AND ((plan ->> 'developmentRemainingTokens'::text) = '294059'::text) AND ((plan ->> 'assessmentTokens'::text) = '60000'::text) AND (spent_at_approval = 195941))) IS TRUE) OR ((((plan ->> 'version'::text) = '6'::text) AND ((plan ->> 'capacityRenewal'::text) = 'true'::text) AND ((plan ->> 'resourceAmendment'::text) = 'true'::text) AND ((plan ->> 'kind'::text) = 'development-renewal'::text) AND (previous_continuation_id IS NOT NULL) AND ((plan ->> 'cumulativeTokenCap'::text) = '625000'::text) AND (spent_at_approval = 287895) AND (additional_token_cap = 337105) AND ((plan ->> 'developmentRemainingTokens'::text) = '277105'::text) AND ((plan ->> 'assessmentTokens'::text) = '60000'::text) AND ((plan ->> 'maxCalls'::text) = '32'::text)) IS TRUE)) AND ((plan ->> 'version'::text) IS DISTINCT FROM '7'::text)) OR ((((plan ->> 'version'::text) = '7'::text) AND ((plan ->> 'kind'::text) = 'development-renewal'::text) AND ((plan ->> 'resourceAmendment'::text) = 'true'::text) AND (previous_continuation_id IS NOT NULL) AND ((plan ->> 'lifecycleProposalId'::text) ~ '^[a-f0-9]{64}$'::text) AND (additional_token_cap > 0) AND ((spent_at_approval + additional_token_cap) <= ((plan ->> 'cumulativeTokenCap'::text))::bigint) AND (deadline > created_at) AND (deadline = ((plan ->> 'deadline'::text))::timestamp with time zone) AND (((plan ->> 'developmentClosureCalls'::text))::integer >= 4) AND (((plan ->> 'developmentClosureTokens'::text))::bigint >= 60000) AND (((plan ->> 'assessmentTokens'::text))::bigint >= 60000)) IS TRUE))),
    CONSTRAINT benchmark_full_continuations_check CHECK (((((((COALESCE((plan ->> 'resourceAmendment'::text), 'false'::text) <> 'true'::text) AND (deadline = (created_at + '04:00:00'::interval))) OR (((plan ->> 'resourceAmendment'::text) = 'true'::text) AND (previous_continuation_id IS NOT NULL) AND ((((plan ->> 'version'::text) = ANY (ARRAY['5'::text, '6'::text])) AND (deadline = (created_at + '04:00:00'::interval)) AND ((plan ->> 'durationSeconds'::text) = '14400'::text)) OR (((plan ->> 'version'::text) = '4'::text) AND (deadline > created_at) AND (deadline <= (created_at + '04:00:00'::interval)) AND (deadline = ((plan ->> 'deadline'::text))::timestamp with time zone))))) IS TRUE) AND ((plan ->> 'version'::text) IS DISTINCT FROM '7'::text)) OR ((((plan ->> 'version'::text) = '7'::text) AND ((plan ->> 'kind'::text) = 'development-renewal'::text) AND ((plan ->> 'resourceAmendment'::text) = 'true'::text) AND (previous_continuation_id IS NOT NULL) AND ((plan ->> 'lifecycleProposalId'::text) ~ '^[a-f0-9]{64}$'::text) AND (additional_token_cap > 0) AND ((spent_at_approval + additional_token_cap) <= ((plan ->> 'cumulativeTokenCap'::text))::bigint) AND (deadline > created_at) AND (deadline = ((plan ->> 'deadline'::text))::timestamp with time zone) AND (((plan ->> 'developmentClosureCalls'::text))::integer >= 4) AND (((plan ->> 'developmentClosureTokens'::text))::bigint >= 60000) AND (((plan ->> 'assessmentTokens'::text))::bigint >= 60000)) IS TRUE))),
    CONSTRAINT benchmark_full_continuations_check1 CHECK ((((((((spent_at_approval + additional_token_cap) <= 350000) OR (((plan ->> 'version'::text) = '5'::text) AND ((plan ->> 'resourceAmendment'::text) = 'true'::text) AND ((plan ->> 'cumulativeTokenCap'::text) = '550000'::text) AND (spent_at_approval = 195941) AND (additional_token_cap = 354059))) IS TRUE) OR ((((plan ->> 'version'::text) = '6'::text) AND ((plan ->> 'capacityRenewal'::text) = 'true'::text) AND ((plan ->> 'resourceAmendment'::text) = 'true'::text) AND ((plan ->> 'kind'::text) = 'development-renewal'::text) AND (previous_continuation_id IS NOT NULL) AND ((plan ->> 'cumulativeTokenCap'::text) = '625000'::text) AND (spent_at_approval = 287895) AND (additional_token_cap = 337105) AND ((plan ->> 'developmentRemainingTokens'::text) = '277105'::text) AND ((plan ->> 'assessmentTokens'::text) = '60000'::text) AND ((plan ->> 'maxCalls'::text) = '32'::text)) IS TRUE)) AND ((plan ->> 'version'::text) IS DISTINCT FROM '7'::text)) OR ((((plan ->> 'version'::text) = '7'::text) AND ((plan ->> 'kind'::text) = 'development-renewal'::text) AND ((plan ->> 'resourceAmendment'::text) = 'true'::text) AND (previous_continuation_id IS NOT NULL) AND ((plan ->> 'lifecycleProposalId'::text) ~ '^[a-f0-9]{64}$'::text) AND (additional_token_cap > 0) AND ((spent_at_approval + additional_token_cap) <= ((plan ->> 'cumulativeTokenCap'::text))::bigint) AND (deadline > created_at) AND (deadline = ((plan ->> 'deadline'::text))::timestamp with time zone) AND (((plan ->> 'developmentClosureCalls'::text))::integer >= 4) AND (((plan ->> 'developmentClosureTokens'::text))::bigint >= 60000) AND (((plan ->> 'assessmentTokens'::text))::bigint >= 60000)) IS TRUE))),
    CONSTRAINT benchmark_full_continuations_spent_at_approval_check CHECK ((spent_at_approval >= 0))
);
CREATE TABLE public.benchmark_full_project_bindings (
    project_id uuid NOT NULL,
    trial_id uuid NOT NULL,
    account_id uuid NOT NULL,
    benchmark_contract_hash text NOT NULL,
    baseline_sha text NOT NULL,
    model text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT benchmark_full_project_bindings_baseline_sha_check CHECK ((baseline_sha ~ '^[a-f0-9]{40}$'::text)),
    CONSTRAINT benchmark_full_project_bindings_benchmark_contract_hash_check CHECK ((benchmark_contract_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT benchmark_full_project_bindings_model_check CHECK ((model = 'gpt-5.3-codex'::text))
);
CREATE TABLE public.benchmark_lifecycle_decisions (
    proposal_id text NOT NULL,
    owner_id uuid NOT NULL,
    decision text NOT NULL,
    continuation_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    developer_approval_id uuid,
    CONSTRAINT benchmark_lifecycle_decisions_decision_check CHECK ((decision = ANY (ARRAY['approved'::text, 'rejected'::text]))),
    CONSTRAINT lifecycle_decision_authority_kind CHECK ((((decision = 'rejected'::text) AND (continuation_id IS NULL) AND (developer_approval_id IS NULL)) OR ((decision = 'approved'::text) AND (((continuation_id IS NOT NULL) AND (developer_approval_id IS NULL)) OR ((continuation_id IS NULL) AND (developer_approval_id IS NOT NULL))))))
);
CREATE TABLE public.benchmark_mission_bindings (
    mission_id uuid NOT NULL,
    account_id uuid NOT NULL,
    experiment_id uuid,
    baseline_sha text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    developer_project_id uuid,
    CONSTRAINT benchmark_mission_bindings_baseline_sha_check CHECK ((baseline_sha ~ '^[a-f0-9]{40}$'::text)),
    CONSTRAINT mission_binding_authority_kind CHECK ((((developer_project_id IS NULL) AND (experiment_id IS NOT NULL)) OR ((developer_project_id IS NOT NULL) AND (experiment_id IS NULL))))
);
CREATE TABLE public.deployed_acceptance_units (
    project_id uuid NOT NULL,
    purpose text NOT NULL,
    head_sha text NOT NULL,
    deployment_id bigint NOT NULL,
    status_id bigint NOT NULL,
    contract_hash text NOT NULL,
    engine_version text NOT NULL,
    unit text NOT NULL,
    status text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    result jsonb,
    reason text,
    detail text,
    first_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT deployed_acceptance_units_attempts_check CHECK ((attempts >= 0)),
    CONSTRAINT deployed_acceptance_units_complete CHECK (((status <> 'complete'::text) OR (result IS NOT NULL))),
    CONSTRAINT deployed_acceptance_units_contract_hash_check CHECK ((contract_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT deployed_acceptance_units_deployment_id_check CHECK ((deployment_id >= 0)),
    CONSTRAINT deployed_acceptance_units_detail_check CHECK (((detail IS NULL) OR (length(detail) <= 600))),
    CONSTRAINT deployed_acceptance_units_engine_version_check CHECK ((engine_version ~ '^[a-z0-9][a-z0-9.-]{0,63}$'::text)),
    CONSTRAINT deployed_acceptance_units_head_sha_check CHECK ((head_sha ~ '^[a-f0-9]{40}$'::text)),
    CONSTRAINT deployed_acceptance_units_purpose_check CHECK ((purpose ~ '^[a-z][a-z0-9_]{2,63}$'::text)),
    CONSTRAINT deployed_acceptance_units_reason_check CHECK (((reason IS NULL) OR (reason ~ '^[a-z][a-z-]{2,31}$'::text))),
    CONSTRAINT deployed_acceptance_units_size CHECK (((result IS NULL) OR (pg_column_size(result) <= 1048576))),
    CONSTRAINT deployed_acceptance_units_status_check CHECK ((status = ANY (ARRAY['complete'::text, 'inconclusive'::text]))),
    CONSTRAINT deployed_acceptance_units_status_id_check CHECK ((status_id >= 0)),
    CONSTRAINT deployed_acceptance_units_unit_check CHECK ((unit ~ '^[a-z][a-z0-9:._-]{0,127}$'::text))
);
CREATE TABLE public.developer_checkpoint_evidence (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    task_id uuid NOT NULL,
    run_id text NOT NULL,
    run_attempt integer NOT NULL,
    status text NOT NULL,
    release_sha text NOT NULL,
    checkpoint_sha text,
    digest text,
    content text,
    source text NOT NULL,
    artifact jsonb,
    reason text,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT developer_checkpoint_evidence_artifact_check CHECK (((artifact IS NULL) OR (jsonb_typeof(artifact) = 'object'::text))),
    CONSTRAINT developer_checkpoint_evidence_check CHECK ((((status = 'stored'::text) AND (digest IS NOT NULL) AND (content IS NOT NULL) AND (reason IS NULL)) OR ((status = 'unavailable'::text) AND (digest IS NULL) AND (content IS NULL) AND (checkpoint_sha IS NULL) AND (reason IS NOT NULL)))),
    CONSTRAINT developer_checkpoint_evidence_checkpoint_sha_check CHECK ((checkpoint_sha ~ '^[a-f0-9]{40}$'::text)),
    CONSTRAINT developer_checkpoint_evidence_content_check CHECK (((octet_length(content) >= 2) AND (octet_length(content) <= 8388608))),
    CONSTRAINT developer_checkpoint_evidence_digest_check CHECK ((digest ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT developer_checkpoint_evidence_reason_check CHECK ((reason ~ '^[a-z][a-z0-9_]{0,63}$'::text)),
    CONSTRAINT developer_checkpoint_evidence_release_sha_check CHECK ((release_sha ~ '^[a-f0-9]{40}$'::text)),
    CONSTRAINT developer_checkpoint_evidence_run_attempt_check CHECK (((run_attempt >= 1) AND (run_attempt <= 100000))),
    CONSTRAINT developer_checkpoint_evidence_run_id_check CHECK ((run_id ~ '^[1-9][0-9]{0,18}$'::text)),
    CONSTRAINT developer_checkpoint_evidence_source_check CHECK ((source ~ '^[a-z][a-z0-9-]{0,63}$'::text)),
    CONSTRAINT developer_checkpoint_evidence_status_check CHECK ((status = ANY (ARRAY['stored'::text, 'unavailable'::text])))
);
CREATE TABLE public.developer_standing_authorizations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    owner_id uuid NOT NULL,
    project_id uuid,
    directive text NOT NULL,
    source text NOT NULL,
    granted_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    revoked_at timestamp with time zone,
    CONSTRAINT developer_standing_authorizations_directive_check CHECK (((length(TRIM(BOTH FROM directive)) >= 1) AND (length(TRIM(BOTH FROM directive)) <= 4000))),
    CONSTRAINT developer_standing_authorizations_source_check CHECK (((length(TRIM(BOTH FROM source)) >= 1) AND (length(TRIM(BOTH FROM source)) <= 400)))
);
CREATE TABLE public.game_specialist_bindings (
    actor_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    definition_version integer NOT NULL,
    config_hash text NOT NULL,
    CONSTRAINT game_specialist_bindings_config_hash_check CHECK ((config_hash ~ '^[a-f0-9]{64}$'::text))
);
CREATE TABLE public.managed_agents (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    actor_id uuid NOT NULL,
    config jsonb NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    archived boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT managed_agents_config_check CHECK (public.valid_managed_agent_config(config))
);
CREATE TABLE public.mission_calls (
    id uuid NOT NULL,
    job_id uuid NOT NULL,
    lease uuid NOT NULL,
    model text NOT NULL,
    reserved_tokens integer NOT NULL,
    actual_tokens integer,
    status text DEFAULT 'reserved'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    project_continuation_id uuid,
    project_reserved_microusd numeric(20,0),
    project_pricing_evidence jsonb,
    project_provider_request_id text,
    project_provider_usage jsonb,
    project_actual_microusd numeric(20,0),
    organization_exposure_microusd numeric,
    organization_unit_microusd numeric,
    provider_receipt jsonb,
    CONSTRAINT mission_calls_status_check CHECK ((status = ANY (ARRAY['reserved'::text, 'completed'::text, 'uncertain'::text]))),
    CONSTRAINT project_mission_cost_binding CHECK ((((project_continuation_id IS NULL) AND (project_reserved_microusd IS NULL) AND (project_pricing_evidence IS NULL)) OR ((project_continuation_id IS NOT NULL) AND (project_reserved_microusd > (0)::numeric) AND (jsonb_typeof(project_pricing_evidence) = 'object'::text))))
);
CREATE TABLE public.model_registry (
    provider_name text NOT NULL,
    model_id text NOT NULL,
    normalized_model_id text NOT NULL,
    discovered_at timestamp with time zone DEFAULT now() NOT NULL,
    first_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    discovery_status text DEFAULT 'discovered'::text NOT NULL,
    pricing_status text DEFAULT 'missing'::text NOT NULL,
    capability_status text DEFAULT 'missing'::text NOT NULL,
    routing_eligibility text DEFAULT 'manual_override_only'::text NOT NULL,
    confidence_score numeric DEFAULT 0 NOT NULL,
    confidence_tier text DEFAULT 'low'::text NOT NULL,
    source_metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    pricing_input_per_1m numeric,
    pricing_output_per_1m numeric,
    supports_text boolean,
    supports_vision boolean,
    supports_web_search boolean,
    supports_image_generation boolean,
    supports_video boolean,
    reasoning_tier text,
    speed_tier text,
    cost_tier text,
    capability_verified_at timestamp with time zone,
    pricing_verified_at timestamp with time zone,
    verification_updated_at timestamp with time zone,
    failure_reason text,
    exception_count integer DEFAULT 0 NOT NULL,
    last_exception_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.project_coding_capacity_receipts (
    project_id uuid NOT NULL,
    authorization_id uuid NOT NULL,
    owner_id uuid NOT NULL,
    release_sha text NOT NULL,
    release_generation bigint NOT NULL,
    deployment_id text NOT NULL,
    scope_hash text NOT NULL,
    scope_paths text[] NOT NULL,
    objective_hash text NOT NULL,
    spec_hash text NOT NULL,
    cutoff timestamp with time zone NOT NULL,
    historical_missions integer NOT NULL,
    historical_mission_ids uuid[] NOT NULL,
    original_node_ids uuid[] NOT NULL,
    director_id uuid NOT NULL,
    manager_id uuid NOT NULL,
    prior_max_missions integer NOT NULL,
    additional_missions integer NOT NULL,
    approved_max_missions integer NOT NULL,
    paid_inference_limit integer NOT NULL,
    retry_limit integer NOT NULL,
    token_allowance integer NOT NULL,
    recorded_tokens bigint NOT NULL,
    historical_provider_requests integer NOT NULL,
    state_hash text NOT NULL,
    authorized_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT project_coding_capacity_receipts_additional_missions_check CHECK (((additional_missions >= 1) AND (additional_missions <= 8))),
    CONSTRAINT project_coding_capacity_receipts_check CHECK ((approved_max_missions = (96 + additional_missions))),
    CONSTRAINT project_coding_capacity_receipts_check1 CHECK ((paid_inference_limit = additional_missions)),
    CONSTRAINT project_coding_capacity_receipts_check2 CHECK (((recorded_tokens >= 0) AND (recorded_tokens <= token_allowance))),
    CONSTRAINT project_coding_capacity_receipts_deployment_id_check CHECK ((deployment_id ~ '^dpl_[A-Za-z0-9]+$'::text)),
    CONSTRAINT project_coding_capacity_receipts_historical_mission_ids_check CHECK ((cardinality(historical_mission_ids) = 96)),
    CONSTRAINT project_coding_capacity_receipts_historical_missions_check CHECK ((historical_missions = 96)),
    CONSTRAINT project_coding_capacity_receipts_original_node_ids_check CHECK ((cardinality(original_node_ids) = 13)),
    CONSTRAINT project_coding_capacity_receipts_prior_max_missions_check CHECK ((prior_max_missions = 96)),
    CONSTRAINT project_coding_capacity_receipts_release_generation_check CHECK ((release_generation > 0)),
    CONSTRAINT project_coding_capacity_receipts_release_sha_check CHECK ((release_sha ~ '^[a-f0-9]{40}$'::text)),
    CONSTRAINT project_coding_capacity_receipts_retry_limit_check CHECK ((retry_limit = 0)),
    CONSTRAINT project_coding_capacity_receipts_scope_hash_check CHECK ((scope_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT project_coding_capacity_receipts_state_hash_check CHECK ((state_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT project_coding_capacity_receipts_token_allowance_check CHECK ((token_allowance = 600000))
);
CREATE TABLE public.project_coding_capacity_resume_receipts (
    project_id uuid NOT NULL,
    authorization_id uuid NOT NULL,
    prior_authorization_id uuid NOT NULL,
    owner_id uuid NOT NULL,
    source_mission_id uuid NOT NULL,
    source_assignment_id uuid NOT NULL,
    release_sha text NOT NULL,
    release_generation bigint NOT NULL,
    deployment_id text NOT NULL,
    scope_hash text NOT NULL,
    cutoff timestamp with time zone NOT NULL,
    historical_missions integer NOT NULL,
    historical_mission_ids uuid[] NOT NULL,
    prior_max_missions integer NOT NULL,
    additional_missions integer NOT NULL,
    approved_max_missions integer NOT NULL,
    paid_inference_limit integer NOT NULL,
    retry_limit integer NOT NULL,
    token_allowance integer NOT NULL,
    recorded_tokens bigint NOT NULL,
    historical_provider_requests integer NOT NULL,
    state_hash text NOT NULL,
    authorization_txid bigint DEFAULT txid_current() NOT NULL,
    authorized_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    supersedes_authorization_id uuid,
    CONSTRAINT project_coding_capacity_resume_receipt_release_generation_check CHECK ((release_generation > 0)),
    CONSTRAINT project_coding_capacity_resume_receipts_check CHECK (((recorded_tokens >= 0) AND (recorded_tokens <= token_allowance))),
    CONSTRAINT project_coding_capacity_resume_receipts_check1 CHECK (((historical_missions = ANY (ARRAY[98, 99, 102, 103])) AND (cardinality(historical_mission_ids) = historical_missions))),
    CONSTRAINT project_coding_capacity_resume_receipts_check2 CHECK ((approved_max_missions = (historical_missions + additional_missions))),
    CONSTRAINT project_coding_capacity_resume_receipts_check3 CHECK ((paid_inference_limit = additional_missions)),
    CONSTRAINT project_coding_capacity_resume_receipts_check4 CHECK ((((historical_missions = 98) AND (prior_max_missions = 100) AND (additional_missions = 3) AND (supersedes_authorization_id IS NULL)) OR ((historical_missions = 99) AND (prior_max_missions = 101) AND (additional_missions = 3) AND (supersedes_authorization_id IS NOT NULL) AND (supersedes_authorization_id <> authorization_id)) OR ((historical_missions = 102) AND (prior_max_missions = 102) AND (additional_missions = 1) AND (supersedes_authorization_id IS NOT NULL) AND (supersedes_authorization_id <> authorization_id)) OR ((historical_missions = 103) AND (prior_max_missions = 103) AND (additional_missions = 1) AND (supersedes_authorization_id IS NOT NULL) AND (supersedes_authorization_id <> authorization_id)))),
    CONSTRAINT project_coding_capacity_resume_receipts_deployment_id_check CHECK ((deployment_id ~ '^dpl_[A-Za-z0-9]+$'::text)),
    CONSTRAINT project_coding_capacity_resume_receipts_release_sha_check CHECK ((release_sha ~ '^[a-f0-9]{40}$'::text)),
    CONSTRAINT project_coding_capacity_resume_receipts_retry_limit_check CHECK ((retry_limit = 0)),
    CONSTRAINT project_coding_capacity_resume_receipts_scope_hash_check CHECK ((scope_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT project_coding_capacity_resume_receipts_state_hash_check CHECK ((state_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT project_coding_capacity_resume_receipts_token_allowance_check CHECK ((token_allowance = 600000))
);
CREATE TABLE public.project_director_recoveries (
    project_id uuid NOT NULL,
    mission_id uuid NOT NULL,
    assignment_id uuid NOT NULL,
    owner_id uuid NOT NULL,
    release_sha text NOT NULL,
    cutoff timestamp with time zone NOT NULL,
    admitted_at timestamp with time zone NOT NULL,
    prior_cutoff timestamp with time zone,
    CONSTRAINT project_director_recoveries_check CHECK ((admitted_at < cutoff)),
    CONSTRAINT project_director_recoveries_check1 CHECK ((prior_cutoff < admitted_at)),
    CONSTRAINT project_director_recoveries_release_sha_check CHECK ((release_sha ~ '^[0-9a-f]{40}$'::text))
);
CREATE TABLE public.project_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    event text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.project_execution_windows (
    id uuid NOT NULL,
    project_id uuid NOT NULL,
    owner_id uuid NOT NULL,
    release_sha text NOT NULL,
    decision_id uuid NOT NULL,
    prior_cutoff timestamp with time zone NOT NULL,
    cutoff timestamp with time zone NOT NULL,
    prior_release_sha text,
    authorized_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT project_execution_windows_check CHECK ((isfinite(prior_cutoff) AND isfinite(cutoff) AND (cutoff > prior_cutoff))),
    CONSTRAINT project_execution_windows_release_sha_check CHECK ((release_sha ~ '^[0-9a-f]{40}$'::text))
);
CREATE TABLE public.project_hierarchy_recovery_receipts (
    authorization_id uuid NOT NULL,
    project_id uuid NOT NULL,
    owner_id uuid NOT NULL,
    decision_id uuid NOT NULL,
    release_sha text NOT NULL,
    prior_cutoff timestamp with time zone NOT NULL,
    prior_director_cutoff timestamp with time zone NOT NULL,
    cutoff timestamp with time zone NOT NULL,
    state_hash text NOT NULL,
    prior_active_mission_id uuid,
    affected_node_count integer NOT NULL,
    transaction_id bigint DEFAULT txid_current() NOT NULL,
    authorized_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT project_hierarchy_recovery_receipts_affected_node_count_check CHECK ((affected_node_count > 0)),
    CONSTRAINT project_hierarchy_recovery_receipts_check CHECK ((isfinite(prior_cutoff) AND isfinite(prior_director_cutoff) AND isfinite(cutoff) AND (cutoff > GREATEST(prior_cutoff, prior_director_cutoff)))),
    CONSTRAINT project_hierarchy_recovery_receipts_release_sha_check CHECK ((release_sha ~ '^[a-f0-9]{40}$'::text)),
    CONSTRAINT project_hierarchy_recovery_receipts_state_hash_check CHECK ((state_hash ~ '^[a-f0-9]{64}$'::text))
);
CREATE TABLE public.project_organization_assignments (
    assignment_id uuid NOT NULL,
    node_id uuid NOT NULL,
    contract_hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.project_organization_authority (
    project_id uuid NOT NULL,
    owner_id uuid NOT NULL,
    objective_hash text NOT NULL,
    ceiling_microusd numeric NOT NULL,
    per_call_microusd numeric NOT NULL,
    autonomous_execution boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT project_organization_authority_ceiling_microusd_check CHECK ((ceiling_microusd > (0)::numeric)),
    CONSTRAINT project_organization_authority_check CHECK (((per_call_microusd > (0)::numeric) AND (per_call_microusd <= ceiling_microusd)))
);
CREATE TABLE public.project_organization_closures (
    project_id uuid NOT NULL,
    director_id uuid NOT NULL,
    decision_id uuid NOT NULL,
    scope_hash text NOT NULL,
    head_sha text NOT NULL,
    receipt jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.project_organization_contract_changes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    node_id uuid NOT NULL,
    decision_id uuid,
    window_id uuid,
    prior_deadline timestamp with time zone NOT NULL,
    deadline timestamp with time zone NOT NULL,
    prior_tools text[] NOT NULL,
    tools text[] NOT NULL,
    prior_submission jsonb,
    transaction_id bigint DEFAULT txid_current() NOT NULL,
    changed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT project_organization_contract_changes_check CHECK (((decision_id IS NULL) <> (window_id IS NULL)))
);
CREATE TABLE public.project_organization_decisions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    node_id uuid NOT NULL,
    assignment_id uuid NOT NULL,
    decision jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.project_organization_dependencies (
    project_id uuid NOT NULL,
    node_id uuid NOT NULL,
    depends_on uuid NOT NULL,
    CONSTRAINT project_organization_dependencies_check CHECK ((node_id <> depends_on))
);
CREATE TABLE public.project_organization_exceptions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    origin_id uuid NOT NULL,
    owner_id uuid NOT NULL,
    reason text NOT NULL,
    detail text NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    resolution text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT project_organization_exceptions_reason_check CHECK ((reason = ANY (ARRAY['routine'::text, 'authority'::text, 'scope'::text, 'resources'::text, 'dependency'::text, 'security'::text, 'objective'::text]))),
    CONSTRAINT project_organization_exceptions_status_check CHECK ((status = ANY (ARRAY['open'::text, 'resolved'::text, 'owner_required'::text])))
);
CREATE TABLE public.project_organization_leadership (
    node_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    appointed_at timestamp with time zone DEFAULT now() NOT NULL,
    superseded_at timestamp with time zone
);
CREATE TABLE public.project_organization_plans (
    node_id uuid NOT NULL,
    objective_hash text NOT NULL,
    purpose text NOT NULL,
    direction text NOT NULL,
    outcomes jsonb NOT NULL,
    milestones jsonb NOT NULL,
    organizations jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.project_organization_scope_grants (
    node_id uuid NOT NULL,
    scope_hash text NOT NULL,
    paths text[] NOT NULL,
    parent_id uuid
);
CREATE TABLE public.project_organization_work (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    node_id uuid NOT NULL,
    decision_id uuid NOT NULL,
    capability text NOT NULL,
    instruction text NOT NULL,
    mission_id uuid,
    status text DEFAULT 'queued'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT project_organization_work_capability_check CHECK ((capability = ANY (ARRAY['analysis'::text, 'research'::text, 'writing'::text, 'repository_review'::text]))),
    CONSTRAINT project_organization_work_instruction_check CHECK (((length(instruction) >= 1) AND (length(instruction) <= 5000))),
    CONSTRAINT project_organization_work_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'running'::text, 'completed'::text, 'blocked'::text])))
);
CREATE TABLE public.project_package_checkpoint_continuations (
    project_id uuid NOT NULL,
    package_id uuid NOT NULL,
    authorization_id uuid NOT NULL,
    owner_id uuid NOT NULL,
    mission_id uuid NOT NULL,
    assignment_id uuid NOT NULL,
    release_sha text NOT NULL,
    release_generation bigint NOT NULL,
    deployment_id text NOT NULL,
    prior_cutoff timestamp with time zone NOT NULL,
    cutoff timestamp with time zone NOT NULL,
    proof jsonb NOT NULL,
    terms jsonb NOT NULL,
    state_hash text NOT NULL,
    prior_state jsonb NOT NULL,
    renewed_fingerprint text NOT NULL,
    authorization_txid bigint DEFAULT txid_current() NOT NULL,
    authorized_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
CREATE TABLE public.project_package_completion_receipts (
    project_id uuid NOT NULL,
    authorization_id uuid NOT NULL,
    root_authorization_id uuid NOT NULL,
    prior_release_receipt_id uuid NOT NULL,
    package_id uuid NOT NULL,
    owner_id uuid NOT NULL,
    failed_mission_id uuid NOT NULL,
    failed_assignment_id uuid NOT NULL,
    prior_request_id uuid NOT NULL,
    release_sha text NOT NULL,
    release_generation bigint NOT NULL,
    deployment_id text NOT NULL,
    cutoff timestamp with time zone NOT NULL,
    terms jsonb NOT NULL,
    original_terms jsonb NOT NULL,
    checkpoint jsonb NOT NULL,
    state_hash text NOT NULL,
    authorization_txid bigint DEFAULT txid_current() NOT NULL,
    authorized_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT project_package_completion_receipts_deployment_id_check CHECK ((deployment_id ~ '^dpl_[A-Za-z0-9]+$'::text)),
    CONSTRAINT project_package_completion_receipts_release_sha_check CHECK ((release_sha ~ '^[a-f0-9]{40}$'::text))
);
CREATE TABLE public.project_package_corrective_receipts (
    project_id uuid NOT NULL,
    ordinal integer NOT NULL,
    receipt_id uuid NOT NULL,
    root_authorization_id uuid NOT NULL,
    prior_receipt_id uuid NOT NULL,
    package_id uuid NOT NULL,
    owner_id uuid NOT NULL,
    release_sha text NOT NULL,
    release_generation bigint NOT NULL,
    deployment_id text NOT NULL,
    cutoff timestamp with time zone NOT NULL,
    terms jsonb NOT NULL,
    corrective_terms jsonb NOT NULL,
    checkpoint jsonb NOT NULL,
    state_hash text NOT NULL,
    qualification jsonb NOT NULL,
    recorded_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT project_package_corrective_receipts_check CHECK (((ordinal = 0) = (receipt_id = root_authorization_id))),
    CONSTRAINT project_package_corrective_receipts_deployment_id_check CHECK ((deployment_id ~ '^dpl_[A-Za-z0-9]+$'::text)),
    CONSTRAINT project_package_corrective_receipts_ordinal_check CHECK (((ordinal >= 0) AND (ordinal <= 6))),
    CONSTRAINT project_package_corrective_receipts_release_sha_check CHECK ((release_sha ~ '^[a-f0-9]{40}$'::text))
);
CREATE TABLE public.project_package_execution_receipts (
    project_id uuid NOT NULL,
    package_id uuid NOT NULL,
    authorization_id uuid NOT NULL,
    prior_authorization_id uuid NOT NULL,
    owner_id uuid NOT NULL,
    release_sha text NOT NULL,
    release_generation bigint NOT NULL,
    deployment_id text NOT NULL,
    scope_hash text NOT NULL,
    cutoff timestamp with time zone NOT NULL,
    state_hash text NOT NULL,
    contract_fingerprint text NOT NULL,
    historical_mission_ids uuid[] NOT NULL,
    terms jsonb NOT NULL,
    authorization_txid bigint DEFAULT txid_current() NOT NULL,
    authorized_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT project_package_execution_receipts_historical_mission_ids_check CHECK ((cardinality(historical_mission_ids) = 104))
);
CREATE TABLE public.project_package_paid_responses (
    request_id uuid NOT NULL,
    project_id uuid NOT NULL,
    mission_id uuid NOT NULL,
    assignment_id uuid NOT NULL,
    execution_attempt text NOT NULL,
    request_hash text NOT NULL,
    provider_receipt text NOT NULL,
    response jsonb NOT NULL,
    response_hash text NOT NULL,
    captured_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT project_package_paid_responses_request_hash_check CHECK ((request_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT project_package_paid_responses_response_hash_check CHECK ((response_hash ~ '^[a-f0-9]{64}$'::text))
);
CREATE TABLE public.project_provider_execution (
    project_id uuid NOT NULL,
    owner_id uuid NOT NULL,
    objective_hash text NOT NULL,
    deadline timestamp with time zone NOT NULL,
    approved_scope text,
    singleton boolean DEFAULT true NOT NULL,
    continuation_decision_id uuid,
    continuation_release_sha text,
    continued_at timestamp with time zone,
    window_id uuid,
    CONSTRAINT project_provider_execution_approved_scope_check CHECK ((approved_scope ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT project_provider_execution_objective_hash_check CHECK ((objective_hash ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT project_provider_execution_singleton_check CHECK (singleton),
    CONSTRAINT provider_continuation_complete CHECK ((((continuation_decision_id IS NULL) AND (continuation_release_sha IS NULL) AND (continued_at IS NULL)) OR ((continuation_decision_id IS NOT NULL) AND (continuation_release_sha IS NOT NULL) AND (continuation_release_sha ~ '^[0-9a-f]{40}$'::text) AND (continued_at IS NOT NULL))))
);
CREATE TABLE public.project_provider_requests (
    id uuid NOT NULL,
    project_id uuid NOT NULL,
    mission_id uuid NOT NULL,
    assignment_id uuid NOT NULL,
    worker_id uuid NOT NULL,
    execution_attempt text NOT NULL,
    operation text NOT NULL,
    request_hash text NOT NULL,
    started_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    provider_receipt text,
    resolved_at timestamp with time zone,
    CONSTRAINT project_provider_requests_check CHECK (((resolved_at IS NULL) = (provider_receipt IS NULL))),
    CONSTRAINT project_provider_requests_operation_check CHECK ((operation = ANY (ARRAY['model-list'::text, 'input-count'::text, 'inference'::text]))),
    CONSTRAINT project_provider_requests_request_hash_check CHECK ((request_hash ~ '^[0-9a-f]{64}$'::text))
);
CREATE TABLE public.project_retest_claim_release_receipts (
    project_id uuid NOT NULL,
    owner_id uuid NOT NULL,
    window_id uuid NOT NULL,
    source_mission_id uuid NOT NULL,
    mission_id uuid NOT NULL,
    assignment_id uuid NOT NULL,
    prior_release_sha text NOT NULL,
    retest_release_sha text NOT NULL,
    bound_release_sha text NOT NULL,
    bound_deployment_id text NOT NULL,
    bound_release_generation bigint NOT NULL,
    scope_hash text NOT NULL,
    cutoff timestamp with time zone NOT NULL,
    historical_missions integer NOT NULL,
    bound_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT project_retest_claim_release_rec_bound_release_generation_check CHECK ((bound_release_generation > 0)),
    CONSTRAINT project_retest_claim_release_receipts_bound_deployment_id_check CHECK ((bound_deployment_id ~ '^dpl_[A-Za-z0-9]+$'::text)),
    CONSTRAINT project_retest_claim_release_receipts_check CHECK (((bound_release_sha ~ '^[a-f0-9]{40}$'::text) AND (bound_release_sha <> prior_release_sha))),
    CONSTRAINT project_retest_claim_release_receipts_historical_missions_check CHECK ((historical_missions = 79)),
    CONSTRAINT project_retest_claim_release_receipts_prior_release_sha_check CHECK ((prior_release_sha ~ '^[a-f0-9]{40}$'::text)),
    CONSTRAINT project_retest_claim_release_receipts_retest_release_sha_check CHECK ((retest_release_sha ~ '^[a-f0-9]{40}$'::text)),
    CONSTRAINT project_retest_claim_release_receipts_scope_hash_check CHECK ((scope_hash ~ '^[a-f0-9]{64}$'::text))
);
CREATE TABLE public.project_retest_future_window_receipts (
    project_id uuid NOT NULL,
    authorization_id uuid NOT NULL,
    owner_id uuid NOT NULL,
    prior_window_id uuid NOT NULL,
    source_mission_id uuid NOT NULL,
    mission_id uuid NOT NULL,
    assignment_id uuid NOT NULL,
    release_sha text NOT NULL,
    original_retest_release_sha text NOT NULL,
    original_continuation_release_sha text NOT NULL,
    scope_hash text NOT NULL,
    prior_cutoff timestamp with time zone NOT NULL,
    cutoff timestamp with time zone NOT NULL,
    state_hash text NOT NULL,
    organization_hash text NOT NULL,
    historical_missions integer NOT NULL,
    authorized_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT project_retest_future_window__original_retest_release_sha_check CHECK ((original_retest_release_sha ~ '^[a-f0-9]{40}$'::text)),
    CONSTRAINT project_retest_future_window_original_continuation_releas_check CHECK ((original_continuation_release_sha ~ '^[a-f0-9]{40}$'::text)),
    CONSTRAINT project_retest_future_window_receipts_check CHECK ((isfinite(prior_cutoff) AND isfinite(cutoff) AND (cutoff > prior_cutoff))),
    CONSTRAINT project_retest_future_window_receipts_historical_missions_check CHECK ((historical_missions = 79)),
    CONSTRAINT project_retest_future_window_receipts_organization_hash_check CHECK ((organization_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT project_retest_future_window_receipts_project_id_check CHECK ((project_id = 'fe9d2658-41e3-44c1-ae8e-a0cba98371fe'::uuid)),
    CONSTRAINT project_retest_future_window_receipts_release_sha_check CHECK ((release_sha ~ '^[a-f0-9]{40}$'::text)),
    CONSTRAINT project_retest_future_window_receipts_scope_hash_check CHECK ((scope_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT project_retest_future_window_receipts_state_hash_check CHECK ((state_hash ~ '^[a-f0-9]{64}$'::text))
);
CREATE TABLE public.project_retest_production_release_gate (
    project_id uuid NOT NULL,
    release_sha text NOT NULL,
    deployment_id text NOT NULL,
    alias_name text DEFAULT 'katie-mu.vercel.app'::text NOT NULL,
    state text NOT NULL,
    generation bigint DEFAULT 1 NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT project_retest_production_release_gate_alias_name_check CHECK ((alias_name = 'katie-mu.vercel.app'::text)),
    CONSTRAINT project_retest_production_release_gate_deployment_id_check CHECK ((deployment_id ~ '^dpl_[A-Za-z0-9]+$'::text)),
    CONSTRAINT project_retest_production_release_gate_generation_check CHECK ((generation > 0)),
    CONSTRAINT project_retest_production_release_gate_project_id_check CHECK ((project_id = 'fe9d2658-41e3-44c1-ae8e-a0cba98371fe'::uuid)),
    CONSTRAINT project_retest_production_release_gate_release_sha_check CHECK ((release_sha ~ '^[0-9a-f]{40}$'::text)),
    CONSTRAINT project_retest_production_release_gate_state_check CHECK ((state = ANY (ARRAY['closed'::text, 'active'::text])))
);
CREATE TABLE public.project_runs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    mission_id uuid NOT NULL,
    kind text NOT NULL,
    ordinal integer NOT NULL,
    milestone_index integer NOT NULL,
    binding jsonb,
    outcome jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.project_scope_ratification_approvals (
    proposal_id uuid NOT NULL,
    project_id uuid NOT NULL,
    owner_id uuid NOT NULL,
    scope_hash text NOT NULL,
    prior_active_mission_id uuid,
    execution_state_hash text NOT NULL,
    transaction_id bigint NOT NULL,
    approved_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT project_scope_ratification_approvals_execution_state_hash_check CHECK ((execution_state_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT project_scope_ratification_approvals_scope_hash_check CHECK ((scope_hash ~ '^[a-f0-9]{64}$'::text))
);
CREATE TABLE public.project_work_package_attempts (
    package_id uuid NOT NULL,
    attempt integer NOT NULL,
    mission_id uuid NOT NULL,
    base_sha text NOT NULL
);
CREATE TABLE public.project_work_package_dependencies (
    package_id uuid NOT NULL,
    depends_on uuid NOT NULL,
    CONSTRAINT project_work_package_dependencies_check CHECK ((package_id <> depends_on))
);
CREATE TABLE public.project_work_packages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    manager_id uuid NOT NULL,
    worker_id uuid NOT NULL,
    writer_id uuid NOT NULL,
    reviewer_id uuid NOT NULL,
    milestone_index integer NOT NULL,
    scope_hash text NOT NULL,
    contract jsonb NOT NULL,
    contract_hash text NOT NULL,
    paths text[] NOT NULL,
    token_limit bigint,
    ceiling_microusd numeric,
    deadline timestamp with time zone NOT NULL,
    max_attempts integer NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    evidence jsonb,
    findings jsonb,
    commissioned_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT project_work_packages_ceiling_microusd_check CHECK ((ceiling_microusd > (0)::numeric)),
    CONSTRAINT project_work_packages_max_attempts_check CHECK ((max_attempts > 0)),
    CONSTRAINT project_work_packages_milestone_index_check CHECK ((milestone_index >= 0)),
    CONSTRAINT project_work_packages_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'running'::text, 'review'::text, 'rejected'::text, 'repair'::text, 'accepted'::text]))),
    CONSTRAINT project_work_packages_token_limit_check CHECK ((token_limit > 60000))
);
CREATE TABLE public.project_worker_admissions (
    assignment_id uuid NOT NULL,
    contract_id uuid NOT NULL,
    fingerprint text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.project_worker_contracts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    manager_id uuid NOT NULL,
    worker_id uuid NOT NULL,
    decision_assignment uuid NOT NULL,
    package_id uuid,
    work_id uuid,
    target_assignment uuid,
    role text NOT NULL,
    contract jsonb NOT NULL,
    scope_hash text,
    parent_hash text NOT NULL,
    agent_version integer NOT NULL,
    token_limit bigint NOT NULL,
    deadline timestamp with time zone NOT NULL,
    max_assignments integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT project_worker_contracts_check CHECK ((num_nonnulls(package_id, work_id, target_assignment) = 1)),
    CONSTRAINT project_worker_contracts_max_assignments_check CHECK ((max_assignments > 0)),
    CONSTRAINT project_worker_contracts_token_limit_check CHECK ((token_limit > 0))
);
CREATE TABLE public.repo_sync_runs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    repository_full_name text NOT NULL,
    before_sha text NOT NULL,
    after_sha text NOT NULL,
    commit_sha text NOT NULL,
    commit_index integer NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    changed_files_count integer DEFAULT 0 NOT NULL,
    deleted_files_count integer DEFAULT 0 NOT NULL,
    processed_changed_files_count integer DEFAULT 0 NOT NULL,
    processed_deleted_files_count integer DEFAULT 0 NOT NULL,
    failed_files_count integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.standalone_owner_bindings (
    owner_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    chat_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    revoked_at timestamp with time zone
);
CREATE VIEW public.project_coding_capacity_authority AS
 SELECT r.project_id,
    COALESCE(s.authorization_id, r.authorization_id) AS authorization_id,
    r.owner_id,
    COALESCE(s.release_sha, r.release_sha) AS release_sha,
    COALESCE(s.release_generation, r.release_generation) AS release_generation,
    COALESCE(s.deployment_id, r.deployment_id) AS deployment_id,
    r.scope_hash,
    r.scope_paths,
    r.objective_hash,
    r.spec_hash,
    r.cutoff,
    COALESCE(s.historical_missions, r.historical_missions) AS historical_missions,
    COALESCE(s.historical_mission_ids, r.historical_mission_ids) AS historical_mission_ids,
    r.original_node_ids,
    r.director_id,
    r.manager_id,
    COALESCE(s.prior_max_missions, r.prior_max_missions) AS prior_max_missions,
    COALESCE(s.additional_missions, r.additional_missions) AS additional_missions,
    COALESCE(s.approved_max_missions, r.approved_max_missions) AS approved_max_missions,
    COALESCE(s.paid_inference_limit, r.paid_inference_limit) AS paid_inference_limit,
    r.retry_limit,
    r.token_allowance,
    COALESCE(s.recorded_tokens, r.recorded_tokens) AS recorded_tokens,
    COALESCE(s.historical_provider_requests, r.historical_provider_requests) AS historical_provider_requests,
    COALESCE(s.state_hash, r.state_hash) AS state_hash,
    COALESCE(s.authorized_at, r.authorized_at) AS authorized_at
   FROM (public.project_coding_capacity_receipts r
     LEFT JOIN LATERAL ( SELECT s_1.project_id,
            s_1.authorization_id,
            s_1.prior_authorization_id,
            s_1.owner_id,
            s_1.source_mission_id,
            s_1.source_assignment_id,
            s_1.release_sha,
            s_1.release_generation,
            s_1.deployment_id,
            s_1.scope_hash,
            s_1.cutoff,
            s_1.historical_missions,
            s_1.historical_mission_ids,
            s_1.prior_max_missions,
            s_1.additional_missions,
            s_1.approved_max_missions,
            s_1.paid_inference_limit,
            s_1.retry_limit,
            s_1.token_allowance,
            s_1.recorded_tokens,
            s_1.historical_provider_requests,
            s_1.state_hash,
            s_1.authorization_txid,
            s_1.authorized_at,
            s_1.supersedes_authorization_id
           FROM public.project_coding_capacity_resume_receipts s_1
          WHERE ((s_1.project_id = r.project_id) AND (s_1.prior_authorization_id = r.authorization_id) AND (s_1.owner_id = r.owner_id) AND (s_1.scope_hash = r.scope_hash) AND (s_1.cutoff = r.cutoff) AND (s_1.token_allowance = r.token_allowance) AND ((s_1.historical_missions = 98) OR ((s_1.historical_missions = 99) AND (EXISTS ( SELECT 1
                   FROM public.project_coding_capacity_resume_receipts predecessor
                  WHERE ((predecessor.project_id = s_1.project_id) AND (predecessor.historical_missions = 98) AND (predecessor.authorization_id = s_1.supersedes_authorization_id) AND (predecessor.prior_authorization_id = r.authorization_id) AND (predecessor.owner_id = s_1.owner_id) AND (predecessor.scope_hash = s_1.scope_hash) AND (predecessor.cutoff = s_1.cutoff) AND (predecessor.approved_max_missions = s_1.prior_max_missions) AND ((predecessor.release_generation + 2) = s_1.release_generation))))) OR ((s_1.historical_missions = 102) AND (EXISTS ( SELECT 1
                   FROM (public.project_coding_capacity_resume_receipts predecessor
                     JOIN public.project_coding_capacity_resume_receipts older ON (((older.project_id = predecessor.project_id) AND (older.historical_missions = 98) AND (older.authorization_id = predecessor.supersedes_authorization_id))))
                  WHERE ((predecessor.project_id = s_1.project_id) AND (predecessor.historical_missions = 99) AND (predecessor.authorization_id = s_1.supersedes_authorization_id) AND (predecessor.prior_authorization_id = r.authorization_id) AND (predecessor.owner_id = s_1.owner_id) AND (predecessor.scope_hash = s_1.scope_hash) AND (predecessor.cutoff = s_1.cutoff) AND (predecessor.approved_max_missions = s_1.prior_max_missions) AND ((predecessor.release_generation + 2) = s_1.release_generation))))) OR ((s_1.historical_missions = 103) AND (EXISTS ( SELECT 1
                   FROM ((public.project_coding_capacity_resume_receipts predecessor
                     JOIN public.project_coding_capacity_resume_receipts older ON (((older.project_id = predecessor.project_id) AND (older.historical_missions = 99) AND (older.authorization_id = predecessor.supersedes_authorization_id))))
                     JOIN public.project_coding_capacity_resume_receipts first ON (((first.project_id = older.project_id) AND (first.historical_missions = 98) AND (first.authorization_id = older.supersedes_authorization_id))))
                  WHERE ((predecessor.project_id = s_1.project_id) AND (predecessor.historical_missions = 102) AND (predecessor.authorization_id = s_1.supersedes_authorization_id) AND (predecessor.prior_authorization_id = r.authorization_id) AND (predecessor.owner_id = s_1.owner_id) AND (predecessor.scope_hash = s_1.scope_hash) AND (predecessor.cutoff = s_1.cutoff) AND (predecessor.approved_max_missions = s_1.prior_max_missions) AND ((predecessor.release_generation + 2) = s_1.release_generation)))))))
          ORDER BY s_1.historical_missions DESC
         LIMIT 1) s ON (true));

-- Functions whose arguments or results are table rows, exactly as the release defines them.
CREATE OR REPLACE FUNCTION public.project_initial_financial_wait(p work_projects)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 select coalesce((p).organization_version=1 and (p).phase='research'
  and (p).active_mission_id is null and (p).spec is null and (p).baseline_sha is null
  and (p).verified_sha is null and (p).preview is null and (p).approval_hash is null
  and (p).approved_hash is null and (p).cycles=0 and (p).failures=0 and (p).repeated_errors=0
  and not public.project_provider_mode((p).id)
  and not exists(select 1 from public.agent_missions where project_id=(p).id)
  and not exists(select 1 from public.project_runs where project_id=(p).id)
  and not exists(select 1 from public.project_organization_decisions where project_id=(p).id)
  and not exists(select 1 from public.project_organization_work where project_id=(p).id)
  and not exists(select 1 from public.project_provider_requests where project_id=(p).id),false)
$function$;

CREATE OR REPLACE FUNCTION public.project_org_principal(p_job uuid, p_lease uuid)
 RETURNS project_organization_nodes
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n project_organization_nodes; begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 if p_job='85e229aa-e571-43ef-9d4a-5cb64f4efcd1'::uuid then
  -- Volatile clock_timestamp is read only AFTER the advisory lock returns;
  -- transaction-start now() is intentionally insufficient here.
  if not exists(
   select 1 from mission_assignments j
   join agent_missions m on m.id=j.mission_id
   where j.id=p_job and j.lease=p_lease and p_lease is not null
    and m.id='b7c2e557-83e1-41cb-b174-bdb0d77d12e5'::uuid
    and m.project_id='fe9d2658-41e3-44c1-ae8e-a0cba98371fe'::uuid
    and j.status='running' and m.status='running'
    and j.lease_until>clock_timestamp()
  ) then raise exception 'Mission79 worker lease expired after mission-state lock';end if;
  if not exists(
   select 1 from mission_assignments j
   join agent_missions m on m.id=j.mission_id
   join work_projects p on p.id=m.project_id
   join project_retest_future_window_receipts q on q.project_id=p.id
   join project_organization_nodes n0 on n0.id::text=j.payload->>'organizationNodeId'
    and n0.project_id=p.id and n0.agent_id=j.agent_id
   where j.id=p_job and j.lease=p_lease
    and m.id='b7c2e557-83e1-41cb-b174-bdb0d77d12e5'::uuid
    and p.id='fe9d2658-41e3-44c1-ae8e-a0cba98371fe'::uuid
    and q.mission_id=m.id and q.assignment_id=j.id
    and p.active_mission_id=m.id and p.status='running'
    and q.cutoff=p.deadline and q.cutoff=m.deadline
    and q.cutoff>clock_timestamp() and p.deadline>clock_timestamp()
    and m.deadline>clock_timestamp() and n0.deadline>clock_timestamp()
  ) then raise exception 'Mission79 owner cutoff expired after mission-state lock';end if;
 end if;
 select n0.* into n from project_organization_nodes n0 join mission_assignments j on j.agent_id=n0.agent_id
 join agent_missions m on m.id=j.mission_id and m.project_id=n0.project_id
 join work_projects p on p.id=n0.project_id
 where j.id=p_job and j.lease=p_lease and p_lease is not null and j.lease_until>now() and j.status='running'
 and m.status='running' and m.project_kind='management' and m.deadline>now()
 and p.status='running' and p.deadline>now() and p.active_mission_id=m.id and p.organization_version=1
 and j.payload->>'organizationNodeId'=n0.id::text and n0.kind<>'worker' and n0.status='active' and n0.deadline>now();
 if n.id is null then raise exception 'Live management assignment required';end if;return n;
end $function$;

CREATE OR REPLACE FUNCTION public.project_smart_fingerprint(j mission_assignments)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
 select encode(sha256(convert_to(jsonb_build_object('mission',j.mission_id,'worker',j.agent_id,'role',j.role,'instruction',j.instruction,'payload',j.payload-'development_input'-'reviewModelCheckpoint','dependencies',j.dependencies)::text,'UTF8')),'hex')
$function$;


-- Stand-ins.
-- The direct two-worker shape: the release definition, with its check that the development task's conversation
-- belongs to the agent's actor left out (this fixture keeps no conversations). Every other condition is unchanged.
create or replace function public.project_org_direct_package_evidence(p_project uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE p work_projects; w project_work_packages; a project_work_package_attempts;
 root project_organization_nodes; developer project_organization_nodes; reviewer project_organization_nodes;
 j mission_assignments; m agent_missions; t agent_tasks; r project_runs; v jsonb; receipt jsonb;
BEGIN
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 IF p.organization_version IS DISTINCT FROM 1 OR p.status<>'running' OR p.deadline<=now()
  OR p.phase NOT IN('development','delivery','browser_check','assessment')
  OR p.approved_hash IS NULL OR p.approved_hash IS DISTINCT FROM p.approval_hash
  OR EXISTS(SELECT 1 FROM project_provider_execution WHERE project_id=p.id)
  OR EXISTS(SELECT 1 FROM project_package_checkpoint_continuations WHERE project_id=p.id)
  OR (SELECT count(*) FROM project_work_packages WHERE project_id=p.id)<>1
  OR jsonb_array_length(p.spec->'milestones') IS DISTINCT FROM 1
  OR p.spec->'milestones'->0->'contract' IS DISTINCT FROM p.spec->'finalContract'
 THEN RETURN NULL; END IF;
 SELECT * INTO w FROM project_work_packages WHERE project_id=p.id;
 SELECT * INTO root FROM project_organization_nodes WHERE id=w.manager_id;
 SELECT * INTO developer FROM project_organization_nodes WHERE id=w.worker_id;
 SELECT * INTO reviewer FROM project_organization_nodes WHERE id=w.reviewer_id;
 SELECT * INTO a FROM project_work_package_attempts WHERE package_id=w.id ORDER BY attempt DESC LIMIT 1;
 SELECT * INTO j FROM mission_assignments WHERE mission_id=a.mission_id AND role='development';
 SELECT * INTO m FROM agent_missions WHERE id=a.mission_id;
 SELECT * INTO t FROM agent_tasks WHERE id=j.id;
 SELECT * INTO r FROM project_runs WHERE mission_id=m.id;
 v:=j.result->'verification'; receipt:=t.external->'receipt';
 IF NOT COALESCE((
  w.status='accepted' AND w.scope_hash=p.approved_hash AND w.milestone_index=0
  AND w.contract->'milestone'->'contract'=p.spec->'finalContract'
  AND root.project_id=p.id AND root.kind='project_director' AND root.parent_id IS NULL
  AND root.status IN('active','accepted') AND root.deadline>now()
  AND (SELECT count(*) FROM project_organization_nodes WHERE project_id=p.id)=3
  AND developer.project_id=p.id AND developer.parent_id=root.id AND developer.kind='worker'
  AND reviewer.project_id=p.id AND reviewer.parent_id=root.id AND reviewer.kind='worker'
  AND developer.status IN('active','accepted') AND reviewer.status IN('active','accepted')
  AND developer.deadline>now() AND reviewer.deadline>now()
  AND w.writer_id=developer.id AND reviewer.agent_id<>developer.agent_id
  AND array['development','analysis']::text[]<@developer.tools
  AND 'analysis'=ANY(reviewer.tools) AND NOT 'development'=ANY(reviewer.tools)
  AND m.project_id=p.id AND m.project_kind='development' AND m.status='completed'
  AND j.status='completed' AND j.agent_id=developer.agent_id
  AND w.evidence->>'assignmentId'=j.id::text AND w.evidence->'result'=j.result
  AND w.evidence->>'head'=v->>'testedHeadSha' AND w.evidence->>'contractHash'=w.contract_hash
  AND EXISTS(SELECT 1 FROM project_organization_decisions d
   JOIN mission_assignments dj ON dj.id=d.assignment_id AND dj.agent_id=root.agent_id AND dj.status='completed'
   JOIN agent_missions dm ON dm.id=dj.mission_id AND dm.project_id=p.id AND dm.project_kind='management' AND dm.status='completed'
   WHERE d.project_id=p.id AND d.node_id=root.id AND d.assignment_id::text=w.evidence->>'decisionAssignment'
   AND EXISTS(SELECT 1 FROM jsonb_array_elements(d.decision) command
    WHERE command->>'action'='evaluate_package' AND command->>'packageId'=w.id::text
     AND command->>'assignmentId'=j.id::text AND command->'accepted'='true'::jsonb
     AND command->'checks'=w.evidence->'checks'))
  AND r.project_id=p.id AND r.kind='development' AND r.binding->>'projectId'=p.id::text
  AND r.binding->>'scopeHash'=p.approved_hash
  AND r.binding->'contract'=p.spec->'finalContract'
  AND r.binding->>'contractHash'=encode(sha256(convert_to(project_canonical(p.spec->'finalContract'),'UTF8')),'hex')
  AND t.status='ready' AND t.kind='development' AND t.agent_id=j.agent_id AND t.repository_id=m.repository_id
  AND t.repository_id=p.repository_id AND t.repository_full_name=p.repository_full_name
  AND t.initial_input=j.payload->>'development_input'
  AND EXISTS(SELECT 1 FROM jsonb_array_elements(m.team) member WHERE member->>'id'=j.agent_id::text
   AND member->'config'=t.snapshot AND (member->>'version')::integer=t.definition_version)
  AND j.result#>'{external,receipt}'=receipt
  AND EXISTS(SELECT 1 FROM managed_agents agent
   WHERE agent.id=t.agent_id AND agent.actor_id=t.actor_id)
  AND receipt->'version'='1'::jsonb AND receipt->>'outcome'='READY'
  AND receipt->>'repository'=t.repository_full_name AND receipt->'issue_number'=t.external->'issueNumber'
  AND receipt->>'run_id'~'^[1-9][0-9]*$' AND receipt->>'pr_url'=t.external->>'prUrl'
  AND receipt->>'pr_url'=v->>'pullRequest' AND v->'draft'='true'::jsonb
  AND starts_with(receipt->>'pr_url','https://github.com/'||t.repository_full_name||'/pull/')
  AND receipt->>'pr_url'~'/pull/[1-9][0-9]*$'
  AND receipt#>>'{checks,build}'='success'
  AND (receipt#>>'{checks,repair}'='skipped' AND receipt#>>'{checks,test}'='true'
    AND receipt#>>'{checks,review}'='pass' AND receipt#>>'{checks,retest}' IN('','skipped')
    AND receipt#>>'{checks,final_review}' IN('','skipped')
   OR receipt#>>'{checks,repair}'='success' AND receipt#>>'{checks,retest}'='true' AND receipt#>>'{checks,final_review}'='pass')
  AND receipt->>'tested_head_sha'=v->>'testedHeadSha' AND receipt->>'reviewed_head_sha'=v->>'testedHeadSha'
  AND v->>'testedHeadSha'~'^[a-f0-9]{40}$' AND v->>'observedHeadSha'=v->>'testedHeadSha'
  AND v->>'reviewedHeadSha'=v->>'testedHeadSha' AND receipt->'projectAcceptance'=v->'projectAcceptance'
  AND v#>'{projectAcceptance,passed}'='true'::jsonb
  AND v#>>'{projectAcceptance,projectId}'=p.id::text AND v#>>'{projectAcceptance,headSha}'=v->>'testedHeadSha'
  AND v#>>'{projectAcceptance,contractHash}'=r.binding->>'contractHash'
  AND jsonb_array_length(v#>'{projectAcceptance,checks}')=jsonb_array_length(p.spec#>'{finalContract,scenarios}')
  AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v#>'{projectAcceptance,checks}') WITH ORDINALITY ck(value,n)
   WHERE ck.value->'passed' IS DISTINCT FROM 'true'::jsonb OR ck.value->>'name' IS DISTINCT FROM p.spec#>>ARRAY['finalContract','scenarios',(ck.n-1)::text,'name'])
  AND v#>>'{packageDelta,baseSha}'=a.base_sha AND v#>>'{packageDelta,headSha}'=v->>'testedHeadSha'
  AND jsonb_array_length(v#>'{packageDelta,changedFiles}')>0
  AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v#>'{packageDelta,changedFiles}') f
   WHERE NOT EXISTS(SELECT 1 FROM unnest(w.paths) prefix WHERE f->>'path'=prefix OR right(prefix,1)='/' AND starts_with(f->>'path',prefix)))
  AND NOT EXISTS(SELECT 1 FROM project_organization_exceptions WHERE project_id=p.id AND status<>'resolved')
  AND NOT EXISTS(SELECT 1 FROM project_organization_work WHERE project_id=p.id AND status IN('queued','running','blocked'))
  AND (p.phase='development' AND p.milestone_index=0 AND p.active_mission_id=m.id
   OR p.phase IN('delivery','browser_check','assessment') AND p.milestone_index=1 AND p.verified_sha=v->>'testedHeadSha'
    AND (p.active_mission_id IS NULL OR EXISTS(SELECT 1 FROM agent_missions am WHERE am.id=p.active_mission_id
      AND am.project_id=p.id AND am.project_kind='assessment')))
 ),false) THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('packageId',w.id,'developmentMissionId',m.id,'assignmentId',j.id,
  'decisionAssignmentId',w.evidence->>'decisionAssignment','head',v->>'testedHeadSha',
  'writerAgentId',developer.agent_id,'reviewerAgentId',reviewer.agent_id,
  'approvedScopeHash',p.approved_hash,'finalContract',p.spec->'finalContract','nativeReceipt',receipt);
END $function$;

-- The owner's bound scope: the release definition, with its check that the bound conversation belongs to the actor
-- left out (this fixture keeps no conversations).
create or replace function public.standalone_verify_scope(p_owner uuid, p_actor uuid, p_chat uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 select exists(select 1 from standalone_owner_bindings b join actors a on a.id=b.actor_id

 where b.owner_id=p_owner and b.actor_id=p_actor and b.chat_id=p_chat and b.revoked_at is null
 and coalesce(a.actor_kind,'standard')='standard'
 and not exists(select 1 from managed_agents m where m.actor_id=a.id))
$function$;

-- The release definition posts the project's status to its conversation; this fixture keeps a record of it instead.
create table if not exists public.fixture_published(project_id uuid not null, status text, text text, at timestamptz not null default clock_timestamp());
create or replace function public.project_publish(p_id uuid,p_text text) returns void language plpgsql set search_path to 'public' as $function$
begin
 insert into public.fixture_published(project_id,status,text) select id,status,p_text from public.work_projects where id=p_id;
end $function$;

-- The release definition returns false at its first check for every project with an approved scope, which is
-- every project these scenarios resume; any other call is outside this fixture.
create or replace function public.recover_mission_credit_failure(p_id uuid) returns boolean language plpgsql security definer
 set search_path to 'public','pg_temp' as $function$
begin
 if exists(select 1 from public.work_projects where id=p_id and approved_hash is not null) then return false; end if;
 raise exception 'Fixture stand-in: credit failure recovery is outside these scenarios';
end $function$;

-- The release definition acts only on research projects and on its own recorded recovery; for every other project
-- it returns null.
create or replace function public.project_recover_commissioned_research(p_id uuid,p_actor uuid,p_chat uuid,p_text text default ''::text)
 returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $function$
begin
 if exists(select 1 from public.work_projects w where w.id=p_id and w.actor_id=p_actor and w.chat_id=p_chat and w.phase<>'research'
  and not exists(select 1 from public.project_events e where e.project_id=w.id and e.event='resume'
   and e.data->>'recovery'='commissioned-research-state-recovery'))
 then return null; end if;
 raise exception 'Fixture stand-in: commissioned research recovery is outside these scenarios';
end $function$;


-- Functions the definitions above name but these scenarios never call. Each refuses to run.
create or replace function public.benchmark_continuation_live(uuid,uuid,uuid) returns boolean language plpgsql as $f$ begin raise exception 'Outside this fixture: benchmark_continuation_live'; end $f$;
create or replace function public.benchmark_development_renewal_matches(uuid,uuid) returns boolean language plpgsql as $f$ begin raise exception 'Outside this fixture: benchmark_development_renewal_matches'; end $f$;
create or replace function public.benchmark_effective_account_cap(uuid) returns bigint language plpgsql as $f$ begin raise exception 'Outside this fixture: benchmark_effective_account_cap'; end $f$;
create or replace function public.benchmark_project_assessment_cap(uuid) returns integer language plpgsql as $f$ begin raise exception 'Outside this fixture: benchmark_project_assessment_cap'; end $f$;
create or replace function public.benchmark_uncharged_specification_source(uuid,uuid,uuid) returns boolean language plpgsql as $f$ begin raise exception 'Outside this fixture: benchmark_uncharged_specification_source'; end $f$;
create or replace function public.control_mission(uuid,text,uuid) returns jsonb language plpgsql as $f$ begin raise exception 'Outside this fixture: control_mission'; end $f$;
create or replace function public.developer_standing_approve_scope(uuid) returns uuid language plpgsql as $f$ begin raise exception 'Outside this fixture: developer_standing_approve_scope'; end $f$;
create or replace function public.developer_standing_authorize_project(uuid) returns uuid language plpgsql as $f$ begin raise exception 'Outside this fixture: developer_standing_authorize_project'; end $f$;
create or replace function public.project_delivery_revision_pending(uuid) returns boolean language plpgsql as $f$ begin raise exception 'Outside this fixture: project_delivery_revision_pending'; end $f$;
create or replace function public.project_development_review_settlement(uuid) returns jsonb language plpgsql as $f$ begin raise exception 'Outside this fixture: project_development_review_settlement'; end $f$;
create or replace function public.project_org_accepted_assessment_visual_receipt(uuid,jsonb) returns boolean language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_accepted_assessment_visual_receipt'; end $f$;
create or replace function public.project_org_accepted_assessment_window(uuid) returns jsonb language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_accepted_assessment_window'; end $f$;
create or replace function public.project_org_amend_delegation(uuid,uuid,jsonb) returns void language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_amend_delegation'; end $f$;
create or replace function public.project_org_approved_management_retry(uuid,uuid) returns jsonb language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_approved_management_retry'; end $f$;
create or replace function public.project_org_blocked_owner_release(uuid,text) returns boolean language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_blocked_owner_release'; end $f$;
create or replace function public.project_org_bounded_recovery_window_valid(uuid) returns boolean language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_bounded_recovery_window_valid'; end $f$;
create or replace function public.project_org_coding_capacity_assignment(uuid,boolean) returns boolean language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_coding_capacity_assignment'; end $f$;
create or replace function public.project_org_coding_capacity_final_roles_valid(uuid) returns boolean language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_coding_capacity_final_roles_valid'; end $f$;
create or replace function public.project_org_coding_capacity_live(uuid) returns boolean language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_coding_capacity_live'; end $f$;
create or replace function public.project_org_dependencies_cyclic(uuid) returns boolean language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_dependencies_cyclic'; end $f$;
create or replace function public.project_org_management_archive_retry(uuid,uuid) returns jsonb language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_management_archive_retry'; end $f$;
create or replace function public.project_org_management_resume_release(uuid,text) returns boolean language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_management_resume_release'; end $f$;
create or replace function public.project_org_native_dispatch_wait(uuid,uuid) returns jsonb language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_native_dispatch_wait'; end $f$;
create or replace function public.project_org_package_checkpoint_live(uuid) returns boolean language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_package_checkpoint_live'; end $f$;
create or replace function public.project_org_package_checkpoint_terms() returns jsonb language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_package_checkpoint_terms'; end $f$;
create or replace function public.project_org_package_corrective_retake(uuid,text,bigint,text) returns boolean language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_package_corrective_retake'; end $f$;
create or replace function public.project_org_package_durable_response_id(uuid) returns uuid language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_package_durable_response_id'; end $f$;
create or replace function public.project_org_package_execution_assignment(uuid) returns boolean language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_package_execution_assignment'; end $f$;
create or replace function public.project_org_package_execution_claim(uuid,text,bigint,text) returns boolean language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_package_execution_claim'; end $f$;
create or replace function public.project_org_package_execution_commands(uuid,uuid,jsonb) returns void language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_package_execution_commands'; end $f$;
create or replace function public.project_org_package_execution_fingerprint(uuid) returns text language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_package_execution_fingerprint'; end $f$;
create or replace function public.project_org_package_execution_live(uuid) returns boolean language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_package_execution_live'; end $f$;
create or replace function public.project_org_package_execution_schedule(uuid,uuid) returns jsonb language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_package_execution_schedule'; end $f$;
create or replace function public.project_org_package_nonbillable_release_live(uuid,text,bigint,text) returns boolean language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_package_nonbillable_release_live'; end $f$;
create or replace function public.project_org_package_visual_correction_activate(uuid) returns boolean language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_package_visual_correction_activate'; end $f$;
create or replace function public.project_org_package_visual_correction_closure(uuid) returns jsonb language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_package_visual_correction_closure'; end $f$;
create or replace function public.project_org_package_visual_correction_evidence(uuid) returns jsonb language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_package_visual_correction_evidence'; end $f$;
create or replace function public.project_org_package_visual_correction_terms(integer) returns jsonb language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_package_visual_correction_terms'; end $f$;
create or replace function public.project_org_repair_native_package(uuid,uuid,jsonb) returns void language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_repair_native_package'; end $f$;
create or replace function public.project_org_restructure(uuid,jsonb) returns void language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_restructure'; end $f$;
create or replace function public.project_org_retained_package_commands(uuid,uuid) returns jsonb language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_retained_package_commands'; end $f$;
create or replace function public.project_org_retained_package_proposal(uuid,uuid) returns jsonb language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_retained_package_proposal'; end $f$;
create or replace function public.project_org_retest_claim_release_authorized_epoch(uuid,text,bigint,text) returns boolean language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_retest_claim_release_authorized_epoch'; end $f$;
create or replace function public.project_org_retest_renewed_assignment(uuid,uuid) returns boolean language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_retest_renewed_assignment'; end $f$;
create or replace function public.project_org_scoped_retry_release(uuid,text) returns boolean language plpgsql as $f$ begin raise exception 'Outside this fixture: project_org_scoped_retry_release'; end $f$;
create or replace function public.project_scope_proposal(uuid) returns text language plpgsql as $f$ begin raise exception 'Outside this fixture: project_scope_proposal'; end $f$;
create or replace function public.save_managed_agent(uuid,jsonb,boolean) returns jsonb language plpgsql as $f$ begin raise exception 'Outside this fixture: save_managed_agent'; end $f$;
create or replace function public.standalone_authorize_scope(uuid,uuid,uuid) returns boolean language plpgsql as $f$ begin raise exception 'Outside this fixture: standalone_authorize_scope'; end $f$;

-- Constraints, indexes and triggers, as the release defines them.
ALTER TABLE ONLY public.actors
    ADD CONSTRAINT actors_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.agent_missions
    ADD CONSTRAINT agent_missions_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.agent_tasks
    ADD CONSTRAINT agent_tasks_chat_id_key UNIQUE (chat_id);
ALTER TABLE ONLY public.agent_tasks
    ADD CONSTRAINT agent_tasks_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.agent_tasks
    ADD CONSTRAINT agent_tasks_request_id_key UNIQUE (request_id);
ALTER TABLE ONLY public.benchmark_budget_accounts
    ADD CONSTRAINT benchmark_budget_accounts_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.benchmark_budget_calls
    ADD CONSTRAINT benchmark_budget_calls_account_id_request_key_key UNIQUE (account_id, request_key);
ALTER TABLE ONLY public.benchmark_budget_calls
    ADD CONSTRAINT benchmark_budget_calls_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.benchmark_development_renewals
    ADD CONSTRAINT benchmark_development_renewals_approval_id_key UNIQUE (approval_id);
ALTER TABLE ONLY public.benchmark_development_renewals
    ADD CONSTRAINT benchmark_development_renewals_continuation_id_key UNIQUE (continuation_id);
ALTER TABLE ONLY public.benchmark_development_renewals
    ADD CONSTRAINT benchmark_development_renewals_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.benchmark_development_renewals
    ADD CONSTRAINT benchmark_development_renewals_previous_approval_id_key UNIQUE (previous_approval_id);
ALTER TABLE ONLY public.benchmark_development_resource_amendments
    ADD CONSTRAINT benchmark_development_resource_amendm_lifecycle_proposal_id_key UNIQUE (lifecycle_proposal_id);
ALTER TABLE ONLY public.benchmark_development_resource_amendments
    ADD CONSTRAINT benchmark_development_resource_amendments_approval_id_key UNIQUE (approval_id);
ALTER TABLE ONLY public.benchmark_development_resource_amendments
    ADD CONSTRAINT benchmark_development_resource_amendments_continuation_id_key UNIQUE (continuation_id);
ALTER TABLE ONLY public.benchmark_development_resource_amendments
    ADD CONSTRAINT benchmark_development_resource_amendments_old_grant_id_key UNIQUE (old_grant_id);
ALTER TABLE ONLY public.benchmark_development_resource_amendments
    ADD CONSTRAINT benchmark_development_resource_amendments_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.benchmark_development_resource_amendments
    ADD CONSTRAINT benchmark_development_resource_amendments_renewal_id_key UNIQUE (renewal_id);
ALTER TABLE ONLY public.benchmark_development_resource_amendments
    ADD CONSTRAINT benchmark_development_resource_amendments_successor_id_key UNIQUE (successor_id);
ALTER TABLE ONLY public.benchmark_dollar_exposures
    ADD CONSTRAINT benchmark_dollar_exposures_pkey PRIMARY KEY (call_id);
ALTER TABLE ONLY public.benchmark_execution_grants
    ADD CONSTRAINT benchmark_execution_grants_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.benchmark_execution_grants
    ADD CONSTRAINT benchmark_execution_grants_token_digest_key UNIQUE (token_digest);
ALTER TABLE ONLY public.benchmark_execution_grants
    ADD CONSTRAINT benchmark_execution_grants_trial_id_execution_epoch_key UNIQUE (trial_id, execution_epoch);
ALTER TABLE ONLY public.benchmark_full_continuations
    ADD CONSTRAINT benchmark_full_continuations_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.benchmark_full_continuations
    ADD CONSTRAINT benchmark_full_continuations_previous_continuation_id_key UNIQUE (previous_continuation_id);
ALTER TABLE ONLY public.benchmark_full_project_bindings
    ADD CONSTRAINT benchmark_full_project_bindings_account_id_key UNIQUE (account_id);
ALTER TABLE ONLY public.benchmark_full_project_bindings
    ADD CONSTRAINT benchmark_full_project_bindings_pkey PRIMARY KEY (project_id);
ALTER TABLE ONLY public.benchmark_full_project_bindings
    ADD CONSTRAINT benchmark_full_project_bindings_trial_id_key UNIQUE (trial_id);
ALTER TABLE ONLY public.benchmark_lifecycle_decisions
    ADD CONSTRAINT benchmark_lifecycle_decisions_continuation_id_key UNIQUE (continuation_id);
ALTER TABLE ONLY public.benchmark_lifecycle_decisions
    ADD CONSTRAINT benchmark_lifecycle_decisions_developer_approval_id_key UNIQUE (developer_approval_id);
ALTER TABLE ONLY public.benchmark_lifecycle_decisions
    ADD CONSTRAINT benchmark_lifecycle_decisions_pkey PRIMARY KEY (proposal_id);
ALTER TABLE ONLY public.benchmark_lifecycle_proposals
    ADD CONSTRAINT benchmark_lifecycle_proposals_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.benchmark_mission_bindings
    ADD CONSTRAINT benchmark_mission_bindings_pkey PRIMARY KEY (mission_id);
ALTER TABLE ONLY public.benchmark_native_spending_approvals
    ADD CONSTRAINT benchmark_native_spending_approvals_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.deployed_acceptance_units
    ADD CONSTRAINT deployed_acceptance_units_pkey PRIMARY KEY (project_id, purpose, unit);
ALTER TABLE ONLY public.developer_checkpoint_evidence
    ADD CONSTRAINT developer_checkpoint_evidence_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.developer_standing_authorizations
    ADD CONSTRAINT developer_standing_authorizations_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.game_specialist_bindings
    ADD CONSTRAINT game_specialist_bindings_agent_id_key UNIQUE (agent_id);
ALTER TABLE ONLY public.game_specialist_bindings
    ADD CONSTRAINT game_specialist_bindings_pkey PRIMARY KEY (actor_id);
ALTER TABLE ONLY public.managed_agents
    ADD CONSTRAINT managed_agents_actor_id_key UNIQUE (actor_id);
ALTER TABLE ONLY public.managed_agents
    ADD CONSTRAINT managed_agents_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.mission_assignments
    ADD CONSTRAINT mission_assignments_mission_id_job_key_key UNIQUE (mission_id, job_key);
ALTER TABLE ONLY public.mission_assignments
    ADD CONSTRAINT mission_assignments_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.mission_calls
    ADD CONSTRAINT mission_calls_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.model_registry
    ADD CONSTRAINT model_registry_pkey PRIMARY KEY (provider_name, normalized_model_id);
ALTER TABLE ONLY public.project_coding_capacity_receipts
    ADD CONSTRAINT project_coding_capacity_receipts_authorization_id_key UNIQUE (authorization_id);
ALTER TABLE ONLY public.project_coding_capacity_receipts
    ADD CONSTRAINT project_coding_capacity_receipts_pkey PRIMARY KEY (project_id);
ALTER TABLE ONLY public.project_coding_capacity_resume_receipts
    ADD CONSTRAINT project_coding_capacity_resume__project_id_authorization_id_key UNIQUE (project_id, authorization_id);
ALTER TABLE ONLY public.project_coding_capacity_resume_receipts
    ADD CONSTRAINT project_coding_capacity_resume__supersedes_authorization_id_key UNIQUE (supersedes_authorization_id);
ALTER TABLE ONLY public.project_coding_capacity_resume_receipts
    ADD CONSTRAINT project_coding_capacity_resume_receipts_authorization_id_key UNIQUE (authorization_id);
ALTER TABLE ONLY public.project_coding_capacity_resume_receipts
    ADD CONSTRAINT project_coding_capacity_resume_receipts_pkey PRIMARY KEY (project_id, historical_missions);
ALTER TABLE ONLY public.project_director_recoveries
    ADD CONSTRAINT project_director_recoveries_assignment_id_key UNIQUE (assignment_id);
ALTER TABLE ONLY public.project_director_recoveries
    ADD CONSTRAINT project_director_recoveries_mission_id_key UNIQUE (mission_id);
ALTER TABLE ONLY public.project_director_recoveries
    ADD CONSTRAINT project_director_recoveries_pkey PRIMARY KEY (project_id);
ALTER TABLE ONLY public.project_events
    ADD CONSTRAINT project_events_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.project_execution_windows
    ADD CONSTRAINT project_execution_windows_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.project_execution_windows
    ADD CONSTRAINT project_execution_windows_project_id_prior_cutoff_key UNIQUE (project_id, prior_cutoff);
ALTER TABLE ONLY public.project_hierarchy_recovery_receipts
    ADD CONSTRAINT project_hierarchy_recovery_receipts_pkey PRIMARY KEY (authorization_id);
ALTER TABLE ONLY public.project_hierarchy_recovery_receipts
    ADD CONSTRAINT project_hierarchy_recovery_receipts_project_id_prior_cutoff_key UNIQUE (project_id, prior_cutoff);
ALTER TABLE ONLY public.project_organization_assignments
    ADD CONSTRAINT project_organization_assignments_pkey PRIMARY KEY (assignment_id);
ALTER TABLE ONLY public.project_organization_authority
    ADD CONSTRAINT project_organization_authority_pkey PRIMARY KEY (project_id);
ALTER TABLE ONLY public.project_organization_closures
    ADD CONSTRAINT project_organization_closures_pkey PRIMARY KEY (project_id);
ALTER TABLE ONLY public.project_organization_contract_changes
    ADD CONSTRAINT project_organization_contract_changes_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.project_organization_decisions
    ADD CONSTRAINT project_organization_decisions_assignment_id_key UNIQUE (assignment_id);
ALTER TABLE ONLY public.project_organization_decisions
    ADD CONSTRAINT project_organization_decisions_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.project_organization_dependencies
    ADD CONSTRAINT project_organization_dependencies_pkey PRIMARY KEY (node_id, depends_on);
ALTER TABLE ONLY public.project_organization_exceptions
    ADD CONSTRAINT project_organization_exceptions_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.project_organization_leadership
    ADD CONSTRAINT project_organization_leadership_agent_id_key UNIQUE (agent_id);
ALTER TABLE ONLY public.project_organization_leadership
    ADD CONSTRAINT project_organization_leadership_pkey PRIMARY KEY (node_id, agent_id);
ALTER TABLE ONLY public.project_organization_nodes
    ADD CONSTRAINT project_organization_nodes_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.project_organization_nodes
    ADD CONSTRAINT project_organization_nodes_project_id_agent_id_key UNIQUE (project_id, agent_id);
ALTER TABLE ONLY public.project_organization_plans
    ADD CONSTRAINT project_organization_plans_pkey PRIMARY KEY (node_id);
ALTER TABLE ONLY public.project_organization_scope_grants
    ADD CONSTRAINT project_organization_scope_grants_pkey PRIMARY KEY (node_id, scope_hash);
ALTER TABLE ONLY public.project_organization_work
    ADD CONSTRAINT project_organization_work_mission_id_key UNIQUE (mission_id);
ALTER TABLE ONLY public.project_organization_work
    ADD CONSTRAINT project_organization_work_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.project_package_checkpoint_continuations
    ADD CONSTRAINT project_package_checkpoint_continuations_authorization_id_key UNIQUE (authorization_id);
ALTER TABLE ONLY public.project_package_checkpoint_continuations
    ADD CONSTRAINT project_package_checkpoint_continuations_pkey PRIMARY KEY (project_id);
ALTER TABLE ONLY public.project_package_completion_receipts
    ADD CONSTRAINT project_package_completion_receipts_authorization_id_key UNIQUE (authorization_id);
ALTER TABLE ONLY public.project_package_completion_receipts
    ADD CONSTRAINT project_package_completion_receipts_pkey PRIMARY KEY (project_id);
ALTER TABLE ONLY public.project_package_corrective_receipts
    ADD CONSTRAINT project_package_corrective_re_project_id_release_generation_key UNIQUE (project_id, release_generation);
ALTER TABLE ONLY public.project_package_corrective_receipts
    ADD CONSTRAINT project_package_corrective_receipts_pkey PRIMARY KEY (project_id, ordinal);
ALTER TABLE ONLY public.project_package_corrective_receipts
    ADD CONSTRAINT project_package_corrective_receipts_project_id_release_sha_key UNIQUE (project_id, release_sha);
ALTER TABLE ONLY public.project_package_corrective_receipts
    ADD CONSTRAINT project_package_corrective_receipts_receipt_id_key UNIQUE (receipt_id);
ALTER TABLE ONLY public.project_package_execution_receipts
    ADD CONSTRAINT project_package_execution_receipts_authorization_id_key UNIQUE (authorization_id);
ALTER TABLE ONLY public.project_package_execution_receipts
    ADD CONSTRAINT project_package_execution_receipts_package_id_key UNIQUE (package_id);
ALTER TABLE ONLY public.project_package_execution_receipts
    ADD CONSTRAINT project_package_execution_receipts_pkey PRIMARY KEY (project_id);
ALTER TABLE ONLY public.project_package_paid_responses
    ADD CONSTRAINT project_package_paid_responses_pkey PRIMARY KEY (request_id);
ALTER TABLE ONLY public.project_package_paid_responses
    ADD CONSTRAINT project_package_paid_responses_provider_receipt_key UNIQUE (provider_receipt);
ALTER TABLE ONLY public.project_provider_execution
    ADD CONSTRAINT project_provider_execution_pkey PRIMARY KEY (project_id);
ALTER TABLE ONLY public.project_provider_execution
    ADD CONSTRAINT project_provider_execution_singleton_key UNIQUE (singleton);
ALTER TABLE ONLY public.project_provider_requests
    ADD CONSTRAINT project_provider_requests_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.project_retest_claim_release_receipts
    ADD CONSTRAINT project_retest_claim_release_receipts_assignment_id_key UNIQUE (assignment_id);
ALTER TABLE ONLY public.project_retest_claim_release_receipts
    ADD CONSTRAINT project_retest_claim_release_receipts_pkey PRIMARY KEY (project_id);
ALTER TABLE ONLY public.project_retest_future_window_receipts
    ADD CONSTRAINT project_retest_future_window_receipts_assignment_id_key UNIQUE (assignment_id);
ALTER TABLE ONLY public.project_retest_future_window_receipts
    ADD CONSTRAINT project_retest_future_window_receipts_authorization_id_key UNIQUE (authorization_id);
ALTER TABLE ONLY public.project_retest_future_window_receipts
    ADD CONSTRAINT project_retest_future_window_receipts_mission_id_key UNIQUE (mission_id);
ALTER TABLE ONLY public.project_retest_future_window_receipts
    ADD CONSTRAINT project_retest_future_window_receipts_pkey PRIMARY KEY (project_id);
ALTER TABLE ONLY public.project_retest_production_release_gate
    ADD CONSTRAINT project_retest_production_release_gate_pkey PRIMARY KEY (project_id);
ALTER TABLE ONLY public.project_runs
    ADD CONSTRAINT project_runs_mission_id_key UNIQUE (mission_id);
ALTER TABLE ONLY public.project_runs
    ADD CONSTRAINT project_runs_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.project_runs
    ADD CONSTRAINT project_runs_project_id_ordinal_key UNIQUE (project_id, ordinal);
ALTER TABLE ONLY public.project_scope_ratification_approvals
    ADD CONSTRAINT project_scope_ratification_approvals_pkey PRIMARY KEY (proposal_id);
ALTER TABLE ONLY public.project_scope_ratification_approvals
    ADD CONSTRAINT project_scope_ratification_approvals_project_id_key UNIQUE (project_id);
ALTER TABLE ONLY public.project_work_package_attempts
    ADD CONSTRAINT project_work_package_attempts_mission_id_key UNIQUE (mission_id);
ALTER TABLE ONLY public.project_work_package_attempts
    ADD CONSTRAINT project_work_package_attempts_pkey PRIMARY KEY (package_id, attempt);
ALTER TABLE ONLY public.project_work_package_dependencies
    ADD CONSTRAINT project_work_package_dependencies_pkey PRIMARY KEY (package_id, depends_on);
ALTER TABLE ONLY public.project_work_packages
    ADD CONSTRAINT project_work_packages_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.project_work_packages
    ADD CONSTRAINT project_work_packages_project_id_milestone_index_key UNIQUE (project_id, milestone_index);
ALTER TABLE ONLY public.project_worker_admissions
    ADD CONSTRAINT project_worker_admissions_pkey PRIMARY KEY (assignment_id);
ALTER TABLE ONLY public.project_worker_contracts
    ADD CONSTRAINT project_worker_contracts_package_id_role_key UNIQUE (package_id, role);
ALTER TABLE ONLY public.project_worker_contracts
    ADD CONSTRAINT project_worker_contracts_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.project_worker_contracts
    ADD CONSTRAINT project_worker_contracts_target_assignment_key UNIQUE (target_assignment);
ALTER TABLE ONLY public.project_worker_contracts
    ADD CONSTRAINT project_worker_contracts_work_id_role_key UNIQUE (work_id, role);
ALTER TABLE ONLY public.repo_sync_runs
    ADD CONSTRAINT repo_sync_runs_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.standalone_owner_bindings
    ADD CONSTRAINT standalone_owner_bindings_chat_id_key UNIQUE (chat_id);
ALTER TABLE ONLY public.standalone_owner_bindings
    ADD CONSTRAINT standalone_owner_bindings_pkey PRIMARY KEY (owner_id, actor_id, chat_id);
ALTER TABLE ONLY public.work_projects
    ADD CONSTRAINT work_projects_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.work_projects
    ADD CONSTRAINT work_projects_request_id_key UNIQUE (request_id);
CREATE INDEX agent_missions_repo ON public.agent_missions USING btree (repository_id);
CREATE INDEX agent_tasks_actor ON public.agent_tasks USING btree (actor_id);
CREATE INDEX agent_tasks_agent_status ON public.agent_tasks USING btree (agent_id, status);
CREATE UNIQUE INDEX benchmark_one_capacity_renewal ON public.benchmark_development_resource_amendments USING btree (project_id) WHERE (capacity_renewal AND (lifecycle_proposal_id IS NULL));
CREATE UNIQUE INDEX benchmark_original_resource_amendment ON public.benchmark_development_resource_amendments USING btree (project_id) WHERE ((NOT capacity_renewal) AND (lifecycle_proposal_id IS NULL));
CREATE UNIQUE INDEX benchmark_active_native_task_approval ON public.benchmark_native_spending_approvals USING btree (trial_id, task_id) WHERE ((task_id IS NOT NULL) AND (consumed_at IS NULL) AND (revoked_at IS NULL));
CREATE UNIQUE INDEX benchmark_budget_accounts_trial_unique ON public.benchmark_budget_accounts USING btree (trial_id) WHERE (trial_id IS NOT NULL);
CREATE UNIQUE INDEX benchmark_continuation_original_account ON public.benchmark_full_continuations USING btree (account_id) WHERE (previous_continuation_id IS NULL);
CREATE UNIQUE INDEX benchmark_continuation_original_project ON public.benchmark_full_continuations USING btree (project_id) WHERE (previous_continuation_id IS NULL);
CREATE UNIQUE INDEX benchmark_continuation_original_trial ON public.benchmark_full_continuations USING btree (trial_id) WHERE (previous_continuation_id IS NULL);
CREATE UNIQUE INDEX benchmark_legacy_account_identity_unique ON public.benchmark_budget_accounts USING btree (experiment_id, arm) WHERE (trial_id IS NULL);
CREATE UNIQUE INDEX benchmark_legacy_mission_projection_unique ON public.benchmark_budget_calls USING btree (legacy_mission_call_id) WHERE (legacy_mission_call_id IS NOT NULL);
CREATE INDEX benchmark_lifecycle_proposals_project_created ON public.benchmark_lifecycle_proposals USING btree (project_id, created_at DESC);
CREATE UNIQUE INDEX benchmark_provider_receipt_namespace_uniq ON public.benchmark_budget_calls USING btree (provider_namespace, provider_request_id) WHERE ((provider_namespace IS NOT NULL) AND (provider_request_id IS NOT NULL));
CREATE UNIQUE INDEX developer_approval_single_child ON public.benchmark_native_spending_approvals USING btree (previous_developer_approval_id) WHERE (previous_developer_approval_id IS NOT NULL);
CREATE UNIQUE INDEX developer_approval_single_grant ON public.benchmark_execution_grants USING btree (developer_approval_id) WHERE (developer_approval_id IS NOT NULL);
CREATE UNIQUE INDEX developer_approval_single_proposal ON public.benchmark_native_spending_approvals USING btree (developer_proposal_id) WHERE (developer_proposal_id IS NOT NULL);
CREATE UNIQUE INDEX developer_checkpoint_evidence_stored ON public.developer_checkpoint_evidence USING btree (task_id, run_id, run_attempt) WHERE (status = 'stored'::text);
CREATE INDEX developer_checkpoint_evidence_task_run ON public.developer_checkpoint_evidence USING btree (task_id, run_id);
CREATE UNIQUE INDEX developer_checkpoint_evidence_unavailable ON public.developer_checkpoint_evidence USING btree (task_id, run_id, run_attempt) WHERE (status = 'unavailable'::text);
CREATE UNIQUE INDEX developer_original_task_authority ON public.benchmark_native_spending_approvals USING btree (task_id) WHERE ((developer_authority IS NOT NULL) AND (previous_developer_approval_id IS NULL));
CREATE UNIQUE INDEX developer_standing_authorizations_one_active ON public.developer_standing_authorizations USING btree (owner_id, COALESCE(project_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE (revoked_at IS NULL);
CREATE UNIQUE INDEX developer_task_account ON public.benchmark_budget_accounts USING btree (developer_task_id) WHERE (developer_task_id IS NOT NULL);
CREATE UNIQUE INDEX developer_task_execution_epoch ON public.benchmark_execution_grants USING btree (mission_assignment_id, execution_epoch) WHERE (developer_approval_id IS NOT NULL);
CREATE UNIQUE INDEX managed_agents_identity ON public.managed_agents USING btree (id, actor_id);
CREATE INDEX mission_assignment_claim ON public.mission_assignments USING btree (status, available_at);
CREATE INDEX mission_assignment_mission ON public.mission_assignments USING btree (mission_id);
CREATE INDEX mission_calls_job ON public.mission_calls USING btree (job_id);
CREATE INDEX mission_calls_project_continuation ON public.mission_calls USING btree (project_continuation_id);
CREATE INDEX model_registry_provider_active_idx ON public.model_registry USING btree (provider_name, is_active);
CREATE INDEX model_registry_routing_idx ON public.model_registry USING btree (routing_eligibility, confidence_tier);
CREATE UNIQUE INDEX native_pregrant_one_transport ON public.project_events USING btree (((data ->> 'approvalId'::text))) WHERE (event = 'native_pregrant_transport_claimed'::text);
CREATE UNIQUE INDEX one_executive_actor ON public.actors USING btree (actor_kind) WHERE (actor_kind = 'executive'::text);
CREATE UNIQUE INDEX project_approved_management_one_resume ON public.project_events USING btree (project_id, ((data ->> 'sourceAssignmentId'::text))) WHERE ((event = 'resume'::text) AND ((data ->> 'recovery'::text) = 'approved-management-retry'::text));
CREATE INDEX project_claim ON public.work_projects USING btree (status, lease_until, updated_at);
CREATE UNIQUE INDEX project_commissioned_research_one_resume ON public.project_events USING btree (project_id, ((data ->> 'checkpointMissionId'::text))) WHERE ((event = 'resume'::text) AND ((data ->> 'recovery'::text) = 'commissioned-research-state-recovery'::text));
CREATE UNIQUE INDEX project_deterministic_review_one_resume ON public.project_events USING btree (project_id, ((data ->> 'assignmentId'::text))) WHERE ((event = 'resume'::text) AND ((data ->> 'recovery'::text) = 'deterministic-review-commissioning'::text));
CREATE UNIQUE INDEX project_deterministic_specification_one_resume ON public.project_events USING btree (project_id, ((data ->> 'checkpointMissionId'::text))) WHERE ((event = 'resume'::text) AND ((data ->> 'recovery'::text) = 'deterministic-specification-commissioning'::text));
CREATE UNIQUE INDEX project_displaced_management_one_restore ON public.project_events USING btree (project_id, ((data ->> 'detachedMissionId'::text))) WHERE ((event = 'game_specification_checkpoint_recovered'::text) AND ((data ->> 'recoveryType'::text) = 'restore_displaced_management_checkpoint'::text));
CREATE INDEX project_history ON public.project_events USING btree (project_id, created_at);
CREATE UNIQUE INDEX project_management_archive_one_resume ON public.project_events USING btree (project_id, ((data ->> 'sourceAssignmentId'::text))) WHERE ((event = 'resume'::text) AND ((data ->> 'recovery'::text) = 'ordinary-management-archive'::text));
CREATE UNIQUE INDEX project_management_context_one_resume ON public.project_events USING btree (project_id, ((data ->> 'assignmentId'::text))) WHERE ((event = 'resume'::text) AND ((data ->> 'recovery'::text) = 'management-context-preparation'::text));
CREATE INDEX project_mission_budget ON public.agent_missions USING btree (project_id);
CREATE UNIQUE INDEX project_native_dispatch_wait_one_resume ON public.project_events USING btree (project_id, ((data ->> 'taskId'::text))) WHERE ((event = 'resume'::text) AND ((data ->> 'recovery'::text) = 'ordinary-native-dispatch-wait'::text));
CREATE UNIQUE INDEX project_one_director ON public.project_organization_nodes USING btree (project_id) WHERE (kind = 'project_director'::text);
CREATE UNIQUE INDEX project_provider_one_pending_request ON public.project_provider_requests USING btree (project_id) WHERE (resolved_at IS NULL);
CREATE UNIQUE INDEX project_provider_unique_inference ON public.project_provider_requests USING btree (assignment_id, execution_attempt, request_hash) WHERE (operation = 'inference'::text);
CREATE UNIQUE INDEX project_rejected_specification_one_recovery ON public.project_events USING btree (project_id, ((data ->> 'sourceJobId'::text))) WHERE ((event = 'game_specification_checkpoint_recovered'::text) AND ((data ->> 'recoveryType'::text) = 'retained_rejected_specification_correction'::text));
CREATE UNIQUE INDEX project_research_evidence_one_resume ON public.project_events USING btree (project_id, ((data ->> 'checkpointMissionId'::text))) WHERE ((event = 'resume'::text) AND ((data ->> 'recovery'::text) = 'commissioned-research-evidence-recovery'::text));
CREATE UNIQUE INDEX project_research_request_one_resume ON public.project_events USING btree (project_id, ((data ->> 'failureAssignmentId'::text))) WHERE ((event = 'resume'::text) AND ((data ->> 'recovery'::text) = 'commissioned-research-request-recovery'::text));
CREATE UNIQUE INDEX project_research_resource_one_resume ON public.project_events USING btree (project_id, ((data ->> 'checkpointMissionId'::text))) WHERE ((event = 'resume'::text) AND ((data ->> 'recovery'::text) = 'commissioned-research-resource-recovery'::text));
CREATE UNIQUE INDEX project_retained_package_one_resume ON public.project_events USING btree (project_id, ((data ->> 'sourceAssignmentId'::text))) WHERE ((event = 'resume'::text) AND ((data ->> 'recovery'::text) = 'deterministic-package-commissioning'::text));
CREATE UNIQUE INDEX project_retained_package_one_transport_retry ON public.project_events USING btree (project_id, ((data ->> 'assignmentId'::text)), ((data ->> 'priorAttempts'::text))) WHERE (event = 'retained_package_transport_retry'::text);
CREATE UNIQUE INDEX project_retained_transport_one_watchdog_completion ON public.project_events USING btree (project_id, ((data ->> 'transportRetryId'::text))) WHERE (event = 'retained_package_transport_watchdog_continued'::text);
CREATE UNIQUE INDEX project_review_settlement_consumed_once ON public.project_events USING btree (project_id, ((data ->> 'receiptId'::text))) WHERE (event = 'development_review_settlement_consumed'::text);
CREATE UNIQUE INDEX project_unstarted_research_one_resume ON public.project_events USING btree (project_id, ((data ->> 'checkpointMissionId'::text))) WHERE ((event = 'resume'::text) AND ((data ->> 'recovery'::text) = 'unstarted-research-commissioning'::text));
CREATE INDEX repo_sync_runs_repository_created_idx ON public.repo_sync_runs USING btree (repository_full_name, created_at DESC);
CREATE UNIQUE INDEX task4a_capacity_one_successor ON public.project_events USING btree (project_id, event) WHERE (event = ANY (ARRAY['task4a_capacity_owner_authorized'::text, 'task4a_capacity_execution_authorized'::text, 'task4a_capacity_execution_claimed'::text, 'task4a_capacity_execution_submitted'::text]));
CREATE UNIQUE INDEX task4a_failed_dispatch_one_claim ON public.project_events USING btree (project_id) WHERE (event = 'task4a_failed_dispatch_recovery_claimed'::text);
CREATE UNIQUE INDEX task4a_failed_dispatch_one_owner ON public.project_events USING btree (project_id) WHERE (event = 'task4a_failed_dispatch_owner_authorized'::text);
CREATE UNIQUE INDEX task4a_failed_dispatch_one_submitted ON public.project_events USING btree (project_id) WHERE (event = 'task4a_failed_dispatch_recovery_submitted'::text);
CREATE UNIQUE INDEX task4a_final_one_successor ON public.project_events USING btree (project_id, event) WHERE (event = ANY (ARRAY['task4a_final_owner_authorized'::text, 'task4a_final_execution_authorized'::text, 'task4a_final_inference_authorized'::text, 'task4a_final_dispatch_authorized'::text, 'task4a_final_execution_claimed'::text, 'task4a_final_execution_submitted'::text]));
CREATE UNIQUE INDEX task4a_one_blocked_dispatch_owner_recovery ON public.project_events USING btree (project_id) WHERE (event = 'task4a_blocked_dispatch_owner_recovered'::text);
CREATE UNIQUE INDEX task4a_one_paid_execution_consent ON public.project_events USING btree (project_id) WHERE (event = 'task4a_failed_dispatch_paid_execution_authorized'::text);
CREATE UNIQUE INDEX task4a_postpaid_release_handoff_one ON public.project_events USING btree (project_id, event) WHERE (event = 'task4a_postpaid_release_handoff_authorized'::text);
CREATE UNIQUE INDEX task4a_postpaid_unique_receipts ON public.project_events USING btree (project_id, event) WHERE (event = ANY (ARRAY['task4a_postpaid_owner_authorized'::text, 'task4a_postpaid_redispatch_authorized'::text, 'task4a_postpaid_paid_authorized'::text, 'task4a_postpaid_dispatch_claimed'::text, 'task4a_postpaid_dispatch_submitted'::text]));
CREATE UNIQUE INDEX task4a_provider_receipt_once ON public.mission_calls USING btree (project_provider_request_id) WHERE (project_provider_request_id IS NOT NULL);
CREATE UNIQUE INDEX task4a_replacement_one ON public.project_events USING btree (project_id, event) WHERE (event = ANY (ARRAY['task4a_replacement_authorized'::text, 'task4a_replacement_claimed'::text, 'task4a_replacement_submitted'::text]));
CREATE UNIQUE INDEX task4a_single_saved_specification_recovery ON public.project_events USING btree (project_id) WHERE (event = 'task4a_saved_specification_recovered'::text);
CREATE UNIQUE INDEX task4a_verifier_one_release_handoff ON public.project_events USING btree (project_id, event) WHERE (event = 'task4a_verifier_release_handoff_authorized'::text);
CREATE UNIQUE INDEX task4a_verifier_one_successor ON public.project_events USING btree (project_id, event) WHERE (event = ANY (ARRAY['task4a_verifier_owner_authorized'::text, 'task4a_verifier_execution_authorized'::text, 'task4a_verifier_inference_authorized'::text, 'task4a_verifier_dispatch_authorized'::text, 'task4a_verifier_execution_claimed'::text, 'task4a_verifier_execution_submitted'::text]));
CREATE UNIQUE INDEX work_projects_active_chat ON public.work_projects USING btree (chat_id) WHERE ((status <> ALL (ARRAY['completed'::text, 'stopped'::text, 'failed'::text])) AND (NOT COALESCE(((status = 'blocked'::text) AND (phase = ANY (ARRAY['assessment'::text, 'browser_check'::text, 'delivery'::text])) AND (repository_id IS NOT NULL) AND (verified_sha ~ '^[a-f0-9]{40}$'::text) AND (approved_hash ~ '^[a-f0-9]{64}$'::text) AND (approved_hash = approval_hash) AND (jsonb_typeof(spec) = 'object'::text) AND (jsonb_typeof((spec -> 'finalContract'::text)) = 'object'::text) AND (active_mission_id IS NULL) AND (lease IS NULL) AND (lease_until IS NULL)), false)));
ALTER TABLE ONLY public.actors
    ADD CONSTRAINT actors_parent_actor_id_fkey FOREIGN KEY (parent_actor_id) REFERENCES public.actors(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.agent_missions
    ADD CONSTRAINT agent_missions_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.agent_missions
    ADD CONSTRAINT agent_missions_repository_id_fkey FOREIGN KEY (repository_id) REFERENCES public.repo_sync_runs(id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.agent_tasks
    ADD CONSTRAINT agent_tasks_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.actors(id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.agent_tasks
    ADD CONSTRAINT agent_tasks_agent_id_actor_id_fkey FOREIGN KEY (agent_id, actor_id) REFERENCES public.managed_agents(id, actor_id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.agent_tasks
    ADD CONSTRAINT agent_tasks_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES public.managed_agents(id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.agent_tasks
    ADD CONSTRAINT agent_tasks_repository_id_fkey FOREIGN KEY (repository_id) REFERENCES public.repo_sync_runs(id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.benchmark_budget_accounts
    ADD CONSTRAINT benchmark_budget_accounts_developer_project_id_fkey FOREIGN KEY (developer_project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.benchmark_budget_accounts
    ADD CONSTRAINT benchmark_budget_accounts_developer_task_id_fkey FOREIGN KEY (developer_task_id) REFERENCES public.agent_tasks(id);
ALTER TABLE ONLY public.benchmark_budget_calls
    ADD CONSTRAINT benchmark_budget_calls_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.benchmark_budget_accounts(id);
ALTER TABLE ONLY public.benchmark_budget_calls
    ADD CONSTRAINT benchmark_budget_calls_continuation_id_fkey FOREIGN KEY (continuation_id) REFERENCES public.benchmark_full_continuations(id);
ALTER TABLE ONLY public.benchmark_budget_calls
    ADD CONSTRAINT benchmark_budget_calls_legacy_mission_call_id_fkey FOREIGN KEY (legacy_mission_call_id) REFERENCES public.mission_calls(id);
ALTER TABLE ONLY public.benchmark_development_renewals
    ADD CONSTRAINT benchmark_development_renewals_approval_id_fkey FOREIGN KEY (approval_id) REFERENCES public.benchmark_native_spending_approvals(id);
ALTER TABLE ONLY public.benchmark_development_renewals
    ADD CONSTRAINT benchmark_development_renewals_continuation_id_fkey FOREIGN KEY (continuation_id) REFERENCES public.benchmark_full_continuations(id);
ALTER TABLE ONLY public.benchmark_development_renewals
    ADD CONSTRAINT benchmark_development_renewals_mission_id_fkey FOREIGN KEY (mission_id) REFERENCES public.agent_missions(id);
ALTER TABLE ONLY public.benchmark_development_renewals
    ADD CONSTRAINT benchmark_development_renewals_previous_approval_id_fkey FOREIGN KEY (previous_approval_id) REFERENCES public.benchmark_native_spending_approvals(id);
ALTER TABLE ONLY public.benchmark_development_renewals
    ADD CONSTRAINT benchmark_development_renewals_task_id_fkey FOREIGN KEY (task_id) REFERENCES public.agent_tasks(id);
ALTER TABLE ONLY public.benchmark_development_resource_amendments
    ADD CONSTRAINT benchmark_development_resource_amend_lifecycle_proposal_id_fkey FOREIGN KEY (lifecycle_proposal_id) REFERENCES public.benchmark_lifecycle_proposals(id);
ALTER TABLE ONLY public.benchmark_development_resource_amendments
    ADD CONSTRAINT benchmark_development_resource_amendments_approval_id_fkey FOREIGN KEY (approval_id) REFERENCES public.benchmark_native_spending_approvals(id);
ALTER TABLE ONLY public.benchmark_development_resource_amendments
    ADD CONSTRAINT benchmark_development_resource_amendments_continuation_id_fkey FOREIGN KEY (continuation_id) REFERENCES public.benchmark_full_continuations(id);
ALTER TABLE ONLY public.benchmark_development_resource_amendments
    ADD CONSTRAINT benchmark_development_resource_amendments_mission_id_fkey FOREIGN KEY (mission_id) REFERENCES public.agent_missions(id);
ALTER TABLE ONLY public.benchmark_development_resource_amendments
    ADD CONSTRAINT benchmark_development_resource_amendments_old_grant_id_fkey FOREIGN KEY (old_grant_id) REFERENCES public.benchmark_execution_grants(id);
ALTER TABLE ONLY public.benchmark_development_resource_amendments
    ADD CONSTRAINT benchmark_development_resource_amendments_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.benchmark_development_resource_amendments
    ADD CONSTRAINT benchmark_development_resource_amendments_renewal_id_fkey FOREIGN KEY (renewal_id) REFERENCES public.benchmark_development_renewals(id);
ALTER TABLE ONLY public.benchmark_development_resource_amendments
    ADD CONSTRAINT benchmark_development_resource_amendments_task_id_fkey FOREIGN KEY (task_id) REFERENCES public.agent_tasks(id);
ALTER TABLE ONLY public.benchmark_dollar_exposures
    ADD CONSTRAINT benchmark_dollar_exposures_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.benchmark_budget_accounts(id);
ALTER TABLE ONLY public.benchmark_dollar_exposures
    ADD CONSTRAINT benchmark_dollar_exposures_call_id_fkey FOREIGN KEY (call_id) REFERENCES public.benchmark_budget_calls(id);
ALTER TABLE ONLY public.benchmark_execution_grants
    ADD CONSTRAINT benchmark_execution_grants_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.benchmark_budget_accounts(id);
ALTER TABLE ONLY public.benchmark_execution_grants
    ADD CONSTRAINT benchmark_execution_grants_continuation_id_fkey FOREIGN KEY (continuation_id) REFERENCES public.benchmark_full_continuations(id);
ALTER TABLE ONLY public.benchmark_execution_grants
    ADD CONSTRAINT benchmark_execution_grants_developer_approval_id_fkey FOREIGN KEY (developer_approval_id) REFERENCES public.benchmark_native_spending_approvals(id);
ALTER TABLE ONLY public.benchmark_execution_grants
    ADD CONSTRAINT benchmark_execution_grants_mission_assignment_id_fkey FOREIGN KEY (mission_assignment_id) REFERENCES public.mission_assignments(id);
ALTER TABLE ONLY public.benchmark_execution_grants
    ADD CONSTRAINT benchmark_execution_grants_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.benchmark_full_continuations
    ADD CONSTRAINT benchmark_full_continuations_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.benchmark_budget_accounts(id);
ALTER TABLE ONLY public.benchmark_full_continuations
    ADD CONSTRAINT benchmark_full_continuations_previous_continuation_id_fkey FOREIGN KEY (previous_continuation_id) REFERENCES public.benchmark_full_continuations(id);
ALTER TABLE ONLY public.benchmark_full_continuations
    ADD CONSTRAINT benchmark_full_continuations_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.benchmark_full_continuations
    ADD CONSTRAINT benchmark_full_continuations_source_mission_id_fkey FOREIGN KEY (source_mission_id) REFERENCES public.agent_missions(id);
ALTER TABLE ONLY public.benchmark_full_project_bindings
    ADD CONSTRAINT benchmark_full_project_bindings_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.benchmark_budget_accounts(id);
ALTER TABLE ONLY public.benchmark_full_project_bindings
    ADD CONSTRAINT benchmark_full_project_bindings_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.benchmark_lifecycle_decisions
    ADD CONSTRAINT benchmark_lifecycle_decisions_continuation_id_fkey FOREIGN KEY (continuation_id) REFERENCES public.benchmark_full_continuations(id);
ALTER TABLE ONLY public.benchmark_lifecycle_decisions
    ADD CONSTRAINT benchmark_lifecycle_decisions_developer_approval_id_fkey FOREIGN KEY (developer_approval_id) REFERENCES public.benchmark_native_spending_approvals(id);
ALTER TABLE ONLY public.benchmark_lifecycle_decisions
    ADD CONSTRAINT benchmark_lifecycle_decisions_proposal_id_fkey FOREIGN KEY (proposal_id) REFERENCES public.benchmark_lifecycle_proposals(id);
ALTER TABLE ONLY public.benchmark_lifecycle_proposals
    ADD CONSTRAINT benchmark_lifecycle_proposals_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.benchmark_lifecycle_proposals
    ADD CONSTRAINT benchmark_lifecycle_proposals_task_id_fkey FOREIGN KEY (task_id) REFERENCES public.agent_tasks(id);
ALTER TABLE ONLY public.benchmark_mission_bindings
    ADD CONSTRAINT benchmark_mission_bindings_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.benchmark_budget_accounts(id);
ALTER TABLE ONLY public.benchmark_mission_bindings
    ADD CONSTRAINT benchmark_mission_bindings_developer_project_id_fkey FOREIGN KEY (developer_project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.benchmark_mission_bindings
    ADD CONSTRAINT benchmark_mission_bindings_mission_id_fkey FOREIGN KEY (mission_id) REFERENCES public.agent_missions(id);
ALTER TABLE ONLY public.benchmark_native_spending_approvals
    ADD CONSTRAINT benchmark_native_spending_app_previous_developer_approval__fkey FOREIGN KEY (previous_developer_approval_id) REFERENCES public.benchmark_native_spending_approvals(id);
ALTER TABLE ONLY public.benchmark_native_spending_approvals
    ADD CONSTRAINT benchmark_native_spending_approvals_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.benchmark_budget_accounts(id);
ALTER TABLE ONLY public.benchmark_native_spending_approvals
    ADD CONSTRAINT benchmark_native_spending_approvals_continuation_id_fkey FOREIGN KEY (continuation_id) REFERENCES public.benchmark_full_continuations(id);
ALTER TABLE ONLY public.benchmark_native_spending_approvals
    ADD CONSTRAINT benchmark_native_spending_approvals_developer_proposal_id_fkey FOREIGN KEY (developer_proposal_id) REFERENCES public.benchmark_lifecycle_proposals(id);
ALTER TABLE ONLY public.benchmark_native_spending_approvals
    ADD CONSTRAINT benchmark_native_spending_approvals_mission_assignment_id_fkey FOREIGN KEY (mission_assignment_id) REFERENCES public.mission_assignments(id);
ALTER TABLE ONLY public.benchmark_native_spending_approvals
    ADD CONSTRAINT benchmark_native_spending_approvals_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.benchmark_native_spending_approvals
    ADD CONSTRAINT benchmark_native_spending_approvals_task_id_fkey FOREIGN KEY (task_id) REFERENCES public.agent_tasks(id);
ALTER TABLE ONLY public.deployed_acceptance_units
    ADD CONSTRAINT deployed_acceptance_units_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.developer_checkpoint_evidence
    ADD CONSTRAINT developer_checkpoint_evidence_task_id_fkey FOREIGN KEY (task_id) REFERENCES public.agent_tasks(id);
ALTER TABLE ONLY public.game_specialist_bindings
    ADD CONSTRAINT game_specialist_bindings_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.actors(id);
ALTER TABLE ONLY public.game_specialist_bindings
    ADD CONSTRAINT game_specialist_bindings_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES public.managed_agents(id);
ALTER TABLE ONLY public.managed_agents
    ADD CONSTRAINT managed_agents_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.actors(id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.mission_assignments
    ADD CONSTRAINT mission_assignments_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES public.managed_agents(id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.mission_assignments
    ADD CONSTRAINT mission_assignments_mission_id_fkey FOREIGN KEY (mission_id) REFERENCES public.agent_missions(id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.mission_calls
    ADD CONSTRAINT mission_calls_job_id_fkey FOREIGN KEY (job_id) REFERENCES public.mission_assignments(id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.project_coding_capacity_receipts
    ADD CONSTRAINT project_coding_capacity_receipts_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_coding_capacity_resume_receipts
    ADD CONSTRAINT project_coding_capacity_resum_project_id_supersedes_author_fkey FOREIGN KEY (project_id, supersedes_authorization_id) REFERENCES public.project_coding_capacity_resume_receipts(project_id, authorization_id);
ALTER TABLE ONLY public.project_coding_capacity_resume_receipts
    ADD CONSTRAINT project_coding_capacity_resume_rece_prior_authorization_id_fkey FOREIGN KEY (prior_authorization_id) REFERENCES public.project_coding_capacity_receipts(authorization_id);
ALTER TABLE ONLY public.project_coding_capacity_resume_receipts
    ADD CONSTRAINT project_coding_capacity_resume_receip_source_assignment_id_fkey FOREIGN KEY (source_assignment_id) REFERENCES public.mission_assignments(id);
ALTER TABLE ONLY public.project_coding_capacity_resume_receipts
    ADD CONSTRAINT project_coding_capacity_resume_receipts_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.project_coding_capacity_receipts(project_id);
ALTER TABLE ONLY public.project_coding_capacity_resume_receipts
    ADD CONSTRAINT project_coding_capacity_resume_receipts_source_mission_id_fkey FOREIGN KEY (source_mission_id) REFERENCES public.agent_missions(id);
ALTER TABLE ONLY public.project_director_recoveries
    ADD CONSTRAINT project_director_recoveries_assignment_id_fkey FOREIGN KEY (assignment_id) REFERENCES public.mission_assignments(id);
ALTER TABLE ONLY public.project_director_recoveries
    ADD CONSTRAINT project_director_recoveries_mission_id_fkey FOREIGN KEY (mission_id) REFERENCES public.agent_missions(id);
ALTER TABLE ONLY public.project_director_recoveries
    ADD CONSTRAINT project_director_recoveries_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.project_provider_execution(project_id);
ALTER TABLE ONLY public.project_events
    ADD CONSTRAINT project_events_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_execution_windows
    ADD CONSTRAINT project_execution_windows_decision_id_fkey FOREIGN KEY (decision_id) REFERENCES public.project_organization_decisions(id);
ALTER TABLE ONLY public.project_execution_windows
    ADD CONSTRAINT project_execution_windows_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_hierarchy_recovery_receipts
    ADD CONSTRAINT project_hierarchy_recovery_receipts_authorization_id_fkey FOREIGN KEY (authorization_id) REFERENCES public.project_execution_windows(id);
ALTER TABLE ONLY public.project_hierarchy_recovery_receipts
    ADD CONSTRAINT project_hierarchy_recovery_receipts_decision_id_fkey FOREIGN KEY (decision_id) REFERENCES public.project_organization_decisions(id);
ALTER TABLE ONLY public.project_hierarchy_recovery_receipts
    ADD CONSTRAINT project_hierarchy_recovery_receipts_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_organization_assignments
    ADD CONSTRAINT project_organization_assignments_assignment_id_fkey FOREIGN KEY (assignment_id) REFERENCES public.mission_assignments(id);
ALTER TABLE ONLY public.project_organization_assignments
    ADD CONSTRAINT project_organization_assignments_node_id_fkey FOREIGN KEY (node_id) REFERENCES public.project_organization_nodes(id);
ALTER TABLE ONLY public.project_organization_authority
    ADD CONSTRAINT project_organization_authority_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_organization_closures
    ADD CONSTRAINT project_organization_closures_decision_id_fkey FOREIGN KEY (decision_id) REFERENCES public.project_organization_decisions(id);
ALTER TABLE ONLY public.project_organization_closures
    ADD CONSTRAINT project_organization_closures_director_id_fkey FOREIGN KEY (director_id) REFERENCES public.project_organization_nodes(id);
ALTER TABLE ONLY public.project_organization_closures
    ADD CONSTRAINT project_organization_closures_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_organization_contract_changes
    ADD CONSTRAINT project_organization_contract_changes_decision_id_fkey FOREIGN KEY (decision_id) REFERENCES public.project_organization_decisions(id);
ALTER TABLE ONLY public.project_organization_contract_changes
    ADD CONSTRAINT project_organization_contract_changes_node_id_fkey FOREIGN KEY (node_id) REFERENCES public.project_organization_nodes(id);
ALTER TABLE ONLY public.project_organization_contract_changes
    ADD CONSTRAINT project_organization_contract_changes_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_organization_contract_changes
    ADD CONSTRAINT project_organization_contract_changes_window_id_fkey FOREIGN KEY (window_id) REFERENCES public.project_execution_windows(id);
ALTER TABLE ONLY public.project_organization_decisions
    ADD CONSTRAINT project_organization_decisions_assignment_id_fkey FOREIGN KEY (assignment_id) REFERENCES public.mission_assignments(id);
ALTER TABLE ONLY public.project_organization_decisions
    ADD CONSTRAINT project_organization_decisions_node_id_fkey FOREIGN KEY (node_id) REFERENCES public.project_organization_nodes(id);
ALTER TABLE ONLY public.project_organization_decisions
    ADD CONSTRAINT project_organization_decisions_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_organization_dependencies
    ADD CONSTRAINT project_organization_dependencies_depends_on_fkey FOREIGN KEY (depends_on) REFERENCES public.project_organization_nodes(id);
ALTER TABLE ONLY public.project_organization_dependencies
    ADD CONSTRAINT project_organization_dependencies_node_id_fkey FOREIGN KEY (node_id) REFERENCES public.project_organization_nodes(id);
ALTER TABLE ONLY public.project_organization_dependencies
    ADD CONSTRAINT project_organization_dependencies_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_organization_exceptions
    ADD CONSTRAINT project_organization_exceptions_origin_id_fkey FOREIGN KEY (origin_id) REFERENCES public.project_organization_nodes(id);
ALTER TABLE ONLY public.project_organization_exceptions
    ADD CONSTRAINT project_organization_exceptions_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES public.project_organization_nodes(id);
ALTER TABLE ONLY public.project_organization_exceptions
    ADD CONSTRAINT project_organization_exceptions_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_organization_leadership
    ADD CONSTRAINT project_organization_leadership_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES public.managed_agents(id);
ALTER TABLE ONLY public.project_organization_leadership
    ADD CONSTRAINT project_organization_leadership_node_id_fkey FOREIGN KEY (node_id) REFERENCES public.project_organization_nodes(id);
ALTER TABLE ONLY public.project_organization_nodes
    ADD CONSTRAINT project_organization_nodes_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES public.managed_agents(id);
ALTER TABLE ONLY public.project_organization_nodes
    ADD CONSTRAINT project_organization_nodes_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.project_organization_nodes(id);
ALTER TABLE ONLY public.project_organization_nodes
    ADD CONSTRAINT project_organization_nodes_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_organization_plans
    ADD CONSTRAINT project_organization_plans_node_id_fkey FOREIGN KEY (node_id) REFERENCES public.project_organization_nodes(id);
ALTER TABLE ONLY public.project_organization_scope_grants
    ADD CONSTRAINT project_organization_scope_grants_node_id_fkey FOREIGN KEY (node_id) REFERENCES public.project_organization_nodes(id);
ALTER TABLE ONLY public.project_organization_scope_grants
    ADD CONSTRAINT project_organization_scope_grants_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.project_organization_nodes(id);
ALTER TABLE ONLY public.project_organization_work
    ADD CONSTRAINT project_organization_work_decision_id_fkey FOREIGN KEY (decision_id) REFERENCES public.project_organization_decisions(id);
ALTER TABLE ONLY public.project_organization_work
    ADD CONSTRAINT project_organization_work_mission_id_fkey FOREIGN KEY (mission_id) REFERENCES public.agent_missions(id);
ALTER TABLE ONLY public.project_organization_work
    ADD CONSTRAINT project_organization_work_node_id_fkey FOREIGN KEY (node_id) REFERENCES public.project_organization_nodes(id);
ALTER TABLE ONLY public.project_organization_work
    ADD CONSTRAINT project_organization_work_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_package_checkpoint_continuations
    ADD CONSTRAINT project_package_checkpoint_continuations_assignment_id_fkey FOREIGN KEY (assignment_id) REFERENCES public.mission_assignments(id);
ALTER TABLE ONLY public.project_package_checkpoint_continuations
    ADD CONSTRAINT project_package_checkpoint_continuations_authorization_id_fkey FOREIGN KEY (authorization_id) REFERENCES public.project_execution_windows(id);
ALTER TABLE ONLY public.project_package_checkpoint_continuations
    ADD CONSTRAINT project_package_checkpoint_continuations_mission_id_fkey FOREIGN KEY (mission_id) REFERENCES public.agent_missions(id);
ALTER TABLE ONLY public.project_package_checkpoint_continuations
    ADD CONSTRAINT project_package_checkpoint_continuations_package_id_fkey FOREIGN KEY (package_id) REFERENCES public.project_work_packages(id);
ALTER TABLE ONLY public.project_package_checkpoint_continuations
    ADD CONSTRAINT project_package_checkpoint_continuations_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_package_completion_receipts
    ADD CONSTRAINT project_package_completion_receip_prior_release_receipt_id_fkey FOREIGN KEY (prior_release_receipt_id) REFERENCES public.project_package_corrective_receipts(receipt_id);
ALTER TABLE ONLY public.project_package_completion_receipts
    ADD CONSTRAINT project_package_completion_receipts_failed_assignment_id_fkey FOREIGN KEY (failed_assignment_id) REFERENCES public.mission_assignments(id);
ALTER TABLE ONLY public.project_package_completion_receipts
    ADD CONSTRAINT project_package_completion_receipts_failed_mission_id_fkey FOREIGN KEY (failed_mission_id) REFERENCES public.agent_missions(id);
ALTER TABLE ONLY public.project_package_completion_receipts
    ADD CONSTRAINT project_package_completion_receipts_package_id_fkey FOREIGN KEY (package_id) REFERENCES public.project_work_packages(id);
ALTER TABLE ONLY public.project_package_completion_receipts
    ADD CONSTRAINT project_package_completion_receipts_prior_request_id_fkey FOREIGN KEY (prior_request_id) REFERENCES public.project_provider_requests(id);
ALTER TABLE ONLY public.project_package_completion_receipts
    ADD CONSTRAINT project_package_completion_receipts_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_package_completion_receipts
    ADD CONSTRAINT project_package_completion_receipts_root_authorization_id_fkey FOREIGN KEY (root_authorization_id) REFERENCES public.project_package_corrective_receipts(receipt_id);
ALTER TABLE ONLY public.project_package_corrective_receipts
    ADD CONSTRAINT project_package_corrective_receipts_package_id_fkey FOREIGN KEY (package_id) REFERENCES public.project_work_packages(id);
ALTER TABLE ONLY public.project_package_corrective_receipts
    ADD CONSTRAINT project_package_corrective_receipts_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_package_execution_receipts
    ADD CONSTRAINT project_package_execution_receipts_package_id_fkey FOREIGN KEY (package_id) REFERENCES public.project_work_packages(id);
ALTER TABLE ONLY public.project_package_execution_receipts
    ADD CONSTRAINT project_package_execution_receipts_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_package_paid_responses
    ADD CONSTRAINT project_package_paid_responses_assignment_id_fkey FOREIGN KEY (assignment_id) REFERENCES public.mission_assignments(id);
ALTER TABLE ONLY public.project_package_paid_responses
    ADD CONSTRAINT project_package_paid_responses_mission_id_fkey FOREIGN KEY (mission_id) REFERENCES public.agent_missions(id);
ALTER TABLE ONLY public.project_package_paid_responses
    ADD CONSTRAINT project_package_paid_responses_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_package_paid_responses
    ADD CONSTRAINT project_package_paid_responses_request_id_fkey FOREIGN KEY (request_id) REFERENCES public.project_provider_requests(id);
ALTER TABLE ONLY public.project_provider_execution
    ADD CONSTRAINT project_provider_execution_continuation_decision_id_fkey FOREIGN KEY (continuation_decision_id) REFERENCES public.project_organization_decisions(id);
ALTER TABLE ONLY public.project_provider_execution
    ADD CONSTRAINT project_provider_execution_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_provider_execution
    ADD CONSTRAINT project_provider_execution_window_id_fkey FOREIGN KEY (window_id) REFERENCES public.project_execution_windows(id);
ALTER TABLE ONLY public.project_provider_requests
    ADD CONSTRAINT project_provider_requests_assignment_id_fkey FOREIGN KEY (assignment_id) REFERENCES public.mission_assignments(id);
ALTER TABLE ONLY public.project_provider_requests
    ADD CONSTRAINT project_provider_requests_mission_id_fkey FOREIGN KEY (mission_id) REFERENCES public.agent_missions(id);
ALTER TABLE ONLY public.project_provider_requests
    ADD CONSTRAINT project_provider_requests_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.project_provider_execution(project_id);
ALTER TABLE ONLY public.project_provider_requests
    ADD CONSTRAINT project_provider_requests_worker_id_fkey FOREIGN KEY (worker_id) REFERENCES public.managed_agents(id);
ALTER TABLE ONLY public.project_retest_claim_release_receipts
    ADD CONSTRAINT project_retest_claim_release_receipts_assignment_id_fkey FOREIGN KEY (assignment_id) REFERENCES public.mission_assignments(id);
ALTER TABLE ONLY public.project_retest_claim_release_receipts
    ADD CONSTRAINT project_retest_claim_release_receipts_mission_id_fkey FOREIGN KEY (mission_id) REFERENCES public.agent_missions(id);
ALTER TABLE ONLY public.project_retest_claim_release_receipts
    ADD CONSTRAINT project_retest_claim_release_receipts_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_retest_claim_release_receipts
    ADD CONSTRAINT project_retest_claim_release_receipts_source_mission_id_fkey FOREIGN KEY (source_mission_id) REFERENCES public.agent_missions(id);
ALTER TABLE ONLY public.project_retest_claim_release_receipts
    ADD CONSTRAINT project_retest_claim_release_receipts_window_id_fkey FOREIGN KEY (window_id) REFERENCES public.project_execution_windows(id);
ALTER TABLE ONLY public.project_retest_future_window_receipts
    ADD CONSTRAINT project_retest_future_window_receipts_assignment_id_fkey FOREIGN KEY (assignment_id) REFERENCES public.mission_assignments(id);
ALTER TABLE ONLY public.project_retest_future_window_receipts
    ADD CONSTRAINT project_retest_future_window_receipts_authorization_id_fkey FOREIGN KEY (authorization_id) REFERENCES public.project_execution_windows(id);
ALTER TABLE ONLY public.project_retest_future_window_receipts
    ADD CONSTRAINT project_retest_future_window_receipts_mission_id_fkey FOREIGN KEY (mission_id) REFERENCES public.agent_missions(id);
ALTER TABLE ONLY public.project_retest_future_window_receipts
    ADD CONSTRAINT project_retest_future_window_receipts_prior_window_id_fkey FOREIGN KEY (prior_window_id) REFERENCES public.project_execution_windows(id);
ALTER TABLE ONLY public.project_retest_future_window_receipts
    ADD CONSTRAINT project_retest_future_window_receipts_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_retest_future_window_receipts
    ADD CONSTRAINT project_retest_future_window_receipts_source_mission_id_fkey FOREIGN KEY (source_mission_id) REFERENCES public.agent_missions(id);
ALTER TABLE ONLY public.project_retest_production_release_gate
    ADD CONSTRAINT project_retest_production_release_gate_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_runs
    ADD CONSTRAINT project_runs_mission_id_fkey FOREIGN KEY (mission_id) REFERENCES public.agent_missions(id);
ALTER TABLE ONLY public.project_runs
    ADD CONSTRAINT project_runs_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_scope_ratification_approvals
    ADD CONSTRAINT project_scope_ratification_approvals_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_work_package_attempts
    ADD CONSTRAINT project_work_package_attempts_mission_id_fkey FOREIGN KEY (mission_id) REFERENCES public.agent_missions(id);
ALTER TABLE ONLY public.project_work_package_attempts
    ADD CONSTRAINT project_work_package_attempts_package_id_fkey FOREIGN KEY (package_id) REFERENCES public.project_work_packages(id);
ALTER TABLE ONLY public.project_work_package_dependencies
    ADD CONSTRAINT project_work_package_dependencies_depends_on_fkey FOREIGN KEY (depends_on) REFERENCES public.project_work_packages(id);
ALTER TABLE ONLY public.project_work_package_dependencies
    ADD CONSTRAINT project_work_package_dependencies_package_id_fkey FOREIGN KEY (package_id) REFERENCES public.project_work_packages(id);
ALTER TABLE ONLY public.project_work_packages
    ADD CONSTRAINT project_work_packages_commissioned_by_fkey FOREIGN KEY (commissioned_by) REFERENCES public.mission_assignments(id);
ALTER TABLE ONLY public.project_work_packages
    ADD CONSTRAINT project_work_packages_manager_id_fkey FOREIGN KEY (manager_id) REFERENCES public.project_organization_nodes(id);
ALTER TABLE ONLY public.project_work_packages
    ADD CONSTRAINT project_work_packages_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_work_packages
    ADD CONSTRAINT project_work_packages_reviewer_id_fkey FOREIGN KEY (reviewer_id) REFERENCES public.project_organization_nodes(id);
ALTER TABLE ONLY public.project_work_packages
    ADD CONSTRAINT project_work_packages_worker_id_fkey FOREIGN KEY (worker_id) REFERENCES public.project_organization_nodes(id);
ALTER TABLE ONLY public.project_work_packages
    ADD CONSTRAINT project_work_packages_writer_id_fkey FOREIGN KEY (writer_id) REFERENCES public.project_organization_nodes(id);
ALTER TABLE ONLY public.project_worker_admissions
    ADD CONSTRAINT project_worker_admissions_assignment_id_fkey FOREIGN KEY (assignment_id) REFERENCES public.mission_assignments(id);
ALTER TABLE ONLY public.project_worker_admissions
    ADD CONSTRAINT project_worker_admissions_contract_id_fkey FOREIGN KEY (contract_id) REFERENCES public.project_worker_contracts(id);
ALTER TABLE ONLY public.project_worker_contracts
    ADD CONSTRAINT project_worker_contracts_decision_assignment_fkey FOREIGN KEY (decision_assignment) REFERENCES public.mission_assignments(id);
ALTER TABLE ONLY public.project_worker_contracts
    ADD CONSTRAINT project_worker_contracts_manager_id_fkey FOREIGN KEY (manager_id) REFERENCES public.project_organization_nodes(id);
ALTER TABLE ONLY public.project_worker_contracts
    ADD CONSTRAINT project_worker_contracts_package_id_fkey FOREIGN KEY (package_id) REFERENCES public.project_work_packages(id);
ALTER TABLE ONLY public.project_worker_contracts
    ADD CONSTRAINT project_worker_contracts_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.work_projects(id);
ALTER TABLE ONLY public.project_worker_contracts
    ADD CONSTRAINT project_worker_contracts_target_assignment_fkey FOREIGN KEY (target_assignment) REFERENCES public.mission_assignments(id);
ALTER TABLE ONLY public.project_worker_contracts
    ADD CONSTRAINT project_worker_contracts_work_id_fkey FOREIGN KEY (work_id) REFERENCES public.project_organization_work(id);
ALTER TABLE ONLY public.project_worker_contracts
    ADD CONSTRAINT project_worker_contracts_worker_id_fkey FOREIGN KEY (worker_id) REFERENCES public.project_organization_nodes(id);
ALTER TABLE ONLY public.work_projects
    ADD CONSTRAINT work_projects_active_mission_id_fkey FOREIGN KEY (active_mission_id) REFERENCES public.agent_missions(id);
ALTER TABLE ONLY public.work_projects
    ADD CONSTRAINT work_projects_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.actors(id);
ALTER TABLE ONLY public.work_projects
    ADD CONSTRAINT work_projects_repository_id_fkey FOREIGN KEY (repository_id) REFERENCES public.repo_sync_runs(id);
CREATE TRIGGER accepted_assessment_event_guard BEFORE INSERT OR DELETE OR UPDATE ON public.project_events FOR EACH ROW EXECUTE FUNCTION public.project_org_accepted_assessment_event_guard();
CREATE TRIGGER benchmark_bind_full_project_mission AFTER INSERT OR UPDATE OF project_id ON public.agent_missions FOR EACH ROW EXECUTE FUNCTION public.benchmark_bind_full_project_mission();
CREATE TRIGGER developer_assessment_account AFTER INSERT OR UPDATE OF project_id, project_kind ON public.agent_missions FOR EACH ROW EXECUTE FUNCTION public.developer_bind_assessment_account();
CREATE TRIGGER game_project_mission_guard BEFORE UPDATE OF project_id ON public.agent_missions FOR EACH ROW EXECUTE FUNCTION public.guard_game_project_mission();
CREATE TRIGGER nonbillable_release_event_guard BEFORE INSERT OR DELETE OR UPDATE ON public.project_events FOR EACH ROW EXECUTE FUNCTION public.project_org_nonbillable_release_event_guard();
CREATE TRIGGER package_visual_correction_event_guard BEFORE INSERT OR DELETE OR UPDATE ON public.project_events FOR EACH ROW EXECUTE FUNCTION public.project_org_package_visual_correction_event_guard();
CREATE TRIGGER project_coding_capacity_resource_guard BEFORE UPDATE ON public.work_projects FOR EACH ROW EXECUTE FUNCTION public.project_org_coding_capacity_resource_guard();
CREATE TRIGGER project_completion_contract BEFORE INSERT OR UPDATE ON public.work_projects FOR EACH ROW EXECUTE FUNCTION public.project_completion_contract();
CREATE TRIGGER project_followup_event_guard BEFORE INSERT OR DELETE OR UPDATE ON public.project_events FOR EACH ROW EXECUTE FUNCTION public.project_followup_event_guard();
CREATE TRIGGER project_followup_insert_guard BEFORE INSERT OR UPDATE ON public.work_projects FOR EACH ROW EXECUTE FUNCTION public.project_followup_insert_guard();
CREATE TRIGGER project_org_assignment_guard BEFORE INSERT OR UPDATE ON public.mission_assignments FOR EACH ROW EXECUTE FUNCTION public.project_org_execution_guard();
CREATE TRIGGER project_org_bind AFTER INSERT OR UPDATE OF agent_id, role, payload ON public.mission_assignments FOR EACH ROW EXECUTE FUNCTION public.project_org_bind_assignment();
CREATE TRIGGER project_org_call_admission BEFORE INSERT ON public.mission_calls FOR EACH ROW EXECUTE FUNCTION public.project_org_call_guard();
CREATE TRIGGER project_org_close BEFORE UPDATE OF status ON public.work_projects FOR EACH ROW EXECUTE FUNCTION public.project_org_closure_guard();
CREATE TRIGGER project_org_immutable BEFORE DELETE OR UPDATE ON public.project_organization_nodes FOR EACH ROW EXECUTE FUNCTION public.project_org_identity_guard();
CREATE TRIGGER project_org_mission_execution AFTER INSERT OR UPDATE OF project_id, project_kind ON public.agent_missions FOR EACH ROW EXECUTE FUNCTION public.project_org_mission_binding();
CREATE TRIGGER project_org_outcome AFTER UPDATE OF status ON public.mission_assignments FOR EACH ROW EXECUTE FUNCTION public.project_org_worker_outcome();
CREATE TRIGGER project_org_reporting BEFORE INSERT OR UPDATE ON public.project_organization_nodes FOR EACH ROW EXECUTE FUNCTION public.project_org_reporting_guard();
CREATE TRIGGER project_org_submission_invalidate BEFORE UPDATE OF status, evidence, parent_id, agent_id, scope_hash ON public.project_organization_nodes FOR EACH ROW EXECUTE FUNCTION public.project_org_invalidate_submission();
CREATE TRIGGER project_org_task_guard BEFORE INSERT OR UPDATE ON public.agent_tasks FOR EACH ROW EXECUTE FUNCTION public.project_org_execution_guard();
CREATE TRIGGER project_org_version BEFORE UPDATE ON public.work_projects FOR EACH ROW EXECUTE FUNCTION public.project_org_version_guard();
CREATE TRIGGER project_provider_scope BEFORE UPDATE ON public.work_projects FOR EACH ROW EXECUTE FUNCTION public.project_provider_scope_guard();
CREATE TRIGGER project_review_settlement_consumption_guard BEFORE INSERT OR DELETE OR UPDATE ON public.project_events FOR EACH ROW EXECUTE FUNCTION public.project_review_settlement_consumption_guard();
CREATE TRIGGER project_smart_assignment AFTER INSERT OR UPDATE ON public.mission_assignments FOR EACH ROW EXECUTE FUNCTION public.project_smart_assignment_guard();
CREATE TRIGGER project_smart_call BEFORE INSERT ON public.mission_calls FOR EACH ROW EXECUTE FUNCTION public.project_smart_call_guard();
CREATE TRIGGER project_smart_metadata BEFORE UPDATE ON public.mission_assignments FOR EACH ROW EXECUTE FUNCTION public.project_smart_metadata_guard();
CREATE TRIGGER project_smart_mission AFTER UPDATE ON public.agent_missions FOR EACH ROW EXECUTE FUNCTION public.project_smart_mission_guard();
CREATE TRIGGER project_smart_native_call BEFORE INSERT ON public.benchmark_budget_calls FOR EACH ROW EXECUTE FUNCTION public.project_smart_call_guard();
CREATE TRIGGER visual_correction_evidence_guard BEFORE INSERT OR DELETE OR UPDATE ON public.project_events FOR EACH ROW EXECUTE FUNCTION public.project_org_visual_correction_evidence_guard();

reset check_function_bodies;
