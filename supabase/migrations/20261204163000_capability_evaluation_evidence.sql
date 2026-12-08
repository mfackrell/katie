-- Existing workflow storage holds owner-authorized controlled model comparisons
-- and zero-inference owner-submitted assessments. Background registry maintenance
-- needs a bounded source reader; conversations never call this RPC.
begin;
create index if not exists standalone_capability_assessments_owner_recent
 on public.standalone_workflows(owner_id,actor_id,updated_at desc)
 where status='completed' and checkpoints ? 'capability-evaluation-assessment:v1';

create function public.standalone_capability_evaluation_records(p_owner uuid,p_actor uuid,p_source uuid default null)
returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
 with recent as materialized (
   select owner_id,actor_id,chat_id,request_id,updated_at,
     checkpoints->'capability-evaluation-assessment:v1' as assessment
   from public.standalone_workflows
   where owner_id=p_owner and actor_id=p_actor and status='completed'
     and updated_at>=now()-interval '30 days'
     and checkpoints ? 'capability-evaluation-assessment:v1'
     and (p_source is null or checkpoints->'capability-evaluation-assessment:v1'->>'sourceRequestId'=p_source::text)
   order by updated_at desc limit 16
 )
 select coalesce(jsonb_agg(to_jsonb(r) order by r.updated_at desc),'[]'::jsonb)
 from recent r where public.standalone_verify_scope(p_owner,p_actor,r.chat_id)
$$;
revoke all on function public.standalone_capability_evaluation_records(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.standalone_capability_evaluation_records(uuid,uuid,uuid) to service_role;
commit;
