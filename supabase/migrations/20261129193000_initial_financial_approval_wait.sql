-- Waiting for the owner's first financial approval is not stalled execution.
-- This predicate is deliberately limited to a project that has never started
-- work. It does not excuse a stalled mission, a changed scope or used authority.
begin;
create function public.project_initial_financial_wait(p public.work_projects)
returns boolean language sql stable security definer set search_path=public,pg_temp as $$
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
$$;
revoke all on function public.project_initial_financial_wait(public.work_projects) from public,anon,authenticated,service_role;

do $$ declare body text; anchor text:=' -- Existing engineering workflows can legitimately run for more than an hour.';
begin
 select pg_get_functiondef('public.finish_work_project(uuid,uuid,text,jsonb)'::regprocedure) into body;
 if strpos(body,anchor)=0 then raise exception 'Existing completion watchdog anchor missing';end if;
 body:=replace(body,anchor,$insert$
 -- The existing lease/deadline gate above remains authoritative. Only the
 -- database-proven initial owner wait suspends the execution inactivity clock.
 if action='wait' and payload->>'detail'='Project financial authority is required before management inference'
  and public.project_initial_financial_wait(p)
  and not exists(select 1 from public.project_organization_authority where project_id=p.id) then
  update public.work_projects set progress_signature=null,progress_since=null where id=p.id;
  return public.finish_work_project_lifecycle(p_id,p_lease,action,payload);
 end if;
$insert$||anchor);
 execute body;
end $$;

-- Reconcile the demonstrated pre-fix false watchdog block. The saved owner
-- grant is evidence, never amended or replaced here. All execution admission,
-- budget, scope and independent acceptance gates still run after resumption.
create function public.resume_initial_financial_approval_wait(p_id uuid)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare p work_projects;a project_organization_authority;b project_events;w project_events;g project_events;
 expected text:='No new completed artifact or external execution transition for 00:45:00 in research. Work is blocked; saved results and charges are retained.';
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from work_projects where id=p_id for update;
 if p.id is null or p.status<>'blocked' or p.deadline<=now() or p.lease is not null or p.lease_until is not null
  or p.detail is distinct from expected or not public.project_initial_financial_wait(p) then return false;end if;
 select * into a from project_organization_authority where project_id=p.id;
 if a.project_id is null or not a.autonomous_execution or a.ceiling_microusd<=0 or a.per_call_microusd<=0
  or a.per_call_microusd>a.ceiling_microusd or not standalone_verify_scope(a.owner_id,p.actor_id,p.chat_id)
  or a.objective_hash is distinct from encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex') then return false;end if;
 select * into b from project_events where project_id=p.id and event='block' order by created_at desc,id desc limit 1;
 if b.id is null or b.created_at is distinct from p.updated_at or b.data->>'detail' is distinct from expected
  or b.data->'impediment' is distinct from p.impediment or b.created_at>=a.created_at then return false;end if;
 select * into w from project_events where project_id=p.id and created_at<b.created_at order by created_at desc,id desc limit 1;
 if w.event is distinct from 'wait' or w.data->>'detail' is distinct from 'Project financial authority is required before management inference' then return false;end if;
 select * into g from project_events where project_id=p.id and event='organization_financial_authority'
  and created_at=a.created_at order by id limit 1;
 if g.id is null or g.data is distinct from jsonb_build_object('owner',a.owner_id,'objectiveHash',a.objective_hash,
  'ceilingMicrousd',a.ceiling_microusd,'perCallMicrousd',a.per_call_microusd,'autonomousExecution',true,
  'terms',jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,'repositoryId',p.repository_id,
    'repository',p.repository_full_name,'deadline',g.data->'terms'->>'deadline',
    'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance)))
  or (g.data->'terms'->>'deadline')::timestamptz is distinct from p.deadline
  or exists(select 1 from project_events where project_id=p.id and created_at>b.created_at and id<>g.id)
 then return false;end if;
 update work_projects set status='running',detail='Owner financial approval recorded; continuing the saved project.',
  progress_signature=null,progress_since=null,impediment=null,updated_at=now() where id=p.id;
 insert into project_events(project_id,event,data) values(p.id,'initial_financial_approval_wait_resumed',
  jsonb_build_object('blockEventId',b.id,'authorizationEventId',g.id,'authorityCreatedAt',a.created_at,
   'reason','Initial owner approval wait was incorrectly counted as execution inactivity.',
   'financialAuthorityChanged',false,'scopeApprovalChanged',false,'newMissionStarted',false));
 return true;
end $$;
revoke all on function public.resume_initial_financial_approval_wait(uuid) from public,anon,authenticated,service_role;

-- Complete the existing atomic owner-approval operation. A valid replay may
-- reconcile an old false block, but cannot amend the grant or replay any work.
do $$ declare body text;
 replay_anchor text:=$old$  return true;
 end if;
 insert into project_organization_authority$old$;
 final_anchor text:=$old$ return true;
end $old$;
begin
 select pg_get_functiondef('public.project_org_authorize(uuid,uuid,text,numeric,numeric,boolean,jsonb)'::regprocedure) into body;
 if strpos(body,replay_anchor)=0 or strpos(body,final_anchor)=0 then raise exception 'Existing exact owner authorization anchors missing';end if;
 body:=replace(body,replay_anchor,$new$  perform public.resume_initial_financial_approval_wait(p.id);
  return true;
 end if;
 insert into project_organization_authority$new$);
 body:=replace(body,final_anchor,$new$ -- The first grant may race the next financial-wait poll after upgrade.
 -- Start its execution clock afresh; an idempotent approval replay never does.
 if p.status='running' and p.detail='Project financial authority is required before management inference'
  and public.project_initial_financial_wait(p) then
  update public.work_projects set progress_signature=null,progress_since=null where id=p.id;
 end if;
 perform public.resume_initial_financial_approval_wait(p.id);
 return true;
end $new$);
 execute body;
end $$;

-- Repair only previously recorded, currently authorized instances of this
-- demonstrated defect. No ongoing scan, new grant or worker is introduced.
do $$ declare candidate uuid;begin
 for candidate in select id from public.work_projects
  where status='blocked' and organization_version=1 and phase='research'
 loop perform public.resume_initial_financial_approval_wait(candidate);end loop;
end $$;
commit;
