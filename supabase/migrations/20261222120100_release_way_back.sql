begin;

-- A failed release of a covered project is tried again until the product is live.
--
-- A release that failed for any reason stayed failed until a person tried it again, and after ten tries not even that was
-- possible. Now the same finished work is prepared again on the newest state of the default branch, after a pause that
-- doubles up to a longest one. Each try is a whole release: integration, full qualification, deployed checks, merge.
-- Nothing is tried again while its owner holds it, or when a newer finished version uses the same files; the same
-- question is asked before the integration and before the merge. Their "stop", "pause" and "resume" now reach a finished
-- product that is not live yet. Releases of projects that are not covered keep every rule they had.

do $require$
begin
 if to_regprocedure('public.project_held(uuid)') is null then raise exception 'The way back of every stop is required first'; end if;
end $require$;

create or replace function pg_temp.patch(p_function regprocedure, p_old text, p_new text) returns text language plpgsql as $$
declare body text:=pg_get_functiondef(p_function); found integer:=(length(body)-length(replace(body,p_old,'')))/length(p_old);
begin
 if position(p_new in body)>0 then return 'already'; end if;
 if found<>1 then raise exception 'Unexpected definition of %: the statement to change occurs % times: %',p_function,found,left(p_old,120); end if;
 execute replace(body,p_old,p_new); return 'patched';
end $$;

-- 1. A product that is not merged yet asks whether the server may still go on with it: before it is put onto the newest state of the default branch,
-- before the merge, before a new try.
select pg_temp.patch('public.project_release_project(project_releases,boolean)',
$old$  if p_require_authority and not project_release_authorized(p.id) then
$old$,
$new$  if p_require_authority and p_release.merge_sha is null and project_held(p.id) is not null then
    raise exception '%', case project_held(p.id) when 'superseded' then 'PROJECT_RELEASE_SUPERSEDED' else 'PROJECT_RELEASE_STOPPED' end;
  end if;
  if p_require_authority and not project_release_authorized(p.id) then
$new$);

-- 2. The pause, not ten tries, bounds the tries of a covered project. Two digits are what the name of the release branch holds.
alter table public.project_releases drop constraint if exists project_releases_attempt_check, add constraint project_releases_attempt_check check (attempt between 1 and 99),
 drop constraint if exists project_releases_retries_check, add constraint project_releases_retries_check check (retries between 0 and 99);
select pg_temp.patch('public.project_release_retry(uuid,text)',
$old$ or r.retries >= 10 or (r.merge_sha is null and r.attempt >= 10) then$old$,
$new$ or greatest(r.retries, (case when r.merge_sha is null then r.attempt else 0 end)) >= (case when project_usage_metered(r.project_id) then 99 else 10 end) then$new$);

-- 3. Every failed release of a finished covered project is tried again after a growing pause, and at once when its owner says "resume".
create or replace function public.project_release_way_back(p_first integer, p_most integer) returns jsonb
language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare r public.project_releases; tried jsonb:='[]'::jsonb; failed jsonb:='[]'::jsonb;
begin
 for r in select x.* from public.project_releases x join public.work_projects p on p.id=x.project_id and p.status='completed' and p.verified_sha=x.verified_sha and p.approved_hash=x.scope_hash
   where x.state='failed' and greatest(x.retries,case when x.merge_sha is null then x.attempt else 0 end)<99 and public.project_usage_metered(p.id) and public.project_held(p.id) is null
    and (clock_timestamp()>=x.failed_at+make_interval(secs=>least(p_most::numeric,p_first*power(2::numeric,least(x.retries,16)))::double precision)
     or exists(select 1 from public.project_events e where e.project_id=p.id and e.event='resume' and e.created_at>=x.failed_at))
   order by x.failed_at,x.id loop
  begin
   perform public.project_release_retry(r.id,'standing way back');
   -- A check that could not be carried out is stored for its deployment for good; the next try looks again.
   delete from public.deployed_acceptance_units u where u.project_id=r.project_id and u.purpose in ('release_preview','release_production');
   update public.work_projects set detail='The release is prepared again. The finished work is unchanged.',updated_at=now() where id=r.project_id;
   perform public.project_publish(r.project_id,'The release is prepared again. The finished work is unchanged.');
   tried:=tried||jsonb_build_array(jsonb_build_object('releaseId',r.id,'round',r.retries+1,'after',r.failure_reason));
  exception when others then failed:=failed||jsonb_build_array(jsonb_build_object('releaseId',r.id,'reason',left(sqlerrm,300))); end;
 end loop;
 return jsonb_build_object('tried',tried,'failed',failed);
end $function$;

-- 4. The owner's word about a finished product that is not live yet. Null: there is no release that it concerns, and their word is answered as before.
create or replace function public.project_release_word(p_project uuid, p_actor uuid, p_chat uuid, p_word text) returns text
language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare r public.project_releases; note text;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select x.* into r from public.project_releases x join public.work_projects p on p.id=x.project_id and p.verified_sha=x.verified_sha and p.approved_hash=x.scope_hash
  where p.id=p_project and p.actor_id=p_actor and p.chat_id=p_chat and p.status='completed' and x.state<>'released' and public.project_usage_metered(p.id) for update of x;
 if r.id is null or p_word not in ('stop','pause','resume') then return null; end if;
 if r.merge_sha is not null or r.state='merging' then return 'The finished product is already on its way to the live site, so this can no longer be stopped.'; end if;
 insert into public.project_events(project_id,event,data) values(p_project,p_word,jsonb_build_object('previous_status','completed','releaseId',r.id));
 note:=case when public.project_held(p_project)='superseded' then 'A newer finished version uses the same files. This one stays as it is, so that the newer work is not undone.'
  when p_word='resume' then 'The release goes on. The finished work is unchanged.' else 'The release is stopped. The finished work is kept. Say "resume" to release it.' end;
 update public.work_projects set detail=note,updated_at=now() where id=p_project;
 return note;
end $function$;

-- 5. What the owner of a covered project reads: the server tries again, nothing is asked of them.
select pg_temp.patch('public.project_release_close_failed(project_releases,text,jsonb,text)',
$old$    perform project_publish(r.project_id, p_text);
$old$,
$new$    perform project_publish(r.project_id, case when not project_usage_metered(r.project_id) then p_text
      else regexp_replace(p_text, E'\n\nMinimum action: .*$', '') || case when project_held(r.project_id) is null then E'\n\nThe release is tried again by itself.' else '' end end);
$new$);

revoke all on function public.project_release_way_back(integer,integer),public.project_release_word(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.project_release_way_back(integer,integer),public.project_release_word(uuid,uuid,uuid,text) to service_role;
commit;
