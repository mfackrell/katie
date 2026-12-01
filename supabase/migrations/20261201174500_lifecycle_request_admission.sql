BEGIN;
-- Retain measured local admission failures across read-only lifecycle roles.
create or replace function public.project_worker_request_correction(p_target uuid)
returns jsonb language plpgsql security definer set search_path to public,pg_temp as $fn$
declare j mission_assignments;m agent_missions;c project_worker_contracts;
 charged bigint;requested bigint;remaining bigint;proposal bigint;
begin
 select * into j from mission_assignments where id=p_target;
 select * into m from agent_missions where id=j.mission_id;
 select contract.* into c from project_worker_contracts contract
  join project_worker_admissions admission on admission.contract_id=contract.id
  where admission.assignment_id=j.id and contract.target_assignment=j.id
   and admission.fingerprint=project_smart_fingerprint(j);
 if not coalesce((j.status='failed' and j.role in ('plan','work','compose','review','revise') and j.lease is null and j.lease_until is null
  and j.attempts>0 and m.project_kind in ('research','specification','assessment') and c.project_id=m.project_id
  and not project_provider_mode(m.project_id)
  and (j.role='work' and m.project_kind='research' and c.contract->>'capability'='research'
   or j.role in ('plan','compose','review','revise') and c.contract->>'capability' in ('analysis','writing'))
  and c.package_id is null and c.work_id is null and c.max_assignments=1
  and c.deadline>now() and c.contract->>'instruction'=j.instruction
  and not j.payload ?| array['development_input','reviewModelCheckpoint']
  and j.detail='No eligible model request fits the remaining mission allowance. Saved work and all usage are preserved.'
  and j.result->>'detail'=j.detail and j.result->'admissionDenied'='true'::jsonb
  and j.result->'diagnostic'=jsonb_build_object('stage',j.role,'errorType','MissionModelFailure','acceptedIssue',false)
  and not j.result ?| array['text','partialText','output','rejectedDeliverableResponse','providerOutcomeUnresolved']
  and jsonb_typeof(j.result->'requestedTokens')='number' and j.result->>'requestedTokens'~'^[1-9][0-9]{0,8}$'
  and jsonb_typeof(j.result->'remainingTokens')='number' and j.result->>'remainingTokens'~'^[0-9]{1,9}$'
  and jsonb_typeof(j.result->'attemptedModels')='array'
  and jsonb_array_length(j.result->'attemptedModels')>0
  and not exists(select 1 from agent_tasks where id=j.id)
  and not exists(select 1 from benchmark_budget_accounts where developer_task_id=j.id)
  and exists(select 1 from mission_calls where job_id=j.id)
  and not exists(select 1 from mission_calls mc where mc.job_id=j.id and coalesce((
   mc.status<>'completed' or mc.actual_tokens is null or mc.organization_exposure_microusd is null
   or mc.provider_receipt->>'version'<>'1'
   or mc.provider_receipt#>>'{receipt,operation}'<>'routing'
   or length(mc.provider_receipt#>>'{receipt,id}')=0
   or mc.model is distinct from (mc.provider_receipt#>>'{receipt,provider}')||':'||(mc.provider_receipt#>>'{receipt,model}')
   or mc.actual_tokens::text is distinct from mc.provider_receipt#>>'{receipt,usage,total_tokens}'
   or mc.created_at>j.updated_at
  ),true))
 ),false) then return null;end if;
 select coalesce(sum(greatest(mc.reserved_tokens,coalesce(mc.actual_tokens,0))),0) into charged
  from mission_calls mc join project_worker_admissions a on a.assignment_id=mc.job_id where a.contract_id=c.id;
 requested:=(j.result->>'requestedTokens')::bigint;remaining:=(j.result->>'remainingTokens')::bigint;
 if requested<=remaining or remaining<>c.token_limit-charged
  or j.result->>'admissionReason' is distinct from format('Model request requires %s reserved tokens; %s remain in the authorized allowance.',requested,remaining)
 then return null;end if;
 -- Keep all charged routing usage and reserve the observed routing allowance
 -- for the retry as well as the request that was refused. Existing allocation
 -- and deadline checks independently govern the actual amendment.
 proposal:=c.token_limit+requested-remaining+charged;
 return jsonb_build_object('assignmentId',j.id,'workerId',c.worker_id,'contractId',c.id,
  'expectedContractHash',encode(sha256(convert_to(project_canonical(c.contract),'UTF8')),'hex'),
  'resources',jsonb_build_object('tokens',proposal,'estimatedTokens',greatest(requested,(c.contract#>>'{estimate,tokens}')::bigint),'deadline',c.contract->>'deadline'));
end $fn$;
revoke all on function public.project_worker_request_correction(uuid) from public,anon,authenticated;
grant execute on function public.project_worker_request_correction(uuid) to service_role;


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
    and (p_role='work' or project_worker_request_correction(target.id) is not null) and target.status='failed' and target.lease is null and target.lease_until is null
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

CREATE OR REPLACE FUNCTION public.recover_mission_credit_failure(p_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare p work_projects; m agent_missions; j mission_assignments; charged bigint;
 c benchmark_full_continuations; provider text; evidence jsonb;
 coordinator agent_missions; authority project_organization_authority; local_admission boolean:=false;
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

 -- Older runtimes mislabeled the native SMART rejection as a provider outage.
 -- Reuse the existing one-shot resume only when every charged call proves
 -- routing, with no execution, partial output or unresolved provider outcome.
 local_admission:=coalesce((p.organization_version=1
  and j.role in ('plan','work','compose','review','revise')
  and j.detail='Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"SMART cumulative token authority exhausted"}'
  and j.result->>'detail'=j.detail and j.result->'providerFailure'='true'::jsonb
  and j.result->'diagnostic'=jsonb_build_object('stage',j.role,'errorType','MissionModelFailure','acceptedIssue',false)
  and not j.result ?| array['text','partialText','output','rejectedDeliverableResponse','providerOutcomeUnresolved','providerAvailabilityRecovery']
  and exists(select 1 from mission_calls where job_id=j.id)
  and not exists(select 1 from mission_calls mc where mc.job_id=j.id and coalesce((
   mc.status<>'completed' or mc.actual_tokens is null or mc.organization_exposure_microusd is null
   or mc.provider_receipt->>'version'<>'1'
   or mc.provider_receipt#>>'{receipt,operation}'<>'routing'
   or length(mc.provider_receipt#>>'{receipt,id}')=0
   or mc.model is distinct from (mc.provider_receipt#>>'{receipt,provider}')||':'||(mc.provider_receipt#>>'{receipt,model}')
   or mc.actual_tokens::text is distinct from mc.provider_receipt#>>'{receipt,usage,total_tokens}'
   or mc.created_at>j.updated_at
  ),true))
 ),false);
 if not local_admission and p.organization_version=1 and j.result->>'providerFailure'='true' then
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
 if not local_admission then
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
 end if;
 select coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) into charged from agent_missions where project_id=p.id;
 if p.token_allowance-charged<8000 then return false;end if;
 insert into project_events(project_id,event,data) values(p.id,'mission_provider_availability_recovered',
  jsonb_build_object('jobId',j.id,'missionId',m.id,'chargedTokens',charged,'priorDetail',j.detail,'priorResult',j.result,'priorAttempts',j.attempts,'continuationId',c.id,'availabilityVerified',false,'localAdmissionRecovery',local_admission,'priorActiveMissionId',p.active_mission_id,'retainedManagerMissionId',coordinator.id));
 update mission_assignments set status='queued',lease=null,lease_until=null,available_at=now(),
  result=coalesce(result,'{}'::jsonb)||jsonb_build_object('providerAvailabilityRecovery',true),
  detail=case when local_admission then 'Local SMART request was refused before execution; rechecking the retained assignment under unchanged authority.' else 'Provider cooldown expired; rechecking availability through the original authorized mission and ledger.' end,updated_at=now() where id=j.id;
 update agent_missions set status='running',detail=case when local_admission then 'Rechecking local admission on the same bounded assignment.' else 'Rechecking provider availability on the same bounded assignment.' end,updated_at=now() where id=m.id;
 update work_projects set status='running',active_mission_id=m.id,lease=null,lease_until=null,
  failures=case when organization_version=1 then failures else 0 end,
  detail=case when local_admission then 'Resuming retained local admission after correction; budgets and provider accounting remain enforced.' else 'Resuming saved assignment after provider cooldown; model policy and accounting remain enforced.' end,updated_at=now() where id=p.id;
 perform project_publish(p.id,case when local_admission then 'Saved assignment queued to measure its request within existing authorization.' else 'Saved assignment queued to verify provider availability within existing authorization.' end);
 return true;
end $function$
;
revoke all on function public.recover_mission_credit_failure(uuid) from public,anon,authenticated;
grant execute on function public.recover_mission_credit_failure(uuid) to service_role;


COMMIT;
