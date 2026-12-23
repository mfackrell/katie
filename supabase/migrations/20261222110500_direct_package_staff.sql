begin;

-- A Project Director may commission its coding package whoever else reports to it, and its project can be completed.
--
-- A Project Director without organizations below it commissions the one package of the approved scope itself: its developer
-- codes and writes the report, and a direct worker that may not write code reviews both. PostgreSQL also counted the project's
-- nodes. A project with one worker more, for example for research, could plan its work completely and then never start it,
-- because no decision of its Director could change that number. Its final assessment was made by the project's default team,
-- and the closure accepts only the pair of the package.
-- The pair stays required exactly as before. How many others report to the Director says nothing about it.
-- This migration changes four functions in place and no record, and it grants nothing.

create or replace function pg_temp.direct_package_replace(p_body text, p_old text, p_new text, p_name text)
 returns text
 language plpgsql
as $function$
declare found integer:=(length(p_body)-length(replace(p_body,p_old,'')))/length(p_old);
begin
 if found<>1 then raise exception 'Unexpected definition of %: the statement to change occurs % times: %',p_name,found,left(p_old,120); end if;
 return replace(p_body,p_old,p_new);
end $function$;

-- 1. The order: the developer is the composer, and the reviewer may not write code.
do $patch$
declare body text:=pg_get_functiondef('public.project_package_command(uuid,uuid,jsonb)'::regprocedure);
 name constant text:='project_package_command';
begin
 if position('Direct Project Director package requires its developer as composer' in body)>0 then return; end if;
 body:=pg_temp.direct_package_replace(body,$old$  (select count(*) from project_organization_nodes where project_id=p.id and parent_id is not null)<>2
  or c->>'writerId' is distinct from c->>'workerId'
  or exists(select 1 from project_organization_nodes where project_id=p.id and kind='manager')
$old$,$new$  c->>'writerId' is distinct from c->>'workerId'
$new$,name);
 execute pg_temp.direct_package_replace(body,'Direct Project Director package requires exactly its developer/composer and an analysis-only independent reviewer',
  'Direct Project Director package requires its developer as composer and an independent reviewer without development',name);
end $patch$;

-- 2. The result: the accepted package is the project's evidence whatever else the organization contains. The pair, the
-- Director's own acceptance, the settled exceptions and the end of all organization work stay required.
do $patch$
declare body text:=pg_get_functiondef('public.project_org_direct_package_evidence(uuid)'::regprocedure);
 name constant text:='project_org_direct_package_evidence';
begin
 if position('(SELECT count(*) FROM project_organization_nodes' in body)=0 then return; end if;
 execute pg_temp.direct_package_replace(body,$old$  AND (SELECT count(*) FROM project_organization_nodes WHERE project_id=p.id)=3
$old$,'',name);
end $patch$;

-- 3. The final assessment: with further workers in the organization, the pair of the Director's accepted package makes it.
-- An organization of two workers chooses the same pair by their tools, as before.
do $patch$
declare body text:=pg_get_functiondef('public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)'::regprocedure);
begin
 if position('The pair of the accepted package makes the final assessment' in body)>0 then return; end if;
 execute pg_temp.direct_package_replace(body,$old$    if agents is null then raise exception 'Direct project requires its appointed capable developer and independent reviewer';end if;
   end if;
$old$,$new$    if agents is null then raise exception 'Direct project requires its appointed capable developer and independent reviewer';end if;
   elsif p.organization_version=1 and kind='assessment' and not public.project_provider_mode(p.id) then
    -- The pair of the accepted package makes the final assessment. The closure accepts no other one.
    agents:=coalesce((select array[writer.agent_id,reviewer.agent_id] from public.project_work_packages w
      join public.project_organization_nodes director on director.id=w.manager_id and director.kind='project_director'
      join public.project_organization_nodes writer on writer.id=w.writer_id and writer.status in ('active','accepted') and writer.deadline>now()
      join public.project_organization_nodes reviewer on reviewer.id=w.reviewer_id and reviewer.status in ('active','accepted') and reviewer.deadline>now()
     where w.project_id=p.id and w.scope_hash=p.approved_hash and w.status='accepted' order by w.milestone_index desc,w.created_at desc,w.id limit 1),agents);
   end if;
$new$,'finish_work_project_lifecycle');
end $patch$;

-- 4. A start is measured with the agents it runs with.
do $patch$
declare body text:=pg_get_functiondef('public.project_start_measure(uuid,text,text,jsonb,jsonb,integer)'::regprocedure);
begin
 if position('The pair of the accepted package makes the final assessment' in body)>0 then return; end if;
 execute pg_temp.direct_package_replace(body,$old$  roster:=coalesce(roster,p.team);
$old$,$new$  roster:=coalesce(roster,p.team);
 elsif p.organization_version=1 and p_kind='assessment' and not public.project_provider_mode(p.id) then
  -- The pair of the accepted package makes the final assessment.
  roster:=coalesce((select array[writer.agent_id,reviewer.agent_id] from public.project_work_packages w
    join public.project_organization_nodes director on director.id=w.manager_id and director.kind='project_director'
    join public.project_organization_nodes writer on writer.id=w.writer_id and writer.status in ('active','accepted') and writer.deadline>now()
    join public.project_organization_nodes reviewer on reviewer.id=w.reviewer_id and reviewer.status in ('active','accepted') and reviewer.deadline>now()
   where w.project_id=p.id and w.scope_hash=p.approved_hash and w.status='accepted' order by w.milestone_index desc,w.created_at desc,w.id limit 1),p.team);
$new$,'project_start_measure');
end $patch$;

commit;
