-- An owner-requested change starts a fresh ordinary project. Prior software is
-- source context, never inherited scope, spending, or acceptance authority.
begin;

-- A drained final-stage rejection can be retained while a new owner request
-- starts with fresh authority. Missing proof stays in the active-chat index.
drop index public.work_projects_active_chat;
create unique index work_projects_active_chat on public.work_projects(chat_id)
where status not in ('completed','stopped','failed') and not coalesce(
 status='blocked' and phase in ('assessment','browser_check','delivery')
 and repository_id is not null and verified_sha~'^[a-f0-9]{40}$'
 and approved_hash~'^[a-f0-9]{64}$' and approved_hash=approval_hash
 and jsonb_typeof(spec)='object' and jsonb_typeof(spec->'finalContract')='object'
 and active_mission_id is null and lease is null and lease_until is null,false);

-- The ordinary creators run as their caller. They cannot use the index
-- exception; only the authenticated definer below validates a drained source.
do $$begin
 if exists(select 1 from pg_proc where oid in (
  'public.create_work_project(uuid,text,uuid,uuid,text,uuid)'::regprocedure,
  'public.create_game_work_project(uuid,text,uuid,uuid,text,uuid)'::regprocedure) and prosecdef)
 then raise exception 'Ordinary project creation must remain security invoker';end if;
end $$;
create function public.project_followup_insert_guard() returns trigger
language plpgsql security invoker set search_path=public,pg_temp as $$
begin
 if new.status not in ('completed','stopped','failed') and
  (tg_op='INSERT' or old.status in ('completed','stopped','failed') or new.chat_id is distinct from old.chat_id) then
  perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
  if current_user<>'postgres' and exists(select 1 from work_projects where chat_id=new.chat_id and status not in ('completed','stopped','failed'))
  then raise exception 'An existing active project requires authenticated follow-up creation';end if;
 end if;
 return new;
end $$;
create trigger project_followup_insert_guard before insert or update on public.work_projects
for each row execute function public.project_followup_insert_guard();

create function public.project_followup_source_eligible(p public.work_projects) returns boolean
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(p.status in ('completed','stopped','failed') or (
  p.status='blocked' and p.phase in ('assessment','browser_check','delivery')
  and p.repository_id is not null and p.verified_sha~'^[a-f0-9]{40}$'
  and p.approved_hash~'^[a-f0-9]{64}$' and p.approved_hash=p.approval_hash
  and jsonb_typeof(p.spec)='object' and jsonb_typeof(p.spec->'finalContract')='object'
  and p.active_mission_id is null and p.lease is null and p.lease_until is null
  and not exists(select 1 from agent_missions m where m.project_id=p.id and m.status in ('draft','running','awaiting_approval'))
  -- Unleased queued placeholders in blocked/stopped historical missions cannot
  -- run independently. Preserve them; do not rewrite unsuccessful history.
  and not exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id where m.project_id=p.id
   and (j.status in ('running','waiting_external','awaiting_approval') or j.lease is not null or j.lease_until is not null))
  and not exists(select 1 from project_organization_work where project_id=p.id and status in ('queued','running'))
  and not exists(select 1 from agent_tasks t join mission_assignments j on j.id=t.id join agent_missions m on m.id=j.mission_id
   where m.project_id=p.id and t.status in ('running','pending','dispatching','submitted'))
  and not exists(select 1 from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id
   where m.project_id=p.id and c.status='reserved')
  and not exists(select 1 from project_provider_requests where project_id=p.id and resolved_at is null)
 ),false)
$$;

create function public.project_followup_event_guard() returns trigger
language plpgsql set search_path=public,pg_temp as $$
begin
 if (tg_op<>'INSERT' and old.event='project_change_requested')
  or (tg_op<>'DELETE' and new.event='project_change_requested') then
  if tg_op<>'INSERT' then raise exception 'Project change source is immutable';end if;
  if current_user<>'postgres' then raise exception 'Project changes require the authenticated creation RPC';end if;
 end if;
 if tg_op='DELETE' then return old;end if;return new;
end $$;
create trigger project_followup_event_guard before insert or update or delete on public.project_events
for each row execute function public.project_followup_event_guard();

create function public.project_followup_source(p_project uuid) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare p work_projects;s work_projects;e project_events;source jsonb;entries integer;verified boolean:=false;browser jsonb;
begin
 select * into p from work_projects where id=p_project;
 if not found then return null;end if;
 select count(*) into entries from project_events where project_id=p.id and event='project_change_requested';
 if entries=0 then return null;end if;
 if entries<>1 then raise exception 'Project change source is ambiguous';end if;
 select * into strict e from project_events where project_id=p.id and event='project_change_requested';
 select * into s from work_projects where id=(e.data->>'sourceProjectId')::uuid;
 source:=jsonb_build_object('status',s.status,'phase',s.phase,'activeMissionId',s.active_mission_id,'objective',s.objective,'clarifications',s.clarifications,'profile',s.profile,
  'repositoryId',s.repository_id,'repositoryFullName',coalesce(s.repository_full_name,(select repository_full_name from repo_sync_runs where id=s.repository_id)),
  'baselineSha',s.baseline_sha,'verifiedSha',s.verified_sha,'preview',s.preview,'approvedScopeHash',s.approved_hash,'approvalHash',s.approval_hash,'spec',s.spec);
 if s.id is null or s.id=p.id or not project_followup_source_eligible(s)
  or s.actor_id is distinct from p.actor_id or s.chat_id is distinct from p.chat_id
  or s.repository_id is distinct from p.repository_id or s.profile is distinct from p.profile
  or e.data->>'actorId' is distinct from p.actor_id::text or e.data->>'chatId' is distinct from p.chat_id::text
  or e.data->>'requestId' is distinct from p.request_id
  or e.data->'source' is distinct from source
 then raise exception 'Saved project change source no longer matches its original project';end if;
 -- Keep a partial native increment available without calling it an accepted
 -- delivery. Final-source verification requires the exact deployed contract.
 browser:=s.preview->'browserAcceptance';
 if s.verified_sha~'^[a-f0-9]{40}$' and s.approved_hash~'^[a-f0-9]{64}$'
  and s.approved_hash=s.approval_hash and jsonb_typeof(s.spec->'finalContract')='object'
  and jsonb_typeof(s.spec->'finalContract'->'scenarios')='array' and jsonb_typeof(browser->'checks')='array' then
  verified:=s.preview->'immutable'='true'::jsonb and s.preview->>'headSha'=s.verified_sha
   and browser->'passed'='true'::jsonb and browser->>'projectId'=s.id::text and browser->>'headSha'=s.verified_sha
   and coalesce(s.preview->>'deploymentId','')<>'' and browser->>'deploymentId'=s.preview->>'deploymentId'
   and coalesce(s.preview->>'statusId','')<>'' and browser->>'statusId'=s.preview->>'statusId'
   and coalesce(s.preview->>'url','')<>'' and browser->>'url'=s.preview->>'url'
   and browser->>'contractHash'=encode(sha256(convert_to(project_canonical(s.spec->'finalContract'),'UTF8')),'hex')
   and jsonb_array_length(browser->'checks')>0
   and jsonb_array_length(browser->'checks')=jsonb_array_length(s.spec->'finalContract'->'scenarios')
   and not exists(select 1 from jsonb_array_elements(browser->'checks') with ordinality c(v,n)
    where c.v->'passed' is distinct from 'true'::jsonb
     or coalesce(s.spec->'finalContract'->'scenarios'->(c.n::int-1)->>'name','')=''
     or c.v->>'name' is distinct from s.spec->'finalContract'->'scenarios'->(c.n::int-1)->>'name');
 end if;
 return jsonb_build_object('sourceProjectId',s.id,'requestedChange',e.data->'requestedChange',
  'verifiedSource',coalesce(verified,false),'acceptedOriginal',s.status='completed' and coalesce(verified,false),'source',source);
end $$;

create function public.create_project_followup(p_source uuid,p_id uuid,p_request text,p_actor uuid,p_chat uuid,p_text text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare s work_projects;p work_projects;source jsonb;objective text;existing jsonb;latest uuid;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 if p_source is null or p_id is null or p_source=p_id or p_actor is null or p_chat is null
  or length(trim(coalesce(p_request,'')))=0 or length(trim(coalesce(p_text,''))) not between 1 and 8000
  or not exists(select 1 from chats where id=p_chat and actor_id=p_actor)
  or exists(select 1 from managed_agents where actor_id=p_actor)
 then raise exception 'Authenticated project change context required';end if;
 select * into s from work_projects where id=p_source and actor_id=p_actor and chat_id=p_chat for update;
 if not found or not project_followup_source_eligible(s) then raise exception 'A terminal project or drained blocked final-stage source in this conversation is required';end if;

 -- Replays are checked before latest-project selection because the successor
 -- itself becomes the latest project. Conflicting requests never reuse it.
 select * into p from work_projects where id=p_id or request_id=p_request;
 if found then
  existing:=project_followup_source(p.id);
  if p.id<>p_id or p.request_id<>p_request or p.actor_id<>p_actor or p.chat_id<>p_chat
   or existing is null or existing->>'sourceProjectId' is distinct from p_source::text
   or existing->>'requestedChange' is distinct from p_text
  then raise exception 'Project change request identity conflict';end if;
  return to_jsonb(p);
 end if;
 select id into latest from work_projects where actor_id=p_actor and chat_id=p_chat order by created_at desc,id desc limit 1;
 if latest is distinct from s.id then raise exception 'Project source is no longer the latest saved project';end if;
 -- The index cannot inspect child work. Its narrow exception must not let a
 -- different earlier blocked project with active work disappear from admission.
 if exists(select 1 from work_projects other where other.chat_id=s.chat_id and other.id<>s.id
  and other.status not in ('completed','stopped','failed') and not project_followup_source_eligible(other))
 then raise exception 'An earlier project in this conversation still has active work';end if;
 objective:='ORIGINAL USER OUTCOME:'||E'\n'||s.objective||E'\n\nSAVED USER CLARIFICATIONS:\n'||s.clarifications||E'\n\nREQUESTED CHANGE:\n'||p_text;
 if length(objective)>8000 then raise exception 'Combined original requirements and requested change exceed 8000 characters; narrow the change without dropping requirements';end if;
 source:=jsonb_build_object('status',s.status,'phase',s.phase,'activeMissionId',s.active_mission_id,'objective',s.objective,'clarifications',s.clarifications,'profile',s.profile,
  'repositoryId',s.repository_id,'repositoryFullName',coalesce(s.repository_full_name,(select repository_full_name from repo_sync_runs where id=s.repository_id)),
  'baselineSha',s.baseline_sha,'verifiedSha',s.verified_sha,'preview',s.preview,'approvedScopeHash',s.approved_hash,'approvalHash',s.approval_hash,'spec',s.spec);
 if s.profile='game' then perform create_game_work_project(p_id,p_request,p_actor,p_chat,objective,s.repository_id);
 else perform create_work_project(p_id,p_request,p_actor,p_chat,objective,s.repository_id);end if;
 select * into strict p from work_projects where id=p_id;
 if p.organization_version<>1 or p.spec is not null or p.approved_hash is not null or p.approval_hash is not null
  or p.verified_sha is not null or p.baseline_sha is not null or p.preview is not null
  or exists(select 1 from project_organization_authority where project_id=p.id)
 then raise exception 'Project change must start with fresh approval and financial authority';end if;
 insert into project_events(project_id,event,data) values(p.id,'project_change_requested',jsonb_build_object(
  'version',1,'sourceProjectId',s.id,'actorId',p_actor,'chatId',p_chat,'requestId',p_request,
  'requestedChange',p_text,'source',source,
  'scopeApprovalInherited',false,'financialAuthorityInherited',false));
 update work_projects set detail='Your requested change is saved with the original project context. New scope and budget approval are required; previous approvals have not been reused.' where id=p.id returning * into p;
 return to_jsonb(p);
end $$;

revoke all on function public.project_followup_insert_guard(),public.project_followup_source_eligible(public.work_projects),
 public.project_followup_event_guard(),public.project_followup_source(uuid),
 public.create_project_followup(uuid,uuid,text,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.project_followup_source(uuid),public.create_project_followup(uuid,uuid,text,uuid,uuid,text) to service_role;
commit;
