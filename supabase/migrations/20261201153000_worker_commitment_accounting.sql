BEGIN;
-- Compare unused commitments with unused authority. Contract ceilings remain
-- cumulative: settled usage must not be subtracted a second time from them.
CREATE OR REPLACE FUNCTION public.project_worker_unspent_commitments(p_worker uuid, p_replace uuid DEFAULT NULL, p_tokens bigint DEFAULT 0)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT coalesce(sum(greatest(
  case when c.id=p_replace then p_tokens else c.token_limit end-coalesce(usage.tokens,0),0)),0)
  +case when p_replace is null then p_tokens else 0 end
 FROM project_worker_contracts c
 LEFT JOIN LATERAL (
  SELECT sum(tokens) tokens FROM (
   SELECT case when mc.status='completed' and mc.actual_tokens=0 then 0
    else greatest(mc.reserved_tokens,coalesce(mc.actual_tokens,0)) end tokens
   FROM mission_calls mc JOIN project_worker_admissions a ON a.assignment_id=mc.job_id
   WHERE a.contract_id=c.id
   UNION ALL
   SELECT greatest(bc.reserved_tokens,coalesce(bc.actual_tokens,0))
   FROM benchmark_budget_calls bc JOIN benchmark_budget_accounts ba ON ba.id=bc.account_id
   JOIN project_worker_admissions a ON a.assignment_id=ba.developer_task_id
   WHERE a.contract_id=c.id AND bc.legacy_mission_call_id IS NULL
  ) charged
 ) usage ON true
 WHERE c.worker_id=p_worker
$function$;
REVOKE ALL ON FUNCTION public.project_worker_unspent_commitments(uuid,uuid,bigint) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.project_worker_unspent_commitments(uuid,uuid,bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.project_smart_contract(p_job uuid, p_lease uuid, p_worker uuid, p_role text, c jsonb, p_package uuid DEFAULT NULL::uuid, p_work uuid DEFAULT NULL::uuid, p_target uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n project_organization_nodes;w project_organization_nodes;p work_projects;a managed_agents;v uuid;
 existing project_worker_contracts; amendment boolean:=false; expected_hash text; target mission_assignments; target_mission agent_missions; budget bigint;seconds bigint;context_chars bigint;paths text[];capability text;pkg project_work_packages;
begin
 n:=project_org_principal(p_job,p_lease);select * into p from work_projects where id=n.project_id;
 select * into w from project_organization_nodes where id=p_worker and parent_id=n.id and kind='worker';
 if n.kind not in ('manager','project_director') or w.id is null then raise exception 'SMART requires the immediate management owner';end if;

 -- project_org_principal has acquired the shared mission-state transaction
 -- lock and authenticated the current management lease. Reconcile before
 -- activation or additive allocation: replay is not a new reservation.
 if num_nonnulls(p_package,p_work,p_target)<>1 then
  raise exception 'Exactly one SMART execution binding required';
 end if;
 select * into existing from project_worker_contracts x
 where (p_target is not null and x.target_assignment=p_target)
    or (p_package is not null and x.package_id=p_package and x.role=p_role)
    or (p_work is not null and x.work_id=p_work and x.role=p_role)
 for update;

 expected_hash:=c->>'previousContractHash';c:=c-'previousContractHash';
 if expected_hash is not null then
  select * into target from mission_assignments where id=p_target for update;
  select * into target_mission from agent_missions where id=target.mission_id for update;
  if not coalesce((existing.id is not null and not project_provider_mode(p.id)
   and p_package is null and p_work is null and p_target is not null
   and p_role in ('plan','work','compose','review','revise')
   and expected_hash=encode(sha256(convert_to(project_canonical(existing.contract),'UTF8')),'hex')
   and ((c-'tokens'-'deadline')#-'{estimate,tokens}')=((existing.contract-'tokens'-'deadline')#-'{estimate,tokens}')
   and c is distinct from existing.contract
   and target.status in ('queued','failed','awaiting_approval') and target.lease is null and target.lease_until is null
   and target.result is null),false) then
   -- Failed admission retains its diagnostic result; only an exact local
   -- pre-dispatch rejection, with no provider ledger entry, is amendable.
   if not coalesce((existing.id is not null and not project_provider_mode(p.id)
    and p_package is null and p_work is null and p_target is not null
    and p_role='work' and target.status='failed' and target.lease is null and target.lease_until is null
    and expected_hash=encode(sha256(convert_to(project_canonical(existing.contract),'UTF8')),'hex')
    and ((c-'tokens'-'deadline')#-'{estimate,tokens}')=((existing.contract-'tokens'-'deadline')#-'{estimate,tokens}')
    and c is distinct from existing.contract
    and (project_worker_request_correction(target.id) is not null or target.detail in ('Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Verified authorized management model and pricing required"}',
     'Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"SMART cumulative token authority exhausted"}'))
    and target.result->>'detail'=target.detail),false) then raise exception 'Resource amendment requires unchanged unexecuted assignment and exact prior contract';end if;
  end if;
  if target_mission.project_id is distinct from p.id or target_mission.project_kind not in ('research','specification','assessment')
   or target_mission.project_kind is distinct from p.phase
   or target_mission.status not in ('running','blocked')
   or not exists(select 1 from agent_missions manager where manager.id=p.active_mission_id and manager.project_kind='management'
    and manager.project_evidence->>'previousMissionId'=target_mission.id::text)
   or (exists(select 1 from mission_calls where job_id=target.id) and project_worker_request_correction(target.id) is null)
   or exists(select 1 from agent_tasks where id=target.id)
   or project_provider_request_pending(p.id)
   or exists(select 1 from mission_assignments j where j.mission_id=target_mission.id and (j.lease is not null or j.lease_until is not null or j.status in ('running','waiting_external')))
   or coalesce(c->>'tokens','')!~'^[1-9][0-9]{0,8}$'
   or coalesce(c#>>'{estimate,tokens}','')!~'^[1-9][0-9]{0,8}$'
   or (c->>'tokens')::bigint<existing.token_limit
   or (c#>>'{estimate,tokens}')::bigint*existing.max_assignments>(c->>'tokens')::bigint
   or nullif(c->>'deadline','') is null or (c->>'deadline')::timestamptz<=now()
   or (c->>'deadline')::timestamptz<existing.deadline
   or (c->>'deadline')::timestamptz>least(p.deadline,n.deadline,w.deadline)
   or (c#>>'{estimate,seconds}')::bigint*existing.max_assignments>extract(epoch from (c->>'deadline')::timestamptz-now())
   or (c->>'tokens')::bigint+coalesce((select sum(token_limit) from project_worker_contracts where worker_id=w.id and id<>existing.id),0)>w.token_limit
   or project_worker_unspent_commitments(w.id,existing.id,(c->>'tokens')::bigint)>project_org_remaining_tokens(w.id)
   or (c->>'capability'='research' and (c->>'tokens')::bigint<=11000)
  then raise exception 'Resource amendment exceeds existing authority or has execution evidence';end if;
  amendment:=true;
 end if;
 if existing.id is not null then
  select * into a from managed_agents where id=w.agent_id;
  capability:=case when p_role='development' then 'development' when p_role in ('compose','review','revise') then 'analysis' else case when c->>'capability'='writing' then 'analysis' else c->>'capability' end end;
  if existing.project_id is distinct from p.id
   or existing.manager_id is distinct from n.id
   or existing.worker_id is distinct from w.id
   or existing.package_id is distinct from p_package
   or existing.work_id is distinct from p_work
   or existing.target_assignment is distinct from p_target
   or existing.role is distinct from p_role
   or (not amendment and existing.contract is distinct from c)
   or existing.scope_hash is distinct from p.approved_hash
   or existing.parent_hash is distinct from encode(sha256(convert_to(n.objective,'UTF8')),'hex')
   or existing.agent_version is distinct from a.version
   or a.archived or w.deadline<=now() or (not amendment and existing.deadline<=now())
   or existing.deadline>least(w.deadline,n.deadline,p.deadline)
   or capability is null or not capability=any(w.tools)
   or p_target is not null and not exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id
    where j.id=p_target and j.agent_id=w.agent_id and m.project_id=p.id and j.role=p_role and j.instruction=existing.contract->>'instruction')
   or p_work is not null and not exists(select 1 from project_organization_work ow
    where ow.id=p_work and ow.node_id=w.id and ow.capability=c->>'capability')
   or p_package is not null and not exists(select 1 from project_work_packages package
    where package.id=p_package and package.manager_id=n.id and existing.deadline<=package.deadline
     and existing.max_assignments<=package.max_attempts
     and not exists(select 1 from jsonb_array_elements_text(existing.contract->'paths') path
      where not exists(select 1 from unnest(package.paths) prefix where path=prefix or right(prefix,1)='/' and starts_with(path,prefix))))
   or exists(select 1 from jsonb_array_elements_text(existing.contract->'paths') path
    where not exists(select 1 from unnest(coalesce((select g.paths from project_organization_scope_grants g where g.node_id=w.id and g.scope_hash=p.approved_hash),w.scope_paths)) prefix
     where path=prefix or right(prefix,1)='/' and starts_with(path,prefix))) then
   raise exception using errcode='22023',message='Existing SMART contract conflicts with requested commissioning',
    detail='Retained contract '||existing.id::text||'; conflicting commissioning was rejected. Inspect the retained authority before issuing a separately authorized assignment decision. No authority or history was overwritten.';
  end if;

  if amendment then
   insert into project_events(project_id,event,data) values(p.id,'worker_resource_amended',jsonb_build_object(
    'assignmentId',p_target,'decisionAssignmentId',p_job,'priorContract',to_jsonb(existing),'contract',c,
    'priorAssignment',to_jsonb(target),'priorMission',to_jsonb(target_mission),'paidInference',0));
   update project_worker_contracts set contract=c,token_limit=(c->>'tokens')::bigint,deadline=(c->>'deadline')::timestamptz,
    decision_assignment=p_job where id=existing.id;
   -- The immutable instruction/fingerprint, attempts, admission and result stay.
   update mission_assignments set status='queued',available_at=now() where id=p_target;
   update agent_missions set status='running',deadline=greatest(deadline,(c->>'deadline')::timestamptz),updated_at=now()
    where id=target_mission.id;
  end if;
  return existing.id;
 end if;
 update project_organization_nodes set status='active',evidence=null where id in (with recursive ancestors(id,parent_id) as(select w.id,w.parent_id union all select x.id,x.parent_id from project_organization_nodes x join ancestors t on x.id=t.parent_id) select id from ancestors);
 select * into a from managed_agents where id=w.agent_id;
 capability:=case when p_role='development' then 'development' when p_role in ('compose','review','revise') then 'analysis' else case when c->>'capability'='writing' then 'analysis' else c->>'capability' end end;
 if c is null or jsonb_typeof(c) is distinct from 'object'
 or length(trim(coalesce(c->>'objective',''))) not between 1 and 2000
 or length(trim(coalesce(c->>'deliverable',''))) not between 1 and 500
 or length(trim(coalesce(c->>'instruction',''))) not between 1 and 5000
 or c->>'objective' in (p.objective,n.objective)
 or c->>'parentObjective' is distinct from n.objective
 or jsonb_typeof(c->'acceptance') is distinct from 'array' or jsonb_array_length(c->'acceptance')<1
 or exists(select 1 from jsonb_array_elements(c->'acceptance') x where length(trim(coalesce(x->>'criterion','')))=0 or length(trim(coalesce(x->>'evidence','')))=0)
 or jsonb_typeof(c->'inventory') is distinct from 'array' or jsonb_array_length(c->'inventory')<1
 or exists(select 1 from jsonb_array_elements(c->'inventory') x where length(trim(coalesce(x->>'item','')))=0 or coalesce(x->>'contextChars','')!~'^[0-9]{1,7}$')
 or c->'estimate'->>'basis' is distinct from 'declared_inventory'
 or length(trim(coalesce(c->'estimate'->>'rationale','')))=0 or length(trim(coalesce(c->'estimate'->>'uncertainty','')))=0
 or coalesce(c->'estimate'->>'tokens','')!~'^[1-9][0-9]{0,8}$' or coalesce(c->'estimate'->>'seconds','')!~'^[1-9][0-9]{0,6}$'
 or coalesce(c->>'tokens','')!~'^[1-9][0-9]{0,8}$' or coalesce(c->>'maxAssignments','')!~'^[1-9][0-9]{0,3}$'
 or c->>'deadline' is null or capability is null or not capability=any(w.tools)
 then raise exception 'Specific measurable single-worker SMART contract and traceable sizing estimate required';end if;
 budget:=(c->>'tokens')::bigint;seconds:=(c->'estimate'->>'seconds')::bigint;
 context_chars:=length(c::text)+(select coalesce(sum((x->>'contextChars')::bigint),0) from jsonb_array_elements(c->'inventory') x);

 if context_chars>(case when p_target is not null and p_package is null and p_work is null
  and p.status='running' and p.deadline>now()
  and exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id
   where j.id=p_target and j.agent_id=w.agent_id and j.role=p_role
    and m.project_id=p.id
    and exists(select 1 from mission_assignments manager_job join agent_missions manager_mission on manager_mission.id=manager_job.mission_id
     where manager_job.id=p_job and manager_mission.id=p.active_mission_id
      and manager_mission.project_kind='management' and manager_mission.project_id=p.id
      and manager_mission.project_evidence->>'previousMissionId'=m.id::text)
    and m.project_kind=p.phase and m.project_kind in ('research','specification','assessment')
    and m.status='running' and m.deadline>now() and j.status in ('queued','awaiting_approval')
    and j.lease is null and j.lease_until is null
    and exists(select 1 from project_organization_assignments binding where binding.assignment_id=j.id
     and binding.node_id=w.id and binding.contract_hash=encode(sha256(convert_to(project_canonical(w.acceptance),'UTF8')),'hex'))
    and not exists(select 1 from project_worker_admissions admission where admission.assignment_id=j.id)
    and (j.role in ('plan','compose','review','revise') and capability='analysis'
      or j.role='work' and j.payload->>'capability' in ('analysis','research','writing','repository_review')
       and capability=case when j.payload->>'capability'='writing' then 'analysis' else j.payload->>'capability' end)
    and not j.payload ?| array['development_input','reviewModelCheckpoint']
    and exists(select 1 from jsonb_array_elements(m.team) member where member->>'id'=w.agent_id::text
      and (member->>'version')::integer=a.version))
  then 48000 else coalesce((a.config->>'maxInputChars')::bigint,16000) end)
 or (c->'estimate'->>'tokens')::bigint*(c->>'maxAssignments')::int>budget
 or seconds*(c->>'maxAssignments')::int>extract(epoch from (least(w.deadline,n.deadline,p.deadline,(c->>'deadline')::timestamptz)-now()))
 or (c->>'deadline')::timestamptz>least(w.deadline,n.deadline,p.deadline)
 or (not project_provider_mode(p.id) and (budget+coalesce((select sum(token_limit) from project_worker_contracts where worker_id=w.id),0)>w.token_limit
 or project_worker_unspent_commitments(w.id,null,budget)>project_org_remaining_tokens(w.id)))
 then raise exception 'SMART estimated workload exceeds single-worker context, resources or execution window; decompose before dispatch';end if;
 if jsonb_typeof(c->'paths') is distinct from 'array' then raise exception 'Explicit SMART scope required';end if;
 paths:=array(select jsonb_array_elements_text(c->'paths'));
 if exists(select 1 from unnest(paths) x where x is null or x='' or x~'(^|/)\.\.?(/|$)' or x~'^/' or x~'[*?]' or right(x,1)='/')
 or exists(select 1 from unnest(paths) x where not exists(select 1 from unnest(coalesce((select g.paths from project_organization_scope_grants g where g.node_id=w.id and g.scope_hash=p.approved_hash),w.scope_paths)) prefix where x=prefix or right(prefix,1)='/' and starts_with(x,prefix)))
 or (p_role='development' and cardinality(paths)=0) then raise exception 'SMART requires an explicit bounded file inventory within worker scope';end if;
 if p_package is not null then
 select * into pkg from project_work_packages where id=p_package and manager_id=n.id;
 if pkg.id is null or (c->>'deadline')::timestamptz>pkg.deadline or (c->>'maxAssignments')::int>pkg.max_attempts
 or (not project_provider_mode(p.id) and (budget+coalesce((select sum(token_limit) from project_worker_contracts where package_id=pkg.id),0)>pkg.token_limit))
 or exists(select 1 from unnest(paths) x where not exists(select 1 from unnest(pkg.paths) prefix where x=prefix or right(prefix,1)='/' and starts_with(x,prefix))) then raise exception 'SMART contract exceeds package authority';end if;
 elsif p_target is not null then
 if not exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id where j.id=p_target and j.agent_id=w.agent_id and m.project_id=p.id and j.role=p_role and j.status in ('queued','awaiting_approval') and not exists(select 1 from project_worker_admissions where assignment_id=j.id)) then raise exception 'Only unadmitted direct-worker assignments may be commissioned';end if;
 elsif not exists(select 1 from project_organization_work ow where ow.id=p_work and ow.node_id=w.id and ow.capability=c->>'capability') then raise exception 'SMART work binding missing';end if;
 insert into project_worker_contracts(project_id,manager_id,worker_id,decision_assignment,package_id,work_id,target_assignment,role,contract,scope_hash,parent_hash,agent_version,token_limit,deadline,max_assignments)
 values(p.id,n.id,w.id,p_job,p_package,p_work,p_target,p_role,c,p.approved_hash,encode(sha256(convert_to(n.objective,'UTF8')),'hex'),a.version,budget,(c->>'deadline')::timestamptz,(c->>'maxAssignments')::int) returning id into v;
 return v;
end $function$;

-- The existing authenticated request-recovery path also accepts a retained,
-- zero-inference resource-amendment failure. Its receipt, authority, routing-only
-- evidence and one-shot checks remain unchanged; recovery grants no resources.
CREATE OR REPLACE FUNCTION public.project_recover_commissioned_research(p_id uuid, p_actor uuid, p_chat uuid, p_text text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare p work_projects;saved agent_missions;coordinator agent_missions;grant_row project_organization_authority;
 grant_event project_events;block_event project_events;checkpoint_event project_events;saved_run project_runs;
 resource_recovery text:='commissioned-research-resource-recovery'; next_deadline timestamptz;recovery_job mission_assignments;recovery_error jsonb;recovery_contracts jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into strict p from work_projects where id=p_id and actor_id=p_actor and chat_id=p_chat for update;
 if p.status in ('blocked','paused') and p.phase='research' and exists(select 1 from agent_missions m join mission_assignments j on j.mission_id=m.id
  where m.id=p.active_mission_id and m.project_kind='management' and m.status='blocked'
   and (j.detail in (
  'Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Escalation outside reporting line"}',
  'Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Exception resolution requires authenticated subordinate evidence"}') or (((j.detail='Correct SMART fields against the contract schema: smart.estimate.tokens.researchExecutionFloor'
     and j.result->>'detail'=j.detail and j.result#>>'{managementCommandRejection,code}'='smart_contract_fields'
     and j.result#>>'{managementCommandRejection,action}'='authorize_assignment'
     and j.result#>'{managementCommandRejection,smartFields}'='["smart.estimate.tokens.researchExecutionFloor"]'::jsonb) or (j.detail='Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Resource amendment exceeds existing authority or has execution evidence"}'
     and j.result=jsonb_build_object('detail',j.detail,'diagnostic',jsonb_build_object('stage','work','errorType','Error','acceptedIssue',false))
     and not exists(select 1 from mission_calls mc where mc.job_id=j.id)))))) then
  select * into coordinator from agent_missions where id=p.active_mission_id;
  if exists(select 1 from mission_assignments j where j.mission_id=coordinator.id and j.status='failed'
   and j.detail='Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Exception resolution requires authenticated subordinate evidence"}'
   and j.result->>'detail'=j.detail) then resource_recovery:='commissioned-research-evidence-recovery';end if;

  if exists(select 1 from mission_assignments j where j.mission_id=coordinator.id and j.status='failed' and ((j.detail='Correct SMART fields against the contract schema: smart.estimate.tokens.researchExecutionFloor'
     and j.result->>'detail'=j.detail and j.result#>>'{managementCommandRejection,code}'='smart_contract_fields'
     and j.result#>>'{managementCommandRejection,action}'='authorize_assignment'
     and j.result#>'{managementCommandRejection,smartFields}'='["smart.estimate.tokens.researchExecutionFloor"]'::jsonb) or (j.detail='Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Resource amendment exceeds existing authority or has execution evidence"}'
     and j.result=jsonb_build_object('detail',j.detail,'diagnostic',jsonb_build_object('stage','work','errorType','Error','acceptedIssue',false))
     and not exists(select 1 from mission_calls mc where mc.job_id=j.id))))
  then resource_recovery:='commissioned-research-request-recovery';end if;

  select * into saved from agent_missions where id::text=coordinator.project_evidence->>'previousMissionId';
  select * into grant_row from project_organization_authority where project_id=p.id;
  select * into grant_event from project_events where project_id=p.id and event='organization_financial_authority' and created_at=grant_row.created_at;
  select * into block_event from project_events where project_id=p.id and event='block' order by created_at desc,id desc limit 1;
  select * into recovery_job from mission_assignments where mission_id=saved.id and status='failed';
  if not coalesce((p.organization_version=1 and not project_provider_mode(p.id) and p.deadline>now()
   and p.lease is null and p.lease_until is null and p.cycles=0
   and (resource_recovery='commissioned-research-resource-recovery' or (
    (resource_recovery='commissioned-research-request-recovery' or (
     exists(select 1 from project_events e where e.project_id=p.id and e.event='resume'
      and e.data->>'recovery'='commissioned-research-resource-recovery'
      and e.data->>'checkpointMissionId'=saved.id::text and e.created_at<coordinator.created_at)
     and not exists(select 1 from project_events e where e.project_id=p.id and e.event='worker_resource_amended'
      and e.data#>>'{priorMission,id}'=saved.id::text)))
    and not exists(select 1 from project_organization_decisions d where d.assignment_id in
     (select id from mission_assignments where mission_id=coordinator.id))
    and (select count(*) from mission_assignments where mission_id=coordinator.id)=1
    and exists(select 1 from mission_assignments j join project_organization_assignments b on b.assignment_id=j.id
     join project_organization_nodes n on n.id=b.node_id
     where j.mission_id=coordinator.id and j.role='work' and j.status='failed' and j.attempts=1
      and n.id::text=coordinator.project_evidence->>'organizationNodeId' and n.project_id=p.id
      and j.agent_id=n.agent_id and j.payload->>'organizationNodeId'=n.id::text
      and b.contract_hash=encode(sha256(convert_to(project_canonical(n.acceptance),'UTF8')),'hex'))
   ))

   and p.spec is null and p.approved_hash is null and p.approval_hash is null
   and grant_row.autonomous_execution and grant_row.ceiling_microusd>0 and grant_row.per_call_microusd>0
   and standalone_authorize_scope(grant_row.owner_id,p.actor_id,p.chat_id)
   and grant_row.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
   and grant_event.data=jsonb_build_object('owner',grant_row.owner_id,'objectiveHash',grant_row.objective_hash,
    'ceilingMicrousd',grant_row.ceiling_microusd,'perCallMicrousd',grant_row.per_call_microusd,'autonomousExecution',true,
    'terms',jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,'repositoryId',p.repository_id,
     'repository',p.repository_full_name,'deadline',grant_event.data#>>'{terms,deadline}',
     'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance)))
   and (grant_event.data#>>'{terms,deadline}')::timestamptz=p.deadline
   and block_event.data->>'detail'='Project management cannot achieve its objective within bounded retry authority'
   and block_event.created_at>=coordinator.created_at
   and (p.status='blocked' and p.detail=block_event.data->>'detail'
    or resource_recovery='commissioned-research-request-recovery' and p.status='paused'
     and exists(select 1 from project_events e where e.project_id=p.id and e.event='pause'
      and e.created_at=p.updated_at and e.created_at>=block_event.created_at and e.data->>'previous_status'='blocked'))
   and saved.project_id=p.id and saved.project_kind='research' and saved.status='blocked'
   and saved.detail=recovery_job.detail and recovery_job.role='work'
   and (resource_recovery='commissioned-research-request-recovery' and project_worker_request_correction(recovery_job.id) is not null
    or resource_recovery<>'commissioned-research-request-recovery' and recovery_job.attempts=1
     and recovery_job.detail='Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Verified authorized management model and pricing required"}'
     and recovery_job.result->>'detail'=recovery_job.detail)
   and recovery_job.updated_at<=coordinator.created_at
   and (select count(*) from mission_assignments where mission_id=saved.id and status='failed')=1
   and exists(select 1 from project_worker_contracts c join project_worker_admissions a on a.contract_id=c.id
    where a.assignment_id=recovery_job.id and c.target_assignment=recovery_job.id and c.project_id=p.id
     and c.contract->>'capability'='research' and (resource_recovery='commissioned-research-request-recovery' or c.token_limit<=11000)
     and a.fingerprint=project_smart_fingerprint(recovery_job)
     and c.manager_id::text=coordinator.project_evidence->>'organizationNodeId')
   and exists(select 1 from project_organization_nodes n where n.id::text=coordinator.project_evidence->>'organizationNodeId'
    and n.project_id=p.id and n.kind='project_director' and n.parent_id is null and n.status='active' and n.deadline>now())
   and exists(select 1 from mission_assignments j where j.mission_id=saved.id and j.role='plan' and j.status='completed' and length(j.result->>'text')>0
    and exists(select 1 from mission_calls c where c.job_id=j.id and c.status='completed' and c.actual_tokens>0))
   and (resource_recovery='commissioned-research-request-recovery' or not exists(select 1 from mission_calls where job_id=recovery_job.id))
   and not exists(select 1 from agent_tasks where id=recovery_job.id)
   and not exists(select 1 from project_events e where e.project_id=p.id and e.event in ('pause','stop','resume') and e.created_at>block_event.created_at
    and not (resource_recovery='commissioned-research-request-recovery' and e.event='pause' and e.created_at=p.updated_at and e.data->>'previous_status'='blocked'))
   and not exists(select 1 from project_events e where e.project_id=p.id and e.event='resume' and e.data->>'recovery'=resource_recovery
    and (resource_recovery='commissioned-research-request-recovery' and e.data->>'failureAssignmentId'=recovery_job.id::text
     or resource_recovery<>'commissioned-research-request-recovery' and e.data->>'checkpointMissionId'=saved.id::text))
   and not exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id where m.project_id=p.id
    and (j.lease is not null or j.lease_until is not null or j.status in ('running','waiting_external')))
   and not exists(select 1 from agent_missions where project_id=p.id and status in ('draft','running','awaiting_approval'))
   and not exists(select 1 from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id
    where m.project_id=p.id and (c.status<>'completed' or c.actual_tokens is null or c.organization_exposure_microusd is null))
   and not exists(select 1 from benchmark_budget_accounts where developer_project_id=p.id)
   and not project_provider_request_pending(p.id)
   and (select count(*) from agent_missions where project_id=p.id)<p.max_missions
   and (select coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) from agent_missions where project_id=p.id)<p.token_allowance
   and (select coalesce(sum(c.organization_exposure_microusd),0) from mission_calls c join mission_assignments j on j.id=c.job_id
    join agent_missions m on m.id=j.mission_id where m.project_id=p.id)<grant_row.ceiling_microusd
  ),false) then raise exception 'Authenticated unexecuted research resource correction is not eligible';end if;
  -- Resume at the retained checkpoint, leaving every failure and attempt intact.
  -- The next existing manager decision must authorize any contract amendment;
  -- recovery itself changes no worker budget, deadline, scope or admission.
  update work_projects set status='running',active_mission_id=saved.id,
   detail='Retained research awaits a resource correction within existing authorization.',updated_at=now() where id=p.id;
  update project_organization_nodes set decision_needed=true where id::text=coordinator.project_evidence->>'organizationNodeId';
  insert into project_events(project_id,event,data) values(p.id,'resume',jsonb_build_object('text',p_text,
   'recovery',resource_recovery,'checkpointMissionId',saved.id,'sourceMissionId',coordinator.id,
   'failureAssignmentId',recovery_job.id,'blockEventId',block_event.id,'authorizationEventId',grant_event.id,
   'priorProject',to_jsonb(p),'priorCheckpoint',to_jsonb(saved),'additionalPaidInference',0));
  select * into strict p from work_projects where id=p.id;perform project_publish(p.id,p.detail);return to_jsonb(p);
 end if;

 if not (p.status='running' and exists(select 1 from project_events e where e.project_id=p.id
   and e.event='resume' and e.data->>'recovery'='commissioned-research-state-recovery'
   and e.data->>'checkpointMissionId'=p.active_mission_id::text)
  or p.status='blocked' and p.phase='research' and exists(select 1 from agent_missions m join mission_assignments j on j.mission_id=m.id
   where m.id=p.active_mission_id and m.project_kind='management' and m.status='blocked'
    and j.detail like 'Mission state operation failed: %project_worker_contracts_target_assignment_key%')) then return null;end if;
 if not exists(select 1 from project_organization_authority authority where authority.project_id=p.id
  and standalone_authorize_scope(authority.owner_id,p_actor,p_chat)) then raise exception 'Current authenticated owner scope required';end if;
 if p.status='running' and exists(select 1 from project_events e where e.project_id=p.id
  and e.event='resume' and e.data->>'recovery'='commissioned-research-state-recovery'
  and e.data->>'checkpointMissionId'=p.active_mission_id::text
  and not exists(select 1 from project_events later where later.project_id=p.id and later.event in ('pause','stop','block') and later.created_at>e.created_at)) then
  return to_jsonb(p);
 end if;
 if p.status='blocked' and p.phase='research'
  and exists(select 1 from agent_missions m join mission_assignments j on j.mission_id=m.id where m.id=p.active_mission_id and m.project_kind='management' and m.status='blocked' and j.detail like 'Mission state operation failed: %project_worker_contracts_target_assignment_key%') then
  select * into coordinator from agent_missions where id=p.active_mission_id;
  select * into saved from agent_missions where id::text=coordinator.project_evidence->>'previousMissionId';
  select * into saved_run from project_runs where project_id=p.id and mission_id=saved.id;
  select * into grant_row from project_organization_authority where project_id=p.id;
  select * into grant_event from project_events where project_id=p.id and event='organization_financial_authority' and created_at=grant_row.created_at order by id limit 1;
  select * into block_event from project_events where project_id=p.id and event='block' order by created_at desc,id desc limit 1;
  select * into checkpoint_event from project_events where project_id=p.id and event='child' and created_at=saved.created_at order by id limit 1;
  select * into recovery_job from mission_assignments where mission_id=coordinator.id and status='failed';
  begin
   recovery_error:=substring(recovery_job.detail from length('Mission state operation failed: ')+1)::jsonb;
  exception when others then raise exception 'Invalid persisted commissioning failure evidence';end;
  if not coalesce((
   p.organization_version=1 and not project_provider_mode(p.id)
   and p.deadline>now() and p.lease is null and p.lease_until is null
   and p.spec is null and p.approval_hash is null and p.approved_hash is null
   and p.cycles=0 and p.milestone_index=0 and p.verified_sha is null and p.preview is null
   and grant_row.autonomous_execution and grant_row.ceiling_microusd>0
   and grant_row.per_call_microusd>0 and grant_row.per_call_microusd<=grant_row.ceiling_microusd
   and standalone_authorize_scope(grant_row.owner_id,p.actor_id,p.chat_id)
   and grant_row.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
   and grant_event.data=jsonb_build_object('owner',grant_row.owner_id,'objectiveHash',grant_row.objective_hash,
    'ceilingMicrousd',grant_row.ceiling_microusd,'perCallMicrousd',grant_row.per_call_microusd,'autonomousExecution',true,
    'terms',jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,'repositoryId',p.repository_id,
     'repository',p.repository_full_name,'deadline',grant_event.data#>>'{terms,deadline}',
     'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance)))
   and (grant_event.data#>>'{terms,deadline}')::timestamptz=p.deadline
   and coordinator.project_id=p.id and coordinator.calls>0
   and exists(select 1 from mission_assignments j join project_organization_assignments b on b.assignment_id=j.id
    join project_organization_nodes n on n.id=b.node_id
    where j.mission_id=coordinator.id and j.role='work' and j.status='failed' and j.attempts>0
     and j.agent_id=n.agent_id and n.project_id=p.id and n.id::text=coordinator.project_evidence->>'organizationNodeId'
     and j.payload->>'organizationNodeId'=n.id::text
     and b.contract_hash=encode(sha256(convert_to(project_canonical(n.acceptance),'UTF8')),'hex'))
   and coordinator.created_at>=saved.created_at and block_event.created_at>=coordinator.created_at
   and block_event.data->>'detail'='Project management cannot achieve its objective within bounded retry authority'
   and p.impediment->>'impediment'=block_event.data->>'detail' and p.impediment->>'step'='research'
   and exists(select 1 from project_organization_nodes n where n.id::text=coordinator.project_evidence->>'organizationNodeId'
    and n.project_id=p.id and n.kind='project_director' and n.parent_id is null and n.status='active' and n.deadline>now())
   and p.detail=block_event.data->>'detail'
   and not exists(select 1 from project_events e where e.project_id=p.id and e.event in ('pause','stop','resume') and e.created_at>block_event.created_at)
   and recovery_error->>'code'='23505'
   and recovery_error->>'message'='duplicate key value violates unique constraint "project_worker_contracts_target_assignment_key"'
   and recovery_job.result=jsonb_build_object('detail',recovery_job.detail,'diagnostic',jsonb_build_object('stage','work','errorType','Error','acceptedIssue',false))
   and (select count(*) from mission_assignments where mission_id=coordinator.id)=1
   and recovery_job.lease is null and recovery_job.lease_until is null and recovery_job.updated_at<=block_event.created_at
   and coordinator.updated_at<=block_event.created_at
   and exists(select 1 from project_worker_contracts c join mission_assignments j on j.id=c.target_assignment
    where c.project_id=p.id and j.mission_id=saved.id and c.manager_id::text=coordinator.project_evidence->>'organizationNodeId'
     and recovery_error->>'details'='Key (target_assignment)=('||j.id::text||') already exists.')
   and saved.project_id=p.id and saved.project_kind='research' and saved.repository_id is null
   and (saved.status='running' and saved.deadline>now() or saved.status='blocked'
    and saved.deadline<=now() and saved.detail='Mission deadline reached. Inspect partial results; no new work will start.')
   and saved.deadline>saved.created_at and saved.deadline<=p.deadline
   and saved.result is null and block_event.created_at<saved.deadline
   and not exists(select 1 from jsonb_array_elements(saved.team) member where not exists(
    select 1 from managed_agents a join project_organization_nodes n on n.agent_id=a.id
     where a.id::text=member->>'id' and a.version=(member->>'version')::integer and a.config=member->'config' and not a.archived
      and n.project_id=p.id and n.kind='worker' and n.parent_id::text=coordinator.project_evidence->>'organizationNodeId'
      and n.status='active' and n.deadline>now()))
   and saved_run.kind='research' and saved_run.binding is null and saved_run.outcome is null and saved_run.milestone_index=p.milestone_index
   and saved_run.ordinal=(select max(r.ordinal) from project_runs r where r.project_id=p.id)
   and checkpoint_event.data->>'kind'='research' and checkpoint_event.data->>'objective'=saved.objective
   and checkpoint_event.data->'evidence'=saved.project_evidence
   and (select count(*) from mission_assignments j where j.mission_id=saved.id and j.role='plan')=1
   and exists(select 1 from mission_assignments j join project_worker_admissions admission on admission.assignment_id=j.id
    join project_worker_contracts c on c.id=admission.contract_id
    where j.mission_id=saved.id and j.role='plan' and j.status='completed' and j.attempts>0
     and length(j.result->>'text')>0 and jsonb_array_length(j.result#>'{output,assignments}')>0
     and c.target_assignment=j.id and c.project_id=p.id and admission.fingerprint=project_smart_fingerprint(j)
     and exists(select 1 from mission_calls call where call.job_id=j.id and call.status='completed' and call.actual_tokens is not null))
   and exists(select 1 from project_worker_contracts c join mission_assignments j on j.id=c.target_assignment
    where j.mission_id=saved.id and j.role='work')
   and not exists(select 1 from mission_assignments j where j.mission_id=saved.id and j.status='queued'
    and not exists(select 1 from unnest(j.dependencies) dependency where not exists(select 1 from mission_assignments predecessor
     where predecessor.mission_id=saved.id and predecessor.job_key=dependency and predecessor.status='completed'))
    and not exists(select 1 from project_worker_contracts c where c.target_assignment=j.id))
   and not exists(select 1 from mission_assignments j where j.mission_id=saved.id and (
    j.created_at>block_event.created_at or j.updated_at>block_event.created_at or j.lease is not null or j.lease_until is not null
    or j.role not in ('plan','work','compose','review')
    or j.role='work' and coalesce(j.payload->>'capability','') not in ('analysis','research','writing','repository_review')
    or j.role<>'plan' and (j.status<>'queued' or j.attempts<>0 or j.result is not null
     or exists(select 1 from project_worker_admissions a where a.assignment_id=j.id))
    or not exists(select 1 from project_organization_assignments binding join project_organization_nodes w on w.id=binding.node_id
     join managed_agents a on a.id=w.agent_id where binding.assignment_id=j.id and w.project_id=p.id
      and w.parent_id::text=coordinator.project_evidence->>'organizationNodeId' and w.kind='worker' and w.agent_id=j.agent_id
      and w.deadline>now() and not a.archived and w.status in ('active','accepted')
      and binding.contract_hash=encode(sha256(convert_to(project_canonical(w.acceptance),'UTF8')),'hex'))))
   and not exists(select 1 from project_worker_contracts c join mission_assignments j on j.id=c.target_assignment
    join project_organization_nodes w on w.id=c.worker_id join project_organization_nodes n on n.id=c.manager_id
    join managed_agents a on a.id=w.agent_id where j.mission_id=saved.id and j.role<>'plan' and coalesce((
     c.created_at>block_event.created_at or c.deadline<=block_event.created_at
     or jsonb_typeof(c.contract->'paths') is distinct from 'array' or c.contract->>'capability' is null
     or c.contract->>'deadline' is null or c.contract#>>'{estimate,seconds}' is null
     or c.deadline<> (c.contract->>'deadline')::timestamptz or c.deadline>saved.deadline
     or not exists(select 1 from project_organization_decisions decision
      where decision.assignment_id=c.decision_assignment and decision.project_id=p.id and decision.node_id=c.manager_id
       and decision.created_at<=block_event.created_at and exists(select 1 from jsonb_array_elements(decision.decision) command
        where command->>'action'='authorize_assignment' and command->>'assignmentId'=j.id::text and command->'smart'=c.contract))
     or c.project_id<>p.id or c.manager_id::text<>coordinator.project_evidence->>'organizationNodeId'
     or not exists(select 1 from project_organization_assignments binding where binding.assignment_id=j.id and binding.node_id=c.worker_id) or w.status not in ('active','accepted') or w.deadline<=now() or w.agent_id<>j.agent_id or w.parent_id<>n.id or c.role<>j.role
     or c.agent_version<>a.version or c.scope_hash is distinct from p.approved_hash
     or c.parent_hash<>encode(sha256(convert_to(n.objective,'UTF8')),'hex')
     or not w.tools<@n.tools
     or c.contract->>'instruction'<>j.instruction or not (case when c.role in ('compose','review','revise') then 'analysis'
      when c.contract->>'capability'='writing' then 'analysis' else c.contract->>'capability' end)=any(w.tools)
     or exists(select 1 from jsonb_array_elements_text(c.contract->'paths') path where not exists(
      select 1 from unnest(coalesce((select g.paths from project_organization_scope_grants g where g.node_id=w.id and g.scope_hash=p.approved_hash),w.scope_paths)) prefix
       where path=prefix or right(prefix,1)='/' and starts_with(path,prefix)))
     or (c.contract#>>'{estimate,seconds}')::bigint*c.max_assignments>extract(epoch from least(p.deadline,w.deadline,n.deadline,now()+(c.deadline-block_event.created_at))-now())),true))
   and not exists(select 1 from project_worker_contracts c where c.project_id=p.id and c.created_at>block_event.created_at)
   and not exists(select 1 from project_organization_nodes n where n.project_id=p.id and n.created_at>block_event.created_at)
   and not exists(select 1 from project_organization_contract_changes c where c.project_id=p.id and c.changed_at>block_event.created_at)
   and not exists(select 1 from project_worker_admissions a join mission_assignments j on j.id=a.assignment_id join agent_missions m on m.id=j.mission_id where m.project_id=p.id and a.created_at>block_event.created_at)
   and not exists(select 1 from benchmark_budget_calls c join benchmark_budget_accounts a on a.id=c.account_id where a.developer_project_id=p.id and c.created_at>block_event.created_at)
   and not exists(select 1 from project_organization_decisions d where d.project_id=p.id and d.created_at>block_event.created_at)
   and not exists(select 1 from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id
    where m.project_id=p.id and (c.created_at>block_event.created_at or (c.provider_receipt->>'observedAt')::timestamptz>block_event.created_at))
   and not exists(select 1 from agent_tasks t join mission_assignments j on j.id=t.id where j.mission_id=saved.id)
   and not exists(select 1 from agent_missions m where m.project_id=p.id and m.id<>saved.id and m.status in ('draft','running','awaiting_approval'))
   and not exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id where m.project_id=p.id
    and (j.lease is not null or j.lease_until is not null or j.status in ('running','waiting_external')))
   and not exists(select 1 from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id
    where m.project_id=p.id and (c.status<>'completed' or c.actual_tokens is null or c.organization_exposure_microusd is null))
   and not exists(select 1 from benchmark_budget_calls c join benchmark_budget_accounts a on a.id=c.account_id
    where a.developer_project_id=p.id and (c.state<>'settled' or c.actual_tokens is null
      or not exists(select 1 from benchmark_dollar_exposures e where e.call_id=c.id)))
   and not project_provider_request_pending(p.id)
   and not exists(select 1 from project_events e where e.project_id=p.id and e.event='resume'
    and e.data->>'recovery'='commissioned-research-state-recovery' and e.data->>'checkpointMissionId'=saved.id::text)
   and (select count(*) from agent_missions where project_id=p.id)<p.max_missions
   and (select coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) from agent_missions where project_id=p.id)<p.token_allowance
   and (select coalesce(sum(c.organization_exposure_microusd),0) from mission_calls c join mission_assignments j on j.id=c.job_id
    join agent_missions m on m.id=j.mission_id where m.project_id=p.id)
    +(select coalesce(sum(e.exposure_microusd),0) from benchmark_dollar_exposures e join benchmark_budget_calls c on c.id=e.call_id
      join benchmark_budget_accounts a on a.id=c.account_id where a.developer_project_id=p.id and c.legacy_mission_call_id is null)<grant_row.ceiling_microusd
  ),false) then raise exception 'Authenticated retained research commissioning checkpoint is not eligible for recovery';end if;
  next_deadline:=least(p.deadline,now()+(saved.deadline-block_event.created_at));
  select jsonb_agg(jsonb_build_object('prior',to_jsonb(c),'deadline',least(p.deadline,w.deadline,n.deadline,now()+(c.deadline-block_event.created_at))) order by c.id)
   into recovery_contracts from project_worker_contracts c join mission_assignments j on j.id=c.target_assignment
   join project_organization_nodes w on w.id=c.worker_id join project_organization_nodes n on n.id=c.manager_id
   where j.mission_id=saved.id and j.role<>'plan';
  -- The complete prior rows and replacement deadlines are retained immutably
  -- in the same transaction. No admission, binding, budget or result changes.
  update project_worker_contracts c set deadline=(x->>'deadline')::timestamptz,
   contract=jsonb_set(c.contract,'{deadline}',x->'deadline')
   from jsonb_array_elements(recovery_contracts) x where c.id=(x#>>'{prior,id}')::uuid;
  update agent_missions set status='running',deadline=next_deadline,detail=null,updated_at=now() where id=saved.id;
  update work_projects set status='running',active_mission_id=saved.id,
   detail='Resuming saved research after correction of commissioning; existing authorization, charges and failure history are preserved.',
   updated_at=now() where id=p.id;
  insert into project_events(project_id,event,data) values(p.id,'resume',jsonb_build_object(
   'text',p_text,'previous_status',p.status,'recovery','commissioned-research-state-recovery',
   'checkpointMissionId',saved.id,'sourceMissionId',coordinator.id,'managerId',coordinator.project_evidence->>'organizationNodeId',
   'blockEventId',block_event.id,'authorizationEventId',grant_event.id,'priorMissionDeadline',saved.deadline,
   'missionDeadline',next_deadline,'parentDeadline',p.deadline,'priorCheckpoint',to_jsonb(saved),'priorProject',to_jsonb(p),'recoveryOperationPaidInference',0,'contracts',recovery_contracts,'failureAssignmentId',recovery_job.id,'blockedAt',block_event.created_at));
  select * into strict p from work_projects where id=p.id;
  perform project_publish(p.id,p.detail);return to_jsonb(p);
 end if;
 return null;
end $function$;

COMMIT;

