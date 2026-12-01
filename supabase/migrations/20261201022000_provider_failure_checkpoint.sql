BEGIN;
-- Keep confirmed provider outages on their retained worker checkpoint.
-- Reuse the existing provider-health cooldown and one-shot recovery receipt.
CREATE OR REPLACE FUNCTION public.recover_mission_credit_failure(p_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare p work_projects; m agent_missions; j mission_assignments; charged bigint;
 c benchmark_full_continuations; provider text; evidence jsonb;
 coordinator agent_missions; authority project_organization_authority;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from work_projects where id=p_id for update;
 if not found or p.status not in ('blocked','paused') or (p.status='paused' and p.organization_version<>1) or p.active_mission_id is null or p.deadline<=now() or p.approved_hash is not null then return false;end if;
 select * into m from agent_missions where id=p.active_mission_id and project_id=p.id for update;
 
 -- A provider outage must not strand the retained worker behind a failed
 -- management session. This is the same one-shot availability recovery;
 -- the manager's assignment, result, charges and retry history stay immutable.
 if p.organization_version=1 and m.project_kind='management' and m.status='blocked' then
  coordinator:=m;
  if not exists(select 1 from mission_assignments a
   join project_organization_assignments b on b.assignment_id=a.id
   join project_organization_nodes n on n.id=b.node_id
   where a.mission_id=coordinator.id and a.status='failed' and a.role='work'
    and a.lease is null and a.lease_until is null and n.project_id=p.id
    and n.id::text=coordinator.project_evidence->>'organizationNodeId'
    and n.agent_id=a.agent_id and n.kind<>'worker' and n.status='active' and n.deadline>now()
    and b.contract_hash=encode(sha256(convert_to(project_canonical(n.acceptance),'UTF8')),'hex'))
   then return false;end if;
  select * into m from agent_missions where id::text=coordinator.project_evidence->>'previousMissionId'
   and project_id=p.id and project_kind=p.phase and project_kind in ('research','specification')
   and created_at<=coordinator.created_at for update;
  if not found then return false;end if;
 end if;
 if m.id is null or m.status<>'blocked' or m.deadline<=now() or m.calls>=m.max_calls or greatest(m.reserved_tokens,m.actual_tokens)>=m.token_allowance then return false;end if;
 if exists(select 1 from benchmark_full_project_bindings where project_id=p.id) then
  select * into c from benchmark_full_continuations where project_id=p.id order by created_at desc,id desc limit 1;
  if not found or m.project_evidence->>'benchmarkContinuationId' is distinct from c.id::text
   or not benchmark_continuation_live(c.id,c.account_id,p.id) or m.created_at<c.created_at or m.deadline>c.deadline then return false;end if;
  provider:='openai';
 else provider:=null;end if;
 select * into j from mission_assignments where mission_id=m.id and status='failed'
  and role in ('review','compose','revise','work','plan') order by updated_at desc limit 1 for update;
 if not found then return false;end if;

 if p.organization_version=1 then
  select * into authority from project_organization_authority where project_id=p.id;
  if not coalesce((
   not project_provider_mode(p.id) and p.lease is null and p.lease_until is null
   and authority.autonomous_execution and authority.ceiling_microusd>0
   and authority.per_call_microusd>0 and authority.per_call_microusd<=authority.ceiling_microusd
   and standalone_authorize_scope(authority.owner_id,p.actor_id,p.chat_id)
   and authority.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
   and exists(select 1 from project_events e where e.project_id=p.id and e.event='organization_financial_authority'
    and e.created_at=authority.created_at and e.data=jsonb_build_object('owner',authority.owner_id,'objectiveHash',authority.objective_hash,
     'ceilingMicrousd',authority.ceiling_microusd,'perCallMicrousd',authority.per_call_microusd,'autonomousExecution',true,
     'terms',jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,'repositoryId',p.repository_id,
      'repository',p.repository_full_name,'deadline',e.data#>>'{terms,deadline}',
      'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance)))
    and (e.data#>>'{terms,deadline}')::timestamptz=p.deadline)
   and m.project_kind in ('research','specification') and m.project_kind=p.phase and m.result is null
   and (j.result->>'providerFailure'='true'
    or jsonb_typeof(j.result#>'{diagnostic,providerAvailability}')='array'
     and jsonb_array_length(j.result#>'{diagnostic,providerAvailability}')>0)
   and not (j.result ?| array['text','partialText','output','rejectedDeliverableResponse'])
   and (j.result->>'providerFailure' is distinct from 'true'
    or jsonb_typeof(j.result->'attemptedModels')='array' and jsonb_array_length(j.result->'attemptedModels')>0)
   and exists(select 1 from project_worker_admissions a
    join project_worker_contracts worker_contract on worker_contract.id=a.contract_id
    join project_organization_nodes w on w.id=worker_contract.worker_id
    join project_organization_nodes manager on manager.id=worker_contract.manager_id
    join managed_agents agent on agent.id=w.agent_id
    where a.assignment_id=j.id and worker_contract.target_assignment=j.id and worker_contract.project_id=p.id
     and worker_contract.role=j.role and worker_contract.scope_hash is not distinct from p.approved_hash
     and worker_contract.deadline>now() and worker_contract.deadline<=least(w.deadline,manager.deadline,p.deadline)
     and w.parent_id=manager.id and w.agent_id=j.agent_id and w.status='active' and manager.status='active'
     and worker_contract.agent_version=agent.version and not agent.archived
     and worker_contract.contract->>'instruction'=j.instruction
     and worker_contract.parent_hash=encode(sha256(convert_to(manager.objective,'UTF8')),'hex')
     and a.fingerprint=encode(sha256(convert_to(jsonb_build_object('mission',j.mission_id,'worker',j.agent_id,
      'role',j.role,'instruction',j.instruction,'payload',j.payload-'development_input'-'reviewModelCheckpoint',
      'dependencies',j.dependencies)::text,'UTF8')),'hex'))
   and not exists(select 1 from agent_tasks where id=j.id)
   and not exists(select 1 from mission_assignments a join agent_missions mission on mission.id=a.mission_id
    where mission.project_id=p.id and (a.lease is not null or a.lease_until is not null or a.status in ('running','waiting_external')))
   and not exists(select 1 from mission_calls call join mission_assignments a on a.id=call.job_id
    join agent_missions mission on mission.id=a.mission_id where mission.project_id=p.id
     and (call.status<>'completed' or call.actual_tokens is null or call.organization_exposure_microusd is null))
   and not exists(select 1 from benchmark_budget_accounts where developer_project_id=p.id)
   and not project_provider_request_pending(p.id)
   and (select coalesce(sum(call.organization_exposure_microusd),0) from mission_calls call
    join mission_assignments a on a.id=call.job_id join agent_missions mission on mission.id=a.mission_id
    where mission.project_id=p.id)<authority.ceiling_microusd
  ),false) then return false;end if;
 end if;

 if p.organization_version=1 and j.result->>'providerFailure'='true' then
  select h.provider_name into provider from provider_health h
   where h.updated_at<=j.updated_at and h.blocked_until>=j.updated_at and h.blocked_until<=now()
    and h.reason in ('provider billing or quota is unavailable','the provider rate-limited the request','the provider timed out','the provider could not complete the request')
    and exists(select 1 from jsonb_array_elements_text(j.result->'attemptedModels') model
     where split_part(model,':',1)=h.provider_name)
   order by h.provider_name limit 1;
  if provider is null then return false;end if;
 end if;
 if exists(select 1 from mission_assignments where mission_id=m.id and status='running')
  or exists(select 1 from mission_calls mc join mission_assignments a on a.id=mc.job_id where a.mission_id=m.id and mc.status in ('reserved','uncertain'))
  or exists(select 1 from project_events where project_id=p.id and event in ('mission_credit_fallback_recovered','mission_provider_availability_recovered') and data->>'jobId'=j.id::text)
 then return false;end if;
 evidence:=coalesce(j.result->'diagnostic'->'providerAvailability','[]'::jsonb);
 if jsonb_typeof(evidence)<>'array' then return false;end if;
 if jsonb_array_length(evidence)>0 then
  if provider is null then
   select h.provider_name into provider from provider_health h
    where h.updated_at<=j.updated_at and h.blocked_until>=j.updated_at and h.blocked_until<=now()
    and h.reason in ('provider billing or quota is unavailable','the provider rate-limited the request','the provider timed out','the provider could not complete the request')
    and exists(select 1 from jsonb_array_elements(evidence) e where e->>'provider'=h.provider_name and e->>'kind' in ('cooldown','billing_quota','discovery_unavailable'))
    and not exists(select 1 from jsonb_array_elements(evidence) e where e->>'provider'=h.provider_name and e->>'kind' in ('credentials','unsupported_model'))
    order by h.provider_name limit 1;
   if provider is null then return false;end if;
  end if;
  -- Do not reinterpret authentication/capability failures as billing failures.
  if not exists(select 1 from jsonb_array_elements(evidence) e where e->>'kind' in ('cooldown','billing_quota','discovery_unavailable') and (provider is null or e->>'provider'=provider))
   or exists(select 1 from jsonb_array_elements(evidence) e where e->>'kind' in ('credentials','unsupported_model') and (provider is null or e->>'provider'=provider)) then return false;end if;
 else
  -- Backward compatibility only for the observed legacy failure, corroborated
  -- by a provider-health record already present when this assignment failed.
  if provider is null and j.detail='No connected provider supports the required bounded orchestration tools' then return false;end if;
  if j.detail is distinct from 'No connected provider supports the required bounded orchestration tools'
   and coalesce(j.detail,'') not ilike '%no credits remaining%'
   and coalesce(j.detail,'') not ilike '%insufficient_quota%' then return false;end if;
 end if;
 if not exists(select 1 from provider_health h where (provider is null or h.provider_name=provider)
  and (jsonb_array_length(evidence)=0 or exists(select 1 from jsonb_array_elements(evidence) e where e->>'provider'=h.provider_name and e->>'kind' in ('cooldown','billing_quota','discovery_unavailable')))
  and h.updated_at<=j.updated_at and h.blocked_until>=j.updated_at and h.blocked_until is not null and h.blocked_until<=now()
  and h.reason in ('provider billing or quota is unavailable','the provider rate-limited the request','the provider timed out','the provider could not complete the request')) then return false;end if;
 if exists(select 1 from provider_health h where (provider is null or h.provider_name=provider) and h.status='blocked' and h.blocked_until>now()) then return false;end if;
 select coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) into charged from agent_missions where project_id=p.id;
 if p.token_allowance-charged<8000 then return false;end if;
 insert into project_events(project_id,event,data) values(p.id,'mission_provider_availability_recovered',
  jsonb_build_object('jobId',j.id,'missionId',m.id,'chargedTokens',charged,'priorDetail',j.detail,'priorResult',j.result,'priorAttempts',j.attempts,'continuationId',c.id,'availabilityVerified',false,'priorActiveMissionId',p.active_mission_id,'retainedManagerMissionId',coordinator.id));
 update mission_assignments set status='queued',lease=null,lease_until=null,available_at=now(),
  result=coalesce(result,'{}'::jsonb)||jsonb_build_object('providerAvailabilityRecovery',true),
  detail='Provider cooldown expired; rechecking availability through the original authorized mission and ledger.',updated_at=now() where id=j.id;
 update agent_missions set status='running',detail='Rechecking provider availability on the same bounded assignment.',updated_at=now() where id=m.id;
 update work_projects set status='running',active_mission_id=m.id,lease=null,lease_until=null,
  failures=case when organization_version=1 then failures else 0 end,
  detail='Resuming saved assignment after provider cooldown; model policy and accounting remain enforced.',updated_at=now() where id=p.id;
 perform project_publish(p.id,'Saved assignment queued to verify provider availability within existing authorization.');
 return true;
end $function$
;
revoke all on function public.recover_mission_credit_failure(uuid) from public,anon,authenticated;
grant execute on function public.recover_mission_credit_failure(uuid) to service_role;

CREATE OR REPLACE FUNCTION public.project_org_schedule_hierarchy(p_project uuid, p_lease uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare p work_projects; n project_organization_nodes; mid uuid; j uuid; previous_mid uuid; w project_organization_work; begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from work_projects where id=p_project and lease=p_lease and p_lease is not null and lease_until>now() and status='running' and deadline>now();
 if p.id is null then raise exception 'Project lease required';end if;
 if p.organization_version=0 then return null;end if;
 -- Provider availability is infrastructure state, not a management decision.
 -- Preserve the actual blocked mission so its existing one-shot recovery can
 -- recheck the same authorized assignment without another management call.
 if not project_provider_mode(p.id) and p.approved_hash is null and exists(select 1 from agent_missions m
  join mission_assignments j on j.mission_id=m.id
  where m.id=p.active_mission_id and m.project_id=p.id and m.status='blocked'
   and m.project_kind in ('research','specification') and j.status='failed'
   and (j.result->>'providerFailure'='true'
    or jsonb_typeof(j.result#>'{diagnostic,providerAvailability}')='array'
     and jsonb_array_length(j.result#>'{diagnostic,providerAvailability}')>0)) then
  return jsonb_build_object('blocked','Provider unavailable; saved work and authorization are preserved. '||
   coalesce((select detail from agent_missions where id=p.active_mission_id),'Inspect the saved provider failure.'));
 end if;
 if p.active_mission_id is not null then
 if exists(select 1 from agent_missions where id=p.active_mission_id and project_kind='management') then
 if exists(select 1 from agent_missions where id=p.active_mission_id and status in ('blocked','stopped')) then
 -- No model call was admitted. Do not consume a management decision retry or
 -- commission another mission while deterministic preparation remains broken.
 if project_management_context_preparation_failed(p.active_mission_id) then
  return jsonb_build_object('blocked','Management evidence could not be prepared within its existing input limit. Saved work and unused inference authority are preserved.');
 end if;

 select * into n from project_organization_nodes where id=(select (project_evidence->>'organizationNodeId')::uuid from agent_missions where id=p.active_mission_id);
 if (select count(*) from agent_missions where project_id=p.id and project_kind='management' and project_evidence->>'organizationNodeId'=n.id::text and status in ('blocked','stopped') and (not project_provider_mode(p.id) or p.phase<>'development' or p.approved_hash is null or created_at>=coalesce((select max(s.approved_at) from project_scope_ratification_approvals s where s.project_id=p.id and s.scope_hash=p.approved_hash),'-infinity'::timestamptz)) and created_at>=coalesce((select max(e.created_at) from project_events e where e.project_id=p.id and e.event='resume'
  and e.data->>'recovery'='unstarted-research-commissioning' and e.data->>'managerId'=n.id::text
  and e.data->>'checkpointMissionId'=(select project_evidence->>'previousMissionId' from agent_missions where id=p.active_mission_id)),'-infinity'::timestamptz))>=(case when (select max(e.created_at) from project_events e where e.project_id=p.id and e.event='resume'
  and e.data->>'recovery'='unstarted-research-commissioning' and e.data->>'managerId'=n.id::text
  and e.data->>'checkpointMissionId'=(select project_evidence->>'previousMissionId' from agent_missions where id=p.active_mission_id)) is null then 2 else 1 end) then
 if n.parent_id is null then return jsonb_build_object('blocked','Project management cannot achieve its objective within bounded retry authority');end if;
 insert into project_organization_exceptions(project_id,origin_id,owner_id,reason,detail) values(p.id,n.id,n.parent_id,'objective','Management session failed twice; saved decisions and charges retained.');
 update project_organization_nodes set decision_needed=(id=n.parent_id) where id in(n.id,n.parent_id);
 else update project_organization_nodes set decision_needed=true where id=n.id;end if;
 update work_projects set active_mission_id=(select (project_evidence->>'previousMissionId')::uuid from agent_missions where id=p.active_mission_id) where id=p.id;
 end if;return jsonb_build_object('waiting',true);end if;
 if exists(select 1 from agent_missions where id=p.active_mission_id and project_kind='organization_work') then
 if exists(select 1 from agent_missions where id=p.active_mission_id and status in ('completed','blocked','stopped')) then
 update project_organization_work set status=case when (select status from agent_missions where id=p.active_mission_id)='completed' then 'completed' else 'blocked' end where mission_id=p.active_mission_id returning * into w;
 update project_organization_nodes set decision_needed=true where id=(select parent_id from project_organization_nodes where id=w.node_id);
 update work_projects set active_mission_id=(select (project_evidence->>'previousMissionId')::uuid from agent_missions where id=p.active_mission_id) where id=p.id;
 end if;return jsonb_build_object('waiting',true);end if;
 if not exists(select 1 from agent_missions where id=p.active_mission_id and status in ('completed','blocked')) and not project_smart_pending(p.active_mission_id) then return null;end if;
 previous_mid:=p.active_mission_id;
 end if;
 if p.phase='assessment' and previous_mid is not null and not exists(select 1 from project_organization_closures where project_id=p.id) then update project_organization_nodes set decision_needed=true where project_id=p.id and kind='project_director';end if;
 select * into n from project_organization_nodes where project_id=p.id and kind<>'worker' and status='active' and decision_needed and deadline>now() and project_org_dependencies_ready(id)
 and (not exists(select 1 from project_coding_capacity_authority c where c.project_id=p.id)
  or exists(select 1 from project_coding_capacity_authority c where c.project_id=p.id and project_organization_nodes.id in(c.director_id,c.manager_id) AND (c.historical_missions=96 OR project_organization_nodes.id=c.manager_id)))
 order by case when kind='project_director' and not project_org_plan_ready(id) then 0 else 1 end,
 -- Before the first/current package exists, service already-pending, scoped
 -- implementation management before QA of a candidate not yet built. Root
 -- prework retains priority. No decision flag, capacity, lease or retry rule
 -- is changed by selection; an unavailable manager is never synthesized.
 case when project_provider_mode(p.id) and p.phase='development'
   and p.approved_hash is not null and p.approved_hash=p.approval_hash
   and not exists(select 1 from project_work_packages pkg where pkg.project_id=p.id and pkg.milestone_index=p.milestone_index)
 then case when kind='project_director' then 0
   when kind='manager' and 'development'=any(tools)
    and exists(select 1 from project_organization_scope_grants g where g.node_id=project_organization_nodes.id and g.scope_hash=p.approved_hash and cardinality(g.paths)>0)
   then 1 else 2 end else 0 end,case when p.phase='development' and p.approved_hash is not null and not exists(select 1 from project_work_packages pkg where pkg.project_id=p.id and pkg.milestone_index=p.milestone_index) then depth else -depth end,created_at,id limit 1;
 if n.id is null then
 select * into w from project_organization_work where project_id=p.id and status='queued' and project_org_dependencies_ready(node_id) order by created_at,id limit 1;
 if w.id is null then
 if exists(select 1 from project_organization_nodes where project_id=p.id and kind<>'worker' and status='active' and decision_needed) or exists(select 1 from project_organization_work where project_id=p.id and status='queued') then return jsonb_build_object('waiting',true,'detail','Organizations are coordinating their accepted dependencies.');end if;
 return null;end if;
 select * into n from project_organization_nodes where id=w.node_id;
 end if;
 -- Planning uses the existing project authorization, never an implicit new allowance.
 if not project_provider_mode(p.id) and not exists(select 1 from project_organization_authority where project_id=p.id and objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')) then return jsonb_build_object('waiting',true,'detail','Project financial authority is required before management inference');end if;
 if not project_provider_mode(p.id) and n.token_limit<10000 then return jsonb_build_object('blocked','Delegated management capacity unavailable');end if;
 if (select count(*) from agent_missions where project_id=p.id)>=p.max_missions then return jsonb_build_object('blocked','Approved project mission limit reached');end if;
 if exists(select 1 from project_organization_dependencies d join project_organization_nodes x on x.id=d.depends_on where d.node_id in(n.id,n.parent_id) and x.status<>'accepted') then return jsonb_build_object('blocked','Delegated organization dependency is incomplete');end if;
 mid:=gen_random_uuid();
 if n.kind='worker' then
 perform create_mission(mid,w.instruction,array[n.agent_id],20,case when w.capability='repository_review' then p.repository_id else null end);
 update work_projects set active_mission_id=mid where id=p.id;
 update agent_missions set project_id=p.id,project_kind='organization_work',project_evidence=jsonb_build_object('organizationNodeId',n.id,'previousMissionId',previous_mid,'approvedScopeHash',p.approved_hash),token_allowance=case when project_provider_mode(p.id) then token_allowance else least(60000,n.token_limit)::int end,deadline=least(p.deadline,n.deadline),status='running' where id=mid;
 -- Fixed assignment: the manager already planned this work; no worker may appoint agents.
 update mission_assignments set role='work',payload=jsonb_build_object('capability',w.capability),instruction=w.instruction where mission_id=mid;
 update project_organization_work set mission_id=mid,status='running' where id=w.id;
 return jsonb_build_object('missionId',mid,'nodeId',n.id);
 end if;
 -- create_mission validates definitions/capacity; create its plan as an execution identity first,
 -- then bind the management-only assignment after the project lease owns this mission.
 perform create_mission(mid,n.objective,array[p.team[1]],20,null);
 update work_projects set active_mission_id=mid where id=p.id;
 update agent_missions set project_id=p.id,project_kind='management',project_evidence=jsonb_build_object('organizationNodeId',n.id,'previousMissionId',previous_mid),team=jsonb_build_array((select to_jsonb(a) from managed_agents a where a.id=n.agent_id)),token_allowance=case when project_provider_mode(p.id) then token_allowance else least(60000,n.token_limit)::int end,deadline=least(p.deadline,n.deadline),status='running' where id=mid;
 update mission_assignments set role='work',agent_id=n.agent_id,payload=jsonb_build_object('organizationNodeId',n.id),instruction='Make bounded management decisions. Delegate all technical execution.' where mission_id=mid returning id into j;
 insert into project_organization_assignments values(j,n.id,encode(sha256(convert_to(project_canonical(n.acceptance),'UTF8')),'hex'),now());
 return jsonb_build_object('missionId',mid,'nodeId',n.id);
end $function$
;

DO $patch$
DECLARE source text; before_text text:=$before$if p_action='resume' then
  recovery_result:=project_recover_commissioned_research$before$; after_text text:=$after$if p_action='resume' then
  if p.organization_version=1 and p.status in ('blocked','paused') and recover_mission_credit_failure(p.id) then
   select * into strict p from work_projects where id=p.id;
   return to_jsonb(p);
  end if;
  recovery_result:=project_recover_commissioned_research$after$;
BEGIN
 source:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
 IF (length(source)-length(replace(source,before_text,'')))/length(before_text)<>1 THEN RAISE EXCEPTION 'Expected one authenticated project resume hook'; END IF;
 EXECUTE replace(source,before_text,after_text);
END $patch$;

-- A trusted completed zero-token settlement already releases the mission's
-- reservation. Apply the same result to ordinary worker and ancestor token
-- capacity; retain every ledger row, paid charge and monetary exposure.

CREATE OR REPLACE FUNCTION public.mission_call_capacity(p_id uuid, p_lease uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare j mission_assignments;m agent_missions;remaining bigint;parent_remaining bigint;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into j from mission_assignments where id=p_id;
 if not found then return jsonb_build_object('authorized',false,'remainingTokens',0,'callsRemaining',0,'routingCallsRemaining',0);end if;
 select * into m from agent_missions where id=j.mission_id;
 if m.status not in ('running','awaiting_approval') or benchmark_effective_mission_deadline(m.id)<=now() or j.status<>'running' or j.lease is distinct from p_lease or j.lease_until<=now() then return jsonb_build_object('authorized',false,'remainingTokens',0,'callsRemaining',0,'routingCallsRemaining',0);end if;
 remaining:=benchmark_effective_mission_allowance(m.id,benchmark_effective_mission_continuation(m.id))-greatest(m.reserved_tokens,m.actual_tokens);
 if m.project_id is not null then
  select benchmark_effective_project_cap(p.id)-(select coalesce(sum(greatest(a.reserved_tokens,a.actual_tokens)),0) from agent_missions a where a.project_id=p.id) into parent_remaining from work_projects p where p.id=m.project_id and p.status='running' and p.active_mission_id=m.id and p.deadline>now();
  if not found then return jsonb_build_object('authorized',false,'remainingTokens',0,'callsRemaining',0,'routingCallsRemaining',0);end if;
  remaining:=least(remaining,parent_remaining);
 end if;

 if exists(select 1 from work_projects p where p.id=m.project_id and p.organization_version=1) and m.project_kind<>'management' then
  select least(remaining,c.token_limit-coalesce((select sum(case when mc.status='completed' and mc.actual_tokens=0 then 0 else greatest(mc.reserved_tokens,coalesce(mc.actual_tokens,0)) end)
    from mission_calls mc join project_worker_admissions a on a.assignment_id=mc.job_id where a.contract_id=c.id),0)
   -coalesce((select sum(greatest(bc.reserved_tokens,coalesce(bc.actual_tokens,0))) from benchmark_budget_calls bc
    join benchmark_budget_accounts ba on ba.id=bc.account_id join project_worker_admissions a on a.assignment_id=ba.developer_task_id
    where a.contract_id=c.id and bc.legacy_mission_call_id is null),0)) into remaining
  from project_worker_admissions admission join project_worker_contracts c on c.id=admission.contract_id
  where admission.assignment_id=j.id;
  remaining:=coalesce(remaining,0);
 end if;
 return jsonb_build_object('authorized',true,'remainingTokens',greatest(0,remaining),'callsRemaining',greatest(0,benchmark_effective_mission_call_limit(m.id,benchmark_effective_mission_continuation(m.id))-m.calls),'routingCallsRemaining',greatest(0,benchmark_effective_mission_call_limit(m.id,benchmark_effective_mission_continuation(m.id))*3-m.routing_calls));
end $function$
;

CREATE OR REPLACE FUNCTION public.project_smart_admit(p_job uuid, p_tokens bigint DEFAULT 0)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare j mission_assignments;m agent_missions;p work_projects;c project_worker_contracts;w project_organization_nodes;a managed_agents;used bigint;begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into j from mission_assignments where id=p_job;select * into m from agent_missions where id=j.mission_id;
 select * into p from work_projects where id=m.project_id;
 if p.id is null or p.organization_version<>1 or m.project_kind='management' then return;end if;
 select x.* into c from project_worker_contracts x where x.id=(select contract_id from project_worker_admissions where assignment_id=j.id);
 if c.id is null then
 if j.payload ?| array['development_input','reviewModelCheckpoint'] then raise exception 'Preseeded SMART execution metadata is forbidden';end if;
 select x.* into c from project_worker_contracts x left join project_work_package_attempts t on t.package_id=x.package_id
 left join project_organization_work ow on ow.id=x.work_id where x.role=j.role and (t.mission_id=m.id or ow.mission_id=m.id or x.target_assignment=j.id or (m.project_kind='assessment' and j.role in('compose','review') and exists(select 1 from project_package_checkpoint_continuations r where r.project_id=p.id and r.package_id=x.package_id and m.project_evidence->>'checkpointRecoveryAuthorizationId'=r.authorization_id::text and project_org_package_execution_assignment(j.id))));
 if c.id is null then raise exception 'Immediate manager SMART admission required before worker execution';end if;
 if (select count(*) from project_worker_admissions where contract_id=c.id)>=(case when c.package_id=(select s.package_id from project_package_completion_receipts s where s.project_id=p.id) then project_org_package_completion_limit(p.id,'developmentAttempts',c.max_assignments) else c.max_assignments end) then raise exception 'SMART assignment capacity exhausted';end if;
 if (case when j.role='development' then 'development' when j.role in ('plan','compose','review','revise') then 'analysis' else case when j.payload->>'capability'='writing' then 'analysis' else j.payload->>'capability' end end) is distinct from (case when c.role='development' then 'development' when c.role in ('plan','compose','review','revise') then 'analysis' else case when c.contract->>'capability'='writing' then 'analysis' else c.contract->>'capability' end end) then raise exception 'SMART runtime capability mismatch';end if;
 if j.instruction is distinct from c.contract->>'instruction' then raise exception 'Worker instruction differs from SMART contract';end if;
 insert into project_worker_admissions values(j.id,c.id,project_smart_fingerprint(j),now());
 end if;
 select * into w from project_organization_nodes where id=c.worker_id;select * into a from managed_agents where id=w.agent_id;
 if not coalesce((case when j.role='development' then 'development' when j.role in ('plan','compose','review','revise') then 'analysis' when j.payload->>'capability'='writing' then 'analysis' else j.payload->>'capability' end)=any(w.tools),false) then raise exception 'Current delegated worker capability required';end if;
 if c.project_id is distinct from p.id or w.agent_id is distinct from j.agent_id or w.kind<>'worker' or w.parent_id is distinct from c.manager_id
 or w.status not in ('active','accepted') or c.scope_hash is distinct from p.approved_hash
 or c.agent_version is distinct from a.version or c.deadline<=now() or w.deadline<=now()
 or (c.contract->'estimate'->>'seconds')::bigint>extract(epoch from least(c.deadline,w.deadline,p.deadline)-now())
 or c.parent_hash is distinct from (select encode(sha256(convert_to(objective,'UTF8')),'hex') from project_organization_nodes where id=c.manager_id and kind in ('manager','project_director') and status in ('active','accepted'))
 or (select fingerprint from project_worker_admissions where assignment_id=j.id) is distinct from project_smart_fingerprint(j)
 then raise exception 'SMART authority changed or expired';end if;
 if project_provider_mode(p.id) then return;end if;
 select coalesce(sum(tokens),0) into used from (
 select case when mc.status='completed' and mc.actual_tokens=0 then 0 else greatest(mc.reserved_tokens,coalesce(mc.actual_tokens,0)) end tokens from mission_calls mc join project_worker_admissions b on b.assignment_id=mc.job_id where b.contract_id=c.id
 union all select greatest(bc.reserved_tokens,coalesce(bc.actual_tokens,0)) from benchmark_budget_calls bc join benchmark_budget_accounts ba on ba.id=bc.account_id join project_worker_admissions b on b.assignment_id=ba.developer_task_id where b.contract_id=c.id and bc.legacy_mission_call_id is null) usage;
 if used+p_tokens>c.token_limit then raise exception 'SMART cumulative token authority exhausted';end if;
end $function$
;

CREATE OR REPLACE FUNCTION public.project_org_call_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n project_organization_nodes; used bigint; authority project_organization_authority; price model_registry; exposure numeric; total numeric; manager boolean; begin
 select x.* into n from project_organization_assignments b join project_organization_nodes x on x.id=b.node_id where b.assignment_id=new.job_id;
 if n.id is null then return new;end if;
 manager:=n.kind<>'worker';
 if not exists(select 1 from work_projects p join mission_assignments j on j.mission_id=p.active_mission_id where p.id=n.project_id and j.id=new.job_id and p.status='running' and p.deadline>now() and p.organization_version=1) then raise exception 'Active project authority required';end if;
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into authority from project_organization_authority where project_id=n.project_id;
 if strpos(new.model,':')>0 then
 select * into price from model_registry where provider_name=split_part(new.model,':',1) and model_id=substr(new.model,strpos(new.model,':')+1);
 else
 -- The existing native OpenAI adapter records its approved model without a
 -- provider prefix. Admit that spelling only with its actual account binding.
 select r.* into price from model_registry r where r.provider_name='openai' and r.model_id=new.model and not manager
 and exists(select 1 from mission_assignments j join benchmark_mission_bindings b on b.mission_id=j.mission_id join benchmark_native_spending_approvals a on a.account_id=b.account_id where j.id=new.job_id and a.project_id=n.project_id and a.model=new.model and a.revoked_at is null and a.deadline>now());
 end if;
 if authority.project_id is null or price.model_id is null or price.pricing_status<>'verified' or price.pricing_verified_at is null or price.pricing_verified_at<now()-interval '24 hours' or price.pricing_verified_at>now() or price.pricing_input_per_1m is null or price.pricing_output_per_1m is null
 or (manager and (price.provider_name not in ('openai','anthropic') or price.reasoning_tier is distinct from 'high' or price.capability_status is distinct from 'verified' or price.capability_verified_at is null or price.capability_verified_at<now()-interval '24 hours' or price.capability_verified_at>now() or not price.is_active or price.routing_eligibility is distinct from 'verified'))
 then raise exception 'Verified authorized management model and pricing required';end if;
 exposure:=new.reserved_tokens*greatest(price.pricing_input_per_1m,price.pricing_output_per_1m);
 select coalesce(sum(c.organization_exposure_microusd),0) into total from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=n.project_id;
 total:=total+(select coalesce(sum(e.exposure_microusd),0) from benchmark_dollar_exposures e join benchmark_budget_calls c on c.id=e.call_id join benchmark_budget_accounts a on a.id=c.account_id where a.developer_project_id=n.project_id and c.legacy_mission_call_id is null);
 if exposure>authority.per_call_microusd or total+exposure>authority.ceiling_microusd then raise exception 'Organization monetary ceiling exceeded';end if;
 new.organization_exposure_microusd:=exposure;
 new.organization_unit_microusd:=greatest(price.pricing_input_per_1m,price.pricing_output_per_1m);
 loop
 select coalesce(sum(case when c.status='completed' and c.actual_tokens=0 then 0 else greatest(c.reserved_tokens,coalesce(c.actual_tokens,0)) end),0) into used from mission_calls c join project_organization_assignments b on b.assignment_id=c.job_id
 where b.node_id in (with recursive tree(id) as (select n.id union all select x.id from project_organization_nodes x join tree on x.parent_id=tree.id) select id from tree);
 used:=used+(select coalesce(sum(greatest(c.reserved_tokens,coalesce(c.actual_tokens,0))),0) from benchmark_budget_calls c join benchmark_budget_accounts a on a.id=c.account_id join mission_assignments j on j.id=a.developer_task_id where a.developer_project_id=n.project_id and c.legacy_mission_call_id is null and j.agent_id in(with recursive tree(id,agent_id) as(select n.id,n.agent_id union all select x.id,x.agent_id from project_organization_nodes x join tree on x.parent_id=tree.id) select agent_id from tree));
 if used+new.reserved_tokens>n.token_limit or n.deadline<=now() or n.status<>'active' then raise exception 'Delegated resource authority exhausted';end if;
 exit when n.parent_id is null;select * into n from project_organization_nodes where id=n.parent_id;
 end loop;return new;
end $function$
;

CREATE OR REPLACE FUNCTION public.project_org_remaining_tokens(p_node uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n project_organization_nodes;used bigint;remaining bigint:=9223372036854775807;begin
 select * into n from project_organization_nodes where id=p_node;
 if n.id is null then return 0;end if;
 loop
 with recursive tree(id,agent_id) as(select n.id,n.agent_id union all select x.id,x.agent_id from project_organization_nodes x join tree t on x.parent_id=t.id)
 select coalesce((select sum(case when c.status='completed' and c.actual_tokens=0 then 0 else greatest(c.reserved_tokens,coalesce(c.actual_tokens,0)) end) from mission_calls c join project_organization_assignments b on b.assignment_id=c.job_id where b.node_id in(select id from tree)),0)+coalesce((select sum(greatest(c.reserved_tokens,coalesce(c.actual_tokens,0))) from benchmark_budget_calls c join benchmark_budget_accounts a on a.id=c.account_id join mission_assignments j on j.id=a.developer_task_id where a.developer_project_id=n.project_id and c.legacy_mission_call_id is null and j.agent_id in(select agent_id from tree)),0) into used;
 if n.status<>'active' or n.deadline<=now() then return 0;end if;
 remaining:=least(remaining,n.token_limit-used);
 exit when n.parent_id is null;select * into n from project_organization_nodes where id=n.parent_id;
 end loop;return greatest(0,remaining);
end $function$
;

-- The existing one-shot availability receipt is authorization history.
create trigger project_provider_availability_recovery_immutable before update or delete on public.project_events
 for each row when (old.event in ('mission_credit_fallback_recovered','mission_provider_availability_recovered'))
 execute function public.project_org_change_immutable();

COMMIT;
