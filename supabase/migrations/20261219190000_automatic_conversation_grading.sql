-- Automatic conversation grading (conversation-rubric-v1 assessments written by a
-- cross-family grader model). Grader calls are metered like memory work.
alter table public.memory_provider_usage drop constraint if exists memory_provider_usage_activity_check;
alter table public.memory_provider_usage add constraint memory_provider_usage_activity_check
  check (activity = any (array['memory-summary','memory-relevance','memory-edit',
    'memory-maintenance','memory-extraction','conversation-grading']));

-- Atomically add assessments to one model's registry metadata. Existing
-- assessments for the same attempt are kept; at most the 64 newest remain,
-- matching the reader's limit. Other metadata is untouched.
create or replace function public.append_conversation_assessments(
  p_provider text, p_model text, p_assessments jsonb
) returns integer
language plpgsql security invoker set search_path = public
as $$
declare kept integer;
begin
  if p_provider is null or p_model is null or jsonb_typeof(p_assessments) <> 'array'
     or jsonb_array_length(p_assessments) > 64 then
    raise exception 'invalid conversation assessments';
  end if;
  update public.model_registry r
  set source_metadata = jsonb_set(coalesce(r.source_metadata, '{}'::jsonb), '{capability_reviewed_assessments}', (
    select coalesce(jsonb_agg(item order by item->>'reviewed_at' desc), '[]'::jsonb) from (
      select item from (
        select distinct on (item->>'attempt_id') item from (
          select value as item, 0 as rank from jsonb_array_elements(
            case when jsonb_typeof(r.source_metadata->'capability_reviewed_assessments') = 'array'
              then r.source_metadata->'capability_reviewed_assessments' else '[]'::jsonb end)
          union all
          select value, 1 from jsonb_array_elements(p_assessments)
        ) merged order by item->>'attempt_id', rank
      ) unique_items order by item->>'reviewed_at' desc limit 64
    ) newest
  ), true)
  where r.provider_name = p_provider and r.model_id = p_model
  returning jsonb_array_length(r.source_metadata->'capability_reviewed_assessments') into kept;
  return coalesce(kept, 0);
end;
$$;
revoke all on function public.append_conversation_assessments(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.append_conversation_assessments(text,text,jsonb) to service_role;
