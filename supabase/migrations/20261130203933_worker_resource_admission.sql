BEGIN;
-- Resource corrections use the existing lease-bound commissioning command.
-- No new execution rail or owner budget is created.
create trigger project_worker_resource_amendment_immutable before update or delete on public.project_events
 for each row when (old.event='worker_resource_amended') execute function public.project_org_change_immutable();
DO $patch$
DECLARE body text;anchor text;
BEGIN
 body:=pg_get_functiondef('public.project_smart_contract(uuid,uuid,uuid,text,jsonb,uuid,uuid,uuid)'::regprocedure);
 anchor:='existing project_worker_contracts; budget bigint;';
 IF strpos(body,anchor)=0 THEN RAISE EXCEPTION 'Unexpected SMART declarations';END IF;
 body:=replace(body,anchor,'existing project_worker_contracts; amendment boolean:=false; expected_hash text; target mission_assignments; target_mission agent_missions; budget bigint;');
 anchor:=' if existing.id is not null then';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected SMART replay boundary';END IF;
 body:=replace(body,anchor,$amend$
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
    and target.detail in ('Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Verified authorized management model and pricing required"}',
     'Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"SMART cumulative token authority exhausted"}')
    and target.result->>'detail'=target.detail),false) then raise exception 'Resource amendment requires unchanged unexecuted assignment and exact prior contract';end if;
  end if;
  if target_mission.project_id is distinct from p.id or target_mission.project_kind not in ('research','specification','assessment')
   or target_mission.project_kind is distinct from p.phase
   or target_mission.status not in ('running','blocked')
   or not exists(select 1 from agent_missions manager where manager.id=p.active_mission_id and manager.project_kind='management'
    and manager.project_evidence->>'previousMissionId'=target_mission.id::text)
   or exists(select 1 from mission_calls where job_id=target.id)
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
   or (c->>'tokens')::bigint+coalesce((select sum(token_limit) from project_worker_contracts where worker_id=w.id and id<>existing.id),0)>least(w.token_limit,project_org_remaining_tokens(w.id))
   or (c->>'capability'='research' and (c->>'tokens')::bigint<=11000)
  then raise exception 'Resource amendment exceeds existing authority or has execution evidence';end if;
  amendment:=true;
 end if;
$amend$||anchor);
 body:=replace(body,'or existing.contract is distinct from c','or (not amendment and existing.contract is distinct from c)');
 body:=replace(body,'or a.archived or w.deadline<=now() or existing.deadline<=now()','or a.archived or w.deadline<=now() or (not amendment and existing.deadline<=now())');
 anchor:='  return existing.id;';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected SMART replay return';END IF;
 body:=replace(body,anchor,$save$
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
$save$||anchor);
 EXECUTE body;

 -- Keep the decision's exact SMART contract equal to the saved contract.
 -- The expected prior hash is command metadata, not an authority field.
 body:=pg_get_functiondef('public.project_org_decide_hierarchy(uuid,uuid,jsonb)'::regprocedure);
 anchor:=' elsif c->>''action''=''authorize_assignment'' then';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected assignment command boundary';END IF;
 body:=replace(body,anchor,anchor||E'\n if (c->''smart'') ? ''previousContractHash'' or c ? ''expectedContractHash'' and coalesce(c->>''expectedContractHash'','''')!~''^[a-f0-9]{64}$'' then raise exception ''Resource amendment requires exact prior contract hash on the command'';end if;');
 anchor:='c->''smart'',null,null,(c->>''assignmentId'')::uuid';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected assignment commissioning call';END IF;
 body:=replace(body,anchor,'(c->''smart'') || case when c ? ''expectedContractHash'' then jsonb_build_object(''previousContractHash'',c->>''expectedContractHash'') else ''{}''::jsonb end,null,null,(c->>''assignmentId'')::uuid');
 EXECUTE body;

 -- Capacity reporting already authenticates the live lease and active project.
 -- Bound its answer by the admitted worker contract, using the same cumulative
 -- ledger as project_smart_admit. The subsequent reservation remains atomic.
 body:=pg_get_functiondef('public.mission_call_capacity(uuid,uuid)'::regprocedure);
 anchor:=' return jsonb_build_object(''authorized'',true,';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected capacity return';END IF;
 body:=replace(body,anchor,$capacity$
 if exists(select 1 from work_projects p where p.id=m.project_id and p.organization_version=1) and m.project_kind<>'management' then
  select least(remaining,c.token_limit-coalesce((select sum(greatest(mc.reserved_tokens,coalesce(mc.actual_tokens,0)))
    from mission_calls mc join project_worker_admissions a on a.assignment_id=mc.job_id where a.contract_id=c.id),0)
   -coalesce((select sum(greatest(bc.reserved_tokens,coalesce(bc.actual_tokens,0))) from benchmark_budget_calls bc
    join benchmark_budget_accounts ba on ba.id=bc.account_id join project_worker_admissions a on a.assignment_id=ba.developer_task_id
    where a.contract_id=c.id and bc.legacy_mission_call_id is null),0)) into remaining
  from project_worker_admissions admission join project_worker_contracts c on c.id=admission.contract_id
  where admission.assignment_id=j.id;
  remaining:=coalesce(remaining,0);
 end if;
$capacity$||anchor);
 EXECUTE body;
END $patch$;
create unique index project_research_resource_one_resume on public.project_events(project_id,(data->>'checkpointMissionId'))
 where event='resume' and data->>'recovery'='commissioned-research-resource-recovery';
create trigger project_research_resource_resume_immutable before update or delete on public.project_events
 for each row when (old.event='resume' and old.data->>'recovery'='commissioned-research-resource-recovery')
 execute function public.project_org_change_immutable();
DO $patch$
DECLARE body text;anchor text;
BEGIN
 body:=pg_get_functiondef('public.project_recover_commissioned_research(uuid,uuid,uuid,text)'::regprocedure);
 anchor:=' select * into strict p from work_projects where id=p_id and actor_id=p_actor and chat_id=p_chat for update;';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected retained recovery boundary';END IF;
 body:=replace(body,anchor,anchor||$recovery$
 if p.status='blocked' and p.phase='research' and exists(select 1 from agent_missions m join mission_assignments j on j.mission_id=m.id
  where m.id=p.active_mission_id and m.project_kind='management' and m.status='blocked'
   and j.detail='Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Escalation outside reporting line"}') then
  select * into coordinator from agent_missions where id=p.active_mission_id;
  select * into saved from agent_missions where id::text=coordinator.project_evidence->>'previousMissionId';
  select * into grant_row from project_organization_authority where project_id=p.id;
  select * into grant_event from project_events where project_id=p.id and event='organization_financial_authority' and created_at=grant_row.created_at;
  select * into block_event from project_events where project_id=p.id and event='block' order by created_at desc,id desc limit 1;
  select * into recovery_job from mission_assignments where mission_id=saved.id and status='failed';
  if not coalesce((p.organization_version=1 and not project_provider_mode(p.id) and p.deadline>now()
   and p.lease is null and p.lease_until is null and p.cycles=0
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
   and p.detail='Project management cannot achieve its objective within bounded retry authority'
   and block_event.data->>'detail'=p.detail and block_event.created_at>=coordinator.created_at
   and saved.project_id=p.id and saved.project_kind='research' and saved.status='blocked'
   and saved.detail=recovery_job.detail and recovery_job.role='work' and recovery_job.attempts=1
   and recovery_job.detail='Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Verified authorized management model and pricing required"}'
   and recovery_job.result->>'detail'=recovery_job.detail
   and recovery_job.updated_at<coordinator.created_at
   and (select count(*) from mission_assignments where mission_id=saved.id and status='failed')=1
   and exists(select 1 from project_worker_contracts c join project_worker_admissions a on a.contract_id=c.id
    where a.assignment_id=recovery_job.id and c.target_assignment=recovery_job.id and c.project_id=p.id
     and c.contract->>'capability'='research' and c.token_limit<=11000
     and a.fingerprint=project_smart_fingerprint(recovery_job)
     and c.manager_id::text=coordinator.project_evidence->>'organizationNodeId')
   and exists(select 1 from project_organization_nodes n where n.id::text=coordinator.project_evidence->>'organizationNodeId'
    and n.project_id=p.id and n.kind='project_director' and n.parent_id is null and n.status='active' and n.deadline>now())
   and exists(select 1 from mission_assignments j where j.mission_id=saved.id and j.role='plan' and j.status='completed' and length(j.result->>'text')>0
    and exists(select 1 from mission_calls c where c.job_id=j.id and c.status='completed' and c.actual_tokens>0))
   and not exists(select 1 from mission_calls where job_id=recovery_job.id)
   and not exists(select 1 from agent_tasks where id=recovery_job.id)
   and not exists(select 1 from project_events e where e.project_id=p.id and e.event in ('pause','stop','resume') and e.created_at>block_event.created_at)
   and not exists(select 1 from project_events e where e.project_id=p.id and e.event='resume' and e.data->>'recovery'='commissioned-research-resource-recovery' and e.data->>'checkpointMissionId'=saved.id::text)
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
   'recovery','commissioned-research-resource-recovery','checkpointMissionId',saved.id,'sourceMissionId',coordinator.id,
   'failureAssignmentId',recovery_job.id,'blockEventId',block_event.id,'authorizationEventId',grant_event.id,
   'priorProject',to_jsonb(p),'priorCheckpoint',to_jsonb(saved),'additionalPaidInference',0));
  select * into strict p from work_projects where id=p.id;perform project_publish(p.id,p.detail);return to_jsonb(p);
 end if;
$recovery$);
 EXECUTE body;
END $patch$;
COMMIT;
