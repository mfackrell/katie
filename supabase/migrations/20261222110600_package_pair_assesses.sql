begin;

-- The pair of the accepted package makes the final assessment of a Project Director's project.
--
-- Since 20261222110500 a Project Director may commission its coding package whoever else reports to it. The final assessment
-- of a project with more than two workers was still made by the project's default team. The closure of the project accepts only
-- the writer and the reviewer of the accepted package there, so the finished work could never be closed.
-- An organization of two workers chooses the same pair by their tools, as before. A pair whose window is over leaves the
-- assessment to the default team, as before. The rule of the closure is unchanged.
-- This migration changes two functions in place and no record, and it grants nothing.

-- Changes one statement of a function in place. A function that does not carry the statement exactly once is left alone
-- and the migration stops, so nothing is changed that was not read.
create or replace function pg_temp.package_assessment_replace(p_body text, p_old text, p_new text, p_name text)
 returns text
 language plpgsql
as $function$
declare found integer:=(length(p_body)-length(replace(p_body,p_old,'')))/length(p_old);
begin
 if found<>1 then raise exception 'Unexpected definition of %: the statement to change occurs % times: %',p_name,found,left(p_old,120); end if;
 return replace(p_body,p_old,p_new);
end $function$;

-- 1. The final assessment: with further workers in the organization, the pair of the Director's accepted package makes it.
-- An organization of two workers chooses the same pair by their tools, as before.
do $patch$
declare body text:=pg_get_functiondef('public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)'::regprocedure);
begin
 if position('The pair of the accepted package makes the final assessment' in body)>0 then return; end if;
 execute pg_temp.package_assessment_replace(body,$old$    if agents is null then raise exception 'Direct project requires its appointed capable developer and independent reviewer';end if;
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

-- 2. A start is measured with the agents it runs with.
do $patch$
declare body text:=pg_get_functiondef('public.project_start_measure(uuid,text,text,jsonb,jsonb,integer)'::regprocedure);
begin
 if position('The pair of the accepted package makes the final assessment' in body)>0 then return; end if;
 execute pg_temp.package_assessment_replace(body,$old$  roster:=coalesce(roster,p.team);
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
