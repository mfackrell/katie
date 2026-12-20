-- The release phase requests the production build of the default-branch head.
--
-- A merged release waited in awaiting_production until someone created the
-- production deployment by hand: pushes to the default branch never deploy
-- (vercel.json), and nothing in the release phase could ask for a build. With
-- nobody there, every later decision and run of the Developer Orchestrator
-- paused (production differs from the default-branch head) and the release
-- failed after its production timeout.
--
-- Now, where the production runtime has the deploy hook of its default branch,
-- the release requests that production build itself (lib/projects/release.ts).
-- This records each request on the release, lease-fenced, as the project event
-- project_release_production_requested: the requested head, the outcome, the
-- provider's job reference, and how often this head and this release were
-- requested. A request is never proof that production runs the head; the proof
-- stays the production runtime itself. Impediments may name what they concern
-- (an optional key) so that a changed cause is stated again. Applying this file
-- again changes nothing.

begin;

alter table public.project_releases
  add column if not exists production_request_head text,
  add column if not exists production_requested_at timestamptz,
  add column if not exists production_requests integer not null default 0,
  add column if not exists production_head_requests integer not null default 0;

do $constraints$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.project_releases'::regclass
                 and conname = 'project_releases_production_request_check') then
    alter table public.project_releases add constraint project_releases_production_request_check check (
      (production_request_head is null or production_request_head ~ '^[a-f0-9]{40}$')
      and production_requests between 0 and 1000
      and production_head_requests between 0 and production_requests
      and (production_requests = 0) = (production_request_head is null)
      and (production_requests = 0) = (production_requested_at is null));
  end if;
end $constraints$;

comment on column public.project_releases.production_request_head is
  'Default-branch head whose production build this release last requested through the deploy hook of the production runtime.';
comment on column public.project_releases.production_requests is
  'Production builds this release requested (every head); bounded.';
comment on column public.project_releases.production_head_requests is
  'Production builds this release requested for production_request_head.';

-- project_release_record: the new record kind, inserted before the impediment
-- branch, and an optional key of an impediment. An impediment is stated once per
-- kind and state; one that names what it is about (its key, for example the
-- commit it concerns) is stated again when that changes, so a newer commit's
-- cause is never hidden behind an older one's text. Without a key nothing
-- changes. The anchor (the head of the impediment branch) must occur exactly
-- once; a present marker skips the patch.
do $patch$
declare
  body text := pg_get_functiondef('public.project_release_record(uuid,uuid,text,jsonb,text)'::regprocedure);
  anchor text := $a$  elsif p_kind = 'impediment' then
    -- A stuck step is stated once per kind, visibly, instead of looping silently.
    if coalesce(e->>'kind', '') !~ '^[a-z][a-z0-9_]{2,63}$' then
      raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
    end if;
    if r.impediment->>'kind' is distinct from e->>'kind' or r.impediment->>'state' is distinct from r.state then
      update project_releases set impediment = jsonb_build_object('kind', e->>'kind', 'state', r.state,
        'detail', e->'detail', 'minimumAction', e->'minimumAction', 'at', now()) where id = r.id returning * into r;$a$;
begin
  if position('production_requested' in body) > 0 then
    return;
  end if;
  if (length(body) - length(replace(body, anchor, ''))) / length(anchor) <> 1 then
    raise exception 'Live definition changed: project_release_record impediment branch is not present exactly once';
  end if;
  body := replace(body, anchor, $r$  elsif p_kind = 'production_requested' then
    -- The release requested the production build of the default-branch head (it contains the merge).
    if r.state <> 'awaiting_production' or r.merge_sha is null or coalesce(e->>'head', '') !~ '^[a-f0-9]{40}$'
      or coalesce(e->>'outcome', '') not in ('requested', 'failed') or r.production_requests >= 1000 then
      raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
    end if;
    update project_releases set
      production_head_requests = case when production_request_head = e->>'head' then production_head_requests + 1 else 1 end,
      production_request_head = e->>'head', production_requested_at = now(), production_requests = production_requests + 1
      where id = r.id returning * into r;
    perform project_release_event(r, 'project_release_production_requested', jsonb_build_object(
      'head', r.production_request_head, 'mergeSha', r.merge_sha, 'outcome', e->>'outcome',
      'job', left(e->>'job', 64), 'jobState', left(e->>'jobState', 32), 'detail', left(e->>'detail', 300),
      'requests', r.production_requests, 'headRequests', r.production_head_requests));
    p_text := null;
  elsif p_kind = 'impediment' then
    -- A stuck step is stated once per kind (and key, when it names one), visibly, instead of looping silently.
    if coalesce(e->>'kind', '') !~ '^[a-z][a-z0-9_]{2,63}$'
      or (e ? 'key' and (jsonb_typeof(e->'key') <> 'string' or e->>'key' !~ '^[a-z0-9]{1,64}$')) then
      raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
    end if;
    if r.impediment->>'kind' is distinct from e->>'kind' or r.impediment->>'state' is distinct from r.state
      or r.impediment->>'key' is distinct from e->>'key' then
      update project_releases set impediment = jsonb_build_object('kind', e->>'kind', 'state', r.state,
        'detail', e->'detail', 'minimumAction', e->'minimumAction', 'at', now())
        || case when e ? 'key' then jsonb_build_object('key', e->>'key') else '{}'::jsonb end where id = r.id returning * into r;$r$);
  execute body;
end $patch$;

commit;
