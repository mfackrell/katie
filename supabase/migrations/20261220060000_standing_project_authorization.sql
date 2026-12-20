begin;

-- The first decisions of a new project are made on the owner's standing authorization.
--
-- Release 7 committed the delivery plans of a project that already held Developer
-- authority on the owner's standing authorization. Before that point a new project
-- still waited for the owner: its terms were the column defaults, which ran out;
-- the scheduler waited for the organization's financial authority; and the scope
-- proposal was published to the conversation for the owner's approval. For a
-- project covered by an unrevoked standing authorization each of these decisions
-- is now made by the ordinary decision function, on the owner's behalf, and
-- recorded as a project event:
--
--   first terms          create_work_project inserts the project with the
--                        platform maxima instead of the column defaults
--                        (project_standing_terms_applied)
--   financial authority  project_org_authorize, ceiling and per-call at the
--                        platform organization cap, just before the scheduler
--                        would wait (organization_standing_authorization_applied)
--   changed objective    project_org_reauthorize_objective, ceilings unchanged
--                        (the same event, decision organization_objective_reauthorization)
--   scope approval       control_work_project('approve') on the exact saved hash,
--                        in the transaction that saves the specification; the
--                        approval proposal is then never published
--                        (scope_standing_authorization_applied)
--
-- Coverage is project_standing_authorization: an unrevoked row of an owner, and
-- the project's actor and conversation bound to that owner (standalone_verify_scope).
-- Guests, managed agents and unbound conversations are never covered, and an
-- owner-level row covers only projects created after it. A provider trial keeps
-- its own controls for its financial authority and scope, though one started in
-- a covered owner's conversation is created with the first terms (a known
-- limitation, docs/developer-orchestrator/general-delivery.md). A decision once
-- made is kept; a revocation stops the later ones only. Usage is metered,
-- reserved, settled and recorded by the unchanged ledgers, call by call.
--
-- A changed objective was a dead end for every organization project. A
-- clarification (amend, answer, context) changes the objective the financial
-- authority is bound to; project_org_authorize refuses to amend an existing
-- authority, and the owner's card was hidden because one existed, so the
-- scheduler waited for ever. The owner, or the standing authorization, now binds
-- the same authority, with the same ceilings, to the exact current terms.
--
-- project_org_authorize also kept the organization ceiling that release 7 raised
-- elsewhere; it now reads the platform cap. Nothing else in it changes.

-- 1. The terms a covered new project starts with. Only an owner-level row can
--    cover a project that does not exist yet, under the rule developer_standing_authorization
--    applies once it exists (created at or after the row was granted).
create or replace function public.developer_standing_project_terms(p_actor uuid,p_chat uuid,p_created_at timestamptz)
 returns jsonb language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select jsonb_build_object('standingAuthorizationId',s.id,'ownerId',s.owner_id,
   'tokenAllowance',(x.platform->>'maxProjectTokens')::bigint,
   'budgetAuthorizationSource','user_approved',
   'deadline',p_created_at+make_interval(secs=>(x.platform->>'maxDurationSeconds')::double precision))
 from public.developer_standing_authorizations s
 cross join (select public.developer_delivery_platform() platform) x
 where s.project_id is null and s.revoked_at is null and p_created_at is not null and s.granted_at<=p_created_at
  and x.platform->>'maxProjectTokens' is not null and x.platform->>'maxDurationSeconds' is not null
  and public.standalone_verify_scope(s.owner_id,p_actor,p_chat)
 order by s.granted_at,s.id limit 1;
$function$;
revoke all on function public.developer_standing_project_terms(uuid,uuid,timestamptz) from public,anon,authenticated,service_role;
-- create_work_project runs with the caller's rights.
grant execute on function public.developer_standing_project_terms(uuid,uuid,timestamptz) to service_role;

-- 2. create_work_project, through which every project is created: a covered
--    project is inserted with those terms, so project_org_bootstrap gives its
--    Project Director the same limits and no node is amended later. A replay
--    returns the saved project before this point and records nothing.
do $patch$
declare body text; anchor text;
begin
 body:=pg_get_functiondef('public.create_work_project(uuid,text,uuid,uuid,text,uuid)'::regprocedure);
 if position('developer_standing_project_terms' in body)=0 then
  anchor:='aid uuid;begin';
  if (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 then raise exception 'create_work_project declaration anchor is not unique'; end if;
  body:=replace(body,anchor,'aid uuid;standing_terms jsonb;begin');
  anchor:=$a$ insert into work_projects(id,request_id,actor_id,chat_id,objective,repository_id,team,detail) values(p_id,p_request,p_actor,p_chat,p_objective,p_repository,ids,'Researching the requested outcome. No coding or production changes authorized yet.') returning * into p;$a$;
  if (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 then raise exception 'create_work_project insert anchor is not unique'; end if;
  body:=replace(body,anchor,$r$
 standing_terms:=public.developer_standing_project_terms(p_actor,p_chat,now());
 if standing_terms is null then$r$||anchor||$r$
 else
  insert into work_projects(id,request_id,actor_id,chat_id,objective,repository_id,team,detail,token_allowance,budget_authorization_source,deadline) values(p_id,p_request,p_actor,p_chat,p_objective,p_repository,ids,'Researching the requested outcome. No coding or production changes authorized yet.',(standing_terms->>'tokenAllowance')::integer,standing_terms->>'budgetAuthorizationSource',(standing_terms->>'deadline')::timestamptz) returning * into p;
 end if;$r$);
  anchor:=$a$ insert into project_events(project_id,event,data) values(p.id,'created',jsonb_build_object('objective',p.objective,'repository',p.repository_id));$a$;
  if (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 then raise exception 'create_work_project event anchor is not unique'; end if;
  body:=replace(body,anchor,anchor||$r$
 if standing_terms is not null then
  insert into project_events(project_id,event,data) values(p.id,'project_standing_terms_applied',jsonb_build_object(
   'standingAuthorizationId',standing_terms->'standingAuthorizationId','ownerId',standing_terms->'ownerId',
   'decision','initial_project_terms','basis','developer_delivery_platform',
   'tokenAllowance',p.token_allowance,'budgetAuthorizationSource',p.budget_authorization_source,
   'deadline',p.deadline,'maxMissions',p.max_missions,'codingJobs',p.max_cycles));
 end if;$r$);
  execute body;
 end if;
end $patch$;

-- 3. project_org_authorize: the ceiling bound is the platform organization cap.
--    An unreadable cap admits no ceiling at all.
do $patch$
declare body text; anchor text:='or p_ceiling>1000000000';
begin
 body:=pg_get_functiondef('public.project_org_authorize(uuid,uuid,text,numeric,numeric,boolean,jsonb)'::regprocedure);
 if position('organizationCeilingCapMicrousd' in body)=0 then
  if (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 then raise exception 'project_org_authorize ceiling anchor is not unique'; end if;
  body:=replace(body,anchor,$r$or p_ceiling>coalesce((public.developer_delivery_platform()->>'organizationCeilingCapMicrousd')::numeric,0)$r$);
  execute body;
 end if;
end $patch$;

-- 4. Binds an existing organization authority to the project's changed objective.
--    The checks are those of project_org_authorize: the owner's binding of the
--    project's actor and conversation, the exact current objective, the exact
--    displayed terms and no provider trial. Only a stale binding of the same owner
--    is re-bound; its ceilings, per-call bound and autonomy never change here.
--    The authority and its event are re-stamped together, as every other change
--    of the authority's terms is, and the earlier receipt stays in the history.
--    A replay of the same re-binding changes nothing.
create or replace function public.project_org_reauthorize_objective(p_owner uuid,p_project uuid,p_prior_hash text,p_objective_hash text,p_terms jsonb)
 returns boolean language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare p public.work_projects; a public.project_organization_authority; stamp timestamptz;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from public.work_projects where id=p_project and organization_version=1
  and status not in ('completed','stopped','failed') and deadline>now() for update;
 if p.id is null or not public.standalone_verify_scope(p_owner,p.actor_id,p.chat_id)
  or p_objective_hash is distinct from encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
 then raise exception 'Exact owner-approved objective required'; end if;
 if public.project_provider_mode(p.id) then raise exception 'Trial uses provider account controls'; end if;
 if p_terms is distinct from jsonb_build_object(
   'objective',p.objective,'clarifications',p.clarifications,
   'repositoryId',p.repository_id,'repository',p.repository_full_name,
   'deadline',p_terms->>'deadline','limits',jsonb_build_object(
     'codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance))
  or (p_terms->>'deadline')::timestamptz is distinct from p.deadline
 then raise exception 'Displayed project terms changed; refresh and approve the current terms'; end if;
 select * into a from public.project_organization_authority where project_id=p.id for update;
 if a.project_id is not null and a.owner_id=p_owner and a.objective_hash=p_objective_hash
  and exists(select 1 from public.project_events e where e.project_id=p.id and e.event='organization_objective_reauthorized'
   and e.created_at=a.created_at and e.data->>'priorObjectiveHash'=p_prior_hash and e.data->>'objectiveHash'=p_objective_hash)
 then return true; end if;
 if a.project_id is null or a.owner_id is distinct from p_owner or p_prior_hash is null
  or a.objective_hash is distinct from p_prior_hash or a.objective_hash=p_objective_hash
 then raise exception 'Only a stale objective binding of the same owner can be re-authorized'; end if;
 stamp:=greatest(now(),a.created_at+interval '1 microsecond');
 update public.project_organization_authority set objective_hash=p_objective_hash,created_at=stamp where project_id=p.id;
 insert into public.project_events(project_id,event,created_at,data) values(p.id,'organization_financial_authority',stamp,jsonb_build_object(
  'owner',a.owner_id,'objectiveHash',p_objective_hash,'ceilingMicrousd',a.ceiling_microusd,
  'perCallMicrousd',a.per_call_microusd,'autonomousExecution',a.autonomous_execution,'terms',p_terms));
 insert into public.project_events(project_id,event,created_at,data) values(p.id,'organization_objective_reauthorized',stamp,jsonb_build_object(
  'ownerId',p_owner,'priorObjectiveHash',p_prior_hash,'objectiveHash',p_objective_hash,
  'ceilingMicrousd',a.ceiling_microusd,'perCallMicrousd',a.per_call_microusd));
 return true;
end $function$;
revoke all on function public.project_org_reauthorize_objective(uuid,uuid,text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.project_org_reauthorize_objective(uuid,uuid,text,text,jsonb) to service_role;

-- 5. The organization's financial authority of a covered project, decided on the
--    standing authorization through the two functions above. Returns the standing
--    authorization when the project's authority is current on it afterwards, and
--    null when the project is not covered or the decision is not the standing
--    authorization's to make (another owner's authority is never replaced).
create or replace function public.developer_standing_authorize_project(p_project uuid)
 returns uuid language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare p public.work_projects; a public.project_organization_authority; standing uuid; principal uuid;
 cap numeric; objective_digest text; displayed jsonb; decision text;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from public.work_projects where id=p_project for update;
 if p.id is null or p.organization_version<>1 or p.status in ('completed','stopped','failed') or p.deadline<=now()
  or public.project_provider_mode(p.id) then return null; end if;
 standing:=public.project_standing_authorization(p.id);
 if standing is null then return null; end if;
 select s.owner_id into strict principal from public.developer_standing_authorizations s where s.id=standing;
 objective_digest:=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex');
 displayed:=jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,
  'repositoryId',p.repository_id,'repository',p.repository_full_name,'deadline',p.deadline,
  'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance));
 select * into a from public.project_organization_authority where project_id=p.id;
 if a.project_id is null then
  cap:=(public.developer_delivery_platform()->>'organizationCeilingCapMicrousd')::numeric;
  perform public.project_org_authorize(principal,p.id,objective_digest,cap,cap,true,displayed);
  decision:='organization_financial_authority';
 elsif a.owner_id is distinct from principal then
  return null;
 elsif a.objective_hash=objective_digest then
  return standing;
 else
  perform public.project_org_reauthorize_objective(principal,p.id,a.objective_hash,objective_digest,displayed);
  decision:='organization_objective_reauthorization';
 end if;
 select * into strict a from public.project_organization_authority where project_id=p.id;
 insert into public.project_events(project_id,event,data) values(p.id,'organization_standing_authorization_applied',jsonb_build_object(
  'standingAuthorizationId',standing,'ownerId',principal,'decision',decision,'objectiveHash',a.objective_hash,
  'ceilingMicrousd',a.ceiling_microusd,'perCallMicrousd',a.per_call_microusd,'autonomousExecution',a.autonomous_execution,
  'basis',case when decision='organization_financial_authority' then 'developer_delivery_platform.organizationCeilingCapMicrousd' else 'existing ceilings unchanged' end,
  'limits',displayed->'limits','deadline',p.deadline));
 return standing;
end $function$;
revoke all on function public.developer_standing_authorize_project(uuid) from public,anon,authenticated,service_role;

-- 6. The scheduler asks the standing authorization just before its financial
--    wait. The wait itself is unchanged and still answers every other project.
do $patch$
declare body text; anchor text:=' -- Planning uses the existing project authorization, never an implicit new allowance.';
begin
 body:=pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure);
 if position('developer_standing_authorize_project' in body)=0 then
  if (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 then raise exception 'project_org_schedule_hierarchy wait anchor is not unique'; end if;
  body:=replace(body,anchor,anchor||$r$
 -- A covered project receives that authorization on the owner's standing authorization, through the ordinary decision.
 if not project_provider_mode(p.id) and not exists(select 1 from project_organization_authority where project_id=p.id and objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')) then perform public.developer_standing_authorize_project(p.id);end if;$r$);
  execute body;
 end if;
end $patch$;

-- 7. The scope approval of a covered project: the ordinary approval of the exact
--    saved hash, given under a financial authority that is current, as the
--    owner's own approval would be. Null when the project is not covered or its
--    scope cannot be approved as it stands (no repository, no exact baseline,
--    an expired deadline); the proposal then waits for the owner, as before.
create or replace function public.developer_standing_approve_scope(p_project uuid)
 returns uuid language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare p public.work_projects; standing uuid; principal uuid; approved jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from public.work_projects where id=p_project for update;
 if p.id is null or p.organization_version<>1 or p.status<>'awaiting_approval' or p.spec is null or p.approval_hash is null
  or p.approved_hash is not null or p.repository_id is null or coalesce(p.baseline_sha,'')!~'^[a-f0-9]{40}$'
  or p.deadline<=now() or public.project_provider_mode(p.id) then return null; end if;
 standing:=public.project_standing_authorization(p.id);
 if standing is null then return null; end if;
 if public.developer_standing_authorize_project(p.id) is null then return null; end if;
 select s.owner_id into strict principal from public.developer_standing_authorizations s where s.id=standing;
 approved:=public.control_work_project(p.id,p.actor_id,p.chat_id,'approve','',p.approval_hash);
 insert into public.project_events(project_id,event,data) values(p.id,'scope_standing_authorization_applied',jsonb_build_object(
  'standingAuthorizationId',standing,'ownerId',principal,'decision','scope_approval','approvalHash',p.approval_hash,
  'approvedHash',approved->>'approved_hash','repositoryId',p.repository_id,'baselineSha',p.baseline_sha,
  'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance),'deadline',p.deadline));
 return standing;
end $function$;
revoke all on function public.developer_standing_approve_scope(uuid) from public,anon,authenticated,service_role;

-- 8. The specification of a covered project is approved in the transaction that
--    saves it; the approval proposal is published only when it still awaits the owner.
do $patch$
declare body text; anchor text:='if p.status=''awaiting_approval'' and p.spec is not null then perform project_publish(p.id,project_scope_proposal(p.id));';
begin
 body:=pg_get_functiondef('public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)'::regprocedure);
 if position('developer_standing_approve_scope' in body)=0 then
  if (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 then raise exception 'finish_work_project_lifecycle publish anchor is not unique'; end if;
  body:=replace(body,anchor,'if p.status=''awaiting_approval'' and p.spec is not null then if public.developer_standing_approve_scope(p.id) is null then perform project_publish(p.id,project_scope_proposal(p.id));end if;');
  execute body;
 end if;
end $patch$;

-- 9. A covered change proposal does not say that new approvals are required.
do $patch$
declare body text; anchor text:=$a$ update work_projects set detail='Your requested change is saved with the original project context. New scope and budget approval are required; previous approvals have not been reused.' where id=p.id returning * into p;$a$;
begin
 body:=pg_get_functiondef('public.create_project_followup(uuid,uuid,text,uuid,uuid,text)'::regprocedure);
 if position('Your standing authorization covers its approvals' in body)=0 then
  if (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 then raise exception 'create_project_followup detail anchor is not unique'; end if;
  body:=replace(body,anchor,$r$ update work_projects set detail=case when public.project_standing_authorization(p.id) is null then 'Your requested change is saved with the original project context. New scope and budget approval are required; previous approvals have not been reused.' else 'Your requested change is saved with the original project context. Your standing authorization covers its approvals; previous approvals have not been reused.' end where id=p.id returning * into p;$r$);
  execute body;
 end if;
end $patch$;

-- 10. A covered project's clarification (amend) and context do not announce a
--     scope approval in the progress text they store and publish: the revised
--     scope is approved on the standing authorization (step 8). Covered here
--     means what the standing decisions require, as the application asks it
--     (standingDecidesProject): an organization project outside a provider
--     trial, covered by project_standing_authorization. Every other project
--     keeps the exact text it had.
do $patch$
declare body text; anchor text;
begin
 body:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
 if position('under your standing authorization' in body)=0 then
  anchor:=$a$detail='Reviewed research retained. Replanning the specification using supplied context; explicit scope approval remains required.'$a$;
  if (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 then raise exception 'control_work_project context detail anchor is not unique'; end if;
  body:=replace(body,anchor,$r$detail=case when p.organization_version=1 and not public.project_provider_mode(p.id) and public.project_standing_authorization(p.id) is not null then 'Reviewed research retained. Replanning the specification using supplied context; the revised scope is decided under your standing authorization.' else 'Reviewed research retained. Replanning the specification using supplied context; explicit scope approval remains required.' end$r$);
  anchor:=$a$detail='Your project clarification is saved. I will revise research/specification and request a new scope approval; prior work and charges are preserved.'$a$;
  if (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 then raise exception 'control_work_project amendment detail anchor is not unique'; end if;
  body:=replace(body,anchor,$r$detail=case when p.organization_version=1 and not public.project_provider_mode(p.id) and public.project_standing_authorization(p.id) is not null then 'Your project clarification is saved. I will revise research/specification and decide the revised scope under your standing authorization; prior work and charges are preserved.' else 'Your project clarification is saved. I will revise research/specification and request a new scope approval; prior work and charges are preserved.' end$r$);
  execute body;
 end if;
end $patch$;

commit;
