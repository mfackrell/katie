-- A specification mission rejected atomically before creation has consumed no
-- specification attempt. Resume its existing phase only after verifying the
-- retained independent research and unchanged authenticated owner authority.
DO $patch$
DECLARE definition text; anchor text;
BEGIN
 definition:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
 anchor:=' if p_action=''status'' then return to_jsonb(p);end if;';
 IF (length(definition)-length(replace(definition,anchor,'')))/length(anchor)<>1 THEN
  RAISE EXCEPTION 'Unexpected specification coordination control predecessor';
 END IF;
 EXECUTE replace(definition,anchor,anchor||$resume$
 if p_action='resume' and p.status='failed' and p.phase='specification' then
  declare
   authority project_organization_authority; financial project_events;
   failed_event project_events; research_run project_runs; research agent_missions;
   reviewed mission_assignments; composer mission_assignments; prior_progress text;
  begin
   -- The existing controller holds the state lock and exact actor/chat row.
   select * into authority from project_organization_authority where project_id=p.id;
   select * into financial from project_events where project_id=p.id
    and event='organization_financial_authority' and created_at=authority.created_at order by id limit 1;
   select * into failed_event from project_events where project_id=p.id and event='failed' order by created_at desc,id desc limit 1;
   select * into research_run from project_runs where project_id=p.id and kind='research' order by ordinal desc limit 1;
   select * into research from agent_missions where id=research_run.mission_id;
   select * into reviewed from mission_assignments where mission_id=research.id and role='review'
    and status='completed' and result->>'verdict'='pass' order by updated_at desc,id desc limit 1;
   select * into composer from mission_assignments where mission_id=research.id and role in('compose','revise')
    and status='completed' and result->>'text'=research.result order by updated_at desc,id desc limit 1;
   select md5(jsonb_build_object('phase',p.phase,'milestone',p.milestone_index,'mission',p.active_mission_id,'head',p.verified_sha,
    'completed',(select coalesce(jsonb_agg(jsonb_build_array(j.id,j.result) order by j.id),'[]') from mission_assignments j where j.mission_id=p.active_mission_id and j.status='completed'),
    'external',(select coalesce(jsonb_agg(jsonb_build_array(t.id,t.status,t.external->>'issueNumber',t.external->>'prNumber',t.external->>'runId',t.external->>'headSha') order by t.id),'[]') from agent_tasks t join mission_assignments j on j.id=t.id where j.mission_id=p.active_mission_id)
   )::text) into prior_progress;
   if not coalesce((
    p.organization_version=1 and not project_provider_mode(p.id)
    and p.active_mission_id is null and p.lease is null and p.lease_until is null
    and p.deadline>now() and p.spec is null and p.approval_hash is null and p.approved_hash is null and p.cycles=0
    and p.milestone_index=0 and p.verified_sha is null and p.preview is null
    and p.detail='Project coordination error: Error; Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Assignment lacks appointed execution owner"}'
    and p.impediment->>'kind'='failed' and p.impediment->>'step'='specification' and p.impediment->>'impediment'=p.detail
    and p.error_signature=md5(p.detail) and p.repeated_errors>=2 and p.progress_signature=prior_progress
    and failed_event.data#>>'{cause,detail}'=p.detail and failed_event.data#>>'{cause,impediment,step}'='specification'
    and failed_event.data->>'ownerAgentId'=p.completion_contract->>'ownerAgentId'
    and failed_event.created_at>=reviewed.updated_at
    and authority.autonomous_execution and authority.ceiling_microusd>0 and authority.per_call_microusd>0
    and standalone_authorize_scope(authority.owner_id,p.actor_id,p.chat_id)
    and authority.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
    and financial.data=jsonb_build_object('owner',authority.owner_id,'objectiveHash',authority.objective_hash,
     'ceilingMicrousd',authority.ceiling_microusd,'perCallMicrousd',authority.per_call_microusd,'autonomousExecution',true,
     'terms',jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,'repositoryId',p.repository_id,
      'repository',p.repository_full_name,'deadline',financial.data#>>'{terms,deadline}',
      'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance)))
    and (financial.data#>>'{terms,deadline}')::timestamptz=p.deadline
    and research.project_id=p.id and research.project_kind='research' and research.status='completed' and length(research.result)>0
    and research_run.outcome=jsonb_build_object('result',research.result,'reviewedMissionId',research.id)
    and reviewed.agent_id<>composer.agent_id and composer.id is not null
    and not exists(select 1 from mission_assignments where mission_id=research.id and status<>'completed')
    and exists(select 1 from project_organization_nodes root
     join project_organization_nodes developer on developer.parent_id=root.id and developer.project_id=p.id
     join project_organization_nodes reviewer on reviewer.parent_id=root.id and reviewer.project_id=p.id and reviewer.id<>developer.id
     where root.project_id=p.id and root.kind='project_director' and root.parent_id is null and root.status='active' and root.deadline>now() and root.deadline<=p.deadline
      and developer.kind='worker' and developer.agent_id=composer.agent_id and developer.status in('active','accepted') and developer.deadline>now() and developer.deadline<=p.deadline
      and array['analysis','development']::text[]<@developer.tools
      and reviewer.kind='worker' and reviewer.agent_id=reviewed.agent_id and reviewer.status in('active','accepted') and reviewer.deadline>now() and reviewer.deadline<=p.deadline
      and 'analysis'=any(reviewer.tools) and not 'development'=any(reviewer.tools))
    and (select count(*) from project_organization_nodes where project_id=p.id)=3
    and not exists(select 1 from agent_missions where project_id=p.id and project_kind in('specification','development','assessment'))
    and not exists(select 1 from project_runs where project_id=p.id and kind in('specification','development','assessment'))
    and not exists(select 1 from project_work_packages where project_id=p.id)
    and not exists(select 1 from agent_missions where project_id=p.id and status in('draft','running','awaiting_approval'))
    and not exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id where m.project_id=p.id
     and (j.lease is not null or j.lease_until is not null or j.status in('running','waiting_external')))
    and not exists(select 1 from agent_tasks t join mission_assignments j on j.id=t.id join agent_missions m on m.id=j.mission_id
     where m.project_id=p.id and t.status in('dispatching','submitted'))
    and not project_provider_request_pending(p.id)
    and not exists(select 1 from benchmark_budget_accounts where developer_project_id=p.id)
    and not exists(select 1 from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id
     where m.project_id=p.id and (c.status<>'completed' or c.actual_tokens is null or c.organization_exposure_microusd is null))
    and (select count(*) from agent_missions where project_id=p.id)<p.max_missions
    and (select coalesce(sum(case when c.actual_tokens=0 then 0 else greatest(c.reserved_tokens,c.actual_tokens) end),0)
     from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=p.id)<p.token_allowance
    and (select coalesce(sum(c.organization_exposure_microusd),0) from mission_calls c join mission_assignments j on j.id=c.job_id
     join agent_missions m on m.id=j.mission_id where m.project_id=p.id)<authority.ceiling_microusd
    and not exists(select 1 from project_events e where e.project_id=p.id and e.event='resume'
     and e.data->>'recovery'='unstarted-specification-coordination' and e.data->>'failureEventId'=failed_event.id::text)
   ),false) then raise exception 'Only unchanged authorized research with an unstarted specification and diagnosed owner-assignment failure can resume';end if;
   -- No grants, deadlines, attempts, counters, artifacts or failure history change.
   insert into project_events(project_id,event,data) values(p.id,'resume',jsonb_build_object(
    'text',p_text,'previous_status',p.status,'recovery','unstarted-specification-coordination',
    'failureEventId',failed_event.id,'researchMissionId',research.id,'researchReviewAssignmentId',reviewed.id,
    'authorizationEventId',financial.id,'priorImpediment',p.impediment,'errorSignature',p.error_signature,
    'repeatedErrors',p.repeated_errors,'additionalPaidInference',0));
   update work_projects set status='running',detail='Resuming the unstarted specification with its appointed developer and independent reviewer; prior research, authority and history are preserved.',updated_at=now() where id=p.id;
   select * into strict p from work_projects where id=p.id;
   perform project_publish(p.id,p.detail);return to_jsonb(p);
  end;
 end if;
$resume$);
END $patch$;
