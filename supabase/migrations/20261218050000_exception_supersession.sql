begin;
-- Organization exceptions are bookkeeping rows. A row stays unresolved until
-- its owner resolves it, so rows that later events have already answered pile
-- up, force managers to re-argue settled history and keep the closure gate
-- shut. This migration closes such rows deterministically. Every closure
-- cites machine-checkable evidence (rule, evidence row and time) in the row's
-- resolution and in one project event per run. No gate is changed: every
-- reader keeps testing status<>'resolved'. Approval, budget, reservation,
-- settlement, receipt and execution-authority rows are never touched.
--
-- Rules (each proven from tables only):
--  R1 duplicate          an unresolved row with a newer row of identical
--                        (project, origin, reason, detail): only the newest
--                        row of an identical group can stay open.
--  R2 origin progressed  a routine row whose origin worker later completed a
--                        really executed assignment with a result.
--  R3 retried            a routine row of a worker whose native task was
--                        claimed for dispatch again, under a committed
--                        approval, after the row was raised.
--  R4 owner answered     a resources/authority row followed by a committed
--                        owner authorization of the project.
--  R5 scope granted      a scope row followed by a grant of the project's
--                        approved scope hash to its origin (or below it).
--  R6 meta               a row that quotes other exceptions of the project,
--                        all of which are resolved.
-- dependency, security and objective rows are only ever closed as duplicates.
-- A row without later evidence describes the current blocker and stays open.
create or replace function public.project_org_supersede_exceptions(p_project uuid)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
 pass jsonb;
 closures jsonb := '[]'::jsonb;
begin
 if p_project is null then return 0; end if;
 -- Every caller that changes mission state already holds this lock; taking it
 -- here keeps a standalone call from interleaving with a management decision.
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 if not exists(select 1 from project_organization_exceptions
  where project_id=p_project and status<>'resolved') then return 0; end if;
 begin
  -- R1: keep only the newest row of each identical group.
  with superseded as (
   select e.id, newest.id as evidence_id, newest.created_at as evidence_at
   from project_organization_exceptions e
   join lateral (
    select x.id, x.created_at from project_organization_exceptions x
    where x.project_id=e.project_id and x.origin_id=e.origin_id and x.reason=e.reason and x.detail=e.detail
     and (x.created_at, x.id)>(e.created_at, e.id)
    order by x.created_at desc, x.id desc limit 1) newest on true
   where e.project_id=p_project and e.status<>'resolved'
  ), closed as (
   update project_organization_exceptions e
   set status='resolved',
    resolution=format('superseded:R1 duplicate; evidence exception %s at %s', s.evidence_id,
     to_char(s.evidence_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
   from superseded s
   where e.id=s.id and e.status<>'resolved'
   returning e.id, s.evidence_id, s.evidence_at
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'rule','R1','evidence',
    jsonb_build_object('kind','exception','id',evidence_id,'at',evidence_at)) order by id),'[]'::jsonb)
   into pass from closed;
  closures := closures || pass;

  -- R2: the worker that raised a routine row later completed real work.
  -- Server-owned completions (no attempt was ever made) prove nothing.
  with superseded as (
   select e.id, done.id as evidence_id, done.completed_at as evidence_at
   from project_organization_exceptions e
   join project_organization_nodes origin on origin.id=e.origin_id and origin.project_id=e.project_id
    and origin.kind='worker'
   join lateral (
    select j.id, greatest(j.updated_at, coalesce(j.heartbeat_at, j.updated_at)) as completed_at
    from project_organization_assignments b
    join mission_assignments j on j.id=b.assignment_id
    join agent_missions m on m.id=j.mission_id and m.project_id=e.project_id
    where b.node_id=e.origin_id and j.status='completed' and j.result is not null and j.attempts>0
     and greatest(j.updated_at, coalesce(j.heartbeat_at, j.updated_at))>e.created_at
    order by greatest(j.updated_at, coalesce(j.heartbeat_at, j.updated_at)), j.id limit 1) done on true
   where e.project_id=p_project and e.status<>'resolved' and e.reason='routine'
  ), closed as (
   update project_organization_exceptions e
   set status='resolved',
    resolution=format('superseded:R2 origin progressed; evidence assignment %s completed at %s', s.evidence_id,
     to_char(s.evidence_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
   from superseded s
   where e.id=s.id and e.status<>'resolved'
   returning e.id, s.evidence_id, s.evidence_at
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'rule','R2','evidence',
    jsonb_build_object('kind','assignment','id',evidence_id,'at',evidence_at)) order by id),'[]'::jsonb)
   into pass from closed;
  closures := closures || pass;

  -- R3: the worker's native task existed when the row was raised and was
  -- claimed for dispatch again afterwards under a committed approval.
  with superseded as (
   select e.id, claim.id as evidence_id, claim.created_at as evidence_at, claim.approval_id
   from project_organization_exceptions e
   join project_organization_nodes origin on origin.id=e.origin_id and origin.project_id=e.project_id
    and origin.kind='worker'
   join lateral (
    select ev.id, ev.created_at, a.id as approval_id
    from project_events ev
    join mission_assignments j on j.id::text=ev.data->>'taskId'
    join project_organization_assignments b on b.assignment_id=j.id and b.node_id=e.origin_id
    join agent_tasks t on t.id=j.id
    join benchmark_native_spending_approvals a on a.id::text=ev.data->>'approvalId'
     and a.task_id=j.id and a.project_id=e.project_id
    where ev.project_id=e.project_id and ev.event='developer_native_dispatch_claimed'
     and ev.created_at>e.created_at and j.created_at<=e.created_at
    order by ev.created_at, ev.id limit 1) claim on true
   where e.project_id=p_project and e.status<>'resolved' and e.reason='routine'
  ), closed as (
   update project_organization_exceptions e
   set status='resolved',
    resolution=format('superseded:R3 retried; evidence dispatch claim event %s at %s under approval %s', s.evidence_id,
     to_char(s.evidence_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), s.approval_id)
   from superseded s
   where e.id=s.id and e.status<>'resolved'
   returning e.id, s.evidence_id, s.evidence_at, s.approval_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'rule','R3','evidence',
    jsonb_build_object('kind','dispatch_claim_event','id',evidence_id,'at',evidence_at,'approvalId',approval_id)) order by id),'[]'::jsonb)
   into pass from closed;
  closures := closures || pass;

  -- R4: the owner committed an authorization for the project after the row.
  with superseded as (
   select e.id, answer.kind, answer.ref, answer.at
   from project_organization_exceptions e
   join lateral (
    select x.kind, x.ref, x.at from (
     select 'lifecycle_decision'::text as kind, d.proposal_id::text as ref, d.created_at as at
     from benchmark_lifecycle_decisions d
     join benchmark_lifecycle_proposals o on o.id=d.proposal_id
     where o.project_id=e.project_id and d.decision='approved' and d.owner_id=o.owner_id
      and d.created_at>e.created_at
     union all
     select 'financial_authority_event'::text, ev.id::text, ev.created_at
     from project_events ev
     where ev.project_id=e.project_id and ev.event='organization_financial_authority'
      and ev.created_at>e.created_at
    ) x order by x.at, x.kind, x.ref limit 1) answer on true
   where e.project_id=p_project and e.status<>'resolved' and e.reason in ('resources','authority')
  ), closed as (
   update project_organization_exceptions e
   set status='resolved',
    resolution=format('superseded:R4 owner authorization; evidence %s %s at %s',
     case s.kind when 'lifecycle_decision' then 'approved lifecycle decision on proposal' else 'financial authority event' end,
     s.ref, to_char(s.at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
   from superseded s
   where e.id=s.id and e.status<>'resolved'
   returning e.id, s.kind, s.ref, s.at
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'rule','R4','evidence',
    jsonb_build_object('kind',kind,'id',ref,'at',at)) order by id),'[]'::jsonb)
   into pass from closed;
  closures := closures || pass;

  -- R5: the approved scope hash is granted to the row's origin or below it,
  -- and the grant is provably later than the row: grants carry no time, so
  -- either the hash itself was approved after the row or the granting
  -- management decision was recorded after it.
  with superseded as (
   select e.id, granted.node_id, granted.scope_hash, granted.kind, granted.ref, granted.at
   from project_organization_exceptions e
   join work_projects p on p.id=e.project_id and p.approved_hash is not null and p.approved_hash=p.approval_hash
   join lateral (
    select g.node_id, g.scope_hash, proof.kind, proof.ref, proof.at
    from project_organization_scope_grants g
    join project_organization_nodes holder on holder.id=g.node_id and holder.project_id=e.project_id
    join lateral (
     select x.kind, x.ref, x.at from (
      select 'grant_decision'::text as kind, d.id::text as ref, d.created_at as at
      from project_organization_decisions d
      where d.project_id=e.project_id and d.created_at>e.created_at and jsonb_typeof(d.decision)='array'
       and exists(select 1 from jsonb_array_elements(d.decision) c
        where c->>'action'='grant_scope' and c->>'nodeId'=g.node_id::text)
      union all
      select 'scope_approval_event'::text, ev.id::text, ev.created_at
      from project_events ev
      where ev.project_id=e.project_id and ev.event='approve' and ev.data->>'approval_hash'=p.approved_hash
       and ev.created_at>e.created_at
      union all
      select 'scope_ratification'::text, r.proposal_id::text, r.approved_at
      from project_scope_ratification_approvals r
      where r.project_id=e.project_id and r.scope_hash=p.approved_hash and r.approved_at>e.created_at
     ) x order by x.at, x.kind, x.ref limit 1) proof on true
    where g.scope_hash=p.approved_hash
     and g.node_id in (
      with recursive tree(id) as (
       select e.origin_id
       union all
       select child.id from project_organization_nodes child join tree on child.parent_id=tree.id
      ) select id from tree)
    order by proof.at, g.node_id limit 1) granted on true
   where e.project_id=p_project and e.status<>'resolved' and e.reason='scope'
  ), closed as (
   update project_organization_exceptions e
   set status='resolved',
    resolution=format('superseded:R5 scope granted; evidence scope grant node %s hash %s; %s %s at %s',
     s.node_id, s.scope_hash,
     case s.kind when 'grant_decision' then 'grant decision' when 'scope_approval_event' then 'scope approval event'
      else 'scope ratification' end,
     s.ref, to_char(s.at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
   from superseded s
   where e.id=s.id and e.status<>'resolved'
   returning e.id, s.node_id, s.scope_hash, s.kind, s.ref, s.at
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'rule','R5','evidence',
    jsonb_build_object('kind','scope_grant','nodeId',node_id,'scopeHash',scope_hash,'proof',kind,'id',ref,'at',at)) order by id),'[]'::jsonb)
   into pass from closed;
  closures := closures || pass;

  -- R6: a row that only restates other exceptions of this project is closed
  -- once every exception it quotes is resolved. Repeat until nothing changes
  -- so that chains of such rows close in one run.
  loop
   with quoted as (
    select e.id, array_agg(distinct x.id order by x.id) as cited, bool_and(x.status='resolved') as all_resolved
    from project_organization_exceptions e
    cross join lateral regexp_matches(lower(e.detail),
     '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}','g') as hit(match)
    join project_organization_exceptions x on x.project_id=e.project_id and x.id::text=hit.match[1] and x.id<>e.id
    where e.project_id=p_project and e.status<>'resolved'
     and e.reason not in ('dependency','security','objective')
    group by e.id
   ), closed as (
    update project_organization_exceptions e
    set status='resolved',
     resolution=format('superseded:R6 meta; evidence quoted exceptions all resolved: %s', array_to_string(q.cited, ', '))
    from quoted q
    where e.id=q.id and q.all_resolved and e.status<>'resolved'
    returning e.id, q.cited
   )
   select coalesce(jsonb_agg(jsonb_build_object('id',id,'rule','R6','evidence',
     jsonb_build_object('kind','exceptions','ids',to_jsonb(cited))) order by id),'[]'::jsonb)
    into pass from closed;
   exit when jsonb_array_length(pass)=0;
   closures := closures || pass;
  end loop;

  if jsonb_array_length(closures)>0 then
   insert into project_events(project_id,event,data) values(p_project,'exceptions_superseded',
    jsonb_build_object('count',jsonb_array_length(closures),
     'rules',(select jsonb_object_agg(s.rule,s.n) from (
       select c->>'rule' as rule, count(*) as n from jsonb_array_elements(closures) c group by 1) s),
     'closed',closures,
     'remainingUnresolved',(select count(*) from project_organization_exceptions
       where project_id=p_project and status<>'resolved')));
  end if;
 exception when others then
  -- Exception hygiene must never break scheduling, a dispatch claim, an
  -- assignment commit or an owner decision. On any failure nothing is closed
  -- (the block above is rolled back), which is the conservative outcome.
  raise warning 'project_org_supersede_exceptions(%) closed nothing: % %', p_project, sqlstate, sqlerrm;
  return 0;
 end;
 return jsonb_array_length(closures);
end
$function$;

revoke all on function public.project_org_supersede_exceptions(uuid) from public, anon, authenticated;
grant execute on function public.project_org_supersede_exceptions(uuid) to service_role;

-- Call site (b1): a worker assignment completed or failed.
--  * failed: the new routine row closes older identical unresolved rows in the
--    same statement, so duplicates no longer accumulate at the source and the
--    newest row is never lost;
--  * completed: later completed work is exactly the evidence R2 needs.
-- Every step of the text patches in this file is skipped when its result is
-- already in place, so applying the file again changes nothing; a body that
-- holds neither the expected text nor the result is refused.
do $patch$
declare
 src text;
 original text;
 anchor text;
 patched text;
begin
 original := pg_get_functiondef('public.project_org_worker_outcome()'::regprocedure);
 src := original;
 anchor := $old$declare n project_organization_nodes;begin$old$;
 patched := $new$declare n project_organization_nodes; duplicates jsonb;begin$new$;
 if position(patched in src)=0 then
  if array_length(string_to_array(src,anchor),1) is distinct from 2 then
   raise exception 'Worker outcome declaration changed';
  end if;
  src := replace(src,anchor,patched);
 end if;
 anchor := $old$ if new.status='failed' then insert into project_organization_exceptions(project_id,origin_id,owner_id,reason,detail) values(n.project_id,n.id,n.parent_id,'routine',coalesce(new.detail,'Worker failed; inspect saved evidence before bounded repair'));end if;$old$;
 patched := $new$ if new.status='failed' then
  with fresh as (
   insert into project_organization_exceptions(project_id,origin_id,owner_id,reason,detail)
   values(n.project_id,n.id,n.parent_id,'routine',coalesce(new.detail,'Worker failed; inspect saved evidence before bounded repair'))
   returning id,project_id,origin_id,reason,detail,created_at
  ), closed as (
   update project_organization_exceptions older
   set status='resolved',
    resolution=format('superseded:R1 duplicate; evidence exception %s at %s',fresh.id,
     to_char(fresh.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
   from fresh
   where older.project_id=fresh.project_id and older.origin_id=fresh.origin_id and older.reason=fresh.reason
    and older.detail=fresh.detail and older.status<>'resolved'
    and (older.created_at,older.id)<(fresh.created_at,fresh.id)
   returning older.id,fresh.id as newest,fresh.created_at as newest_at
  )
  select jsonb_agg(jsonb_build_object('id',closed.id,'rule','R1','evidence',
    jsonb_build_object('kind','exception','id',closed.newest,'at',closed.newest_at)) order by closed.id)
   into duplicates from closed;
  if duplicates is not null then
   insert into project_events(project_id,event,data) values(n.project_id,'exceptions_superseded',
    jsonb_build_object('count',jsonb_array_length(duplicates),
     'rules',jsonb_build_object('R1',jsonb_array_length(duplicates)),'closed',duplicates,
     'remainingUnresolved',(select count(*) from project_organization_exceptions
       where project_id=n.project_id and status<>'resolved')));
  end if;
 else
  perform public.project_org_supersede_exceptions(n.project_id);
 end if;$new$;
 if position(patched in src)=0 then
  if array_length(string_to_array(src,anchor),1) is distinct from 2 then
   raise exception 'Worker outcome exception insert changed';
  end if;
  src := replace(src,anchor,patched);
 end if;
 if src is distinct from original then execute src; end if;
end
$patch$;

-- Call site (b2): a native task was claimed for dispatch again. The claim
-- event is the evidence R3 cites, so supersede in the claiming transaction.
create or replace function public.project_org_exceptions_after_dispatch_claim()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
 perform public.project_org_supersede_exceptions(new.project_id);
 return new;
end
$function$;

revoke all on function public.project_org_exceptions_after_dispatch_claim() from public, anon, authenticated;

drop trigger if exists project_org_exceptions_after_dispatch_claim on public.project_events;
create trigger project_org_exceptions_after_dispatch_claim
 after insert on public.project_events
 for each row when (new.event='developer_native_dispatch_claimed')
 execute function public.project_org_exceptions_after_dispatch_claim();

-- Call site (a): the top of organization scheduling, before any management
-- turn can be created, so managers are never asked about superseded rows.
do $patch$
declare
 src text;
 anchor text;
 patched text;
begin
 src := pg_get_functiondef('public.project_org_schedule(uuid,uuid)'::regprocedure);
 anchor := $old$ PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
$old$;
 patched := anchor||$new$ PERFORM public.project_org_supersede_exceptions(p_project);
$new$;
 if position(patched in src)=0 then
  if array_length(string_to_array(src,anchor),1) is distinct from 2 then
   raise exception 'Organization scheduler entry changed';
  end if;
  execute replace(src,anchor,patched);
 end if;
end
$patch$;
commit;
