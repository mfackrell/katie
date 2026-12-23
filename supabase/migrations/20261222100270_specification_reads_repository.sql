begin;
-- Workers lock an assignment before its mission, the references of the new table the other way round. The lock that every
-- change of a mission takes first keeps the two from waiting for each other.
select pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));

-- The specification of a project was written and reviewed without the source of its repository. Writer and reviewers had
-- the research only, which reads the web, so a plan named files, selectors, texts and test helpers that do not exist and
-- its independent review refused it for exactly that.
--
-- The first step of a specification mission that writes now reads the repository, and everything after it in the same
-- mission sees that one reading: a review must not judge a plan by another commit than the one it was written against.
-- It is kept beside the mission, not in it, because the context of an admitted mission can no longer change.
create table if not exists public.mission_repository_readings(
 mission_id uuid primary key references public.agent_missions(id) on delete cascade,
 assignment_id uuid not null references public.mission_assignments(id) on delete cascade,
 reading jsonb not null,
 created_at timestamptz not null default now()
);
alter table public.mission_repository_readings enable row level security;
revoke all on public.mission_repository_readings from public,anon,authenticated,service_role;
grant select on public.mission_repository_readings to service_role;

-- Saves the reading of a specification mission and answers the one that counts: the first that was saved. Null when the
-- worker no longer holds its step.
create or replace function public.checkpoint_mission_repository_reading(p_id uuid,p_lease uuid,p_reading jsonb)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare j public.mission_assignments;m public.agent_missions;saved jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into j from public.mission_assignments where id=p_id for update;
 select * into m from public.agent_missions where id=j.mission_id for update;
 if j.status is distinct from 'running' or p_lease is null or j.lease is distinct from p_lease or j.lease_until is null or j.lease_until<=clock_timestamp()
  or m.status is distinct from 'running' or public.benchmark_effective_mission_deadline(m.id)<=clock_timestamp() then return null;end if;
 if m.project_id is null or m.project_kind is distinct from 'specification' or j.role not in ('compose','revise') then
  raise exception 'Only a step that writes a project specification reads its repository';
 end if;
 select reading into saved from public.mission_repository_readings where mission_id=m.id;
 if found then return saved;end if;
 if p_reading->>'kind' is distinct from 'read_only_repository_inspection' or coalesce(p_reading->>'sha','') !~ '^[0-9a-f]{40}$'
  or jsonb_typeof(p_reading->'files') is distinct from 'array' or length(p_reading::text)>100000 then
  raise exception 'Repository reading is incomplete or too large';
 end if;
 insert into public.mission_repository_readings(mission_id,assignment_id,reading) values(m.id,j.id,p_reading);
 return p_reading;
end $$;
revoke all on function public.checkpoint_mission_repository_reading(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.checkpoint_mission_repository_reading(uuid,uuid,jsonb) to service_role;

notify pgrst,'reload schema';
commit;
