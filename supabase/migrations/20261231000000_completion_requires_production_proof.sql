-- One status says that a project is complete: work_projects.status='completed'. It was written when the development was
-- accepted, before any release, and a release that failed on production left it there. From here on:
--   running    development, its repair and its independent review
--   verifying  the development is accepted; the release brings it to production and proves it there
--   completed  production has proven every outcome of the latest definition of done. Nothing else writes this
--   blocked    a release that stopped, among other stops. It stays so until the release is retried
-- The release is the only writer of 'completed', in the transaction that records its proof, and the database refuses the
-- status without that proof, whoever writes it. The review of the development keeps its guards; they now guard 'verifying'.
begin;
select pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));

alter table public.work_projects drop constraint if exists work_projects_status_check;
alter table public.work_projects add constraint work_projects_status_check check (status in
 ('running','awaiting_input','awaiting_approval','paused','blocked','stopped','verifying','completed','failed'));

-- Whether production has proven every outcome of the latest definition for exactly this verified work.
create or replace function public.project_production_proven(p public.work_projects)
returns boolean language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select exists(select 1 from public.project_releases r
  join lateral (select definition_hash from public.project_definitions where project_id=p.id order by version desc limit 1) d on true
  where r.project_id=p.id and r.verified_sha=p.verified_sha and r.scope_hash=p.approved_hash and r.state='released'
   and r.production_commit is not null and r.live_acceptance->'passed'='true'::jsonb
   and r.live_acceptance->>'headSha'=r.production_commit and r.live_acceptance->>'projectId'=p.id::text
   and r.live_acceptance#>>'{definition,hash}'=d.definition_hash
   and public.project_definition_unmet(r,r.live_acceptance)='{}'::text[])
$function$;

-- A release that stopped and did not return its project to a repair. Only a retry of that release goes on from here.
create or replace function public.project_release_escalated(p_project uuid)
returns boolean language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select exists(select 1 from public.work_projects p join public.project_releases r on r.project_id=p.id and r.verified_sha=p.verified_sha
  where p.id=p_project and p.status='blocked' and r.state='failed'
   and not exists(select 1 from public.project_reopenings x where x.release_id=r.id))
$function$;

create or replace function public.project_completion_guard()
returns trigger language plpgsql security definer set search_path to 'public','pg_temp' as $function$
begin
 if tg_op='INSERT' then
  if new.status in ('verifying','completed') then raise exception 'PROJECT_COMPLETION_UNPROVEN'; end if;
  return new;
 end if;
 if old.status='completed' then
  -- Only the owner's change of the definition, in this transaction, takes the finished work back to its verification.
  if (new.status,new.verified_sha,new.approved_hash) is distinct from (old.status,old.verified_sha,old.approved_hash)
   and not (new.status='verifying' and new.verified_sha=old.verified_sha and new.approved_hash=old.approved_hash
    and exists(select 1 from public.project_definitions d where d.project_id=new.id and d.source='owner_amendment' and d.transaction_id=txid_current())
    and exists(select 1 from public.project_releases r where r.project_id=new.id and r.verified_sha=new.verified_sha and r.closed_at is null))
  then raise exception 'PROJECT_COMPLETION_TERMINAL'; end if;
  return new;
 end if;
 if new.status is not distinct from old.status then return new; end if;
 if new.status='completed' then
  if old.status<>'verifying' or not public.project_production_proven(new) then raise exception 'PROJECT_COMPLETION_UNPROVEN'; end if;
 elsif new.status='verifying' then
  -- The first time the guards of the accepted development decide; later only the open release of the same work.
  if exists(select 1 from public.project_releases r where r.project_id=new.id and r.verified_sha=new.verified_sha)
   and not exists(select 1 from public.project_releases r where r.project_id=new.id and r.verified_sha=new.verified_sha and r.closed_at is null)
  then raise exception 'PROJECT_RELEASE_CLOSED'; end if;
 elsif old.status='verifying' and new.status not in ('blocked','stopped','failed') then
  raise exception 'PROJECT_RELEASE_IN_PROGRESS';
 elsif old.status='blocked' and new.status not in ('stopped','failed') and public.project_release_escalated(new.id) then
  raise exception 'PROJECT_RELEASE_ESCALATED';
 end if;
 return new;
end $function$;

-- Statuses recorded under the old rule: a project with a definition of done that production has not proven is not complete.
drop trigger if exists project_completion_terminal on public.work_projects;
drop trigger if exists project_completion_guard on public.work_projects;
with corrected as (
 update public.work_projects p set status='blocked',active_mission_id=null,updated_at=now(),
  detail='Not complete: production has not proven every requirement of its definition of done. All finished work is kept.'
 where p.status='completed' and exists(select 1 from public.project_definitions d where d.project_id=p.id)
  and not public.project_production_proven(p) returning p.id,p.verified_sha)
insert into public.project_events(project_id,event,data)
 select id,'project_completion_corrected',jsonb_build_object('from','completed','to','blocked','verifiedSha',verified_sha,
  'reason','The recorded production evidence does not prove every outcome of the latest definition of done.') from corrected;

create trigger project_completion_guard before insert or update of status,verified_sha,approved_hash on public.work_projects
 for each row execute function public.project_completion_guard();
drop function if exists public.project_completion_terminal();

-- Every other function keeps its text except for the lines named here. A changed predecessor stops the migration.
create or replace function pg_temp.patch(p_function text,p_old text,p_new text) returns void language plpgsql as $patch$
declare body text;
begin
 if to_regprocedure(p_function) is null then return; end if;
 body:=pg_get_functiondef(to_regprocedure(p_function));
 if position(p_new in body)>0 then return; end if;
 if position(p_old in body)=0 then raise exception '% changed',p_function; end if;
 execute replace(body,p_old,p_new);
end $patch$;

do $changes$
declare f text; finish constant text:='public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)';
begin
 -- The accepted development goes to its verification.
 perform pg_temp.patch(finish,$o$update work_projects set status='completed',result=p_data->>'result',detail='Integrated result independently approved and delivered to the original chat.' where id=p.id;$o$,
  $n$update work_projects set status='verifying',result=p_data->>'result',detail='Development is finished and independently reviewed. The project is not complete until production has proven every requirement.' where id=p.id;$n$);
 perform pg_temp.patch('public.project_assessment_completion_guard()',$o$ if new.status='completed' and old.status is distinct from 'completed' then$o$,
  $n$ if new.status='verifying' and old.status is distinct from 'verifying'
  and not exists(select 1 from public.project_releases r where r.project_id=new.id and r.verified_sha=new.verified_sha) then$n$);
 perform pg_temp.patch('public.project_org_closure_guard()',$o$ IF new.organization_version=1 AND new.status='completed' AND old.status IS DISTINCT FROM 'completed' THEN$o$,
  $n$ IF new.organization_version=1 AND new.status='verifying' AND old.status IS DISTINCT FROM 'verifying'
  AND NOT EXISTS(SELECT 1 FROM public.project_releases r WHERE r.project_id=new.id AND r.verified_sha=new.verified_sha) THEN$n$);
 -- What every worker is told. A project keeps the text its authority was given for.
 perform pg_temp.patch('public.project_completion_contract()',$o$independent review and deployed acceptance pass; then deliver$o$,
  $n$independent review and deployed acceptance pass, and production then proves every requirement of the definition of done; only that completes the project. Then deliver$n$);
 perform pg_temp.patch('public.project_completion_contract()',$o$ if tg_op='UPDATE' and old.completion_contract is not null then$o$,
  $n$ if tg_op='UPDATE' and old.completion_contract is not null then
  new.completion_contract:=new.completion_contract||jsonb_build_object('stoppingCondition',old.completion_contract->'stoppingCondition');$n$);

 -- The release takes a project in its verification, starts for every such project, and says so when it cannot start.
 perform pg_temp.patch('public.project_release_claim(integer)',$o$    where p.status = 'completed' and p.verified_sha is not null
      and not exists (select 1 from project_releases known
                      where known.project_id = p.id and known.verified_sha = p.verified_sha)
      and project_release_authorized(p.id)
      and not exists (select 1 from project_events e where e.project_id = p.id
                      and e.event = 'project_release_unavailable' and e.data->>'verifiedSha' = p.verified_sha)$o$,
  $n$    where p.verified_sha is not null
      and not exists (select 1 from project_releases known
                      where known.project_id = p.id and known.verified_sha = p.verified_sha)
      and (p.status = 'verifying' or p.status = 'blocked' and p.phase = 'assessment' and project_release_authorized(p.id)
        and not exists (select 1 from project_events later where later.event = 'project_change_requested'
                        and later.data->>'sourceProjectId' = p.id::text)
        and exists (select 1 from project_events e where e.project_id = p.id and e.event = 'project_release_unavailable'
                    and e.data->>'verifiedSha' = p.verified_sha and e.data->>'reason' = 'release_not_authorized')
        and not exists (select 1 from project_events e where e.project_id = p.id and e.event = 'project_release_unavailable'
                    and e.data->>'verifiedSha' = p.verified_sha and e.data->>'reason' <> 'release_not_authorized'))$n$);
 f:='public.project_release_request(uuid)';
 perform pg_temp.patch(f,$o$  if p.status <> 'completed' or coalesce(p.verified_sha, '') !~ '^[a-f0-9]{40}$' then
    return jsonb_build_object('created', false, 'reason', 'project_not_completed');$o$,
  $n$  if coalesce(p.verified_sha, '') !~ '^[a-f0-9]{40}$' or p.status <> 'verifying' and not (p.status = 'blocked'
    and exists (select 1 from project_events e where e.project_id = p.id and e.event = 'project_release_unavailable'
      and e.data->>'verifiedSha' = p.verified_sha)) then
    return jsonb_build_object('created', false, 'reason', 'development_not_accepted');$n$);
 perform pg_temp.patch(f,$o$  if approval is null then
    return jsonb_build_object('created', false, 'reason', 'release_not_authorized');
  end if;

  prefixes := p.completion_contract->'allowedPaths';
  if p.approved_hash is null$o$,$n$  prefixes := p.completion_contract->'allowedPaths';
  if approval is null then
    reason := 'release_not_authorized';
  elsif p.approved_hash is null$n$);
 perform pg_temp.patch(f,$o$    return jsonb_build_object('created', false, 'reason', reason);
  end if;

  insert into project_releases($o$,$n$    if p.status = 'verifying' then
      update work_projects set status = 'blocked', active_mission_id = null, updated_at = now(),
        detail = 'Development is finished and reviewed, but it cannot be released to production (' || reason
          || '), so the project is not complete. All finished work is kept.' where id = p.id returning * into p;
      perform project_publish(p.id, p.detail);
    end if;
    return jsonb_build_object('created', false, 'reason', reason);
  end if;

  insert into project_releases($n$);
 perform pg_temp.patch(f,$o$  return jsonb_build_object('created', true, 'release', to_jsonb(created));$o$,
  $n$  update work_projects set status = 'verifying', detail = 'The release to production has started; the project is not complete until production has proven every requirement.',
    updated_at = now() where id = p.id and status = 'blocked';
  return jsonb_build_object('created', true, 'release', to_jsonb(created));$n$);
 perform pg_temp.patch('public.project_release_project(public.project_releases,boolean)',$o$p.id is null or p.status <> 'completed' or$o$,
  $n$p.id is null or not (p.status = 'verifying' or p_release.state = 'failed' and project_release_escalated(p.id)) or$n$);
 perform pg_temp.patch('public.project_release_eligibility(uuid)',$o$'completed', p.status = 'completed' and p.verified_sha is not null,$o$,
  $n$'developmentAccepted', p.status in ('verifying', 'completed') and p.verified_sha is not null, 'completed', p.status = 'completed',$n$);

 -- The proof completes the project in the transaction that records it.
 f:='public.project_release_transition(uuid,uuid,text,jsonb,text)';
 perform pg_temp.patch(f,$o$    note := 'Released to production: ' || (acceptance->>'url') || ' (commit ' || r.merge_sha || ').';$o$,
  $n$    note := 'Complete: production has proven every requirement at ' || (acceptance->>'url') || ' (commit ' || r.production_commit || ').';
    update work_projects set status = 'completed', result = note, lease = null, lease_until = null where id = r.project_id;
    insert into project_events(project_id, event, data) select r.project_id, 'project_completed', jsonb_build_object(
      'releaseId', r.id, 'verifiedSha', r.verified_sha, 'productionCommit', r.production_commit,
      'definitionVersion', d.version, 'definitionHash', d.definition_hash)
      from project_definitions d where d.project_id = r.project_id order by d.version desc limit 1;$n$);
 -- A release that stops leaves its project blocked, with all of its evidence.
 f:='public.project_release_close_failed(public.project_releases,text,jsonb,text)';
 perform pg_temp.patch(f,$o$  -- The project stays completed with its verified evidence; only the note changes.
  update work_projects set detail = 'Release to production stopped (' || r.failure_reason || ' during ' || r.failed_from
    || '). The completed project and its verified evidence are unchanged.', updated_at = now()
    where id = r.project_id and status = 'completed' and verified_sha = r.verified_sha;$o$,
  $n$  update work_projects set status = 'blocked', active_mission_id = null, lease = null, lease_until = null, updated_at = now(),
    detail = 'Not complete: the release to production stopped (' || r.failure_reason || ' during ' || r.failed_from
      || '). All finished work and its evidence are kept.'
    where id = r.project_id and status = 'verifying' and verified_sha = r.verified_sha;$n$);
 perform pg_temp.patch(f,$o$where id = r.project_id and status = 'completed' and verified_sha = r.verified_sha) then$o$,
  $n$where id = r.project_id and status = 'blocked' and verified_sha = r.verified_sha) then$n$);
 perform pg_temp.patch('public.project_release_retry(uuid,text)',$o$  perform project_release_event(r, 'project_release_retried', archived);$o$,
  $n$  update work_projects set status = 'verifying', detail = 'The release to production was started again; the project is not complete until production has proven every requirement.',
    updated_at = now() where id = r.project_id;
  perform project_release_event(r, 'project_release_retried', archived);$n$);
 perform pg_temp.patch('public.project_release_retry(uuid,text)',$o$unchanged completed project, live owner authority$o$,$n$unchanged verified work, live owner authority$n$);
 f:='public.project_definition_amend(uuid,jsonb,text,text)';
 perform pg_temp.patch(f,$o$ if r.state='released' then
  archived:=$o$,$n$ if p.status='completed' and r.state is distinct from 'released' then raise exception 'PROJECT_DEFINITION_AMENDMENT_REFUSED'; end if;
 if r.state='released' then
  archived:=$n$);
 perform pg_temp.patch(f,$o$  update public.work_projects set detail='Its definition of done changed: the live result is verified again on production.',updated_at=now() where id=p.id;$o$,
  $n$  update public.work_projects set status='verifying',detail='Its definition of done changed: the project is not complete until production has proven the new one.',
   updated_at=now() where id=p.id returning * into p;
  perform public.project_publish(p.id,p.detail);$n$);

 -- No recovery takes up a project in or after its release.
 perform pg_temp.patch('public.project_standing_resume(uuid,jsonb)',$o$ if not found or p.status<>'blocked' or p.organization_version<>1 or p.deadline<=now() then return null; end if;$o$,
  $n$ if not found or p.status<>'blocked' or p.organization_version<>1 or p.deadline<=now() or public.project_release_escalated(p.id) then return null; end if;$n$);
 perform pg_temp.patch('public.discover_recovery_cases()',$o$ where p.status='blocked' and p.updated_at>now()-interval '12 hours'$o$,
  $n$ where p.status='blocked' and not public.project_release_escalated(p.id) and p.updated_at>now()-interval '12 hours'$n$);
 perform pg_temp.patch('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)',$o$ elsif p_action in ('pause','stop') and p.status not in ('completed','stopped') then$o$,
  $n$ elsif p_action='resume' and public.project_release_escalated(p.id) then null;
 elsif p_action in ('pause','stop') and p.status not in ('completed','stopped') then$n$);
end $changes$;

drop trigger if exists project_assessment_completion_guard on public.work_projects;
do $trigger$
begin
 if to_regprocedure('public.project_assessment_completion_guard()') is not null then
  create trigger project_assessment_completion_guard before update of status on public.work_projects
   for each row when (old.status is distinct from new.status and new.status='verifying') execute function public.project_assessment_completion_guard();
 end if;
end $trigger$;

-- The stage of a project. It is derived from the one status and the release; 'complete' means the status and nothing else.
create or replace function public.project_lifecycle(p_project uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public','pg_temp' as $function$
declare p public.work_projects; r public.project_releases; d public.project_definitions; stage text; unmet text[];
begin
 select * into p from public.work_projects where id=p_project;
 if p.id is null then return null; end if;
 select * into r from public.project_releases where project_id=p.id and verified_sha=p.verified_sha order by created_at desc limit 1;
 select * into d from public.project_definitions where project_id=p.id order by version desc limit 1;
 stage:=case
  when p.status='completed' then 'complete'
  when public.project_release_escalated(p.id) then 'release_blocked'
  when p.status<>'verifying' then case when p.phase in ('delivery','browser_check','assessment') then 'independent_qa' else 'development' end
  when r.id is null or r.production_commit is null then 'ready_for_deployment'
  when not exists(select 1 from public.deployed_acceptance_units u where u.project_id=p.id
    and u.purpose in ('release_production','release_live') and u.head_sha=r.production_commit) then 'deployed'
  else 'production_verification' end;
 if r.state='released' then unmet:=public.project_definition_unmet(r,r.live_acceptance); end if;
 return jsonb_build_object('stage',stage,'status',p.status,'complete',p.status='completed','definitionVersion',d.version,'productionCommit',r.production_commit,
  'outcomes',(select jsonb_agg(jsonb_build_object('id','R'||o.n,'criteria',o.v->'criteria',
    'proven',unmet is not null and not ('R'||o.n=any(unmet))) order by o.n)
   from jsonb_array_elements(d.definition->'outcomes') with ordinality o(v,n)));
end $function$;

revoke all on function public.project_production_proven(public.work_projects) from public,anon,authenticated;
revoke all on function public.project_release_escalated(uuid) from public,anon,authenticated;
revoke all on function public.project_completion_guard() from public,anon,authenticated;
grant execute on function public.project_release_escalated(uuid),public.project_production_proven(public.work_projects) to service_role;
commit;
