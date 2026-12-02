BEGIN;

-- Read-only projection for the existing owner resource approval control.
-- It describes bounded execution capacity, never estimated charges or approval.
CREATE FUNCTION public.project_research_resource_offer(p_owner uuid,p_project uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE p work_projects;m agent_missions;j mission_assignments;c project_worker_contracts;
 a project_organization_authority;n project_organization_nodes;w project_organization_nodes;
 d project_organization_decisions;charged bigint;job_charged bigint;needed bigint;next_tokens bigint;
 snapshot jsonb;nodes jsonb;calls jsonb;receipt project_events;manager_charged bigint;allocated bigint;stage_tokens bigint;worker_allocations jsonb;review_tokens bigint;retained_review_capacity bigint;worker project_organization_nodes;worker_floor bigint;worker_charged bigint;worker_tokens bigint;
BEGIN
 SELECT * INTO p FROM work_projects WHERE id=p_project;
 SELECT * INTO a FROM project_organization_authority WHERE project_id=p.id;
 IF p.id IS NULL OR p_owner IS NULL OR a.owner_id IS DISTINCT FROM p_owner
  OR NOT standalone_verify_scope(p_owner,p.actor_id,p.chat_id) OR project_provider_mode(p.id)
  OR p.organization_version<>1 OR p.phase<>'research' OR p.status NOT IN ('blocked','failed')
  OR p.approved_hash IS NOT NULL OR p.approval_hash IS NOT NULL OR p.spec IS NOT NULL OR p.cycles<>0
  OR p.lease IS NOT NULL OR p.lease_until IS NOT NULL OR NOT a.autonomous_execution
  OR a.objective_hash IS DISTINCT FROM encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
  OR project_provider_request_pending(p.id)
  OR EXISTS(SELECT 1 FROM benchmark_budget_accounts WHERE developer_project_id=p.id)
 THEN RETURN NULL;END IF;
 SELECT * INTO receipt FROM project_events WHERE project_id=p.id AND event='organization_financial_authority'
  AND created_at=a.created_at ORDER BY id LIMIT 1;
 IF receipt.id IS NULL OR receipt.data IS DISTINCT FROM jsonb_build_object(
   'owner',a.owner_id,'objectiveHash',a.objective_hash,'ceilingMicrousd',a.ceiling_microusd,
   'perCallMicrousd',a.per_call_microusd,'autonomousExecution',true,
   'terms',jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,
    'repositoryId',p.repository_id,'repository',p.repository_full_name,'deadline',receipt.data#>>'{terms,deadline}',
    'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance)))
  OR (receipt.data#>>'{terms,deadline}')::timestamptz IS DISTINCT FROM p.deadline THEN RETURN NULL;END IF;
 SELECT * INTO m FROM agent_missions WHERE id=p.active_mission_id AND project_id=p.id AND project_kind='research';
 SELECT * INTO j FROM mission_assignments WHERE mission_id=m.id AND job_key='review' AND role='review';
 SELECT * INTO c FROM project_worker_contracts WHERE target_assignment=j.id;
 SELECT * INTO w FROM project_organization_nodes WHERE id=c.worker_id;
 SELECT * INTO n FROM project_organization_nodes WHERE id=c.manager_id;
 SELECT x.* INTO d FROM project_organization_decisions x WHERE x.project_id=p.id AND x.node_id=n.id
  AND x.decision @> '[{"action":"exception","reason":"resources"}]'::jsonb ORDER BY x.created_at DESC,x.id DESC LIMIT 1;
 IF m.id IS NULL OR m.status NOT IN ('blocked','failed') OR j.id IS NULL OR j.status<>'failed'
  OR j.attempts<1 OR j.lease IS NOT NULL OR j.lease_until IS NOT NULL
  OR c.id IS NULL OR c.project_id<>p.id OR c.role<>'review' OR c.package_id IS NOT NULL OR c.work_id IS NOT NULL
  OR c.max_assignments<>1 OR c.contract->>'instruction' IS DISTINCT FROM j.instruction
  OR n.id IS NULL OR n.kind<>'project_director' OR n.parent_id IS NOT NULL OR n.status<>'active'
  OR w.kind<>'worker' OR w.parent_id<>n.id OR w.agent_id<>j.agent_id OR w.status<>'active'
  OR n.token_limit<>p.token_allowance OR n.deadline<>p.deadline OR w.deadline<>p.deadline
  OR d.id IS NULL OR NOT 'analysis'=ANY(w.tools)
  OR NOT coalesce((j.detail LIKE '%Delegated resource authority exhausted%' OR j.result->>'admissionDenied'='true'),false)
  OR j.result->>'detail' IS DISTINCT FROM j.detail
  OR NOT EXISTS(SELECT 1 FROM project_worker_admissions adm WHERE adm.assignment_id=j.id AND adm.contract_id=c.id
   AND adm.fingerprint=project_smart_fingerprint(j))
  OR EXISTS(SELECT 1 FROM mission_assignments job JOIN agent_missions mission ON mission.id=job.mission_id
   WHERE mission.project_id=p.id AND (job.lease IS NOT NULL OR job.lease_until IS NOT NULL OR job.status IN ('running','waiting_external')))
  OR EXISTS(SELECT 1 FROM agent_missions WHERE project_id=p.id AND status IN ('draft','running','awaiting_approval'))
  OR EXISTS(SELECT 1 FROM mission_calls call JOIN mission_assignments job ON job.id=call.job_id
   JOIN agent_missions mission ON mission.id=job.mission_id WHERE mission.project_id=p.id
   AND (call.status<>'completed' OR call.actual_tokens IS NULL OR call.organization_exposure_microusd IS NULL))
  OR EXISTS(SELECT 1 FROM mission_calls WHERE job_id=j.id AND provider_receipt#>>'{receipt,operation}' IS DISTINCT FROM 'routing')
  OR EXISTS(SELECT 1 FROM agent_tasks WHERE id=j.id)
  OR NOT EXISTS(SELECT 1 FROM mission_assignments candidate WHERE candidate.mission_id=m.id AND candidate.job_key='compose'
   AND candidate.status='completed' AND candidate.agent_id<>j.agent_id AND length(candidate.result->>'text')>0
   AND EXISTS(SELECT 1 FROM mission_calls WHERE job_id=candidate.id AND status='completed' AND actual_tokens>0
    AND provider_receipt#>>'{receipt,operation}'='execution'))
  OR EXISTS(SELECT 1 FROM mission_assignments other WHERE other.mission_id=m.id AND other.id<>j.id AND other.status<>'completed')
  OR EXISTS(SELECT 1 FROM project_organization_nodes WHERE project_id=p.id AND (status<>'active' OR deadline<>p.deadline
   OR (id<>n.id AND (parent_id<>n.id OR kind<>'worker'))))
  OR (SELECT count(*) FROM project_organization_nodes WHERE project_id=p.id AND kind='worker')<>2
  OR NOT EXISTS(SELECT 1 FROM project_organization_nodes WHERE project_id=p.id AND kind='worker' AND id<>w.id AND 'development'=ANY(tools))
  OR EXISTS(SELECT 1 FROM project_work_packages WHERE project_id=p.id)
 THEN RETURN NULL;END IF;
 SELECT coalesce(sum(CASE WHEN call.status='completed' AND call.actual_tokens=0 THEN 0 ELSE greatest(call.reserved_tokens,coalesce(call.actual_tokens,0)) END),0)
 INTO charged FROM mission_calls call JOIN mission_assignments job ON job.id=call.job_id JOIN agent_missions mission ON mission.id=job.mission_id WHERE mission.project_id=p.id;
 SELECT coalesce(sum(greatest(reserved_tokens,actual_tokens)),0) INTO job_charged FROM mission_calls WHERE job_id=j.id;
 IF charged<0 OR job_charged<1 OR p.max_cycles<1 OR p.max_cycles>8
  OR (SELECT coalesce(sum(call.organization_exposure_microusd),0) FROM mission_calls call JOIN mission_assignments job ON job.id=call.job_id JOIN agent_missions mission ON mission.id=job.mission_id WHERE mission.project_id=p.id)>=a.ceiling_microusd
 THEN RETURN NULL;END IF;
 -- Existing hard stage ceilings: specification 120000, each authorized coding
 -- cycle 120000, final assessment 120000, one management mission 60000.
 -- Preserve full existing worker grants, including all unused SMART commitments.
 SELECT coalesce(sum(CASE WHEN call.status='completed' AND call.actual_tokens=0 THEN 0 ELSE greatest(call.reserved_tokens,coalesce(call.actual_tokens,0)) END),0)
 INTO manager_charged FROM mission_calls call JOIN project_organization_assignments binding ON binding.assignment_id=call.job_id WHERE binding.node_id=n.id;
 SELECT coalesce(sum(token_limit),0) INTO allocated FROM project_organization_nodes WHERE parent_id=n.id;
 stage_tokens:=120000::bigint*(p.max_cycles-p.cycles+2);
 -- Preserve the originally approved available review capacity above every
 -- retained routing charge. Repeated window renewals must not add that same
 -- unused capacity again; the first immutable receipt retains its true floor.
 SELECT coalesce((SELECT (event.data#>>'{priorContract,token_limit}')::bigint FROM project_events event
  WHERE event.project_id=p.id AND event.event='research_resource_authorization'
   AND event.data#>>'{priorContract,id}'=c.id::text ORDER BY event.created_at,event.id LIMIT 1),c.token_limit)
 INTO retained_review_capacity;
 review_tokens:=greatest(c.token_limit,job_charged+greatest(retained_review_capacity,(c.contract#>>'{estimate,tokens}')::bigint));
 worker_allocations:='[]'::jsonb;allocated:=0;
 -- Add only missing capacity above each protected commitment floor. A later
 -- offer cannot compound the same unused future-stage allocation again.
 FOR worker IN SELECT * FROM project_organization_nodes WHERE parent_id=n.id ORDER BY id LOOP
  SELECT coalesce(sum(CASE WHEN call.status='completed' AND call.actual_tokens=0 THEN 0 ELSE greatest(call.reserved_tokens,coalesce(call.actual_tokens,0)) END),0)
   INTO worker_charged FROM mission_calls call JOIN project_organization_assignments binding ON binding.assignment_id=call.job_id WHERE binding.node_id=worker.id;
  SELECT greatest(coalesce(sum(token_limit),0),worker_charged+project_worker_unspent_commitments(worker.id,NULL,0))
   INTO worker_floor FROM project_worker_contracts WHERE worker_id=worker.id;
  worker_tokens:=greatest(worker.token_limit,worker_floor+stage_tokens/2+CASE WHEN worker.id=w.id THEN review_tokens-c.token_limit ELSE 0 END);
  worker_allocations:=worker_allocations||jsonb_build_array(jsonb_build_object('id',worker.id,'name',worker.name,'priorTokens',worker.token_limit,'tokens',worker_tokens));
  allocated:=allocated+worker_tokens;
 END LOOP;
 next_tokens:=greatest(p.token_allowance,ceil((greatest(charged,manager_charged+allocated)+60000)/1000.0)::bigint*1000);
 needed:=next_tokens-charged;
 SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) INTO nodes FROM project_organization_nodes x WHERE project_id=p.id;
 SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) INTO calls FROM mission_calls x JOIN mission_assignments job ON job.id=x.job_id JOIN agent_missions mission ON mission.id=job.mission_id WHERE mission.project_id=p.id;
 snapshot:=jsonb_build_object('project',to_jsonb(p),'mission',to_jsonb(m),'assignment',to_jsonb(j),'contract',to_jsonb(c),
  'authority',to_jsonb(a),'financialReceipt',receipt.id,'nodes',nodes,'calls',calls,'resourceDecision',d.id,'retainedReviewCapacity',retained_review_capacity);
 RETURN jsonb_build_object('version',1,'kind','bounded_execution_capacity','scopeHash',encode(sha256(convert_to(project_canonical(snapshot),'UTF8')),'hex'),
  'projectId',p.id,'reviewAssignmentId',j.id,'contractId',c.id,'rootId',n.id,'reviewerId',w.id,'resourceDecisionId',d.id,
  'used',charged,'authorized',p.token_allowance,'remaining',p.token_allowance-charged,
  'expectedAdditional',needed,'upperAdditional',needed,'proposedCeiling',next_tokens,'proposedMaxMissions',p.max_missions,
  'needsAuthorization',true,'retainedReviewTokens',c.token_limit,'retainedAvailableReviewTokens',retained_review_capacity,'renewedReviewTokens',review_tokens,'routingTokensAlreadyCharged',job_charged,
  'workerAllocations',worker_allocations,'stageCapacity',stage_tokens,'managementCapacity',60000,'codingJobs',p.max_cycles,'dollarCeilingMicrousd',a.ceiling_microusd,'priorDeadline',p.deadline,
  'forecast',jsonb_build_object('rationale','Bounded capacity, not predicted cost: preserve all existing worker commitments, add the existing 120,000-token ceilings for specification, each remaining already-authorized coding job and final assessment, and retain one 60,000-token management ceiling. Capacity is added to both appointed workers; dollar and coding-job limits do not increase.',
   'totals',jsonb_build_object('lowerTokens',needed,'expectedTokens',needed,'upperTokens',needed)));
END $$;
REVOKE ALL ON FUNCTION public.project_research_resource_offer(uuid,uuid) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.project_research_resource_offer(uuid,uuid) TO service_role;

-- The existing node guard accepts only exact same-transaction owner receipts.
DO $patch$ DECLARE body text;anchor text;replacement text;BEGIN
 body:=pg_get_functiondef('public.project_org_identity_guard()'::regprocedure);
 anchor:='if new.token_limit is distinct from old.token_limit and (current_user in (''service_role'',''anon'',''authenticated'') or not exists(';
 replacement:='if new.token_limit is distinct from old.token_limit and not (current_user not in (''service_role'',''anon'',''authenticated'') and exists(select 1 from project_events e where e.project_id=old.project_id and e.event=''research_resource_authorization'' and e.data->>''transactionId''=txid_current()::text and exists(select 1 from jsonb_array_elements(e.data->''nodeChanges'') x where x->''prior''=to_jsonb(old) and x->''next''=to_jsonb(new)))) and (current_user in (''service_role'',''anon'',''authenticated'') or not exists(';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected node token amendment guard';END IF;
 EXECUTE replace(body,anchor,replacement);
END $patch$;
-- A fresh authenticated owner window starts a bounded watchdog interval.
-- The ordinary resume/polling paths still cannot move this clock.
DO $patch$ DECLARE body text;anchor text;BEGIN
 body:=pg_get_functiondef('public.finish_work_project(uuid,uuid,text,jsonb)'::regprocedure);
 anchor:='or (e.event=''mission_provider_availability_recovered''';
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected owner renewal watchdog boundary';END IF;
 EXECUTE replace(body,anchor,$new$or (e.event='research_resource_authorization'
    and e.data#>>'{priorMission,id}'=p.active_mission_id::text
    and exists(select 1 from project_execution_windows owner_window where owner_window.id::text=e.data->>'windowId'
     and owner_window.project_id=p.id and owner_window.owner_id::text=e.data->>'ownerId'
     and owner_window.cutoff=p.deadline))
   or (e.event='mission_provider_availability_recovered'$new$);
END $patch$;
CREATE FUNCTION public.project_research_resource_receipt_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF current_user<>'postgres' THEN RAISE EXCEPTION 'Research owner receipt requires the authenticated native authority writer';END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.project_research_resource_receipt_guard() FROM public,anon,authenticated,service_role;
CREATE TRIGGER research_resource_authorization_insert BEFORE INSERT ON project_events
 FOR EACH ROW WHEN (new.event='research_resource_authorization') EXECUTE FUNCTION project_research_resource_receipt_guard();
CREATE TRIGGER research_resource_authorization_immutable BEFORE UPDATE OR DELETE ON project_events
 FOR EACH ROW WHEN (old.event='research_resource_authorization') EXECUTE FUNCTION project_org_change_immutable();

CREATE FUNCTION public.project_authorize_research_resources(p_owner uuid,p_project uuid,p_hash text,p_ceiling bigint,p_hours integer,p_approval uuid,p_release text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE offer jsonb;p work_projects;m agent_missions;j mission_assignments;c project_worker_contracts;
 a project_organization_authority;n project_organization_nodes;newnode jsonb;changes jsonb:='[]';
 cutoff timestamptz;stamp timestamptz;window_id uuid;contract_json jsonb;contract_tokens bigint;reviewer_tokens bigint;result jsonb;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 SELECT * INTO p FROM work_projects WHERE id=p_project FOR UPDATE;
 offer:=project_research_resource_offer(p_owner,p_project);
 IF offer IS NULL OR p_hash IS DISTINCT FROM offer->>'scopeHash' OR p_ceiling IS DISTINCT FROM (offer->>'proposedCeiling')::bigint
  OR p_hours IS NULL OR p_hours NOT IN (48,72) OR p_approval IS NULL OR p_release!~'^[a-f0-9]{40}$' OR p_release IS NULL
  OR EXISTS(SELECT 1 FROM project_events WHERE project_id=p.id AND event='resource_authorization' AND data->>'approvalRef'=p_approval::text)
 THEN RAISE EXCEPTION 'Exact current owner-approved research capacity terms required';END IF;
 SELECT * INTO m FROM agent_missions WHERE id=p.active_mission_id FOR UPDATE;
 SELECT * INTO j FROM mission_assignments WHERE id=(offer->>'reviewAssignmentId')::uuid FOR UPDATE;
 SELECT * INTO c FROM project_worker_contracts WHERE id=(offer->>'contractId')::uuid FOR UPDATE;
 SELECT * INTO a FROM project_organization_authority WHERE project_id=p.id FOR UPDATE;
 stamp:=clock_timestamp();cutoff:=stamp+make_interval(hours=>p_hours);window_id:=gen_random_uuid();
 IF cutoff<=p.deadline THEN RAISE EXCEPTION 'New execution window must extend the prior deadline';END IF;
 -- Reuse the audited resource mutation; it preserves every counter and artifact.
 result:=authorize_work_project_resources(p.id,p.actor_id,p.chat_id,p.token_allowance,CASE WHEN p_ceiling>p.token_allowance THEN p_ceiling::integer ELSE NULL END,NULL,cutoff,p_approval,
  'Owner approved retained research capacity proposal '||p_hash||' on release '||p_release||'; unchanged monetary/coding/mission ceilings.');
 INSERT INTO project_execution_windows(id,project_id,owner_id,release_sha,decision_id,prior_cutoff,cutoff)
 VALUES(window_id,p.id,p_owner,p_release,(offer->>'resourceDecisionId')::uuid,p.deadline,cutoff);
 contract_tokens:=(offer->>'renewedReviewTokens')::bigint;
 contract_json:=jsonb_set(jsonb_set(c.contract,'{deadline}',to_jsonb(cutoff)),'{tokens}',to_jsonb(contract_tokens));
 SELECT (x->>'tokens')::bigint INTO reviewer_tokens FROM jsonb_array_elements(offer->'workerAllocations') x WHERE x->>'id'=c.worker_id::text;
 FOR n IN SELECT * FROM project_organization_nodes WHERE project_id=p.id ORDER BY depth,id FOR UPDATE LOOP
  newnode:=jsonb_set(to_jsonb(n),'{deadline}',to_jsonb(cutoff));
  IF n.id=(offer->>'rootId')::uuid THEN newnode:=jsonb_set(newnode,'{token_limit}',to_jsonb(p_ceiling));
  ELSE newnode:=jsonb_set(newnode,'{token_limit}',(SELECT x->'tokens' FROM jsonb_array_elements(offer->'workerAllocations') x WHERE x->>'id'=n.id::text));END IF;
  changes:=changes||jsonb_build_array(jsonb_build_object('prior',to_jsonb(n),'next',newnode));
 END LOOP;
 INSERT INTO project_events(project_id,event,data) VALUES(p.id,'research_resource_authorization',jsonb_build_object(
  'ownerId',p_owner,'approvalRef',p_approval,'scopeHash',p_hash,'releaseSha',p_release,'transactionId',txid_current(),
  'windowId',window_id,'offer',offer,'priorProject',to_jsonb(p),'priorMission',to_jsonb(m),'priorAssignment',to_jsonb(j),
  'priorContract',to_jsonb(c),'contract',contract_json,'priorFinancialAuthority',to_jsonb(a),'nodeChanges',changes));
 FOR n IN SELECT * FROM project_organization_nodes WHERE project_id=p.id ORDER BY depth,id LOOP
  INSERT INTO project_organization_contract_changes(project_id,node_id,window_id,prior_deadline,deadline,prior_tools,tools,prior_submission)
   VALUES(p.id,n.id,window_id,n.deadline,cutoff,n.tools,n.tools,n.completion_submission);
  SELECT x->'next' INTO newnode FROM jsonb_array_elements(changes) x WHERE x#>>'{prior,id}'=n.id::text;
  UPDATE project_organization_nodes SET deadline=cutoff,token_limit=(newnode->>'token_limit')::bigint WHERE id=n.id;
 END LOOP;
 -- Append a fresh binding of unchanged financial ceilings to the newly approved
 -- terms. The original owner receipt and its timestamp remain in immutable history.
 UPDATE project_organization_authority SET created_at=stamp WHERE project_id=p.id;
 INSERT INTO project_events(project_id,event,created_at,data) VALUES(p.id,'organization_financial_authority',stamp,jsonb_build_object(
  'owner',a.owner_id,'objectiveHash',a.objective_hash,'ceilingMicrousd',a.ceiling_microusd,'perCallMicrousd',a.per_call_microusd,'autonomousExecution',true,
  'terms',jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,'repositoryId',p.repository_id,'repository',p.repository_full_name,
   'deadline',cutoff,'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p_ceiling))));
 UPDATE project_worker_contracts SET deadline=cutoff,token_limit=contract_tokens,contract=contract_json WHERE id=c.id;
 UPDATE mission_assignments SET status='queued',available_at=stamp,updated_at=stamp WHERE id=j.id;
 UPDATE agent_missions SET status='running',deadline=cutoff,updated_at=stamp WHERE id=m.id;
 UPDATE work_projects SET status='running',detail='Owner-authorized continuation of the retained research review; prior work and charges are preserved.',updated_at=stamp WHERE id=p.id;
 PERFORM project_publish(p.id,'Owner-approved capacity and execution window recorded. Continuing the saved independent review; completed work and all charges are preserved.');
 RETURN result||jsonb_build_object('status','running','assignmentId',j.id,'windowId',window_id,'scopeHash',p_hash);
END $$;
REVOKE ALL ON FUNCTION public.project_authorize_research_resources(uuid,uuid,text,bigint,integer,uuid,text) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.project_authorize_research_resources(uuid,uuid,text,bigint,integer,uuid,text) TO service_role;
COMMIT;
