begin;

-- Management failure recovery.
--
-- A management mission decides what a project does next. One refused provider
-- request stopped a project whose work had just been approved, because of three
-- defects in how a failed management session is handled:
--
-- 1. RETRY BOUND. project_org_schedule_hierarchy gives a failed management
--    session one retry before it escalates (for the root manager: before it
--    blocks the project). It counted every failed session of that manager since
--    scope approval, so a project that had long recovered from two old failures
--    was blocked by its next failure with no retry at all. The bound now counts
--    consecutive failures: those after the manager's latest completed session,
--    and after the latest standing resume (below).
--
-- 2. NO WAY BACK. A project blocked by that bound waited for a hand-written
--    recovery. project_standing_resume returns a project that is covered by the
--    owner's standing authorization to running, after a delay that doubles with
--    every round since the manager last succeeded (five minutes up to one hour).
--    The scheduler then retries the decision inside the same bound. Nothing is
--    decided here: no mission, allowance, reservation or authority is created
--    or changed, and every round is recorded as a project event.
--
-- 3. MISSION COUNT. The approved mission count stays recorded and counted. For
--    a project covered by a standing authorization it no longer stops the next
--    management decision.

-- The standing authorization that covers a project, or null. The owner is not a
-- column of the project: it is every owner whose verified scope is the project's
-- conversation, the same binding the owner's own controls are checked against.
-- Coverage itself is developer_standing_authorization, unchanged.
create or replace function public.project_standing_authorization(p_project uuid)
 returns uuid language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select covered.id from public.work_projects w
  cross join lateral (select distinct s.owner_id from public.developer_standing_authorizations s where s.revoked_at is null) owner
  cross join lateral (select public.developer_standing_authorization(owner.owner_id,w.id) id) covered
  where w.id=p_project and covered.id is not null
   and public.standalone_verify_scope(owner.owner_id,w.actor_id,w.chat_id)
  order by covered.id limit 1;
$function$;
revoke all on function public.project_standing_authorization(uuid) from public,anon,authenticated,service_role;
grant execute on function public.project_standing_authorization(uuid) to service_role;

-- Failed management sessions of a manager count against its retry bound only
-- when they are newer than this moment: the manager's latest completed session,
-- or the latest standing resume of the project for that manager.
create or replace function public.project_management_failures_since(p_project uuid,p_node uuid)
 returns timestamptz language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select greatest(
  coalesce((select max(m.created_at) from public.agent_missions m
   where m.project_id=p_project and m.project_kind='management' and m.status='completed'
    and m.project_evidence->>'organizationNodeId'=p_node::text),'-infinity'::timestamptz),
  coalesce((select max(e.created_at) from public.project_events e
   where e.project_id=p_project and e.event='standing_management_retry'
    and e.data->>'managerId'=p_node::text),'-infinity'::timestamptz));
$function$;
revoke all on function public.project_management_failures_since(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.project_management_failures_since(uuid,uuid) to service_role;

-- The scheduler is changed in place, at two exact clauses. Each clause must be
-- present exactly once or nothing is changed; a scheduler that already carries a
-- change is left as it is.
do $patch$
declare body text; anchor text;
begin
 body:=pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure);

 if position('public.project_management_failures_since(p.id,n.id)' in body)=0 then
  anchor:=$old$project_evidence->>'organizationNodeId'=n.id::text and status in ('blocked','stopped') and (case when project_provider_mode(p.id) then$old$;
  if (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 then raise exception 'Unexpected management retry bound'; end if;
  body:=replace(body,anchor,$new$project_evidence->>'organizationNodeId'=n.id::text and status in ('blocked','stopped') and created_at>public.project_management_failures_since(p.id,n.id) and (case when project_provider_mode(p.id) then$new$);
 end if;

 if position('public.project_standing_authorization(p.id) is null' in body)=0 then
  anchor:=$old$ if (select count(*) from agent_missions where project_id=p.id)>=p.max_missions then return jsonb_build_object('blocked','Approved project mission limit reached');end if;$old$;
  if (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 then raise exception 'Unexpected project mission limit'; end if;
  body:=replace(body,anchor,$new$ if (select count(*) from agent_missions where project_id=p.id)>=p.max_missions and public.project_standing_authorization(p.id) is null then return jsonb_build_object('blocked','Approved project mission limit reached');end if;$new$);
 end if;

 execute body;
end $patch$;

-- Returns a blocked project to running when all of this holds: the project is
-- covered by a standing authorization; what blocked it is a management session
-- that ended without a decision (the project's active mission is a blocked or
-- stopped management mission); the failure is not the deterministic one that a
-- retry cannot change (evidence that does not fit the input limit); and the
-- delay for this round has passed. Returns null when it does not apply, the
-- time it waits for when the delay has not passed, and the round it started
-- otherwise. Called by the per-minute project batch with the service role.
create or replace function public.project_standing_resume(p_project uuid)
 returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare p public.work_projects; m public.agent_missions; node uuid; standing uuid;
 since timestamptz; blocked_at timestamptz; rounds integer; due timestamptz; note text;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from public.work_projects where id=p_project for update;
 if not found or p.status<>'blocked' or p.organization_version<>1 or p.deadline<=now() or p.active_mission_id is null then return null; end if;
 select * into m from public.agent_missions where id=p.active_mission_id and project_id=p.id;
 if not found or m.project_kind<>'management' or m.status not in ('blocked','stopped') then return null; end if;
 if coalesce(m.project_evidence->>'organizationNodeId','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return null; end if;
 node:=(m.project_evidence->>'organizationNodeId')::uuid;
 if not exists(select 1 from public.project_organization_nodes n where n.id=node and n.project_id=p.id and n.status='active' and n.deadline>now()) then return null; end if;
 if public.project_management_context_preparation_failed(m.id) then return null; end if;
 standing:=public.project_standing_authorization(p.id);
 if standing is null then return null; end if;

 select coalesce(max(done.created_at),'-infinity'::timestamptz) into since from public.agent_missions done
  where done.project_id=p.id and done.project_kind='management' and done.status='completed'
   and done.project_evidence->>'organizationNodeId'=node::text;
 select count(*) into rounds from public.project_events e
  where e.project_id=p.id and e.event='standing_management_retry' and e.data->>'managerId'=node::text and e.created_at>since;
 select coalesce(max(e.created_at),p.updated_at) into blocked_at from public.project_events e
  where e.project_id=p.id and e.event='block';
 due:=blocked_at+least(interval '1 hour',interval '5 minutes'*power(2,least(rounds,8))::integer);
 if clock_timestamp()<due then return jsonb_build_object('waiting',true,'until',due,'round',rounds+1); end if;

 note:='Project management is being retried on the owner''s standing authorization. Saved work and all usage records are retained.';
 insert into public.project_events(project_id,event,data) values(p.id,'standing_management_retry',jsonb_build_object(
  'managerId',node,'missionId',m.id,'round',rounds+1,'standingAuthorizationId',standing,
  'blockedAt',blocked_at,'blockedDetail',p.detail,'missionDetail',m.detail));
 update public.work_projects set status='running',failures=0,lease=null,lease_until=null,detail=note,updated_at=now() where id=p.id;
 perform public.project_publish(p.id,note);
 return jsonb_build_object('resumed',true,'projectId',p.id,'managerId',node,'round',rounds+1,'standingAuthorizationId',standing);
end $function$;
revoke all on function public.project_standing_resume(uuid) from public,anon,authenticated,service_role;
grant execute on function public.project_standing_resume(uuid) to service_role;

-- One call per scheduler pass: every blocked project in that state is offered to
-- project_standing_resume, which alone decides. Returns the rounds it started.
create or replace function public.project_standing_resume_due()
 returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare candidate uuid; result jsonb; resumed jsonb:='[]'::jsonb;
begin
 for candidate in select w.id from public.work_projects w
   join public.agent_missions m on m.id=w.active_mission_id and m.project_id=w.id
  where w.status='blocked' and w.organization_version=1 and w.deadline>now()
   and m.project_kind='management' and m.status in ('blocked','stopped')
   and public.project_standing_authorization(w.id) is not null
  order by w.updated_at,w.id
 loop
  result:=public.project_standing_resume(candidate);
  if result->>'resumed'='true' then resumed:=resumed||jsonb_build_array(result); end if;
 end loop;
 return jsonb_build_object('resumed',resumed);
end $function$;
revoke all on function public.project_standing_resume_due() from public,anon,authenticated,service_role;
grant execute on function public.project_standing_resume_due() to service_role;

commit;
