begin;

-- The Developer Orchestrator has its own conversations. Only a conversation opened for it starts, changes or resumes a
-- software project; an ordinary conversation never does, whatever its text says. The owner decided this on 2026-12-22,
-- after a pasted chat with another assistant started a project in an ordinary conversation.
--
-- The purpose is a property of the conversation. It is set when the conversation is created and only while it holds no
-- message, so an ordinary conversation can never become a Developer Orchestrator conversation later.
alter table public.chats add column if not exists purpose text not null default 'conversation';
alter table public.chats drop constraint if exists chats_purpose_check;
alter table public.chats add constraint chats_purpose_check check (purpose in ('conversation','developer'));

-- Existing conversations that were opened for a project keep working: their first project was created within the first
-- few messages. A project that was started in the middle of an ordinary conversation does not change that conversation.
update public.chats c set purpose='developer'
 where c.purpose='conversation'
   and exists (select 1 from public.work_projects p where p.chat_id=c.id)
   and (select count(*) from public.messages m where m.chat_id=c.id
     and m.created_at<(select min(p.created_at) from public.work_projects p where p.chat_id=c.id))<=4;

create or replace function public.standalone_create_developer_conversation(
  p_owner uuid, p_actor uuid, p_chat uuid, p_title text
) returns jsonb
 language plpgsql security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare c chats;
begin
  -- Ownership, the actor and a repeated request are decided by the ordinary creation.
  perform standalone_create_conversation(p_owner, p_actor, p_chat, p_title);
  select * into strict c from chats where id=p_chat for update;
  if c.purpose is distinct from 'developer' then
    if exists(select 1 from messages where chat_id=p_chat) then raise exception 'STANDALONE_CONVERSATION_IN_USE'; end if;
    update chats set purpose='developer' where id=p_chat returning * into c;
  end if;
  return to_jsonb(c);
end
$function$;

revoke all on function public.standalone_create_developer_conversation(uuid, uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.standalone_create_developer_conversation(uuid, uuid, uuid, text)
  to service_role;

commit;
