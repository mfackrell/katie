-- Synthetic scenario rows for tests/negative-outcomes-lifecycle-postgres.test.mjs. Every value is invented here.
-- An approved organization project in its final assessment: the verified head on its preview, one accepted
-- package that carries that head, the development run, decision and contracts that produced it, and either the
-- direct shape (a Project Director with two workers) or a hierarchy (a Project Director, one manager, two workers).
create or replace function public.fixture_negative_outcome_project(p_shape text, p_covered boolean)
 returns jsonb language plpgsql set search_path to 'public','pg_temp' as $function$
declare
 ids jsonb; p uuid:=gen_random_uuid(); owner uuid:=gen_random_uuid(); actor uuid:=gen_random_uuid(); chat uuid:=gen_random_uuid();
 agent_actor uuid:=gen_random_uuid(); repo uuid:=gen_random_uuid();
 director_agent uuid:=gen_random_uuid(); manager_agent uuid:=gen_random_uuid(); developer_agent uuid:=gen_random_uuid(); reviewer_agent uuid:=gen_random_uuid();
 root uuid:=gen_random_uuid(); manager uuid; developer uuid:=gen_random_uuid(); reviewer uuid:=gen_random_uuid();
 package uuid:=gen_random_uuid(); dev_mission uuid:=gen_random_uuid(); dev_job uuid:=gen_random_uuid();
 decision_mission uuid:=gen_random_uuid(); decision_job uuid:=gen_random_uuid();
 scope text:=encode(sha256('fixture approved scope'::bytea),'hex'); head text:=repeat('ab',20); base text:=repeat('12',20);
 final_contract jsonb:=jsonb_build_object('path','/demo','scenarios',jsonb_build_array(
  jsonb_build_object('name','The board fits a narrow screen','steps',jsonb_build_array(jsonb_build_object('action','expectVisible','selector','#board'))),
  jsonb_build_object('name','Moves alternate','steps',jsonb_build_array(jsonb_build_object('action','click','selector','#cell-0')))));
 contract_hash text; project_acceptance jsonb; receipt jsonb; package_contract jsonb; package_hash text; acceptance jsonb; dev_result jsonb; checks jsonb;
 config jsonb; objective text:='Build a small browser game that fits a narrow screen.'; manager_objective text;
 node_deadline timestamptz:=now()+interval '10 hours'; contract_deadline timestamptz:=now()+interval '6 hours';
begin
 contract_hash:=encode(sha256(convert_to(project_canonical(final_contract),'UTF8')),'hex');
 acceptance:=jsonb_build_array('The board fits a 390px wide screen','Moves alternate between the players');
 package_contract:=jsonb_build_object('milestone',jsonb_build_object('index',0,'contract',final_contract),'acceptance',acceptance,
  'objective','Implement the approved game','deliverable','The approved game on the preview');
 package_hash:=encode(sha256(convert_to(project_canonical(package_contract),'UTF8')),'hex');
 manager:=case when p_shape='direct' then root else gen_random_uuid() end;
 manager_objective:=case when p_shape='direct' then objective else 'Deliver the approved game' end;

 insert into actors(id,name,system_prompt) values(actor,'Fixture owner assistant','Fixture assistant.');
 insert into standalone_owner_bindings(owner_id,actor_id,chat_id) values(owner,actor,chat);
 insert into repo_sync_runs(id,repository_full_name,before_sha,after_sha,commit_sha,commit_index,status) values(repo,'example/demo-game',base,head,head,0,'completed');
 for config in select jsonb_build_object('name',n,'instructions','Fixture agent '||n||'.','research',false,'attachments',false,
   'development',d,'maxActiveTasks',2,'maxInputChars',16000,'reviewMode','adaptive') from (values('Director',false),('Manager',false),('Developer',true),('Reviewer',false)) v(n,d) loop
  agent_actor:=gen_random_uuid();
  insert into actors(id,name,system_prompt) values(agent_actor,'Fixture '||(config->>'name'),'Fixture agent.');
  insert into managed_agents(id,actor_id,config) values(case config->>'name' when 'Director' then director_agent when 'Manager' then manager_agent
   when 'Developer' then developer_agent else reviewer_agent end,agent_actor,config);
 end loop;

 insert into work_projects(id,request_id,actor_id,chat_id,objective,clarifications,repository_id,team,status,phase,repository_full_name,spec,
  approval_hash,approved_hash,baseline_sha,verified_sha,preview,milestone_index,cycles,max_cycles,max_missions,token_allowance,active_mission_id,
  deadline,organization_version,budget_authorization_source)
 values(p,'fixture-request-'||p,actor,chat,objective,'',repo,array[director_agent,developer_agent,reviewer_agent],'running','assessment','example/demo-game',
  jsonb_build_object('milestones',jsonb_build_array(jsonb_build_object('title','The whole game','contract',final_contract)),'finalContract',final_contract),
  scope,scope,base,head,jsonb_build_object('url','https://demo.example.test','headSha',head,'statusId','1001','immutable',true,'deploymentId','2002',
   'browserAcceptance',jsonb_build_object('passed',true)),
  1,1,8,64,600000,null,now()+interval '12 hours',1,'user_approved');
 insert into project_organization_authority(project_id,owner_id,objective_hash,ceiling_microusd,per_call_microusd,autonomous_execution)
  values(p,owner,encode(sha256(convert_to(objective||'','UTF8')),'hex'),50000000,5000000,true);
 if p_covered then
  insert into developer_standing_authorizations(owner_id,project_id,directive,source) values(owner,p,'Proceed with the approved project without waiting for me.','fixture');
 end if;

 insert into project_organization_nodes(id,project_id,parent_id,agent_id,kind,area,name,objective,acceptance,tools,token_limit,deadline,depth,decision_needed,status,management_level)
  values(root,p,null,director_agent,'project_director','general','Project Director',objective,jsonb_build_array('The approved game is delivered'),
   array['manage','analysis','research','development','repository_review'],6000000,node_deadline,0,false,'active','project_director');
 if p_shape<>'direct' then
  insert into project_organization_nodes(id,project_id,parent_id,agent_id,kind,area,name,objective,acceptance,tools,token_limit,deadline,depth,decision_needed,status,management_level)
   values(manager,p,root,manager_agent,'manager','implementation','Delivery Manager',manager_objective,jsonb_build_array('The package is accepted'),
    array['manage','analysis','development','repository_review'],3000000,node_deadline,1,false,'active','functional_director');
 end if;
 insert into project_organization_nodes(id,project_id,parent_id,agent_id,kind,area,name,objective,acceptance,tools,token_limit,deadline,depth,decision_needed,status,management_level)
  values(developer,p,manager,developer_agent,'worker','implementation','Developer','Implement the approved game',jsonb_build_array('The game passes its contract'),
    array['development','analysis','research','repository_review'],1000000,node_deadline,case when p_shape='direct' then 1 else 2 end,false,'active','worker'),
   (reviewer,p,manager,reviewer_agent,'worker','independent_qa','Reviewer','Review the approved game',jsonb_build_array('The review is independent'),
    array['analysis','research','repository_review'],1000000,node_deadline,case when p_shape='direct' then 1 else 2 end,false,'active','worker');

 insert into project_organization_plans(node_id,objective_hash,purpose,direction,outcomes,milestones,organizations)
  values(root,encode(sha256(convert_to(objective||'','UTF8')),'hex'),'Deliver the approved game','One accepted package covers the whole game',
   jsonb_build_array(jsonb_build_object('criterion','The approved game is delivered','verification','The final assessment passes')),
   jsonb_build_array(jsonb_build_object('objective','The whole game')),
   case when p_shape='direct' then '[]'::jsonb else jsonb_build_array('implementation') end);

 -- The accepted package and the development run that produced the verified head.
 checks:=(select jsonb_agg(jsonb_build_object('criterion',c,'passed',true,'assignmentId',dev_job,'evaluation','Observed on the preview.')) from jsonb_array_elements_text(acceptance) c);
 project_acceptance:=jsonb_build_object('passed',true,'projectId',p,'headSha',head,'contractHash',contract_hash,
  'checks',jsonb_build_array(jsonb_build_object('name','The board fits a narrow screen','passed',true),jsonb_build_object('name','Moves alternate','passed',true)));
 -- The native development receipt of the package's implementation.
 receipt:=jsonb_build_object('version',1,'outcome','READY','repository','example/demo-game','issue_number',7,'run_id',4242,
  'pr_url','https://github.com/example/demo-game/pull/8','tested_head_sha',head,'reviewed_head_sha',head,'projectAcceptance',project_acceptance,
  'checks',jsonb_build_object('build','success','repair','skipped','test','true','review','pass','retest','skipped','final_review','skipped'));
 dev_result:=jsonb_build_object('verification',jsonb_build_object('testedHeadSha',head,'observedHeadSha',head,'reviewedHeadSha',head,
  'projectAcceptance',project_acceptance,'pullRequest','https://github.com/example/demo-game/pull/8','draft',true,
  'packageDelta',jsonb_build_object('baseSha',base,'headSha',head,'changedFiles',jsonb_build_array(jsonb_build_object('path','app/demo/page.tsx')))),
  'external',jsonb_build_object('receipt',receipt));
 insert into agent_missions(id,objective,team,status,token_allowance,deadline,repository_id,project_id,project_kind,project_evidence,created_at)
  values(decision_mission,'Decide the package',jsonb_build_array((select to_jsonb(a) from managed_agents a where a.id=case when p_shape='direct' then director_agent else manager_agent end)),
   'completed',60000,now()-interval '2 hours',null,p,'management',jsonb_build_object('organizationNodeId',manager),now()-interval '3 hours'),
  (dev_mission,'Implement the package',jsonb_build_array((select to_jsonb(a) from managed_agents a where a.id=developer_agent)),
   'completed',60000,now()-interval '3 hours',repo,p,'development',jsonb_build_object('organizationNodeId',developer,'packageId',package),now()-interval '4 hours');
 insert into mission_assignments(id,mission_id,job_key,role,agent_id,instruction,payload,status,attempts,result,detail,created_at)
  values(dev_job,dev_mission,'development','development',developer_agent,'Implement the approved package.',
    jsonb_build_object('development_input','Implement the approved package within app/demo/.'),'completed',1,dev_result,'Implemented',now()-interval '4 hours'),
   (decision_job,decision_mission,'plan','work',case when p_shape='direct' then director_agent else manager_agent end,'Make bounded management decisions. Delegate all technical execution.',
    '{}','completed',1,jsonb_build_object('output','Accepted the package'),'Decided',now()-interval '3 hours');
 insert into agent_tasks(id,agent_id,actor_id,chat_id,snapshot,definition_version,kind,initial_input,input,repository_id,repository_full_name,request_id,status,external,created_at)
  select dev_job,a.id,a.actor_id,gen_random_uuid(),a.config,a.version,'development','Implement the approved package within app/demo/.',
   'Implement the approved package within app/demo/.',repo,'example/demo-game','fixture-task-'||dev_job,'ready',
   jsonb_build_object('receipt',receipt,'issueNumber',7,'prUrl','https://github.com/example/demo-game/pull/8'),now()-interval '4 hours'
  from managed_agents a where a.id=developer_agent;
 insert into project_organization_assignments(assignment_id,node_id,contract_hash) values(decision_job,manager,package_hash);
 insert into project_work_packages(id,project_id,manager_id,worker_id,writer_id,reviewer_id,milestone_index,scope_hash,contract,contract_hash,paths,
  token_limit,ceiling_microusd,deadline,max_attempts,status,evidence,commissioned_by,created_at)
  values(package,p,manager,developer,developer,reviewer,0,scope,package_contract,package_hash,array['app/demo/'],2000000,40000000,node_deadline,3,'accepted',
   jsonb_build_object('assignmentId',dev_job,'result',dev_result,'checks',checks,'head',head,'decisionAssignment',decision_job,'contractHash',package_hash),
   decision_job,now()-interval '5 hours');
 insert into project_work_package_attempts(package_id,attempt,mission_id,base_sha) values(package,1,dev_mission,base);
 insert into project_organization_decisions(project_id,node_id,assignment_id,decision,created_at) values(p,manager,decision_job,
  jsonb_build_array(jsonb_build_object('action','evaluate_package','packageId',package,'assignmentId',dev_job,'accepted',true,'checks',checks)),now()-interval '3 hours');
 insert into project_runs(project_id,mission_id,kind,ordinal,milestone_index,binding,outcome,created_at)
  values(p,dev_mission,'development',1,0,jsonb_build_object('projectId',p,'scopeHash',scope,'contract',final_contract,'contractHash',contract_hash),
   jsonb_build_object('head',head),now()-interval '4 hours');
 insert into project_worker_contracts(project_id,manager_id,worker_id,decision_assignment,package_id,role,contract,scope_hash,parent_hash,agent_version,token_limit,deadline,max_assignments)
  select p,manager,w,decision_job,package,r,jsonb_build_object('capability',r,'objective','Package '||r,'instruction','Do the package '||r||'.','deliverable','The package '||r,
    'acceptance',acceptance,'paths',jsonb_build_array('app/demo/'),'inventory',jsonb_build_array('app/demo/page.tsx'),'parentObjective',manager_objective,
    'estimate',jsonb_build_object('basis','declared_inventory','tokens',t,'seconds',s,'rationale','Fixture estimate.','uncertainty','Low.'),
    'tokens',t*4,'deadline',contract_deadline,'maxAssignments',1),scope,encode(sha256(convert_to(manager_objective,'UTF8')),'hex'),1,t*4,contract_deadline,1
  from (values('development',developer,90000,3600),('review',reviewer,20000,1800)) v(r,w,t,s);
 insert into project_worker_admissions(assignment_id,contract_id,fingerprint)
  select dev_job,c.id,project_smart_fingerprint(j) from project_worker_contracts c,mission_assignments j where c.package_id=package and c.role='development' and j.id=dev_job;

 return jsonb_build_object('project',p,'owner',owner,'actor',actor,'chat',chat,'root',root,'manager',manager,'developer',developer,'reviewer',reviewer,
  'package',package,'developmentMission',dev_mission,'developmentJob',dev_job,'decisionJob',decision_job,'head',head,'scope',scope,'managerObjective',manager_objective,
  'agents',jsonb_build_object('director',director_agent,'manager',manager_agent,'developer',developer_agent,'reviewer',reviewer_agent));
end $function$;

-- The final assessment of the verified head: reviewed twice, both times with a failed check.
create or replace function public.fixture_failed_final_assessment(ids jsonb)
 returns uuid language plpgsql set search_path to 'public','pg_temp' as $function$
declare assessment uuid:=gen_random_uuid(); developer_agent uuid:=(ids#>>'{agents,developer}')::uuid; reviewer_agent uuid:=(ids#>>'{agents,reviewer}')::uuid;
begin
 insert into agent_missions(id,objective,team,status,token_allowance,deadline,detail,project_id,project_kind,project_evidence,created_at)
  values(assessment,'Assess the delivered game',(select jsonb_agg(to_jsonb(a) order by a.id=reviewer_agent) from managed_agents a where a.id in (developer_agent,reviewer_agent)),
   'blocked',60000,now()+interval '1 hour','Independent review did not approve the result. Inspect findings and partial work.',(ids->>'project')::uuid,'assessment',
   jsonb_build_object('verifiedSha',ids->>'head'),now()-interval '1 hour');
 insert into mission_assignments(mission_id,job_key,role,agent_id,instruction,dependencies,status,attempts,result,detail,created_at) values
  (assessment,'compose','compose',developer_agent,'Compose the assessment.','{}','completed',1,'{"output":"Candidate assessment"}','Composed',now()-interval '40 minutes'),
  (assessment,'review','review',reviewer_agent,'Review the assessment.',array['compose'],'completed',1,
   '{"verdict":"changes_requested","checks":[{"id":"requirement-narrow-screen","passed":false,"evidence":"The board is clipped at 390px width"},{"id":"requirement-moves","passed":true,"evidence":"Moves alternate"}]}','Reviewed',now()-interval '30 minutes'),
  (assessment,'revision','revise',developer_agent,'Revise the assessment.',array['review'],'completed',1,'{"output":"Revised assessment"}','Revised',now()-interval '20 minutes'),
  (assessment,'review_again','review',reviewer_agent,'Review the revision.',array['revision'],'completed',1,
   '{"verdict":"changes_requested","checks":[{"id":"requirement-narrow-screen","passed":false,"evidence":"The board is still clipped at 390px width"},{"id":"requirement-moves","passed":true,"evidence":"Moves alternate"}],"detail":"Independent review did not approve the result. Inspect findings and partial work."}',
   'Independent review did not approve the result. Inspect findings and partial work.',now()-interval '10 minutes');
 update work_projects set active_mission_id=assessment where id=(ids->>'project')::uuid;
 return assessment;
end $function$;

-- A lifecycle mission of the assessment phase whose review job is in the given state: running, to fail as the
-- suite records it (with or without its manager's contract), unexecuted when the mission window ran out (its
-- read-only context larger than the worker's own input limit), refused at admission, or completed.
create or replace function public.fixture_lifecycle_mission(ids jsonb,p_state text,p_contracted boolean default true)
 returns jsonb language plpgsql set search_path to 'public','pg_temp' as $function$
declare mission uuid:=gen_random_uuid(); compose uuid:=gen_random_uuid(); review uuid:=gen_random_uuid(); contract uuid;
 developer_agent uuid:=(ids#>>'{agents,developer}')::uuid; reviewer_agent uuid:=(ids#>>'{agents,reviewer}')::uuid;
 mission_deadline timestamptz:=case when p_state='expired_window' then now()-interval '5 minutes' else now()+interval '1 hour' end;
 contract_deadline timestamptz:=case when p_state in ('expired_window','refused') then now()-interval '5 minutes' else now()+interval '1 hour' end;
 instruction text:='Review the assessment of the delivered game against every approved scenario.';
 failure text:='Provider returned an incomplete response for the review.';
begin
 insert into agent_missions(id,objective,team,status,token_allowance,deadline,detail,project_id,project_kind,project_evidence,created_at)
  values(mission,'Assess the delivered game',(select jsonb_agg(to_jsonb(a) order by a.id=reviewer_agent) from managed_agents a where a.id in (developer_agent,reviewer_agent)),
   case p_state when 'completed' then 'completed' when 'expired_window' then 'blocked' else 'running' end,60000,mission_deadline,
   case p_state when 'expired_window' then 'Mission deadline reached. Inspect partial results; no new work will start.' end,(ids->>'project')::uuid,'assessment',
   jsonb_build_object('verifiedSha',ids->>'head'),now()-interval '1 hour');
 insert into mission_assignments(id,mission_id,job_key,role,agent_id,instruction,dependencies,status,attempts,result,detail,created_at) values
  (compose,mission,'compose','compose',developer_agent,'Compose the assessment.','{}','completed',1,'{"output":"Candidate assessment"}','Composed',now()-interval '40 minutes'),
  (review,mission,'review','review',reviewer_agent,instruction,array['compose'],
   case p_state when 'failed' then 'running' when 'completed' then 'completed' else 'queued' end,
   case p_state when 'failed' then 1 when 'completed' then 1 else 0 end,
   case p_state when 'completed' then '{"verdict":"approved","checks":[{"id":"requirement-narrow-screen","passed":true,"evidence":"Fits"},{"id":"requirement-moves","passed":true,"evidence":"Moves alternate"}]}'::jsonb end,
   case p_state when 'completed' then 'Reviewed' end,now()-interval '30 minutes');
 -- Each job is bound to the worker node it runs for.
 insert into project_organization_assignments(assignment_id,node_id,contract_hash)
  select x.job,x.node,encode(sha256(convert_to(project_canonical(n.acceptance),'UTF8')),'hex')
  from (values(compose,(ids->>'developer')::uuid),(review,(ids->>'reviewer')::uuid)) x(job,node) join project_organization_nodes n on n.id=x.node;
 if p_contracted then
  insert into project_worker_contracts(project_id,manager_id,worker_id,decision_assignment,target_assignment,role,contract,scope_hash,parent_hash,agent_version,token_limit,deadline,max_assignments)
   values((ids->>'project')::uuid,(ids->>'manager')::uuid,(ids->>'reviewer')::uuid,(ids->>'decisionJob')::uuid,review,'review',
    jsonb_build_object('capability','analysis','objective','Review the assessment of the delivered game','instruction',instruction,
     'deliverable','A review verdict with one check per approved scenario',
     'acceptance',jsonb_build_array(jsonb_build_object('criterion','Every approved scenario is checked','evidence','One check per scenario')),
     'paths','[]'::jsonb,'inventory',jsonb_build_array(jsonb_build_object('item','The composed assessment',
      'contextChars',case when p_state='expired_window' then 20000 else 2000 end)),
     'parentObjective',ids->>'managerObjective',
     'estimate',jsonb_build_object('basis','declared_inventory','tokens',20000,'seconds',900,'rationale','One bounded review.','uncertainty','Low.'),
     'tokens',40000,'deadline',contract_deadline,'maxAssignments',1),
    ids->>'scope',encode(sha256(convert_to(ids->>'managerObjective','UTF8')),'hex'),1,40000,contract_deadline,1)
   returning id into contract;
  if p_state in ('failed','completed') then
   insert into project_worker_admissions(assignment_id,contract_id,fingerprint)
    select review,contract,project_smart_fingerprint(j) from mission_assignments j where j.id=review;
  end if;
 end if;
 update work_projects set active_mission_id=mission where id=(ids->>'project')::uuid;
 return jsonb_build_object('mission',mission,'compose',compose,'review',review,'contract',contract,'failure',failure);
end $function$;

-- A failed deployed browser check of the verified head, as its stored acceptance units record it: the first
-- approved scenario failed in the narrow profile, every other unit passed.
create or replace function public.fixture_failed_deployed_check(ids jsonb)
 returns void language plpgsql set search_path to 'public','pg_temp' as $function$
declare p work_projects;
begin
 update work_projects set phase='browser_check',active_mission_id=null where id=(ids->>'project')::uuid returning * into p;
 insert into deployed_acceptance_units(project_id,purpose,head_sha,deployment_id,status_id,contract_hash,engine_version,unit,status,attempts,result)
  select p.id,'browser_check',p.verified_sha,(p.preview->>'deploymentId')::bigint,(p.preview->>'statusId')::bigint,
   encode(sha256(convert_to(project_canonical(p.spec->'finalContract'),'UTF8')),'hex'),'fixture-1','scenario-matrix:'||profile||':'||(i-1),'complete',1,
   jsonb_build_object('check',jsonb_build_object('name',s->>'name','passed',not (profile='narrow' and i=1),
    'detail',case when profile='narrow' and i=1 then 'The board is clipped at 390px width' else 'Passed' end))
  from jsonb_array_elements(p.spec->'finalContract'->'scenarios') with ordinality x(s,i) cross join (values('narrow'),('wide')) v(profile);
end $function$;
