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
-- This file records, on the release and lease-fenced:
--   - production_head: the default-branch head the release last saw while it
--     awaited production, and when it first saw it (production_head_seen_at),
--     as the event project_release_production_head. A missing check run of a
--     head is judged by how long that head has been seen, not by how long the
--     release has waited. The same head again changes nothing.
--   - production_requested 'requesting': written BEFORE the deploy hook is
--     called. It counts the request (per release and per head, bounded) and
--     sets the time of the request, as the event
--     project_release_production_requested; if it cannot be written the hook
--     is not called. 'requested' or 'failed' then records the hook's answer to
--     that request (the provider's job reference, or the reason and the class
--     of the refusal) as the event project_release_production_request_result
--     and changes no counter. The release keeps the last answer
--     (production_request_outcome: requested, or a refusal that is 'gone', the
--     hook itself refused, or 'down', no answer, a timeout, 408, 429 or 5xx) and
--     since when no request was accepted (production_unanswered_since: the
--     start of the current outage, set by the first 'down' answer after any
--     other answer, or by a 'down' answer that the release marks as a new
--     outage with restart, after a gap between requests longer than its
--     policy allows), so that a refused hook is never stated as a release that
--     deploys by itself, and requests that are not accepted are stated only
--     once that lasted for the notice period.
-- A request is never proof that production runs the head; the proof stays the
-- production runtime itself. Impediments may name what they concern (an
-- optional key) so that a changed cause is stated again. Everything runs in one
-- transaction. A database that holds this version of the patch (its handling
-- of restart) is skipped, so applying this file again changes nothing. A
-- database that holds an earlier, unreleased version of it is refused, and
-- nothing changes: every earlier version records production_requested, which
-- the released definition never names, and none handles restart. They are the
-- first versions (with only the event project_release_production_requested),
-- the versions with the result event project_release_production_request_result,
-- and the version that also keeps production_unanswered_since.

begin;

alter table public.project_releases
  add column if not exists production_request_head text,
  add column if not exists production_requested_at timestamptz,
  add column if not exists production_requests integer not null default 0,
  add column if not exists production_head_requests integer not null default 0,
  add column if not exists production_head text,
  add column if not exists production_head_seen_at timestamptz,
  add column if not exists production_request_outcome text,
  add column if not exists production_unanswered_since timestamptz;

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
  if not exists (select 1 from pg_constraint where conrelid = 'public.project_releases'::regclass
                 and conname = 'project_releases_production_head_check') then
    alter table public.project_releases add constraint project_releases_production_head_check check (
      (production_head is null or production_head ~ '^[a-f0-9]{40}$')
      and (production_head is null) = (production_head_seen_at is null));
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.project_releases'::regclass
                 and conname = 'project_releases_production_outcome_check') then
    alter table public.project_releases add constraint project_releases_production_outcome_check check (
      (production_request_outcome is null or production_request_outcome in ('requested', 'gone', 'down'))
      and (production_request_outcome is null or production_requests >= 1)
      and (coalesce(production_request_outcome, '') = 'down') = (production_unanswered_since is not null));
  end if;
end $constraints$;

comment on column public.project_releases.production_request_head is
  'Default-branch head whose production build this release last requested through the deploy hook of the production runtime.';
comment on column public.project_releases.production_requested_at is
  'When this release last requested a production build (recorded before the deploy hook is called).';
comment on column public.project_releases.production_requests is
  'Production builds this release requested (every head); bounded.';
comment on column public.project_releases.production_head_requests is
  'Production builds this release requested for production_request_head.';
comment on column public.project_releases.production_head is
  'Default-branch head the release last saw while awaiting production.';
comment on column public.project_releases.production_head_seen_at is
  'When the release first saw production_head; a missing check run of that head is judged from this time.';
comment on column public.project_releases.production_request_outcome is
  'Last answer of the deploy hook: requested, gone (the provider refused the hook itself) or down (no answer, a timeout, 408, 429 or 5xx); null before any answer.';
comment on column public.project_releases.production_unanswered_since is
  'Start of the current outage of the deploy hook: the first down answer since its last other answer (requested or gone), or a later down answer that the release marked as a new outage (restart) after a gap between requests; null unless the last answer is down.';

-- project_release_record: the new record kinds production_head and
-- production_requested, inserted before the impediment branch, and an optional
-- key of an impediment. An impediment is stated once per kind and state; one
-- that names what it is about (its key, for example the commit and the causes
-- it concerns) is stated again when that changes, so a changed cause is never
-- hidden behind an earlier one's text. Without a key nothing changes. The
-- anchor (the head of the impediment branch) must occur exactly once. This
-- version's own handling of restart (a down answer marked restart starts a new
-- outage) skips the patch; no earlier version has it. An earlier, unreleased
-- version is refused: every one records production_requested (the first ones
-- with the event of that name, the later ones with the result event, the last
-- of them with production_unanswered_since as well), which the released
-- definition never names.
do $patch$
declare
  body text := pg_get_functiondef('public.project_release_record(uuid,uuid,text,jsonb,text)'::regprocedure);
  restart text := $m$then case when e ? 'restart' then now() else coalesce(production_unanswered_since, now()) end end$m$;
  anchor text := $a$  elsif p_kind = 'impediment' then
    -- A stuck step is stated once per kind, visibly, instead of looping silently.
    if coalesce(e->>'kind', '') !~ '^[a-z][a-z0-9_]{2,63}$' then
      raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
    end if;
    if r.impediment->>'kind' is distinct from e->>'kind' or r.impediment->>'state' is distinct from r.state then
      update project_releases set impediment = jsonb_build_object('kind', e->>'kind', 'state', r.state,
        'detail', e->'detail', 'minimumAction', e->'minimumAction', 'at', now()) where id = r.id returning * into r;$a$;
begin
  if position(restart in body) > 0 then
    return;
  end if;
  if position('production_unanswered_since' in body) > 0 or position('project_release_production_request_result' in body) > 0
    or position('production_requested' in body) > 0 then
    raise exception 'Live definition changed: project_release_record holds an earlier unreleased version of this patch';
  end if;
  if (length(body) - length(replace(body, anchor, ''))) / length(anchor) <> 1 then
    raise exception 'Live definition changed: project_release_record impediment branch is not present exactly once';
  end if;
  body := replace(body, anchor, $r$  elsif p_kind = 'production_head' then
    -- The default-branch head the release sees while it awaits production, and when it first saw it.
    if r.state <> 'awaiting_production' or r.merge_sha is null or coalesce(e->>'head', '') !~ '^[a-f0-9]{40}$' then
      raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
    end if;
    if r.production_head is distinct from e->>'head' then
      update project_releases set production_head = e->>'head', production_head_seen_at = now()
        where id = r.id returning * into r;
      perform project_release_event(r, 'project_release_production_head', jsonb_build_object(
        'head', r.production_head, 'mergeSha', r.merge_sha));
    end if;
    p_text := null;
  elsif p_kind = 'production_requested' then
    -- A production build of the default-branch head (it contains the merge). 'requesting' is recorded before the
    -- deploy hook is called and counts the request; 'requested' or 'failed' (with the class of the refusal: 'gone' or
    -- 'down') records the hook's answer to it and keeps it as the last answer. A 'down' answer continues the current
    -- outage, or starts a new one with restart (true only): the release decides that from the time of the previous
    -- request, which 'requesting' has replaced by now.
    if r.state <> 'awaiting_production' or r.merge_sha is null or coalesce(e->>'head', '') !~ '^[a-f0-9]{40}$'
      or coalesce(e->>'outcome', '') not in ('requesting', 'requested', 'failed') then
      raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
    end if;
    if e->>'outcome' = 'requesting' then
      if r.production_requests >= 1000 or e ? 'restart' then
        raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
      end if;
      update project_releases set
        production_head_requests = case when production_request_head = e->>'head' then production_head_requests + 1 else 1 end,
        production_request_head = e->>'head', production_requested_at = now(), production_requests = production_requests + 1
        where id = r.id returning * into r;
      perform project_release_event(r, 'project_release_production_requested', jsonb_build_object(
        'head', r.production_request_head, 'mergeSha', r.merge_sha, 'outcome', 'requesting',
        'requests', r.production_requests, 'headRequests', r.production_head_requests));
    else
      if r.production_request_head is distinct from e->>'head' or r.production_requests < 1
        or (e->>'outcome' = 'failed' and coalesce(e->>'refusal', '') not in ('gone', 'down'))
        or (e->>'outcome' = 'requested' and e ? 'refusal')
        or (e ? 'restart' and (e->'restart' is distinct from 'true'::jsonb or e->>'refusal' is distinct from 'down')) then
        raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
      end if;
      update project_releases set
        production_request_outcome = case when e->>'outcome' = 'requested' then 'requested' else e->>'refusal' end,
        production_unanswered_since = case when e->>'outcome' = 'failed' and e->>'refusal' = 'down'
          then case when e ? 'restart' then now() else coalesce(production_unanswered_since, now()) end end
        where id = r.id returning * into r;
      perform project_release_event(r, 'project_release_production_request_result', jsonb_build_object(
        'head', r.production_request_head, 'mergeSha', r.merge_sha, 'outcome', e->>'outcome', 'refusal', e->>'refusal',
        'job', left(e->>'job', 64), 'jobState', left(e->>'jobState', 32), 'detail', left(e->>'detail', 300),
        'requests', r.production_requests, 'headRequests', r.production_head_requests,
        'unansweredSince', r.production_unanswered_since));
    end if;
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
