begin;

-- A Project Director may commission its coding package whoever else reports to it.
--
-- A Project Director without organizations below it commissions the one package of the approved scope itself: its developer
-- codes and writes the report, and a direct worker that may not write code reviews both. PostgreSQL also counted the project's
-- nodes. A project with one worker more, for example for research, could plan its work completely and then never start it,
-- because no decision of its Director could change that number.
-- The pair stays required exactly as before. How many others report to the Director says nothing about it.
-- This migration changes two functions in place and no record, and it grants nothing.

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

commit;
