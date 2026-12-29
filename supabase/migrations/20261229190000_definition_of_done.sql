-- The definition of done of a project, and completion that is terminal.
--
-- A project counted as finished once its signed-out browser contract passed.
-- That contract may test nothing of what the owner asked for (a project that
-- needs a signed-in session or an AI model cannot show it there), and nothing
-- else judged the live result. Now:
--   - project_definitions keeps, unchangeable, the owner's request verbatim and
--     the outcomes it asks for, each with its acceptance criteria and the checks
--     that prove it. The approval of the scope freezes it; only the owner's
--     amendment adds a version. The latest version decides.
--   - a release becomes 'released' only when every outcome of that version is
--     proven by the recorded results on the production deployment. The database
--     evaluates the recorded results itself (project_definition_unmet).
--   - a product failure found on production returns the project to its own
--     existing repair path, once per outcome. The second failure of the same
--     outcome stops and is reported.
--   - a completed project returns to work only through that recorded production
--     failure or the owner's amendment, never through a scheduled process.
--   - project_lifecycle names the stage: development, independent_qa,
--     ready_for_deployment, deployed, production_verification, complete.
begin;

create table if not exists public.project_definitions(
 project_id uuid not null references public.work_projects(id),
 version integer not null check(version>0),
 owner_request text not null check(length(owner_request)>0),
 owner_message text,
 definition jsonb not null,
 definition_hash text not null check(definition_hash ~ '^[a-f0-9]{64}$'),
 scope_hash text,
 source text not null check(source in ('approved_specification','owner_amendment')),
 reason text,
 transaction_id bigint not null default txid_current(),
 created_at timestamptz not null default clock_timestamp(),
 primary key(project_id,version),
 check(source='approved_specification' or length(coalesce(owner_message,''))>0)
);
-- Why a completed project returned to work. Without such a record of the same transaction it cannot.
create table if not exists public.project_reopenings(
 id bigint generated always as identity primary key,
 project_id uuid not null references public.work_projects(id),
 kind text not null check(kind in ('production_failure','owner')),
 release_id uuid,
 head_sha text not null check(head_sha ~ '^[a-f0-9]{40}$'),
 definition_hash text,
 unmet text[] not null default '{}',
 findings jsonb not null default '[]'::jsonb check(jsonb_typeof(findings)='array'),
 reason text not null check(length(reason)>0),
 transaction_id bigint not null default txid_current(),
 created_at timestamptz not null default clock_timestamp()
);
create index if not exists project_reopenings_project on public.project_reopenings(project_id,id desc);
-- The owner's permission for a server-made, short session of the owner during a live check.
create table if not exists public.owner_live_check_grants(
 id bigint generated always as identity primary key,
 owner_id uuid not null,
 source text not null check(length(source)>0),
 granted_at timestamptz not null default clock_timestamp(),
 revoked_at timestamptz
);
create unique index if not exists owner_live_check_grants_active on public.owner_live_check_grants(owner_id) where revoked_at is null;
alter table public.project_definitions enable row level security;
alter table public.project_reopenings enable row level security;
alter table public.owner_live_check_grants enable row level security;
revoke all on public.project_definitions,public.project_reopenings,public.owner_live_check_grants from public,anon,authenticated;
grant select on public.project_definitions,public.project_reopenings,public.owner_live_check_grants to service_role;

create or replace function public.project_history_immutable()
returns trigger language plpgsql set search_path to 'public','pg_temp' as $function$
begin
 raise exception 'PROJECT_HISTORY_IMMUTABLE';
end $function$;
drop trigger if exists project_definitions_immutable on public.project_definitions;
create trigger project_definitions_immutable before update or delete on public.project_definitions
 for each row execute function public.project_history_immutable();
drop trigger if exists project_reopenings_immutable on public.project_reopenings;
create trigger project_reopenings_immutable before update or delete on public.project_reopenings
 for each row execute function public.project_history_immutable();

create or replace function public.project_definition_hash(p_definition jsonb)
returns text language sql immutable set search_path to 'public','pg_temp' as $function$
 select encode(sha256(convert_to(public.project_canonical(p_definition),'UTF8')),'hex')
$function$;

-- The first reason why a definition cannot decide completion, or null. The server checks more (every statement of the
-- request, the steps of a live check); this holds whoever writes the row.
create or replace function public.project_definition_problem(p_definition jsonb)
returns text language plpgsql immutable set search_path to 'public','pg_temp' as $function$
declare o jsonb; v jsonb; n integer:=0;
begin
 if jsonb_typeof(p_definition) is distinct from 'object' or jsonb_typeof(p_definition->'outcomes') is distinct from 'array'
  or jsonb_typeof(p_definition->'live') is distinct from 'array' then return 'outcomes and live checks are required'; end if;
 if jsonb_array_length(p_definition->'outcomes')=0 then return 'no outcome is defined'; end if;
 if jsonb_array_length(p_definition->'live')=0 then return 'no check on production is defined'; end if;
 for o in select value from jsonb_array_elements(p_definition->'outcomes') loop
  n:=n+1;
  if jsonb_typeof(o->'criteria') is distinct from 'array' or jsonb_array_length(o->'criteria')=0 then return 'outcome '||n||' has no acceptance criterion'; end if;
  if jsonb_typeof(o->'verify') is distinct from 'array' or jsonb_array_length(o->'verify')=0 then return 'outcome '||n||' has no verification'; end if;
  for v in select value from jsonb_array_elements(o->'verify') loop
   if v ? 'live' then
    if not exists(select 1 from jsonb_array_elements(p_definition->'live') l where l->>'name'=v->>'live') then return 'outcome '||n||' names an unknown live check'; end if;
   elsif v ? 'record' then
    if v->>'record' not in ('full_ci','independent_review','release') then return 'outcome '||n||' names an unknown record'; end if;
   elsif not (v ? 'contract') then return 'outcome '||n||' has an unknown verification'; end if;
  end loop;
 end loop;
 if exists(select 1 from jsonb_array_elements(p_definition->'live') l where jsonb_typeof(l->'steps') is distinct from 'array' or jsonb_array_length(l->'steps')=0
   or not exists(select 1 from jsonb_array_elements(p_definition->'outcomes') x cross join lateral jsonb_array_elements(x->'verify') y where y->>'live'=l->>'name'))
  then return 'a live check has no steps or proves no outcome'; end if;
 return null;
end $function$;

create or replace function public.project_definition_insert(p_project uuid,p_definition jsonb,p_source text,p_message text,p_reason text)
returns public.project_definitions language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare p public.work_projects; d public.project_definitions; problem text;
begin
 select * into strict p from public.work_projects where id=p_project;
 problem:=public.project_definition_problem(p_definition);
 if problem is not null then raise exception 'PROJECT_DEFINITION_INVALID: %',problem; end if;
 insert into public.project_definitions(project_id,version,owner_request,owner_message,definition,definition_hash,scope_hash,source,reason)
  select p.id,coalesce(max(x.version),0)+1,p.objective||case when coalesce(p.clarifications,'')='' then '' else E'\n'||p.clarifications end,
   p_message,p_definition,public.project_definition_hash(p_definition),p.approved_hash,p_source,p_reason
  from public.project_definitions x where x.project_id=p.id returning * into d;
 insert into public.project_events(project_id,event,data) values(p.id,'project_definition_frozen',jsonb_build_object(
  'version',d.version,'hash',d.definition_hash,'source',p_source,'outcomes',jsonb_array_length(p_definition->'outcomes'),
  'liveChecks',jsonb_array_length(p_definition->'live'),'reason',p_reason));
 return d;
end $function$;

-- The approval of a scope freezes its definition.
create or replace function public.project_definition_freeze()
returns trigger language plpgsql security definer set search_path to 'public','pg_temp' as $function$
begin
 if new.approved_hash is not null and new.approved_hash is distinct from old.approved_hash and new.spec ? 'definitionOfDone' then
  perform public.project_definition_insert(new.id,new.spec->'definitionOfDone','approved_specification',null,null);
 end if;
 return null;
end $function$;
drop trigger if exists project_definition_freeze on public.work_projects;
create trigger project_definition_freeze after update of approved_hash on public.work_projects
 for each row execute function public.project_definition_freeze();

-- The outcomes of the definition that the recorded results do not prove.
create or replace function public.project_definition_unmet(p_release public.project_releases,p_acceptance jsonb)
returns text[] language plpgsql stable security definer set search_path to 'public','pg_temp' as $function$
declare d public.project_definitions; unmet text[];
begin
 select * into d from public.project_definitions where project_id=p_release.project_id order by version desc limit 1;
 if d.project_id is null then return array['definition']; end if;
 select coalesce(array_agg('R'||o.n order by o.n),'{}') into unmet
 from jsonb_array_elements(d.definition->'outcomes') with ordinality o(v,n)
 where exists(select 1 from jsonb_array_elements(o.v->'verify') c(v) where not coalesce(case
  when c.v ? 'live' then p_acceptance#>>'{definition,hash}'=d.definition_hash and exists(select 1
   from jsonb_array_elements(case when jsonb_typeof(p_acceptance#>'{definition,live}')='array' then p_acceptance#>'{definition,live}' else '[]'::jsonb end) l
   where l->>'name'=c.v->>'live' and l->'passed'='true'::jsonb)
  when c.v ? 'contract' then exists(select 1
   from jsonb_array_elements(case when jsonb_typeof(p_acceptance->'checks')='array' then p_acceptance->'checks' else '[]'::jsonb end) l
   where l->>'name'=c.v->>'contract' and l->'passed'='true'::jsonb)
  when c.v->>'record'='full_ci' then p_release.qualification_conclusion='success' and p_release.migration_conclusion='success'
  when c.v->>'record'='release' then p_release.merge_sha is not null and p_release.production_commit is not null
  when c.v->>'record'='independent_review' then exists(select 1 from public.project_runs r where r.project_id=p_release.project_id and r.kind='assessment'
    and r.outcome#>>'{receipt,verifiedSha}'=p_release.verified_sha)
  else false end,false));
 return unmet;
end $function$;

create or replace function public.project_release_definition_guard()
returns trigger language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare unmet text[];
begin
 if new.state='released' and old.state is distinct from 'released' then
  unmet:=public.project_definition_unmet(new,new.live_acceptance);
  if unmet='{definition}'::text[] then raise exception 'PROJECT_RELEASE_DEFINITION_MISSING'; end if;
  if cardinality(unmet)>0 then raise exception 'PROJECT_RELEASE_OUTCOMES_UNPROVEN: %',array_to_string(unmet,', '); end if;
 end if;
 return new;
end $function$;
drop trigger if exists project_release_guard_definition on public.project_releases;
create trigger project_release_guard_definition before update on public.project_releases
 for each row execute function public.project_release_definition_guard();

-- A completed project stays completed.
create or replace function public.project_completion_terminal()
returns trigger language plpgsql security definer set search_path to 'public','pg_temp' as $function$
begin
 if old.status='completed' and new.status is distinct from 'completed'
  and not exists(select 1 from public.project_reopenings x where x.project_id=new.id and x.transaction_id=txid_current()) then
  raise exception 'PROJECT_COMPLETION_TERMINAL';
 end if;
 return new;
end $function$;
drop trigger if exists project_completion_terminal on public.work_projects;
create trigger project_completion_terminal before update of status on public.work_projects
 for each row execute function public.project_completion_terminal();

do $patch$
declare body text; edited text;
begin
 -- A finished release is verified again only when the owner's amendment of the same transaction asks for it.
 body:=pg_get_functiondef('public.project_release_guard()'::regprocedure);
 if position('owner_amendment' in body)=0 then
  edited:=replace(body,$old$    if old.state = 'released' then
      raise exception 'PROJECT_RELEASE_TERMINAL';$old$,$new$    if old.state = 'released' then
      if new.state <> 'awaiting_production' or new.retries <> old.retries + 1 or new.attempt <> old.attempt
        or not exists (select 1 from public.project_definitions d where d.project_id = new.project_id
          and d.source = 'owner_amendment' and d.transaction_id = txid_current())
      then raise exception 'PROJECT_RELEASE_TERMINAL';
      end if;$new$);
  if edited=body then raise exception 'project_release_guard changed'; end if;
  execute edited;
 end if;
 -- A failure recorded on production is an independent failure of the verified package, like one on its preview.
 if to_regprocedure('public.project_org_independent_failure(uuid,text)') is not null then
  body:=pg_get_functiondef('public.project_org_independent_failure(uuid,text)'::regprocedure);
  if position('project_reopenings' in body)=0 then
   edited:=replace(body,$old$ elsif p_source='deployed_browser' then$old$,$new$ elsif p_source='deployed_browser' and p.phase='browser_check' and p.active_mission_id is null
  and exists(select 1 from public.project_reopenings o where o.project_id=p.id and o.kind='production_failure' and o.head_sha=p.verified_sha) then
  select o.findings into findings from public.project_reopenings o
   where o.project_id=p.id and o.kind='production_failure' and o.head_sha=p.verified_sha order by o.id desc limit 1;
 elsif p_source='deployed_browser' then$new$);
   if edited=body then raise exception 'project_org_independent_failure changed'; end if;
   execute edited;
  end if;
 end if;
end $patch$;

-- The owner changes what completes a project. The existing work and records stay; a finished release is verified again on production.
create or replace function public.project_definition_amend(p_project uuid,p_definition jsonb,p_owner_message text,p_reason text)
returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare p public.work_projects; r public.project_releases; d public.project_definitions; reopened boolean:=false; archived jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from public.work_projects where id=p_project for update;
 if p.id is null or length(btrim(coalesce(p_owner_message,'')))=0 then raise exception 'PROJECT_DEFINITION_AMENDMENT_REFUSED'; end if;
 d:=public.project_definition_insert(p.id,p_definition,'owner_amendment',p_owner_message,p_reason);
 select * into r from public.project_releases where project_id=p.id and verified_sha=p.verified_sha and p.status='completed'
  order by created_at desc limit 1 for update;
 if r.state='released' then
  archived:=jsonb_build_object('definitionVersion',d.version,'reason',p_reason,'previousProductionCommit',r.production_commit,
   'previousAcceptance',r.live_acceptance,'previousReleasedAt',r.released_at);
  update public.project_releases set state='awaiting_production',retries=retries+1,state_since=now(),awaiting_production_at=now(),next_check_at=now(),
   closed_at=null,published_at=null,issue_comment_id=null,issue_closed_at=null,released_at=null,impediment=null,acceptance_attempts=0,
   production_deployment_id=null,production_status_id=null,production_url=null,production_commit=null,live_acceptance=null,live_verifying_at=null,
   lease=null,lease_until=null where id=r.id returning * into r;
  perform public.project_release_event(r,'project_release_reverification',archived);
  update public.work_projects set detail='Its definition of done changed: the live result is verified again on production.',updated_at=now() where id=p.id;
  reopened:=true;
 end if;
 return jsonb_build_object('version',d.version,'hash',d.definition_hash,'reverification',reopened);
end $function$;

-- A product failure on production closes this release and returns the project to the repair of its accepted package. The
-- same outcome is returned once; then, and where no bounded repair exists, the caller reports the stop.
create or replace function public.project_release_return(p_id uuid,p_lease uuid,p_evidence jsonb)
returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare r public.project_releases; p public.work_projects; v_unmet text[]; findings jsonb; own uuid:=gen_random_uuid(); answer jsonb; stop text; current_hash text;
begin
 r:=public.project_release_locked(p_id,p_lease);
 p:=public.project_release_project(r,false);
 v_unmet:=public.project_definition_unmet(r,p_evidence->'acceptance');
 findings:=p_evidence->'findings';
 if r.state<>'live_verifying' or cardinality(v_unmet)=0 or v_unmet='{definition}'::text[]
  or jsonb_typeof(findings) is distinct from 'array' or jsonb_array_length(findings) not between 1 and 20 then
  raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
 end if;
 select definition_hash into current_hash from public.project_definitions where project_id=p.id order by version desc limit 1;
 if exists(select 1 from public.project_reopenings x where x.project_id=p.id and x.kind='production_failure'
   and x.definition_hash=current_hash and x.unmet && v_unmet) then
  return jsonb_build_object('returned',false,'limit','repeated','unmet',to_jsonb(v_unmet));
 end if;
 begin
  perform public.project_release_close_failed(r,'live_acceptance_failed',p_evidence||jsonb_build_object('unmet',to_jsonb(v_unmet)),null);
  insert into public.project_reopenings(project_id,kind,release_id,head_sha,definition_hash,unmet,findings,reason)
   values(p.id,'production_failure',r.id,p.verified_sha,current_hash,v_unmet,findings,'The production deployment does not deliver '||array_to_string(v_unmet,', '));
  update public.work_projects set status='running',phase='browser_check',active_mission_id=null,lease=own,lease_until=now()+interval '1 minute',
   detail='Production verification failed; the manager of the accepted package decides its repair.',updated_at=now() where id=p.id;
  answer:=public.project_org_reopen_verified_package(p.id,own,'deployed_browser');
  if answer->>'reopened' is distinct from 'true' then raise exception using errcode='PR001',message=coalesce(answer->>'limit','no bounded repair remains'); end if;
  update public.work_projects set lease=null,lease_until=null where id=p.id;
 exception when sqlstate 'PR001' then
  get stacked diagnostics stop=message_text;
  return jsonb_build_object('returned',false,'limit',stop,'unmet',to_jsonb(v_unmet));
 end;
 return jsonb_build_object('returned',true,'unmet',to_jsonb(v_unmet),'packageId',answer->>'packageId');
end $function$;

-- The stage of a project and, for each outcome the owner asked for, whether production has proven it.
create or replace function public.project_lifecycle(p_project uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public','pg_temp' as $function$
declare p public.work_projects; r public.project_releases; d public.project_definitions; stage text; unmet text[]; acceptance jsonb;
begin
 select * into p from public.work_projects where id=p_project;
 if p.id is null then return null; end if;
 select * into r from public.project_releases where project_id=p.id and verified_sha=p.verified_sha order by created_at desc limit 1;
 select * into d from public.project_definitions where project_id=p.id order by version desc limit 1;
 stage:=case
  when p.status<>'completed' then case when p.phase in ('delivery','browser_check','assessment') then 'independent_qa' else 'development' end
  when r.id is null then case when public.project_release_authorized(p.id) then 'ready_for_deployment' else 'complete' end
  when r.state='released' then 'complete'
  when r.production_commit is null then 'ready_for_deployment'
  when r.state='live_verifying' and not exists(select 1 from public.deployed_acceptance_units u where u.project_id=p.id
    and u.purpose in ('release_production','release_live') and u.head_sha=r.production_commit) then 'deployed'
  else 'production_verification' end;
 acceptance:=case when r.state='released' then r.live_acceptance end;
 if r.id is not null then unmet:=public.project_definition_unmet(r,acceptance); end if;
 return jsonb_build_object('stage',stage,'status',p.status,'definitionVersion',d.version,'productionCommit',r.production_commit,
  'outcomes',(select jsonb_agg(jsonb_build_object('id','R'||o.n,'criteria',o.v->'criteria',
    'proven',r.state is not distinct from 'released' and not ('R'||o.n=any(coalesce(unmet,'{}')))) order by o.n)
   from jsonb_array_elements(d.definition->'outcomes') with ordinality o(v,n)));
end $function$;

do $grants$
declare f text;
begin
 foreach f in array array['project_definition_amend(uuid,jsonb,text,text)','project_release_return(uuid,uuid,jsonb)','project_lifecycle(uuid)','project_release_authorized(uuid)'] loop
  execute 'revoke all on function public.'||f||' from public,anon,authenticated';
  execute 'grant execute on function public.'||f||' to service_role';
 end loop;
 foreach f in array array['project_definition_insert(uuid,jsonb,text,text,text)','project_definition_unmet(public.project_releases,jsonb)'] loop
  execute 'revoke all on function public.'||f||' from public,anon,authenticated,service_role';
 end loop;
end $grants$;

commit;
