-- The ledger is private. Match its owner-scoped RPC boundary without adding
-- table privileges. Build projections directly: subtracting keys from to_jsonb
-- would still expand the entire toasted workflow/attempt on every read.
begin;
create or replace function public.standalone_workflow_summary(
 p_owner uuid, p_request text, p_delivery boolean default false
) returns jsonb language sql stable security definer set search_path=pg_catalog,pg_temp as $$
 select jsonb_build_object(
  'owner_id',w.owner_id,'request_id',w.request_id,'actor_id',w.actor_id,'chat_id',w.chat_id,
  'status',w.status,'created_at',w.created_at,'updated_at',w.updated_at,'error',w.error,
  'lease_expires_at',w.lease_expires_at,
  'expired_unresolved',case when w.status='running' and w.lease_expires_at<=statement_timestamp() then
    exists(select 1 from public.standalone_provider_attempts a where a.owner_id=w.owner_id
     and a.actor_id=w.actor_id and a.chat_id=w.chat_id and a.request_id=w.request_id
     and a.state in ('dispatched','uncertain') and a.response_checkpoint is null)
    else false end
 ) || case when p_delivery then jsonb_build_object(
  'checkpoints',jsonb_build_object('routing-delivery-audit:v1',w.checkpoints->'routing-delivery-audit:v1'),
  'request_body',jsonb_build_object('message',left(w.request_body->>'message',160))
 ) else '{}'::jsonb end
 from public.standalone_workflows w where w.owner_id=p_owner and w.request_id=p_request
$$;

-- Inspect the precise dispatched attempt. Never transport its prompt, response
-- checkpoint or pricing evidence simply to decide whether to abort a stream.
create or replace function public.standalone_cancellation_status(
 p_owner uuid, p_request text, p_attempt uuid
) returns jsonb language sql stable security definer set search_path=pg_catalog,pg_temp as $$
 select jsonb_build_object('id',a.id,'cancelled_by_owner_at',a.cancelled_by_owner_at)
 from public.standalone_provider_attempts a
 where a.owner_id=p_owner and a.request_id=p_request and a.id=p_attempt
 and not exists(select 1 from public.standalone_provider_attempts child where child.supersedes_attempt_id=a.id)
$$;

revoke all on function public.standalone_workflow_summary(uuid,text,boolean),
 public.standalone_cancellation_status(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.standalone_workflow_summary(uuid,text,boolean),
 public.standalone_cancellation_status(uuid,text,uuid) to service_role;
notify pgrst, 'reload schema';
commit;
