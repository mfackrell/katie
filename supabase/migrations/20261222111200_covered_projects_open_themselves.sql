begin;

-- A covered project opens itself, and always has the workers its phases need.
--
-- A new project starts with its Project Director's opening: a plan, a team, and the word that the decision is complete.
-- Which team is needed is no matter of judgment. One worker writes the code and the reports, another one that may not
-- write code reviews them, and one of the two or a third one can research. No other team reaches a verified release: the
-- coding package, the acceptance of its result and the final assessment all need that pair. The opening was nevertheless
-- asked of a model. Every wrong answer cost a session, two of them stopped the project, and an accepted opening without
-- that pair stopped it later, at a place where nobody was asked any more.
--
-- One definition now says which direct workers carry the phases (project_org_staff); nothing counts nodes or reads areas.
-- A worker can also be lost later: its time ends, or its agent is archived. Then the same definition gives its place in the
-- coding package and in the final assessment to the one that was appointed instead (9., 10.).
-- For a covered project (project_usage_metered, 20261222085000) the application makes the decisions that are only
-- administrative, through the ordinary decision function and in the scheduler's own transaction:
--  * the opening. It keeps the saved plan and every appointed worker, and appoints only what is missing;
--  * the contract of a saved research, specification or assessment assignment, whose worker and instruction are saved, and of
--    the correction of a coding report that its independent review returned;
--  * the word to go on, once a manager was heard about a step and nothing new waits for its decision. A manager could keep
--    its project from ever starting: with an answer that is refused, or with one more piece of its own analysis in every
--    decision, each of which asked it again.
-- The Director still gives the direction: its plan is part of every worker's request, and it may change the plan and the
-- organization in every later decision. What it cannot decide is answered, not sent to the owner.
--
-- Reporting lines, contracts, scope, independent review and the record of every call keep their rules.

do $require$
begin
 if to_regprocedure('public.project_org_orders_continue(uuid)') is null or to_regprocedure('public.project_org_plan_step(uuid,uuid)') is null
  or to_regprocedure('public.project_start_measure(uuid,text,text,jsonb,jsonb,integer)') is null then
  raise exception 'The rules for waiting orders, for a refused plan and for the size of a start are required first'; end if;
 if position('Direct Project Director package requires its developer as composer' in pg_get_functiondef('public.project_package_command(uuid,uuid,jsonb)'::regprocedure))=0
  or position('The pair of the accepted package makes the final assessment' in pg_get_functiondef('public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)'::regprocedure))=0 then
  raise exception 'The rules for the coding package of a Project Director and for its final assessment are required first'; end if;
end $require$;

-- Changes one statement of a function in place. A function that does not carry the statement exactly once is left alone
-- and the migration stops, so nothing is changed that was not read.
create or replace function pg_temp.opening_replace(p_body text, p_old text, p_new text, p_name text)
 returns text
 language plpgsql
as $function$
declare found integer:=(length(p_body)-length(replace(p_body,p_old,'')))/length(p_old);
begin
 if found<>1 then raise exception 'Unexpected definition of %: the statement to change occurs % times: %',p_name,found,left(p_old,120); end if;
 return replace(p_body,p_old,p_new);
end $function$;

-- 1. The direct workers of the Project Director that carry the phases. The developer may write code, and also writes the
-- reports; the reviewer may not write code; the researcher can research. A role follows from the tools a worker was given
-- and from what its agent may do, never from a name or an area. The workers of the Director's own package of the approved
-- scope come first, because they also assess it. Then a reviewer that does not research comes first, and a third worker
-- researches when there is one. A column is null when no appointed worker can carry the role now.
create or replace function public.project_org_staff(p_project uuid)
 returns table(developer_id uuid, reviewer_id uuid, researcher_id uuid)
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
 with worker as materialized (
  select w.id,w.created_at,'development'=any(w.tools) and a.config->>'development'='true' develops,not 'development'=any(w.tools) independent,
    'research'=any(w.tools) and a.config->>'research'='true' researches
   from public.project_organization_nodes director
   join public.project_organization_nodes w on w.parent_id=director.id and w.kind='worker' and w.status in ('active','accepted') and w.deadline>now()
    and 'analysis'=any(w.tools) and public.project_org_dependencies_ready(w.id)
   join public.managed_agents a on a.id=w.agent_id and not a.archived
   where director.project_id=p_project and director.kind='project_director'),
 package as (
  select k.worker_id,k.reviewer_id from public.project_work_packages k join public.work_projects p on p.id=k.project_id and p.approved_hash=k.scope_hash
   join public.project_organization_nodes director on director.id=k.manager_id and director.kind='project_director'
   where k.project_id=p_project order by k.milestone_index desc,k.created_at desc,k.id limit 1),
 developer as (select id from worker where develops
  order by id is not distinct from (select worker_id from package) desc,created_at,id limit 1),
 reviewer as (select id from worker where independent
  order by id is not distinct from (select reviewer_id from package) desc,researches,created_at,id limit 1),
 researcher as (select id from worker where researches
  order by case when id=(select id from developer) then 2 when id=(select id from reviewer) then 1 else 0 end,created_at,id limit 1)
 select (select id from developer),(select id from reviewer),(select id from researcher)
$function$;
revoke all on function public.project_org_staff(uuid) from public,anon,authenticated;
grant execute on function public.project_org_staff(uuid) to service_role;

-- 2. What keeps the opening decision of a Project Director from being complete, or null (20261222080000). New: a covered
-- project also needs these workers, whenever one is missing: every phase the developer and the reviewer, research a researcher.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_plan_gap(uuid)'::regprocedure);
begin
 if position('public.project_org_staff(' in body)>0 then return; end if;
 execute pg_temp.opening_replace(body,$old$  else coalesce((select 'no direct report holds '
$old$,$new$  else coalesce((select 'the direct workers lack '||string_agg(role.needs,', ' order by role.place)
    ||'. Send it whole again: plan, a kind worker appointment for each missing role, then ready.'
   from public.project_org_staff(p.id) staff cross join lateral (values
    (1,'a developer (tools development and analysis)',staff.developer_id is null),
    (2,'an independent reviewer (analysis, not development)',staff.reviewer_id is null),
    (3,'a researcher (research)',staff.researcher_id is null and p.phase='research')) role(place,needs,missing)
   where role.missing and n.kind='project_director' and public.project_usage_metered(p.id)
   having count(*)>0),
   (select 'no direct report holds '
$new$,'project_org_plan_gap');
end $patch$;

-- 3. The decision that completes an incomplete opening, or null when nothing is missing. It keeps the saved purpose,
-- direction, outcomes and milestones, the declared areas that are staffed and every appointed worker. It appoints one
-- worker for each role nobody can carry: a member of the project's team that is not appointed yet, else a new worker.
create or replace function public.project_org_opening_commands(p_node uuid)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare n public.project_organization_nodes; p public.work_projects; plan public.project_organization_plans; staff record; role record;
 member public.managed_agents; hires jsonb:='[]'::jsonb; opening jsonb:='[]'::jsonb; tools text[]; share bigint; declared jsonb; held jsonb; current boolean;
 later constant text:='Clarifications saved after this plan take precedence over it.';
begin
 if public.project_org_plan_gap(p_node) is null then return null; end if;
 select * into n from public.project_organization_nodes where id=p_node and kind='project_director';
 if n.id is null then return null; end if;
 select * into p from public.work_projects where id=n.project_id;
 select * into staff from public.project_org_staff(p.id);
 select greatest(1,(n.token_limit-coalesce(sum(x.token_limit),0))/4)::bigint into share from public.project_organization_nodes x where x.parent_id=n.id;
 for role in select * from (values
   (1,'developer','implementation','Project Developer',staff.developer_id is null,
    'Implement the approved scope completely with focused checks, and write the results of the project''s phases from their saved evidence.',
    'The approved scope works in the delivered version and its checks pass.'),
   (2,'reviewer','independent_qa','Independent Reviewer',staff.reviewer_id is null,
    'Research what the request needs, and verify every result independently of its author against the original request.',
    'Every requirement of the original request is checked against evidence that its author did not write.'),
   (3,'researcher','research','Project Researcher',staff.researcher_id is null and p.phase='research',
    'Research what the request needs and report the findings with their sources.',
    'The findings answer the assigned questions and name their sources.')) x(place,name,area,title,missing,objective,criterion) order by place loop
  continue when not role.missing or role.name='researcher' and exists(select 1 from jsonb_array_elements(hires) h where h->'tools' ? 'research');
  member:=null;
  select a.* into member from unnest(p.team) with ordinality t(id,place) join public.managed_agents a on a.id=t.id and not a.archived
   where not exists(select 1 from public.project_organization_nodes x where x.project_id=p.id and x.agent_id=a.id)
    and not exists(select 1 from jsonb_array_elements(hires) h where h->>'reuseAgentId'=a.id::text)
    and (a.config->>'development' is not distinct from 'true')=(role.name='developer') and (role.name<>'researcher' or a.config->>'research'='true')
   order by a.config->>'research' is not distinct from 'true' desc,t.place limit 1;
  tools:=array(select x.tool from unnest(array['analysis','repository_review','research','development']) with ordinality x(tool,place)
   where x.tool=any(n.tools) and case x.tool when 'development' then role.name='developer'
     when 'research' then case when member.id is null then role.name<>'developer' else member.config->>'research'='true' end else true end order by x.place);
  hires:=hires||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('action','appoint','kind','worker','managementLevel','worker',
   'name',coalesce(member.config->>'name',role.title),'area',role.area,'objective',role.objective,'acceptance',jsonb_build_array(role.criterion),
   'tokens',share,'deadline',least(n.deadline,p.deadline),'tools',to_jsonb(tools),'paths','[]'::jsonb,'reuseAgentId',member.id)));
 end loop;
 select * into plan from public.project_organization_plans where node_id=n.id;
 declared:=coalesce(plan.organizations,'[]'::jsonb);
 select coalesce(jsonb_agg(d.area order by d.place),'[]'::jsonb) into held from jsonb_array_elements_text(declared) with ordinality d(area,place)
  where exists(select 1 from public.project_organization_nodes x where x.parent_id=n.id and x.area=d.area)
   or exists(select 1 from jsonb_array_elements(hires) h where h->>'area'=d.area);
 current:=plan.objective_hash is not distinct from encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex');
 if plan.node_id is null then
  opening:=jsonb_build_array(jsonb_build_object('action','plan','purpose','Deliver the complete original request as one verified release.',
   'direction','Research what the request needs, specify it as one coding increment that covers the whole request, implement it, and verify it independently of its author. Keep every requirement and limit of the original request.',
   'outcomes',jsonb_build_array(jsonb_build_object('criterion','Every requirement of the original request works in the delivered version.',
     'verification','The approved browser contract passes on that exact version, and an independent reviewer confirms it against the original request.')),
   'milestones',jsonb_build_array(jsonb_build_object('objective','The complete original request as one verified coding increment.')),'organizations',held));
 elsif not current or held<>declared then
  opening:=jsonb_build_array(jsonb_build_object('action','plan','purpose',plan.purpose,'direction',case
     when current or right(plan.direction,length(later))=later then plan.direction else left(plan.direction,8000-length(later)-1)||' '||later end,
   'outcomes',plan.outcomes,'milestones',plan.milestones,'organizations',held));
 end if;
 return opening||hires||'[{"action":"ready"}]'::jsonb;
end $function$;
revoke all on function public.project_org_opening_commands(uuid) from public,anon,authenticated;
grant execute on function public.project_org_opening_commands(uuid) to service_role;

-- 4. The contracts of the saved lifecycle assignments of a manager's direct workers that can run now, or null. An assignment
-- without a contract gets one; every fact in it is saved already: the worker, the instruction, the capability and the time.
-- Its estimate is at most half of the time that is left, because some of that time is over when the worker starts.
-- An assignment that came back to its manager (project_org_attention_detail) keeps its contract word for word, as
-- project_smart_contract requires, with the time and the tokens that are left. That rule also bounds it to one rerun.
-- In a coding mission the package's own contracts cover everything but the correction of a report that its review returned.
create or replace function public.project_org_commissioning_commands(p_node uuid, p_mission uuid)
 returns jsonb
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
 select jsonb_agg(open.command order by open.created_at,open.id) from (
  select j.id,j.created_at,case when c.id is not null then jsonb_build_object('action','authorize_assignment','assignmentId',j.id,
    'expectedContractHash',encode(sha256(convert_to(public.project_canonical(c.contract),'UTF8')),'hex'),
    'smart',c.contract||jsonb_build_object('tokens',greatest(c.token_limit+1,m.token_allowance),'deadline',least(w.deadline,n.deadline,p.deadline)))
   else jsonb_build_object('action','authorize_assignment','assignmentId',j.id,'smart',jsonb_build_object(
    'objective',case j.role when 'plan' then 'Plan the '||m.project_kind||' of this project as assignments for its appointed workers.'
      when 'work' then 'Carry out the saved '||coalesce(j.payload->>'capability','analysis')||' assignment '||j.job_key||' of the '||m.project_kind||'.'
      when 'compose' then 'Write the complete result of the '||m.project_kind||' from its saved evidence.'
      when 'revise' then 'Correct the result of the '||m.project_kind||' by the findings of its independent review.'
      else 'Verify the result of the '||m.project_kind||' independently against the original request.' end,
    'deliverable','The complete result of this saved assignment.','instruction',j.instruction,'parentObjective',n.objective,
    'capability',case when j.role='work' then coalesce(j.payload->>'capability','analysis') else 'analysis' end,
    'acceptance',jsonb_build_array(jsonb_build_object('criterion','The saved assignment is answered completely.','evidence','The saved result of this assignment.')),
    'inventory',jsonb_build_array(jsonb_build_object('item','The original request, the saved evidence of this phase and this assignment',
      'contextChars',public.project_lifecycle_context_limit(j.id)/2)),
    'estimate',jsonb_build_object('basis','declared_inventory','rationale','One complete attempt of the saved assignment by its appointed worker.',
      'uncertainty','The real workload is known after the attempt.','tokens',m.token_allowance,
      'seconds',greatest(1,least(m.max_minutes*60,floor(extract(epoch from least(w.deadline,n.deadline,p.deadline)-now())/2)))::integer),
    'paths','[]'::jsonb,'tokens',m.token_allowance,'maxAssignments',1,'deadline',least(w.deadline,n.deadline,p.deadline))) end command
   from public.agent_missions m join public.work_projects p on p.id=m.project_id and p.phase=m.project_kind
   join public.project_organization_nodes n on n.id=p_node and n.project_id=p.id and n.kind<>'worker'
   join public.mission_assignments j on j.mission_id=m.id
   join public.project_organization_nodes w on w.project_id=p.id and w.agent_id=j.agent_id and w.kind='worker' and w.parent_id=n.id
   left join public.project_worker_contracts c on c.target_assignment=j.id
   where m.id=p_mission and (m.project_kind in ('research','specification','assessment') or m.project_kind='development' and j.role='revise')
    and j.role in ('plan','work','compose','review','revise') and j.lease is null and j.lease_until is null
    and case when c.id is null then m.status='running' and m.deadline>now() and j.status in ('queued','awaiting_approval')
      and not exists(select 1 from public.project_worker_admissions a where a.assignment_id=j.id)
     else exists(select 1 from public.project_org_attention_detail(m.id) back where back.assignment_id=j.id and back.manager_id=n.id
       and back.window_limit is null and not back.exhausted)
      and not exists(select 1 from public.mission_assignments b where b.mission_id=m.id and (b.lease is not null or b.status in ('running','waiting_external'))) end
    and not exists(select 1 from unnest(j.dependencies) d where not exists(select 1 from public.mission_assignments b
     where b.mission_id=j.mission_id and b.job_key=d and b.status='completed'))
   order by j.created_at,j.id limit 16) open
$function$;
revoke all on function public.project_org_commissioning_commands(uuid,uuid) from public,anon,authenticated;
grant execute on function public.project_org_commissioning_commands(uuid,uuid) to service_role;

-- 5. What the application decides for this manager now, or null when the manager itself is to be asked: the opening, the
-- contracts of saved work, or the word to go on. That word is given before the coding package is ordered, once the manager was
-- heard about the present step: it had the result of its own organization work before it and ordered more, or its last answer
-- about research or specification was refused. The coding package needs a usable answer, so a refused one is asked for again.
-- The work it ordered is done first and stays its evidence. What came up after its last answer, and a routine row it was not
-- asked about, are put to it first; another open question goes one level up with the word, as with its own escalation, and is
-- answered there (project_org_supersede_exceptions). A new phase, a word of the owner and the request for the package start a
-- new step. Only for a covered project without a separately authorized commissioning. A decision of the application that was
-- refused is not tried again until the project was resumed, its owner said something or its work went on; meanwhile the
-- manager decides, within the ordinary limits.
create or replace function public.project_org_application_commands(p_node uuid, p_mission uuid)
 returns jsonb
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
 select coalesce(public.project_org_opening_commands(n.id),public.project_org_commissioning_commands(n.id,p_mission),
  case when n.decision_needed and (p.phase in ('research','specification')
     or p.phase='development' and not exists(select 1 from public.project_work_packages w where w.project_id=p.id and w.scope_hash=p.approved_hash))
    and (p_mission is null or exists(select 1 from public.agent_missions m where m.id=p_mission and m.status in ('completed','running')))
    and not exists(select 1 from public.project_org_attention_detail(p_mission) back where back.manager_id=n.id)
    and exists(select 1 from (select coalesce(max(e.created_at),'-infinity') as began from public.project_events e where e.project_id=p.id
       and e.event in ('advance','package_decision_requested','resume','note','context','amend','answer','approve')) step
      cross join lateral (select s.status,s.created_at from public.agent_missions s where s.project_id=p.id and s.project_kind='management' and s.created_at>step.began
       and s.project_evidence->>'organizationNodeId'=n.id::text and s.project_evidence->>'previousMissionId' is not distinct from p_mission::text
       and s.status in ('completed','blocked','stopped') and s.project_evidence->>'decidedBy' is null order by s.created_at desc,s.id limit 1) heard
      where (heard.status<>'completed' and p.phase<>'development' or exists(select 1 from public.agent_missions own join public.project_organization_nodes w on w.parent_id=n.id
         and w.id::text=own.project_evidence->>'organizationNodeId' where own.project_id=p.id and own.project_kind='organization_work'
         and own.project_evidence->>'previousMissionId' is not distinct from p_mission::text and own.created_at>step.began and own.created_at<heard.created_at))
       and not exists(select 1 from public.project_organization_exceptions e where e.project_id=p.id and e.owner_id=n.id and e.status='open'
        and (e.reason='routine' or e.created_at>heard.created_at)))
   then coalesce((select jsonb_agg(jsonb_build_object('action','escalate','exceptionId',e.id) order by e.created_at,e.id) from (
      select x.id,x.created_at from public.project_organization_exceptions x where x.project_id=p.id and x.owner_id=n.id and x.status='open'
       and x.reason<>'routine' order by x.created_at,x.id limit 15) e),'[]'::jsonb)||'[{"action":"ready"}]'::jsonb end)
 from public.project_organization_nodes n join public.work_projects p on p.id=n.project_id
 where n.id=p_node and n.kind<>'worker' and n.status='active' and public.project_usage_metered(p.id)
  and not exists(select 1 from public.project_coding_capacity_authority c where c.project_id=p.id)
  and not exists(select 1 from public.project_events refused where refused.project_id=p.id and refused.event='application_decision_refused'
   and refused.data->>'managerId'=n.id::text and refused.data->>'previousMissionId' is not distinct from p_mission::text
   and not exists(select 1 from public.project_events later where later.project_id=p.id and later.created_at>refused.created_at
    and later.event in ('standing_project_retry','standing_management_retry','resume','note','context','amend','answer','approve','advance')))
$function$;
revoke all on function public.project_org_application_commands(uuid,uuid) from public,anon,authenticated;
grant execute on function public.project_org_application_commands(uuid,uuid) to service_role;

-- 6. Makes that decision in the session the scheduler just created, through the ordinary decision function: the same
-- checks, contracts and records as a manager's own answer, without a model call. A decision that is refused changes
-- nothing and leaves the session to its manager; the refusal is recorded.
create or replace function public.project_org_application_decision(p_job uuid)
 returns boolean
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare m public.agent_missions; node uuid; previous uuid; commands jsonb; facts jsonb; refusal text; held constant uuid:=gen_random_uuid(); opening boolean; asked boolean;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select x.* into m from public.agent_missions x join public.mission_assignments j on j.mission_id=x.id
  where j.id=p_job and j.status='queued' and j.lease is null and x.status='running' and x.project_kind='management';
 if m.id is null then return false; end if;
 node:=(m.project_evidence->>'organizationNodeId')::uuid; previous:=(m.project_evidence->>'previousMissionId')::uuid;
 commands:=public.project_org_application_commands(node,previous);
 if commands is null then return false; end if;
 opening:=public.project_org_opening_commands(node) is not null;
 select n.decision_needed into asked from public.project_organization_nodes n where n.id=node;
 facts:=jsonb_build_object('missionId',m.id,'managerId',node,'previousMissionId',previous,'assignmentId',p_job,'reason',case
   when opening then public.project_org_plan_gap(node)
   when commands->0->>'action'='authorize_assignment' then 'saved work was ready to be commissioned'
   else 'the manager was heard about this step and nothing new waits for its decision' end,
  'actions',(select jsonb_agg(c->>'action') from jsonb_array_elements(commands) c),'paidInference',0);
 begin
  update public.mission_assignments set status='running',attempts=attempts+1,lease=held,lease_until=now()+interval '5 minutes',heartbeat_at=now() where id=p_job;
  perform public.project_org_decide(p_job,held,commands);
  if commands->0->>'action'='authorize_assignment' and public.project_org_commissioning_commands(node,previous) is not null
   or public.project_org_opening_commands(node) is not null then raise exception 'The decision left open what it was made for'; end if;
 exception when others then
  get stacked diagnostics refusal=message_text;
  insert into public.project_events(project_id,event,data) values(m.project_id,'application_decision_refused',facts||jsonb_build_object('refusal',left(refusal,1000)));
  return false;
 end;
 update public.agent_missions set project_evidence=project_evidence||'{"decidedBy":"application"}'::jsonb where id=m.id;
 insert into public.project_events(project_id,event,data) values(m.project_id,'application_decision',facts);
 -- An opening or a contract answers nothing else: the result of its own analysis, or a question, for which the manager was to
 -- be asked and that came after its own last session still waits for it.
 if asked and (opening or commands->0->>'action'='authorize_assignment') then
  update public.project_organization_nodes n set decision_needed=true
   from (select coalesce(max(s.created_at),'-infinity') as heard from public.agent_missions s where s.project_id=m.project_id and s.project_kind='management'
     and s.project_evidence->>'organizationNodeId'=node::text and s.project_evidence->>'decidedBy' is null) last
   where n.id=node and (exists(select 1 from public.agent_missions own join public.project_organization_nodes w on w.parent_id=node and w.id::text=own.project_evidence->>'organizationNodeId'
      where own.project_id=m.project_id and own.project_kind='organization_work' and own.status in ('completed','blocked','stopped') and own.created_at>last.heard)
    or exists(select 1 from public.project_organization_exceptions e where e.project_id=m.project_id and e.owner_id=node and e.status='open' and e.created_at>last.heard));
 end if;
 return true;
end $function$;
revoke all on function public.project_org_application_decision(uuid) from public,anon,authenticated;
grant execute on function public.project_org_application_decision(uuid) to service_role;

-- Whether a worker is missing that the application can appoint now, while no work of the project runs.
create or replace function public.project_org_opening_due(p_project uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
 select exists(select 1 from public.work_projects p join public.project_organization_nodes d on d.project_id=p.id and d.kind='project_director'
   and d.status='active' and d.deadline>now()
  where p.id=p_project and not exists(select 1 from public.agent_missions m where m.id=p.active_mission_id and m.status not in ('completed','blocked','stopped'))
   and public.project_org_opening_commands(d.id) is not null and public.project_org_application_commands(d.id,p.active_mission_id) is not null)
$function$;
revoke all on function public.project_org_opening_due(uuid) from public,anon,authenticated;
grant execute on function public.project_org_opening_due(uuid) to service_role;

-- 7. The scheduler serves a manager for whom the application can decide first, in every phase and also when its last session
-- changed nothing. The application makes that decision in the session just created, and the same pass goes on with the work
-- it allows. The orders of one decision run without a decision between them, as for a manager (20261222100255). An order
-- that waits for a worker whose time ended, or whose agent was archived, failed every pass before anyone could be appointed.
-- The session of a manager was created with the first agent of the default team, and got the manager's own agent two
-- statements later. An archived first agent ended every pass of every project with that team.
create or replace function public.project_org_session_agent(p_team uuid[])
 returns uuid
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
 select a.id from public.managed_agents a where not a.archived and not exists(select 1 from public.project_organization_leadership l where l.agent_id=a.id)
  order by array_position(p_team,a.id),a.created_at,a.id limit 1
$function$;
revoke all on function public.project_org_session_agent(uuid[]) from public,anon,authenticated;
grant execute on function public.project_org_session_agent(uuid[]) to service_role;
do $patch$
declare body text:=pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure);
 name constant text:='project_org_schedule_hierarchy';
begin
 if position('project_org_application_decision' in body)>0 then return; end if;
 body:=pg_temp.opening_replace(body,$old$ if p.organization_version=0 then return null;end if;
$old$,$new$ if p.organization_version=0 then return null;end if;
 -- The order of a worker that is gone ends like one that was replaced, and its lead decides anew.
 if public.project_usage_metered(p.id) then
  with gone as (update project_organization_work o set status='blocked' from project_organization_nodes x join managed_agents a on a.id=x.agent_id
    where o.project_id=p.id and o.status='queued' and x.id=o.node_id and not (x.status in ('active','accepted') and x.deadline>now() and not a.archived)
    returning x.parent_id)
  update project_organization_nodes set decision_needed=true where id in (select parent_id from gone);
 end if;
$new$,name);
 body:=pg_temp.opening_replace(body,$old$ select * into n from project_organization_nodes where project_id=p.id and kind<>'worker' and status='active' and decision_needed and deadline>now() and project_org_dependencies_ready(id)
$old$,$new$ -- What the application decides itself comes first; the manager's own decisions follow in the order below.
 if w.id is null and not public.project_org_orders_continue(p.id) then
 select x.* into n from project_organization_nodes x where x.project_id=p.id and x.kind<>'worker' and x.status='active' and x.deadline>now()
  and project_org_dependencies_ready(x.id) and public.project_org_application_commands(x.id,previous_mid) is not null order by x.depth,x.created_at,x.id limit 1;
 end if;
 if n.id is null then
 select * into n from project_organization_nodes where project_id=p.id and kind<>'worker' and status='active' and decision_needed and deadline>now() and project_org_dependencies_ready(id)
$new$,name);
 body:=pg_temp.opening_replace(body,$old$ then depth else -depth end,created_at,id limit 1;
 if n.id is null then
$old$,$new$ then depth else -depth end,created_at,id limit 1;
 end if;
 if n.id is null then
$new$,name);
 body:=pg_temp.opening_replace(body,'array[p.team[1]]','array[public.project_org_session_agent(p.team)]',name);
 execute pg_temp.opening_replace(body,$old$  and not exists(select 1 from mission_calls where job_id=target.id);

 return jsonb_build_object('missionId',mid,'nodeId',n.id);$old$,$new$  and not exists(select 1 from mission_calls where job_id=target.id);

 if public.project_org_application_decision(j) then return public.project_org_schedule(p_project,p_lease); end if;
 return jsonb_build_object('missionId',mid,'nodeId',n.id);$new$,name);
end $patch$;
do $patch$
declare body text:=pg_get_functiondef('public.project_admit_director_recovery(uuid,uuid,text,timestamptz)'::regprocedure);
begin
 if position('project_org_session_agent' in body)>0 then return; end if;
 execute pg_temp.opening_replace(body,'array[p.team[1]]','array[public.project_org_session_agent(p.team)]','project_admit_director_recovery');
end $patch$;

do $patch$
declare body text:=pg_get_functiondef('public.project_org_plan_step(uuid,uuid)'::regprocedure);
begin
 if position('project_org_opening_due' in body)>0 then return; end if;
 execute pg_temp.opening_replace(body,$old$ return 'worker';
$old$,$new$ -- The next version of a plan needs its workers. When one is missing, the application appoints it first.
 if p.active_mission_id is null and public.project_org_opening_due(p.id) then return null; end if;
 return 'worker';
$new$,'project_org_plan_step');
end $patch$;

-- 8. The research, specification and assessment missions of a covered project run with these workers: the developer writes
-- the result, the reviewer reviews it, and a third worker researches when there is one. A project that is not covered, or
-- whose organization does not show such a pair, keeps its team. A start is measured with the same workers (20261222110000).
create or replace function public.project_org_phase_team(p_project uuid, p_kind text)
 returns uuid[]
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
 select array_agg(w.agent_id order by role.place) from public.work_projects p cross join lateral public.project_org_staff(p.id) staff
  cross join lateral (values (1,staff.developer_id),(2,staff.reviewer_id),
   (3,case when p_kind='research' and staff.researcher_id not in (staff.developer_id,staff.reviewer_id) then staff.researcher_id end)) role(place,id)
  join public.project_organization_nodes w on w.id=role.id
  where p.id=p_project and public.project_usage_metered(p.id) and p_kind in ('research','specification','assessment')
   and staff.developer_id is not null and staff.reviewer_id is not null
$function$;
revoke all on function public.project_org_phase_team(uuid,text) from public,anon,authenticated;
grant execute on function public.project_org_phase_team(uuid,text) to service_role;
do $patch$
declare body text:=pg_get_functiondef('public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)'::regprocedure);
begin
 if position('project_org_phase_team' in body)>0 then return; end if;
 execute pg_temp.opening_replace(body,$old$   if p.organization_version=1 and kind in ('research','specification','assessment')
   and (select count(*) from project_organization_nodes where project_id=p.id and parent_id is not null)=2$old$,
  $new$   if public.project_org_phase_team(p.id,kind) is not null then agents:=public.project_org_phase_team(p.id,kind);
   elsif p.organization_version=1 and kind in ('research','specification','assessment')
   and (select count(*) from project_organization_nodes where project_id=p.id and parent_id is not null)=2$new$,'finish_work_project_lifecycle');
end $patch$;
do $patch$
declare body text:=pg_get_functiondef('public.project_start_measure(uuid,text,text,jsonb,jsonb,integer)'::regprocedure);
begin
 if position('project_org_phase_team' in body)>0 then return; end if;
 execute pg_temp.opening_replace(body,$old$ if p.organization_version=1 and p_kind<>'development'
  and (select count(*) from public.project_organization_nodes where project_id=p.id and parent_id is not null)=2
$old$,$new$ if public.project_org_phase_team(p.id,p_kind) is not null then roster:=public.project_org_phase_team(p.id,p_kind);
 elsif p.organization_version=1 and p_kind<>'development'
  and (select count(*) from public.project_organization_nodes where project_id=p.id and parent_id is not null)=2
$new$,'project_start_measure');
end $patch$;
-- The one repair of a refused research (20261019184722) was created with the default team. No agent of that team need be
-- appointed, and then the repair never started.
do $patch$
declare body text:=pg_get_functiondef('public.recover_project_research(uuid,uuid)'::regprocedure);
begin
 if position('project_org_phase_team' in body)>0 then return; end if;
 execute pg_temp.opening_replace(body,'perform create_mission(mid,m.objective,p.team,120,null);',
  $new$perform create_mission(mid,m.objective,coalesce(public.project_org_phase_team(p.id,'research'),p.team),120,null);$new$,'recover_project_research');
end $patch$;

-- 9. The Project Director's own coding package always belongs to workers that can do it. Its two workers are saved with it,
-- and a project has one package for a milestone. When one of them was lost after the order, another one was appointed (5.),
-- but the package stayed with the lost one: its coding, its report or its correction never started. A package that waits now
-- passes to the workers that carry the phases, with its contracts, its scope and their time. A coding mission that waits for
-- the lost worker ends first, and the Director judges that attempt. A package under review keeps the workers its evidence names.
-- A contract names the version of its agent. Work whose agent was edited afterwards was refused at every start: the contracts
-- of work that has not ended name the present version.
-- A lead can accept a worker's result before the package is ordered or while it runs. The coding admits active workers only, so
-- the two workers are active again until the package itself is accepted, as with other work of an accepted worker.
create or replace function public.project_org_package_staff(p_project uuid)
 returns void
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare k public.project_work_packages; staff record; until timestamptz;
begin
 if not public.project_usage_metered(p_project) then return; end if;
 update public.project_worker_contracts c set agent_version=a.version from public.project_organization_nodes w join public.managed_agents a on a.id=w.agent_id
  where c.project_id=p_project and w.id=c.worker_id and c.agent_version<>a.version
   and not exists(select 1 from public.project_work_packages x where x.id=c.package_id and x.status='accepted')
   and not exists(select 1 from public.mission_assignments x where x.id=c.target_assignment and x.status='completed')
   and not exists(select 1 from public.project_organization_work x where x.id=c.work_id and x.status not in ('queued','running'));
 select w.* into k from public.project_work_packages w join public.work_projects p on p.id=w.project_id and p.approved_hash=w.scope_hash
  join public.project_organization_nodes director on director.id=w.manager_id and director.kind='project_director'
  where w.project_id=p_project order by w.milestone_index desc,w.created_at desc,w.id limit 1 for update of w;
 select * into staff from public.project_org_staff(p_project);
 with active as (update public.project_organization_nodes x set status='active',evidence=null from public.work_projects p
   where p.id=p_project and p.phase='development' and k.status is distinct from 'accepted' and x.id in (staff.developer_id,staff.reviewer_id) and x.status='accepted'
   returning x.id,x.parent_id,p.active_mission_id)
 insert into public.project_events(project_id,event,data) select p_project,'organization_reporting_line_reactivated',jsonb_build_object('managerId',parent_id,'missionId',active_mission_id,
  'work',jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('packageId',k.id,'reason','coding_package','workerId',id))),
  'nodes',jsonb_build_array(jsonb_build_object('nodeId',id,'kind','worker','priorStatus','accepted','submissionCleared',false)),'paidInference',0) from active;
 if k.id is null or (k.worker_id,k.reviewer_id) is not distinct from (staff.developer_id,staff.reviewer_id) then return; end if;
 if k.status='running' then
  with over as (update public.agent_missions m set status='blocked',updated_at=now(),
    detail='A worker of this coding package is no longer available. The attempt ends here; its lead judges what is saved, and the next attempt gets the present workers.'
   from public.project_work_package_attempts t where t.package_id=k.id and m.id=t.mission_id and m.status='running'
    and not exists(select 1 from public.mission_assignments j where j.mission_id=m.id and (j.lease is not null or j.status in ('running','waiting_external')))
    and exists(select 1 from public.mission_assignments j join public.project_organization_nodes lost on lost.project_id=p_project and lost.agent_id=j.agent_id
      and (lost.id=k.worker_id and lost.id is distinct from staff.developer_id or lost.id=k.reviewer_id and lost.id is distinct from staff.reviewer_id)
     where j.mission_id=m.id and j.status in ('queued','awaiting_approval'))
   returning m.id)
  update public.mission_assignments j set status='stopped',updated_at=now() from over where j.mission_id=over.id and j.status in ('queued','awaiting_approval');
 elsif k.status in ('queued','rejected','repair') and staff.developer_id is not null and staff.reviewer_id is not null then
  select least(min(x.deadline),(select p.deadline from public.work_projects p where p.id=p_project)) into until
   from public.project_organization_nodes x where x.id in (k.manager_id,staff.developer_id,staff.reviewer_id);
  insert into public.project_organization_scope_grants(node_id,parent_id,scope_hash,paths) values(staff.developer_id,k.manager_id,k.scope_hash,k.paths)
   on conflict(node_id,scope_hash) do update set paths=array(select unnest(project_organization_scope_grants.paths) union select unnest(excluded.paths) order by 1);
  update public.project_work_packages set worker_id=staff.developer_id,writer_id=staff.developer_id,reviewer_id=staff.reviewer_id,deadline=until where id=k.id;
  update public.project_worker_contracts c set worker_id=x.id,agent_version=a.version,deadline=until,contract=jsonb_set(c.contract,'{deadline}',to_jsonb(until))
   from public.project_organization_nodes x join public.managed_agents a on a.id=x.agent_id
   where c.package_id=k.id and x.id=case c.role when 'review' then staff.reviewer_id else staff.developer_id end;
  insert into public.project_events(project_id,event,data) values(p_project,'package_worker_replaced',jsonb_build_object('packageId',k.id,'managerId',k.manager_id,
   'before',jsonb_build_object('developer',k.worker_id,'reviewer',k.reviewer_id,'deadline',k.deadline),
   'after',jsonb_build_object('developer',staff.developer_id,'reviewer',staff.reviewer_id,'deadline',until),'paidInference',0));
 end if;
end $function$;
revoke all on function public.project_org_package_staff(uuid) from public,anon,authenticated;
grant execute on function public.project_org_package_staff(uuid) to service_role;
-- A defect that the final assessment finds opens the accepted package again, and whether it can be repaired is decided in the
-- same pass. With a worker whose time was over it never could.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_reopen_verified_package(uuid,uuid,text)'::regprocedure);
begin
 if position('project_org_package_staff' in body)>0 then return; end if;
 execute pg_temp.opening_replace(body,$old$ return jsonb_build_object('reopened',true,'packageId',w.id,'managerId',w.manager_id);
$old$,$new$ perform public.project_org_package_staff(p.id);
 return jsonb_build_object('reopened',true,'packageId',w.id,'managerId',w.manager_id);
$new$,'project_org_reopen_verified_package');
end $patch$;

-- The team of a phase mission is fixed when the mission starts. When the time of one of its workers ended before the mission, work
-- could neither be started by that worker nor be given to it, and no decision of a manager could change it. The mission ends, and
-- the phase starts again with the present workers (8.); a plan goes on from its saved drafts, as after every interruption
-- (20261222100260).
create or replace function public.project_org_phase_restart(p_project uuid, p_lease uuid)
 returns boolean
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare ended public.agent_missions;
begin
 update public.agent_missions m set status='blocked',updated_at=now(),detail='The time of a worker of this mission is over. The '||m.project_kind||' goes on with the present workers.'
  from public.work_projects p where p.id=p_project and p.status='running' and p.lease=p_lease and p.lease_until>now() and public.project_usage_metered(p.id)
   and m.id=p.active_mission_id and m.status='running' and m.project_kind in ('research','specification','assessment')
   and not exists(select 1 from public.mission_assignments j where j.mission_id=m.id and (j.lease is not null or j.status in ('running','waiting_external')))
   and exists(select 1 from public.mission_assignments j where j.mission_id=m.id and j.status in ('queued','awaiting_approval'))
   and exists(select 1 from jsonb_array_elements(m.team) member join public.project_organization_nodes w on w.project_id=p.id and w.kind='worker'
     and w.agent_id::text=member->>'id' where not (w.status in ('active','accepted') and w.deadline>now()))
  returning m.* into ended;
 if ended.id is null then return false; end if;
 update public.mission_assignments set status='stopped',updated_at=now() where mission_id=ended.id and status in ('queued','awaiting_approval');
 if ended.project_kind<>'specification' then
  update public.project_runs set outcome=coalesce(outcome,'{}'::jsonb)||'{"superseded":true,"reason":"worker_unavailable"}'::jsonb where project_id=p_project and mission_id=ended.id;
  update public.work_projects set active_mission_id=null where id=p_project;
 end if;
 insert into public.project_events(project_id,event,data) values(p_project,'phase_started_again',jsonb_build_object('missionId',ended.id,'kind',ended.project_kind,'reason','worker_unavailable','paidInference',0));
 return true;
end $function$;
revoke all on function public.project_org_phase_restart(uuid,uuid) from public,anon,authenticated;
grant execute on function public.project_org_phase_restart(uuid,uuid) to service_role;

-- 10. The accepted package stays the evidence of a covered project when one of its workers is lost afterwards, and the final
-- assessment that the other workers made (8.) counts. Its report still comes from a direct developer of the Project Director,
-- and its review from another direct worker that may not write code and did not write this code.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_direct_package_evidence(uuid)'::regprocedure);
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 execute pg_temp.opening_replace(body,$old$  AND developer.deadline>now() AND reviewer.deadline>now()
$old$,$new$  AND (public.project_usage_metered(p.id) OR developer.deadline>now() AND reviewer.deadline>now())
$new$,'project_org_direct_package_evidence');
end $patch$;
do $patch$
declare body text:=pg_get_functiondef('public.project_org_closure_guard()'::regprocedure);
begin
 if position('project_usage_metered' in body)>0 then return; end if;
 execute pg_temp.opening_replace(body,$old$    AND composer.agent_id::text=e->>'writerAgentId' AND reviewer.agent_id::text=e->>'reviewerAgentId'
$old$,$new$    AND (composer.agent_id::text=e->>'writerAgentId' AND reviewer.agent_id::text=e->>'reviewerAgentId'
     OR public.project_usage_metered(new.id) AND reviewer.agent_id::text<>e->>'writerAgentId'
      AND EXISTS(SELECT 1 FROM project_organization_nodes lead JOIN project_organization_nodes wrote ON wrote.parent_id=lead.id JOIN project_organization_nodes checked ON checked.parent_id=lead.id
       WHERE lead.project_id=new.id AND lead.kind='project_director' AND wrote.kind='worker' AND wrote.agent_id=composer.agent_id AND 'development'=ANY(wrote.tools)
        AND checked.kind='worker' AND checked.agent_id=reviewer.agent_id AND NOT 'development'=ANY(checked.tools)))
$new$,'project_org_closure_guard');
end $patch$;

-- 11. The approved scope of a covered project goes to the developer without a model, whatever areas the plan names and whoever
-- else was appointed.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_initial_development_scope(uuid,uuid)'::regprocedure);
 name constant text:='project_org_initial_development_scope';
begin
 if position('project_org_staff' in body)>0 then return; end if;
 body:=pg_temp.opening_replace(body,$old$ SELECT * INTO coder FROM project_organization_nodes WHERE project_id=p.id AND parent_id=n.id AND kind='worker' AND 'development'=ANY(tools);
 SELECT * INTO reviewer FROM project_organization_nodes WHERE project_id=p.id AND parent_id=n.id AND kind='worker' AND NOT 'development'=ANY(tools);$old$,
  $new$ IF public.project_usage_metered(p.id) THEN
  SELECT w.* INTO coder FROM public.project_org_staff(p.id) staff JOIN project_organization_nodes w ON w.id=staff.developer_id;
  SELECT w.* INTO reviewer FROM public.project_org_staff(p.id) staff JOIN project_organization_nodes w ON w.id=staff.reviewer_id;
 ELSE
  SELECT * INTO coder FROM project_organization_nodes WHERE project_id=p.id AND parent_id=n.id AND kind='worker' AND 'development'=ANY(tools);
  SELECT * INTO reviewer FROM project_organization_nodes WHERE project_id=p.id AND parent_id=n.id AND kind='worker' AND NOT 'development'=ANY(tools);
 END IF;$new$,name);
 body:=pg_temp.opening_replace(body,$old$,'hex') AND plan.organizations='[]'::jsonb)$old$,
  $new$,'hex') AND (public.project_usage_metered(p.id) OR plan.organizations='[]'::jsonb))$new$,name);
 execute pg_temp.opening_replace(body,$old$  AND (SELECT count(*) FROM project_organization_nodes WHERE project_id=p.id)=3
$old$,$new$  AND (public.project_usage_metered(p.id) OR (SELECT count(*) FROM project_organization_nodes WHERE project_id=p.id)=3)
$new$,name);
end $patch$;

-- 12. Closure by the Project Director of a covered project needs an accepted direct report without implementation authority
-- whose evidence is the final independent review. That is what a quality directorate is; its area is not asked for any more.
-- Authority passes down only from a node's own tools, so nobody below such a report can write code either.
-- Work ordered from a worker whose agent was archived is refused with that reason. The scheduler ends such an order (7.), so a
-- lead that gave it again and again would be asked in every pass.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_decide_hierarchy(uuid,uuid,jsonb)'::regprocedure);
 name constant text:='project_org_decide_hierarchy';
begin
 if position('The agent of this worker was archived' in body)>0 then return; end if;
 body:=pg_temp.opening_replace(body,$old$
 or not exists(select 1 from project_organization_nodes where parent_id=n.id and kind='manager' and area in ('quality_assurance','independent_qa') and status='accepted')$old$,$new$
 or not public.project_usage_metered(p.id) and not exists(select 1 from project_organization_nodes where parent_id=n.id and kind='manager' and area in ('quality_assurance','independent_qa') and status='accepted')$new$,name);
 body:=pg_temp.opening_replace(body,$old$ then raise exception 'Worker assignment outside delegated authority';end if;
$old$,$new$ then raise exception 'Worker assignment outside delegated authority';end if;
 if public.project_usage_metered(p.id) and exists(select 1 from managed_agents a where a.id=ch.agent_id and a.archived)
 then raise exception 'The agent of this worker was archived. Order the work from another direct worker or appoint one.';end if;
$new$,name);
 execute pg_temp.opening_replace(body,$old$qa.parent_id=n.id and qa.area in ('quality_assurance','independent_qa') and qa.kind='manager' and qa.status='accepted'$old$,
  $new$qa.parent_id=n.id and case when public.project_usage_metered(p.id) then not 'development'=any(qa.tools)
   else qa.area in ('quality_assurance','independent_qa') and qa.kind='manager' end and qa.status='accepted'$new$,name);
end $patch$;

-- 13. The coding package of a covered project is its Project Director's to order. When the project waits for it and nobody is
-- asked, the Director is asked, once, and again after each recovery interval of project_standing_resume.
-- A package gets its present workers before anything else is decided (9.), and a missing worker is appointed before anything
-- that needs it: the correction of the package and the final assessment. An accepted package ended the pass before that.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_schedule(uuid,uuid)'::regprocedure);
 name constant text:='project_org_schedule';
begin
 if position('package_decision_requested' in body)>0 then return; end if;
 body:=pg_temp.opening_replace(body,$old$ PERFORM public.project_org_supersede_exceptions(p_project);
$old$,$new$ PERFORM public.project_org_supersede_exceptions(p_project);
 PERFORM public.project_org_package_staff(p_project);
 IF public.project_org_phase_restart(p_project,p_lease) THEN
  RETURN jsonb_build_object('waiting',true,'detail','The time of a worker is over. This phase goes on with the present workers.');
 END IF;
$new$,name);
 body:=pg_temp.opening_replace(body,$old$     OR public.project_org_lifecycle_stop(id,active_mission_id) IS NOT NULL)) THEN RETURN NULL; END IF;
$old$,$new$     OR public.project_org_lifecycle_stop(id,active_mission_id) IS NOT NULL))
   AND NOT EXISTS(SELECT 1 FROM work_projects WHERE id=p_project AND active_mission_id IS NULL AND public.project_org_opening_due(id)) THEN RETURN NULL; END IF;
$new$,name);
 body:=pg_temp.opening_replace(body,$old$ r:=project_org_schedule_before_exception_recovery(p_project,p_lease);
$old$,$new$ IF public.project_org_opening_due(p_project) THEN r:=public.project_org_schedule_hierarchy(p_project,p_lease); IF r IS NOT NULL THEN RETURN r; END IF; END IF;
 r:=project_org_schedule_before_exception_recovery(p_project,p_lease);
$new$,name);
 execute pg_temp.opening_replace(body,$old$ if r->>'detail' is distinct from 'Functional Director must commission the next approved coding package.' then return r;end if;
$old$,$new$ if r->>'detail' is distinct from 'Functional Director must commission the next approved coding package.' then return r;end if;
 if public.project_usage_metered(p_project) then
  if exists(select 1 from project_events asked where asked.project_id=p_project and asked.event='package_decision_requested'
   and not exists(select 1 from project_events later where later.project_id=p_project and later.created_at>asked.created_at
    and (later.event='standing_project_retry' and later.data->>'kind'='management_unchanged'
     or later.event in ('resume','note','context','amend','answer','approve','advance')))) then
   return jsonb_build_object('blocked','Project management made no change to the development work; the next decision waits for a change or the recovery interval.');
  end if;
  update project_organization_nodes set decision_needed=true where project_id=p_project and kind='project_director' and status='active' and deadline>now() returning id into recovered;
  if recovered is null then return r;end if;
  insert into project_events(project_id,event,data) values(p_project,'package_decision_requested',jsonb_build_object('managerId',recovered));
  return project_org_schedule_before_exception_recovery(p_project,p_lease);
 end if;
$new$,name);
end $patch$;

-- 14. Nobody above the Project Director of a covered project decides for it. An exception that waits for the owner, or that
-- the Director raised for itself, is answered here. So is a routine one once its manager was asked about it: it cannot be
-- escalated, and resolving it takes a completed assignment that need not exist, so nothing else could ever settle it. The
-- manager reads the answers in its next session (lib/projects/management-context.ts).
do $patch$
declare body text:=pg_get_functiondef('public.project_org_supersede_exceptions(uuid)'::regprocedure);
 anchor constant text:=$a$  if jsonb_array_length(closures)>0 then
   insert into project_events(project_id,event,data) values(p_project,'exceptions_superseded',$a$;
begin
 if position('answered:R7' in body)>0 then return; end if;
 execute pg_temp.opening_replace(body,anchor,$new$  -- R7: the standing authorization of a covered project is the answer where nobody is left to give one: a row that waits for
  -- its owner, one the Director raised for itself, and a routine one whose manager was asked about it. It grants nothing.
  with answer as (select public.project_standing_authorization(p_project) as id where public.project_usage_metered(p_project)),
  closed as (
   update project_organization_exceptions e
   set status='resolved',
    resolution=format('answered:R7 standing authorization %s: nobody else decides this and nothing waits for the owner. Go on within your own tools, team, approved scope and deadlines: appoint the workers you miss yourself, assign work again when its result is still needed, and choose a solution that needs no further authority. State in the evaluation what could not be verified. This answer grants no authority and weakens no security, privacy or review control.', answer.id)
   from answer
   where e.project_id=p_project and answer.id is not null and (e.status='owner_required' or e.status='open' and (
     e.owner_id=e.origin_id and exists(select 1 from project_organization_nodes director where director.id=e.owner_id and director.kind='project_director')
     or e.reason='routine' and exists(select 1 from agent_missions asked where asked.project_id=e.project_id and asked.project_kind='management'
      and asked.project_evidence->>'organizationNodeId'=e.owner_id::text and asked.created_at>e.created_at and asked.status in ('completed','blocked','stopped')
      and asked.project_evidence->>'decidedBy' is null)))
   returning e.id, answer.id as evidence_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'rule','R7','evidence',
    jsonb_build_object('kind','standing_authorization','id',evidence_id)) order by id),'[]'::jsonb)
   into pass from closed;
  closures := closures || pass;

$new$||anchor,'project_org_supersede_exceptions');
end $patch$;

-- 15. The room of a phase assignment is the same for every version of its agent (missionInputLimit). A contract for an agent
-- that was edited while the phase ran was measured with the agent's own limit and refused until the phase was over.
-- A coding report that its independent review returns is corrected and reviewed again inside the same mission. The
-- correction gets the room of the report it corrects. A package's contract counts the attempts of the package: the second
-- review of an attempt belongs to that attempt, and with two of them the review of the next attempt was refused for good.
do $patch$
declare body text; name text;
 counted constant text:='(select count(*) from public.project_worker_admissions where contract_id=c.id)';
 attempts constant text:='(select count(distinct x.mission_id) from public.project_worker_admissions y join public.mission_assignments x on x.id=y.assignment_id where y.contract_id=c.id)';
begin
 body:=pg_get_functiondef('public.project_smart_contract(uuid,uuid,uuid,text,jsonb,uuid,uuid,uuid)'::regprocedure);
 if position('the room of the report it corrects' in body)=0 then
  body:=pg_temp.opening_replace(body,$old$    and exists(select 1 from jsonb_array_elements(m.team) member where member->>'id'=w.agent_id::text
      and (member->>'version')::integer=a.version))
  then public.project_lifecycle_context_limit(p_target)
$old$,$new$    and exists(select 1 from jsonb_array_elements(m.team) member where member->>'id'=w.agent_id::text
      and ((member->>'version')::integer=a.version or public.project_usage_metered(p.id))))
  then public.project_lifecycle_context_limit(p_target)
$new$,'project_smart_contract');
  execute pg_temp.opening_replace(body,$old$  -- Work a lead assigns directly runs in the same request envelope as saved lifecycle work.
$old$,$new$  -- The correction of a returned coding report has the room of the report it corrects.
  when p_target is not null and p_package is null and p_work is null and p_role='revise' and public.project_usage_metered(p.id)
   and exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id where j.id=p_target and j.role=p_role
    and m.project_id=p.id and m.project_kind='development' and m.project_kind=p.phase) then greatest(48000,coalesce((a.config->>'maxInputChars')::bigint,16000))
  -- Work a lead assigns directly runs in the same request envelope as saved lifecycle work.
$new$,'project_smart_contract');
 end if;
 body:=pg_get_functiondef('public.project_smart_admit(uuid,bigint)'::regprocedure);
 if position('count(distinct x.mission_id)' in body)=0 then
  execute pg_temp.opening_replace(body,$old$ if (select count(*) from project_worker_admissions where contract_id=c.id)>=($old$,
   $new$ if (case when c.package_id is not null and public.project_usage_metered(p.id) then (select count(distinct x.mission_id) from project_worker_admissions y join mission_assignments x on x.id=y.assignment_id
   where y.contract_id=c.id and x.mission_id<>m.id) else (select count(*) from project_worker_admissions where contract_id=c.id) end)>=($new$,'project_smart_admit');
 end if;
 foreach name in array array['project_org_package_repair_availability','project_org_package_repair_capacity'] loop
  select pg_get_functiondef(p.oid) into strict body from pg_proc p where p.pronamespace='public'::regnamespace and p.proname=name;
  continue when position('count(distinct x.mission_id)' in body)>0;
  execute pg_temp.opening_replace(body,counted,'case when public.project_usage_metered(p.id) then '||attempts||' else '||counted||' end',name);
 end loop;
end $patch$;

-- 16. The owner's word to resume a project in development looked for a retained package order in the only assignment of the
-- active mission. A coding mission has several, and the word ended with an internal error. Only a management session can hold
-- such an order.
do $patch$
declare body text:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
 name constant text:='control_work_project';
begin
 if position($done$m.project_kind='management' where j.mission_id=p.active_mission_id$done$ in body)>0 then return; end if;
 execute pg_temp.opening_replace(body,$old$project_org_retained_package_proposal(p.id,(select id from mission_assignments where mission_id=p.active_mission_id))$old$,
  $new$project_org_retained_package_proposal(p.id,(select j.id from mission_assignments j join agent_missions m on m.id=j.mission_id and m.project_kind='management' where j.mission_id=p.active_mission_id))$new$,name);
end $patch$;

notify pgrst, 'reload schema';
commit;
