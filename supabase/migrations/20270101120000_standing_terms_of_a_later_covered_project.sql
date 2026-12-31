-- A covered project always has its first terms.
--
-- create_work_project gives a covered project the platform's terms only when the
-- owner's standing authorization covers its chat at that moment. A project whose
-- chat was bound to the owner a moment later was covered from then on, metered and
-- authorized, but kept the column defaults (600,000 tokens, three days), and its
-- first coding task could not be prepared. The step that gives a covered project
-- its financial authority now gives it the missing first terms before that.
begin;

create or replace function public.developer_standing_apply_project_terms(p_project uuid)
 returns boolean language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare p public.work_projects; a public.project_organization_authority; terms jsonb; stamp timestamptz; prior jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from public.work_projects where id=p_project for update;
 -- Only the untouched column default is replaced: terms that anyone decided stay as they are.
 if p.id is null or p.organization_version<>1 or p.status in ('completed','stopped','failed') or p.deadline<=now()
  or p.budget_authorization_source<>'legacy_default' or public.project_provider_mode(p.id)
  or public.project_standing_authorization(p.id) is null
  or exists(select 1 from public.project_events e where e.project_id=p.id and e.event='project_standing_terms_applied')
 then return false; end if;
 terms:=public.developer_standing_project_terms(p.actor_id,p.chat_id,p.created_at);
 if terms is null then return false; end if;
 prior:=jsonb_build_object('tokenAllowance',p.token_allowance,'budgetAuthorizationSource',p.budget_authorization_source,'deadline',p.deadline);
 update public.work_projects set token_allowance=greatest(token_allowance,(terms->>'tokenAllowance')::integer),
   budget_authorization_source=terms->>'budgetAuthorizationSource',deadline=greatest(deadline,(terms->>'deadline')::timestamptz),
   updated_at=now() where id=p.id returning * into p;
 insert into public.project_events(project_id,event,data) values(p.id,'project_standing_terms_applied',jsonb_build_object(
  'standingAuthorizationId',terms->'standingAuthorizationId','ownerId',terms->'ownerId',
  'decision','initial_project_terms','basis','developer_delivery_platform','prior',prior,
  'tokenAllowance',p.token_allowance,'budgetAuthorizationSource',p.budget_authorization_source,
  'deadline',p.deadline,'maxMissions',p.max_missions,'codingJobs',p.max_cycles));
 -- The record of an authority given before mirrors the project's terms; its owner, objective and ceilings stay.
 select * into a from public.project_organization_authority where project_id=p.id for update;
 if a.project_id is not null then
  stamp:=greatest(clock_timestamp(),a.created_at+interval '1 microsecond');
  update public.project_organization_authority set created_at=stamp where project_id=p.id;
  insert into public.project_events(project_id,event,created_at,data) values(p.id,'organization_financial_authority',stamp,jsonb_build_object(
   'owner',a.owner_id,'objectiveHash',a.objective_hash,'ceilingMicrousd',a.ceiling_microusd,'perCallMicrousd',a.per_call_microusd,
   'autonomousExecution',a.autonomous_execution,'terms',jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,
    'repositoryId',p.repository_id,'repository',p.repository_full_name,'deadline',to_jsonb(p.deadline),
    'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance))));
 end if;
 return true;
end $function$;
revoke all on function public.developer_standing_apply_project_terms(uuid) from public,anon,authenticated,service_role;

do $patch$
declare body text; anchor text:=E' if standing is null then return null; end if;\n';
begin
 body:=pg_get_functiondef('public.developer_standing_authorize_project(uuid)'::regprocedure);
 if position('developer_standing_apply_project_terms' in body)>0 then return; end if;
 if (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 then raise exception 'developer_standing_authorize_project anchor is not unique'; end if;
 execute replace(body,anchor,anchor||$r$ -- A project whose chat was bound after its creation gets its first terms here.
 if public.developer_standing_apply_project_terms(p.id) then select * into p from public.work_projects where id=p.id; end if;
$r$);
end $patch$;

-- Covered projects under way that already have their financial authority do not pass that step again.
do $apply$
declare r record;
begin
 for r in select id from public.work_projects where status not in ('completed','stopped','failed') and budget_authorization_source='legacy_default' order by id loop
  perform public.developer_standing_apply_project_terms(r.id);
 end loop;
end $apply$;
commit;
