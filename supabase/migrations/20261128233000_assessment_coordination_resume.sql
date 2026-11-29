-- A coordinator defect before the assessment child exists is not a failed
-- assessment attempt. Reuse the authenticated project control and all existing
-- admission gates; retain the exact scope, charges, counters and failure history.
DO $patch$
DECLARE definition text; anchor text;
BEGIN
 definition:=pg_get_functiondef('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)'::regprocedure);
 anchor:='declare p work_projects;begin';
 IF (length(definition)-length(replace(definition,anchor,'')))/length(anchor)<>1 THEN
  RAISE EXCEPTION 'Unexpected project control declaration';
 END IF;
 definition:=replace(definition,anchor,'declare p work_projects; final_run project_runs; development agent_missions; implementation mission_assignments; failure project_events; progress text;begin');
 anchor:=' if p_action=''status'' then return to_jsonb(p);end if;';
 IF (length(definition)-length(replace(definition,anchor,'')))/length(anchor)<>1 THEN
  RAISE EXCEPTION 'Unexpected project control entry';
 END IF;
 EXECUTE replace(definition,anchor,anchor||$resume$
 if p_action='resume' and p.status='failed' then
  -- The outer control already holds the mission-state lock and authenticated
  -- actor/chat project row. No failure string alone is execution authority.
  select * into final_run from project_runs
   where project_id=p.id and kind='development' and outcome->>'head'=p.verified_sha
   order by ordinal desc limit 1;
  select * into development from agent_missions where id=final_run.mission_id;
  select * into implementation from mission_assignments
   where mission_id=development.id and role='development';
  select * into failure from project_events where project_id=p.id and event='failed'
   order by created_at desc,id desc limit 1;
  select md5(jsonb_build_object('phase',p.phase,'milestone',p.milestone_index,'mission',p.active_mission_id,'head',p.verified_sha,
   'completed',(select coalesce(jsonb_agg(jsonb_build_array(j.id,j.result) order by j.id),'[]') from mission_assignments j where j.mission_id=p.active_mission_id and j.status='completed'),
   'external',(select coalesce(jsonb_agg(jsonb_build_array(t.id,t.status,t.external->>'issueNumber',t.external->>'prNumber',t.external->>'runId',t.external->>'headSha') order by t.id),'[]') from agent_tasks t join mission_assignments j on j.id=t.id where j.mission_id=p.active_mission_id)
  )::text) into progress;
  if not coalesce((
   p.phase='assessment' and p.active_mission_id is null and p.lease is null and p.lease_until is null
   and p.deadline>now() and p.approved_hash is not null and p.approved_hash=p.approval_hash
   and jsonb_typeof(p.spec)='object' and jsonb_typeof(p.spec->'finalContract')='object'
   and p.milestone_index=jsonb_array_length(p.spec->'milestones') and p.milestone_index>0
   and p.verified_sha~'^[a-f0-9]{40}$'
   and p.impediment->>'kind'='failed' and p.impediment->>'step'=p.phase
   and p.detail like 'Project coordination error:%' and p.impediment->>'impediment'=p.detail
   and p.error_signature=md5(p.detail) and p.repeated_errors>=2 and p.progress_signature=progress
   and failure.data#>>'{cause,detail}'=p.detail
   and failure.data#>>'{cause,impediment,step}'=p.phase
   and failure.data->>'ownerAgentId'=p.completion_contract->>'ownerAgentId'
   and failure.created_at>=final_run.created_at
   and final_run.ordinal=(select max(r.ordinal) from project_runs r where r.project_id=p.id and r.kind='development')
   and development.project_id=p.id and development.project_kind='development' and development.status='completed'
   and (select count(*) from mission_assignments j where j.mission_id=development.id and j.role='development')=1
   and implementation.status='completed' and final_run.outcome->>'taskId'=implementation.id::text
   and final_run.outcome->'verification'=implementation.result->'verification'
   and final_run.binding->>'projectId'=p.id::text and final_run.binding->>'scopeHash'=p.approved_hash
   and final_run.binding->'contract'=p.spec->'finalContract'
   and final_run.binding->>'contractHash'=encode(sha256(convert_to(project_canonical(final_run.binding->'contract'),'UTF8')),'hex')
   and implementation.result#>>'{verification,observedHeadSha}'=p.verified_sha
   and implementation.result#>>'{verification,testedHeadSha}'=p.verified_sha
   and implementation.result#>>'{verification,reviewedHeadSha}'=p.verified_sha
   and implementation.result#>'{verification,projectAcceptance,passed}'='true'::jsonb
   and implementation.result#>>'{verification,projectAcceptance,projectId}'=p.id::text
   and implementation.result#>>'{verification,projectAcceptance,headSha}'=p.verified_sha
   and implementation.result#>>'{verification,projectAcceptance,contractHash}'=final_run.binding->>'contractHash'
   and jsonb_array_length(implementation.result#>'{verification,projectAcceptance,checks}')=jsonb_array_length(final_run.binding#>'{contract,scenarios}')
   and not exists(select 1 from jsonb_array_elements(implementation.result#>'{verification,projectAcceptance,checks}') with ordinality ck(v,n)
    where ck.v->'passed' is distinct from 'true'::jsonb or ck.v->>'name' is distinct from final_run.binding#>>array['contract','scenarios',(ck.n-1)::text,'name'])
   and p.preview->'immutable'='true'::jsonb and p.preview->>'headSha'=p.verified_sha
   and p.preview#>'{browserAcceptance,passed}'='true'::jsonb
   and p.preview#>>'{browserAcceptance,projectId}'=p.id::text
   and p.preview#>>'{browserAcceptance,headSha}'=p.verified_sha
   and p.preview#>>'{browserAcceptance,deploymentId}'=p.preview->>'deploymentId'
   and p.preview#>>'{browserAcceptance,statusId}'=p.preview->>'statusId'
   and p.preview#>>'{browserAcceptance,url}'=p.preview->>'url'
   and p.preview#>>'{browserAcceptance,contractHash}'=encode(sha256(convert_to(project_canonical(p.spec->'finalContract'),'UTF8')),'hex')
   and jsonb_array_length(p.preview#>'{browserAcceptance,checks}')=jsonb_array_length(p.spec#>'{finalContract,scenarios}')
   and not exists(select 1 from jsonb_array_elements(p.preview#>'{browserAcceptance,checks}') with ordinality ck(v,n)
    where ck.v->'passed' is distinct from 'true'::jsonb or ck.v->>'name' is distinct from p.spec#>>array['finalContract','scenarios',(ck.n-1)::text,'name'])
   -- A failed/superseded reviewer remains an attempted assessment even if a
   -- later preview update cleared the active pointer. Never purchase it again.
   and not exists(select 1 from project_runs r where r.project_id=p.id and r.kind='assessment' and r.ordinal>final_run.ordinal)
   and not exists(select 1 from agent_missions m where m.project_id=p.id and m.project_kind='assessment'
    and (m.created_at>=final_run.created_at or m.project_evidence->>'approvedScopeHash'=p.approved_hash
     and m.project_evidence#>>'{finalIntegratedEvidence,head}'=p.verified_sha))
   and not exists(select 1 from agent_missions m where m.project_id=p.id and m.status in('draft','running','awaiting_approval'))
   and not exists(select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id
    where m.project_id=p.id and (j.lease is not null or j.lease_until is not null))
   and not exists(select 1 from agent_tasks t join mission_assignments j on j.id=t.id join agent_missions m on m.id=j.mission_id
    where m.project_id=p.id and t.status in('dispatching','submitted'))
   and not project_provider_request_pending(p.id)
   and (select count(*) from agent_missions where project_id=p.id)<p.max_missions
   and (select coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) from agent_missions where project_id=p.id)<p.token_allowance
  ),false) then raise exception 'Only an unstarted assessment with unchanged approved evidence and diagnosed coordinator failure can resume';end if;
  -- No attempt, counter, error signature, proof or grant is reset. Existing
  -- provider checkpoint authority must still be live after this status change;
  -- any failure rolls back the entire control operation.
  update work_projects set status='running',
   detail='Resuming the unstarted assessment after correction of its recorded coordinator defect; existing scope, history and allowances are unchanged.',
   updated_at=now() where id=p.id;
  if project_org_package_execution_required(p.id) then
   if not project_org_package_checkpoint_live(p.id) then raise exception 'Existing assessment checkpoint authority is unavailable';end if;
  elsif project_provider_mode(p.id) then
   raise exception 'Provider-managed assessment recovery requires existing checkpoint authority';
  elsif not exists(select 1 from agent_tasks t where t.id=implementation.id
   and t.status='ready' and t.kind='development' and t.agent_id=implementation.agent_id
   and t.repository_id=development.repository_id and development.repository_id=p.repository_id
   and t.repository_full_name=p.repository_full_name
   and t.initial_input=implementation.payload->>'development_input' and t.input=t.initial_input
   and exists(select 1 from jsonb_array_elements(development.team) member
    where member->>'id'=implementation.agent_id::text and member->'config'=t.snapshot
     and (member->>'version')::integer=t.definition_version)
   and exists(select 1 from managed_agents a where a.id=implementation.agent_id and a.actor_id=t.actor_id)
   and exists(select 1 from chats ch where ch.id=t.chat_id and ch.actor_id=t.actor_id)
   and t.external->'receipt'=implementation.result#>'{external,receipt}'
   and t.external#>>'{receipt,outcome}'='READY'
   and t.external#>>'{receipt,repository}'=t.repository_full_name
   and t.external#>>'{receipt,issue_number}'=t.external->>'issueNumber'
   and t.external#>>'{receipt,run_id}'~'^[1-9][0-9]*$'
   and t.external#>>'{receipt,tested_head_sha}'=p.verified_sha
   and t.external#>>'{receipt,reviewed_head_sha}'=p.verified_sha
   and t.external#>'{receipt,projectAcceptance}'=implementation.result#>'{verification,projectAcceptance}'
   and t.external#>>'{receipt,checks,build}'='success'
   and ((t.external#>>'{receipt,checks,repair}'='skipped'
     and t.external#>>'{receipt,checks,test}'='true' and t.external#>>'{receipt,checks,review}'='pass'
     and t.external#>>'{receipt,checks,retest}' in('','skipped') and t.external#>>'{receipt,checks,final_review}' in('','skipped'))
    or (t.external#>>'{receipt,checks,repair}'='success'
     and t.external#>>'{receipt,checks,retest}'='true' and t.external#>>'{receipt,checks,final_review}'='pass'))
  ) then
   raise exception 'Existing independently reviewed native source is unavailable';
  end if;
  insert into project_events(project_id,event,data) values(p.id,'resume',jsonb_build_object(
   'text',p_text,'approval_hash',p.approved_hash,'previous_status','failed',
   'recovery','unstarted-assessment-coordination','failureEventId',failure.id,
   'developmentMissionId',development.id,'taskId',implementation.id,'verifiedHead',p.verified_sha,
   'priorImpediment',p.impediment,'errorSignature',p.error_signature,'repeatedErrors',p.repeated_errors,
   'additionalPaidInference',0));
  select * into strict p from work_projects where id=p.id;
  perform project_publish(p.id,p.detail);
  return to_jsonb(p);
 end if;
$resume$);
END $patch$;
