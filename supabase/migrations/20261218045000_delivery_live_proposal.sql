begin;

-- General delivery authorization, part 6: what the owner view reads. It never
-- creates a proposal; it reports the single live one, whether the position
-- moved since, the last decision, the capacity gate and whether the system
-- may continue without the owner.
create or replace function public.benchmark_lifecycle_live(p_owner uuid,p_task uuid)
 returns jsonb language plpgsql security definer set search_path to 'public' as $function$
declare s jsonb; live text; o benchmark_lifecycle_proposals; last_decision jsonb; capacity jsonb; continuation jsonb;
 leaf_release text; root_release text;
begin
 if p_owner is null or not exists(select 1 from benchmark_native_spending_approvals x
   where x.task_id=p_task and x.developer_authority is not null and x.owner_id=p_owner) then
  raise exception 'Ordinary execution authority unavailable';
 end if;
 perform developer_task_binding(p_owner,p_task);
 s:=developer_lifecycle_snapshot(p_task);
 if s->>'ownerId' is distinct from p_owner::text then raise exception 'Ordinary execution authority unavailable'; end if;
 live:=s->>'liveProposalId';
 if live is not null then select * into o from benchmark_lifecycle_proposals where id=live; end if;
 select jsonb_build_object('proposalId',d.proposal_id,'decision',d.decision,'approvalId',d.developer_approval_id,
   'authorization',x.proposal->>'authorization')
 into last_decision from benchmark_lifecycle_decisions d join benchmark_lifecycle_proposals x on x.id=d.proposal_id
 where x.task_id=p_task order by x.created_at desc,x.id limit 1;
 capacity:=public.developer_delivery_capacity(p_task);
 continuation:=public.developer_delivery_continuation_plan(p_task,null,null);
 -- The release the current authority is bound to, and the one the owner decided on.
 leaf_release:=s#>>'{snapshot,approval,developer_authority,releaseSha}';
 select x.developer_authority->>'releaseSha' into root_release from benchmark_native_spending_approvals x
  where x.id::text=s#>>'{delivery,rootApprovalId}';
 return jsonb_build_object('authorityKind','ordinary-developer','taskId',p_task,'projectId',s#>>'{binding,projectId}',
  'state',case when o.id is not null then 'pending'
    when s->'delivery' is not null and s->'delivery'<>'null'::jsonb and (capacity->>'guaranteed')::boolean then 'authorized'
    else 'none' end,
  'proposal',case when o.id is null then null else to_jsonb(o) end,
  'stale',o.id is not null and o.snapshot_hash is distinct from s->>'snapshotHash',
  'snapshotHash',s->>'snapshotHash','lastDecision',last_decision,'capacity',capacity-'plan',
  'delivery',case when s->'delivery' is null or s->'delivery'='null'::jsonb then null else (s->'delivery')-'plan' end,
  'continuation',jsonb_build_object('eligible',coalesce((continuation->>'eligible')::boolean,false),
    'reason',continuation->>'reason','ownerDecisionRequired',coalesce((continuation->>'ownerDecisionRequired')::boolean,false),
    'ordinal',continuation->'ordinal','previousReleaseSha',leaf_release,'rootReleaseSha',root_release));
end $function$;

revoke all on function public.benchmark_lifecycle_live(uuid,uuid) from public,anon,authenticated;
grant execute on function public.benchmark_lifecycle_live(uuid,uuid) to service_role;

commit;
