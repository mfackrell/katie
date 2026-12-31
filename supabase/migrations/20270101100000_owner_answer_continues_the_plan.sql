begin;

-- The owner's answer to a question about the plan continues the plan.
--
-- A question that only the owner can decide ends the version of the plan that raised it. The answer sent the project back to
-- its research, although the reviewed research was complete, and it was saved without the question, so "automatic" or "yes"
-- told the next writer nothing. Now the answer is saved with its question. Where reviewed research is complete the project
-- goes on with the specification, and the next version starts from the saved text and its reviews
-- (lib/projects/specification-recovery.ts). Without reviewed research nothing changes.

create or replace function pg_temp.answer_replace(p_body text, p_old text, p_new text)
 returns text
 language plpgsql
as $function$
declare found integer:=(length(p_body)-length(replace(p_body,p_old,'')))/length(p_old);
begin
 if found<>1 then raise exception 'Unexpected definition of control_work_project: the statement to change occurs % times: %',found,left(p_old,120); end if;
 return replace(p_body,p_old,p_new);
end $function$;

do $patch$
declare body text:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
begin
 if position('QUESTION TO THE OWNER' in body)>0 then return; end if;
 body:=pg_temp.answer_replace(body,$old$  update work_projects set clarifications=clarifications||E'\nUSER CLARIFICATION: '||p_text,$old$,
$new$  -- The version of the plan that raised the question has ended. It stays saved, and the next one starts from it.
  update project_runs set outcome=coalesce(outcome,'{}'::jsonb)||jsonb_build_object('superseded',true,'reason','owner_answer','planEndedAt',now())
   where project_id=p.id and mission_id=p.active_mission_id and kind='specification' and p.status='awaiting_input' and p.spec is null;
  update work_projects set clarifications=clarifications||case when p.status='awaiting_input' and p.spec is null and length(p.detail)<=1200
    and length(p.clarifications)+length(p_text)+length(p.detail)<=8000 then E'\nQUESTION TO THE OWNER: '||p.detail else '' end||E'\nUSER CLARIFICATION: '||p_text,$new$);
 body:=pg_temp.answer_replace(body,$old$when spec is not null then 'specification' else 'research' end,active_mission_id=null,approval_hash=null$old$,
$new$when spec is not null or phase='specification' and exists(select 1 from project_runs r join agent_missions m on m.id=r.mission_id
     where r.project_id=p.id and r.kind='research' and m.status='completed' and r.outcome is not null
      and coalesce((r.outcome->>'superseded')::boolean,false)=false) then 'specification' else 'research' end,active_mission_id=null,approval_hash=null$new$);
 execute body;
end $patch$;

notify pgrst, 'reload schema';
commit;
