-- What the usage scenarios execute beyond tests/fixtures/negative-outcomes-release.sql: the ledger's admission of a
-- model call, the organization's and the package's checks of that call before and after it, the token plan of a
-- specification review, the first limits and the dispatch of a coding task and the ways back of a stopped mission, with the
-- four tables they read. The owner's bound scope, a saved agent, the start of a mission and the way back after a
-- provider's credit failure replace that file's stand-ins. Captured from a database built by the production
-- migrations through 20261222080000_director_opening_decision; no rows, no grants, no foreign keys. Load it after that
-- file. Regenerate it only from a database built by the migrations it names.
set check_function_bodies = off;

-- Tables.
CREATE TABLE public.benchmark_development_dispatches (
    task_id uuid NOT NULL,
    trial_id uuid NOT NULL,
    contract_hash text NOT NULL,
    baseline_sha text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    benchmark_contract_hash text,
    CONSTRAINT benchmark_development_dispatches_baseline_sha_check CHECK ((baseline_sha ~ '^[0-9a-f]{40}$'::text)),
    CONSTRAINT benchmark_development_dispatches_benchmark_contract_hash_check CHECK (((benchmark_contract_hash IS NULL) OR (benchmark_contract_hash ~ '^[a-f0-9]{64}$'::text))),
    CONSTRAINT benchmark_development_dispatches_contract_hash_check CHECK ((contract_hash ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT benchmark_development_dispatches_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'qualified'::text, 'blocked'::text])))
);
CREATE TABLE public.project_continuation_authorizations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    chat_id uuid NOT NULL,
    source_mission_id uuid NOT NULL,
    approval_digest text NOT NULL,
    authorized_at timestamp with time zone DEFAULT now() NOT NULL,
    revoked_at timestamp with time zone,
    deadline timestamp with time zone NOT NULL,
    incremental_tokens bigint NOT NULL,
    incremental_calls integer NOT NULL,
    incremental_microusd numeric(20,0) NOT NULL,
    assessment_reserve_tokens bigint NOT NULL,
    completion_reserve_tokens bigint NOT NULL,
    assessment_reserve_calls integer NOT NULL,
    completion_reserve_calls integer NOT NULL,
    allowed_models text[] NOT NULL,
    historical_tokens bigint NOT NULL,
    historical_calls integer NOT NULL,
    historical_mission_deadline timestamp with time zone NOT NULL,
    pricing_evidence jsonb NOT NULL,
    predecessor_id uuid,
    CONSTRAINT project_continuation_authorizat_assessment_reserve_tokens_check CHECK ((assessment_reserve_tokens >= 10000)),
    CONSTRAINT project_continuation_authorizat_completion_reserve_tokens_check CHECK ((completion_reserve_tokens >= 10000)),
    CONSTRAINT project_continuation_authorizati_assessment_reserve_calls_check CHECK ((assessment_reserve_calls >= 1)),
    CONSTRAINT project_continuation_authorizati_completion_reserve_calls_check CHECK ((completion_reserve_calls >= 1)),
    CONSTRAINT project_continuation_authorizations_allowed_models_check CHECK (((cardinality(allowed_models) >= 1) AND (cardinality(allowed_models) <= 4))),
    CONSTRAINT project_continuation_authorizations_approval_digest_check CHECK ((approval_digest ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT project_continuation_authorizations_check CHECK (((assessment_reserve_tokens + completion_reserve_tokens) < incremental_tokens)),
    CONSTRAINT project_continuation_authorizations_check1 CHECK (((assessment_reserve_calls + completion_reserve_calls) < incremental_calls)),
    CONSTRAINT project_continuation_authorizations_check2 CHECK ((deadline > authorized_at)),
    CONSTRAINT project_continuation_authorizations_historical_calls_check CHECK ((historical_calls >= 0)),
    CONSTRAINT project_continuation_authorizations_historical_tokens_check CHECK ((historical_tokens >= 0)),
    CONSTRAINT project_continuation_authorizations_incremental_calls_check CHECK (((incremental_calls >= 1) AND (incremental_calls <= 200))),
    CONSTRAINT project_continuation_authorizations_incremental_microusd_check CHECK (((incremental_microusd >= (1)::numeric) AND (incremental_microusd <= (1000000000)::numeric))),
    CONSTRAINT project_continuation_authorizations_incremental_tokens_check CHECK (((incremental_tokens >= 10000) AND (incremental_tokens <= 10000000))),
    CONSTRAINT project_continuation_authorizations_pricing_evidence_check CHECK ((jsonb_typeof(pricing_evidence) = 'array'::text))
);
CREATE TABLE public.project_organization_native_delegations (
    task_id uuid NOT NULL,
    project_id uuid NOT NULL,
    node_id uuid NOT NULL,
    scope_hash text NOT NULL,
    authority_objective_hash text NOT NULL,
    proposal_id text NOT NULL,
    approval_id uuid,
    limits jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.provider_health (
    provider_name text NOT NULL,
    status text NOT NULL,
    reason text,
    failure_count integer DEFAULT 0 NOT NULL,
    blocked_until timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT provider_health_status_check CHECK ((status = ANY (ARRAY['blocked'::text, 'healthy'::text])))
);
ALTER TABLE ONLY public.benchmark_development_dispatches
    ADD CONSTRAINT benchmark_development_dispatches_pkey PRIMARY KEY (task_id);
ALTER TABLE ONLY public.project_continuation_authorizations
    ADD CONSTRAINT project_continuation_authorizations_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.project_organization_native_delegations
    ADD CONSTRAINT project_organization_native_delegations_pkey PRIMARY KEY (task_id);
ALTER TABLE ONLY public.provider_health
    ADD CONSTRAINT provider_health_pkey PRIMARY KEY (provider_name);

-- Functions, exactly as the release defines them.
CREATE OR REPLACE FUNCTION public.claim_project_dispatch(p_id uuid, p_lease uuid, p_hash text)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$ declare j mission_assignments;m agent_missions;p work_projects;t agent_tasks;r project_runs;begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into j from mission_assignments where id=p_id for update;if not found then return false;end if;
 select * into m from agent_missions where id=j.mission_id;select * into p from work_projects where id=m.project_id for update;select * into r from project_runs where mission_id=m.id;
 if p.id is null or p.status<>'running' or p.active_mission_id<>m.id or p.deadline<=now() or m.status<>'running' or m.deadline<=now() or j.role<>'development' or j.status<>'running' or j.lease is distinct from p_lease or j.lease_until<=now() or p.approved_hash is null or p.approved_hash is distinct from p.approval_hash or p.approved_hash is distinct from p_hash or r.binding->>'scopeHash' is distinct from p_hash then return false;end if;
 select * into t from agent_tasks where id=p_id for update;
 if not found or t.kind<>'development' or t.status<>'dispatching' or t.external ? 'attempted' or t.repository_id is distinct from p.repository_id or t.repository_full_name is distinct from p.repository_full_name then return false;end if;
 if not exists(select 1 from managed_agents a where a.id=t.agent_id and not archived and (a.config->>'development')::boolean) then return false;end if;
 if project_provider_mode(p.id) then
 if p_lease is null or j.lease is distinct from p_lease or j.lease_until is null or j.lease_until<=now() or not project_provider_dispatch_live(p_id,p_hash)
 or project_provider_request_pending(p.id) then return false;end if;
 elsif p_lease is null or j.lease is null or j.lease_until is null or m.deadline is null or p.deadline is null or m.calls>=m.max_calls or greatest(m.actual_tokens,m.reserved_tokens)+8000>m.token_allowance or (select coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) from agent_missions where project_id=p.id)+8000>p.token_allowance then return false;end if;
 update agent_tasks set external=external||jsonb_build_object('attempted',true,'projectId',p.id,'dispatchStartedAt',now()),updated_at=now() where id=p_id;
 insert into project_events(project_id,event,data) values(p.id,'dispatch_admitted',jsonb_build_object('task',p_id,'lease',p_lease,'scope',p_hash));return true;
end $function$;

CREATE OR REPLACE FUNCTION public.control_mission(p_id uuid, p_action text, p_job uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare m agent_missions;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into m from agent_missions where id=p_id for update;
 if not found then raise exception 'Mission missing'; end if;
 if p_action='start' and m.status='draft' then
  update agent_missions set status='running',deadline=now()+make_interval(mins=>max_minutes),updated_at=now() where id=p_id returning * into m;
 elsif p_action='stop' and m.status in ('draft','running','awaiting_approval') then
  update agent_missions set status='stopped',detail='Stopped. No new work will be dispatched. An in-flight provider or accepted GitHub job may still finish.',updated_at=now() where id=p_id returning * into m;
  update mission_assignments set status='stopped',lease=null,lease_until=null,updated_at=now() where mission_id=p_id and status<>'completed';
 elsif p_action='approve' and m.status in ('running','awaiting_approval') and m.deadline>now() then
  if exists(select 1 from mission_assignments where id=p_job and mission_id=p_id and role='development' and payload->>'approved'='true' and jsonb_typeof(payload->'development_input')='string') then return to_jsonb(m); end if;
  update mission_assignments set status='queued',payload=payload||'{"approved":true}'::jsonb,available_at=now(),attempts=0,updated_at=now() where id=p_job and mission_id=p_id and role='development' and status='awaiting_approval' and jsonb_typeof(payload->'development_input')='string';
  if not found then raise exception 'Approval target unavailable'; end if;
  update agent_missions set status='running',detail='Saved development assignment approved for draft PR only.',updated_at=now() where id=p_id returning * into m;
 elsif not ((p_action='start' and m.status<>'draft') or (p_action='stop' and m.status='stopped')) then raise exception 'Transition unavailable';
 end if;
 return to_jsonb(m);
end $function$;

CREATE OR REPLACE FUNCTION public.save_managed_agent(p_id uuid, p_config jsonb, p_archive boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare a public.managed_agents; aid uuid;
begin
 -- SQL validates the closed shape too; service-role callers cannot inject tools.
 if not public.valid_managed_agent_config(p_config) then raise exception 'Invalid agent configuration'; end if;
 if p_id is null then
  if p_archive then raise exception 'Cannot archive missing agent'; end if;
  aid:=gen_random_uuid();
  insert into public.actors(id,name,system_prompt,review_mode) values(aid,p_config->>'name',p_config->>'instructions',p_config->>'reviewMode');
  insert into managed_agents(actor_id,config) values(aid,p_config) returning * into a;
 else
  select * into a from managed_agents where id=p_id for update;
  if not found or a.archived then raise exception 'Agent missing or archived'; end if;
  -- Existing tasks retain the entire original config; actor purpose is not authority for tasks.
  update managed_agents set config=p_config,archived=p_archive,version=version+1,updated_at=now() where id=p_id returning * into a;
  update actors set name=p_config->>'name',system_prompt=p_config->>'instructions',review_mode=p_config->>'reviewMode' where id=a.actor_id;
  if not found then raise exception 'Actor missing'; end if;
 end if;
 return to_jsonb(a);
end $function$;

CREATE OR REPLACE FUNCTION public.valid_managed_agent_config(p_config jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE STRICT
 SET search_path TO 'public'
AS $function$
begin
 if jsonb_typeof(p_config) <> 'object' or (select count(*) from jsonb_object_keys(p_config)) <> 8
 or not p_config ?& array['name','instructions','research','attachments','development','maxActiveTasks','maxInputChars','reviewMode']
 or jsonb_typeof(p_config->'name') <> 'string' or length(trim(p_config->>'name')) not between 1 and 80
 or jsonb_typeof(p_config->'instructions') <> 'string' or length(trim(p_config->>'instructions')) not between 1 and 12000
 or jsonb_typeof(p_config->'research') <> 'boolean' or p_config->'attachments' <> 'false'::jsonb
 or jsonb_typeof(p_config->'reviewMode') <> 'string' or p_config->>'reviewMode' not in ('always','adaptive')
 or jsonb_typeof(p_config->'development') <> 'boolean'
 or jsonb_typeof(p_config->'maxActiveTasks') <> 'number' or jsonb_typeof(p_config->'maxInputChars') <> 'number'
 or (p_config->>'maxActiveTasks') !~ '^[1-4]$' or (p_config->>'maxInputChars') !~ '^[0-9]+$'
 or (p_config->>'maxInputChars')::integer not between 100 and 16000 then return false; end if;
 return true;
end $function$;

CREATE OR REPLACE FUNCTION public.project_org_call_settlement()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare pid uuid;total numeric;begin
 if old.organization_unit_microusd is null then return new;end if;
 new.organization_unit_microusd:=old.organization_unit_microusd;
 new.organization_exposure_microusd:=greatest(new.reserved_tokens,coalesce(new.actual_tokens,0))*old.organization_unit_microusd;
 select m.project_id into pid from mission_assignments j join agent_missions m on m.id=j.mission_id where j.id=new.job_id;
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select coalesce(sum(c.organization_exposure_microusd),0) into total from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=pid and c.id<>new.id;
 total:=total+new.organization_exposure_microusd+(select coalesce(sum(e.exposure_microusd),0) from benchmark_dollar_exposures e join benchmark_budget_calls c on c.id=e.call_id join benchmark_budget_accounts a on a.id=c.account_id where a.developer_project_id=pid and c.legacy_mission_call_id is null);
 if total>(select ceiling_microusd from project_organization_authority where project_id=pid) or new.actual_tokens>new.reserved_tokens then
 insert into project_events(project_id,event,data) select stopped.id,'usage_stop',jsonb_build_object('callId',new.id,'previousStatus',stopped.status,'previousDetail',stopped.detail,'reservedTokens',new.reserved_tokens,'actualTokens',new.actual_tokens) from work_projects stopped where stopped.id=pid and not (stopped.status='blocked' and stopped.detail is not distinct from 'Actual provider usage exceeded reserved authority; receipt preserved for reconciliation.'); update work_projects set status='blocked',detail='Actual provider usage exceeded reserved authority; receipt preserved for reconciliation.' where id=pid;
 end if;return new;
end $function$;

CREATE OR REPLACE FUNCTION public.project_org_initial_native_package_limits(p_task uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE j mission_assignments;m agent_missions;p work_projects;c project_worker_contracts;w project_work_packages;
 completion bigint;development bigint;authority project_organization_authority;
BEGIN
 SELECT * INTO j FROM mission_assignments WHERE id=p_task AND role='development';
 SELECT * INTO m FROM agent_missions WHERE id=j.mission_id;
 SELECT * INTO p FROM work_projects WHERE id=m.project_id;
 SELECT contract.* INTO c FROM project_worker_admissions binding JOIN project_worker_contracts contract ON contract.id=binding.contract_id
  WHERE binding.assignment_id=j.id AND contract.role='development' AND contract.package_id IS NOT NULL;
 SELECT * INTO w FROM project_work_packages WHERE id=c.package_id;
 SELECT * INTO authority FROM project_organization_authority WHERE project_id=p.id;
 SELECT greatest(60000,coalesce(sum(token_limit),0)) INTO completion FROM project_worker_contracts WHERE package_id=w.id AND role IN ('compose','review');
 development:=c.token_limit+completion;
 IF NOT coalesce((p.organization_version=1 AND NOT project_provider_mode(p.id) AND p.status='running' AND p.active_mission_id=m.id
  AND p.phase='development' AND p.approved_hash=p.approval_hash AND p.deadline>now()
  AND authority.autonomous_execution AND authority.objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
  AND standalone_authorize_scope(authority.owner_id,p.actor_id,p.chat_id)
  AND m.project_kind='development' AND m.status='running' AND m.deadline>now()
  AND m.calls=0 AND m.routing_calls=0 AND m.actual_tokens=0 AND m.reserved_tokens=0
  AND w.project_id=p.id AND w.status='running' AND w.scope_hash=p.approved_hash AND w.deadline>now()
  AND c.manager_id=w.manager_id AND c.worker_id=w.worker_id AND c.scope_hash=w.scope_hash AND c.deadline>now()
  AND c.token_limit=(c.contract->>'tokens')::bigint AND c.contract->>'instruction'=j.instruction
  AND EXISTS(SELECT 1 FROM project_organization_nodes worker WHERE worker.id=c.worker_id AND worker.parent_id=c.manager_id
   AND worker.agent_id=j.agent_id AND worker.status='active' AND worker.kind='worker' AND 'development'=ANY(worker.tools))
  AND (SELECT count(*) FROM project_worker_contracts WHERE package_id=w.id AND role IN ('compose','review'))=2
  AND development<=w.token_limit AND development<=project_org_remaining_tokens(w.worker_id)
  AND development+60000<=project_org_remaining_tokens(w.manager_id)
  AND development+60000<=p.token_allowance-(SELECT coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) FROM agent_missions WHERE project_id=p.id)
  AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=j.id)
  AND NOT EXISTS(SELECT 1 FROM benchmark_budget_accounts WHERE developer_task_id=j.id)),false)
 THEN RETURN NULL;END IF;
 RETURN jsonb_build_object('developmentTokens',development,'completionTokens',completion,'assessmentTokens',60000,'cumulativeTokens',development+60000);
END $function$;

CREATE OR REPLACE FUNCTION public.standalone_authorize_scope(p_owner uuid, p_actor uuid, p_chat uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 select standalone_verify_scope(p_owner,p_actor,p_chat)
$function$;

CREATE OR REPLACE FUNCTION public.project_org_native_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n project_organization_nodes; a benchmark_budget_accounts; used bigint; total numeric; authority project_organization_authority; begin
 select * into a from benchmark_budget_accounts where id=new.account_id;
 -- Linked mission projections are already admitted by the mission-call guard;
 -- counting their exposure again would deny an otherwise authorized final call.
 if tg_table_name='benchmark_budget_calls' then
 if new.legacy_mission_call_id is not null then return new;end if;
 elsif exists(select 1 from benchmark_budget_calls where id=new.call_id and legacy_mission_call_id is not null) then return new;
 end if;
 select x.* into n from project_organization_nodes x join mission_assignments j on j.agent_id=x.agent_id join agent_missions m on m.id=j.mission_id and m.project_id=x.project_id where j.id=a.developer_task_id;
 if n.id is null then
 if exists(select 1 from work_projects where id=a.developer_project_id and organization_version=1) then raise exception 'Native work requires an appointed execution worker';end if;
 return new;end if;
 if n.kind<>'worker' or not 'development'=any(n.tools) or not project_org_dependencies_ready(n.id) then raise exception 'Native execution authority denied';end if;
 if not exists(select 1 from work_projects p join project_organization_scope_grants g on g.node_id=n.id and g.scope_hash=p.approved_hash where p.id=n.project_id and p.status='running' and p.deadline>now() and p.approved_hash=p.approval_hash) then raise exception 'Native execution requires current delegated project scope';end if;
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 if tg_table_name='benchmark_budget_calls' then
 if new.legacy_mission_call_id is not null then return new;end if;
 loop
 with recursive tree(id,agent_id) as (select n.id,n.agent_id union all select x.id,x.agent_id from project_organization_nodes x join tree on x.parent_id=tree.id)
 select coalesce((select sum(greatest(c.reserved_tokens,coalesce(c.actual_tokens,0))) from mission_calls c join project_organization_assignments b on b.assignment_id=c.job_id where b.node_id in(select id from tree)),0)+
 coalesce((select sum(greatest(c.reserved_tokens,coalesce(c.actual_tokens,0))) from benchmark_budget_calls c join benchmark_budget_accounts account on account.id=c.account_id join mission_assignments j on j.id=account.developer_task_id where j.agent_id in(select agent_id from tree) and account.developer_project_id=n.project_id and c.legacy_mission_call_id is null),0) into used;
 if used+new.reserved_tokens>n.token_limit or n.deadline<=now() or n.status<>'active' then raise exception 'Native delegated resource authority exhausted';end if;
 exit when n.parent_id is null;select * into n from project_organization_nodes where id=n.parent_id;
 end loop;
 elsif tg_table_name='benchmark_dollar_exposures' then
 select * into authority from project_organization_authority where project_id=n.project_id;
 select coalesce(sum(c.organization_exposure_microusd),0) into total from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=n.project_id;
 total:=total+(select coalesce(sum(e.exposure_microusd),0) from benchmark_dollar_exposures e join benchmark_budget_calls c on c.id=e.call_id join benchmark_budget_accounts account on account.id=c.account_id where account.developer_project_id=n.project_id and c.legacy_mission_call_id is null and e.call_id<>new.call_id);
 if authority.project_id is null or new.exposure_microusd>authority.per_call_microusd or total+new.exposure_microusd>authority.ceiling_microusd then raise exception 'Native project monetary ceiling exceeded';end if;
 end if;return new;
end $function$;

CREATE OR REPLACE FUNCTION public.project_org_native_settlement()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare pid uuid;total numeric;begin
 select developer_project_id into pid from benchmark_budget_accounts where id=new.account_id;
 if not exists(select 1 from work_projects where id=pid and organization_version=1) then return new;end if;
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select coalesce(sum(e.exposure_microusd),0) into total from benchmark_dollar_exposures e join benchmark_budget_calls c on c.id=e.call_id join benchmark_budget_accounts a on a.id=c.account_id where a.developer_project_id=pid and c.legacy_mission_call_id is null;
 total:=total+(select coalesce(sum(c.organization_exposure_microusd),0) from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=pid);
 if total>(select ceiling_microusd from project_organization_authority where project_id=pid) then
 update work_projects set status='blocked',detail='Actual financial exposure exceeded the approved ceiling; settlement preserved.' where id=pid;
 end if;return new;
end $function$;

CREATE OR REPLACE FUNCTION public.project_org_review_token_plan(p_job uuid, p_lease uuid, p_worker uuid, p_tokens bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE n project_organization_nodes; w project_organization_nodes; sibling project_organization_nodes;
 p work_projects; charged bigint; target_charged bigint; floor_tokens bigint; target_floor bigint;
 manager_charged bigint; other_allocated bigint:=0; other_unused bigint:=0; proposed bigint;
 target_allocation bigint; available bigint; commands jsonb:='[]'::jsonb; authority project_organization_authority; stage_limit bigint;
BEGIN
 n:=project_org_principal(p_job,p_lease);
 SELECT * INTO p FROM work_projects WHERE id=n.project_id;
 SELECT * INTO w FROM project_organization_nodes WHERE id=p_worker AND parent_id=n.id AND project_id=p.id
  AND kind='worker' AND status='active' AND deadline>now() AND 'analysis'=ANY(tools);
 SELECT * INTO authority FROM project_organization_authority WHERE project_id=p.id;
 IF w.id IS NULL OR n.kind NOT IN ('manager','project_director') OR p_tokens IS NULL OR p_tokens<1
  OR project_provider_mode(p.id) OR NOT coalesce(authority.autonomous_execution,false)
  OR NOT standalone_authorize_scope(authority.owner_id,p.actor_id,p.chat_id)
  OR authority.objective_hash IS DISTINCT FROM encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
  OR EXISTS(SELECT 1 FROM benchmark_budget_accounts WHERE developer_project_id=p.id)
  OR project_provider_request_pending(p.id)
  OR EXISTS(SELECT 1 FROM mission_assignments assignment JOIN project_organization_assignments binding ON binding.assignment_id=assignment.id
   WHERE binding.node_id=w.id AND (assignment.lease IS NOT NULL OR assignment.lease_until IS NOT NULL OR assignment.status IN ('running','waiting_external')))
 THEN RETURN NULL;END IF;
 IF p.phase='specification' AND EXISTS(
 SELECT 1 FROM mission_assignments manager_job JOIN agent_missions manager_mission ON manager_mission.id=manager_job.mission_id
 JOIN agent_missions saved ON saved.id::text=manager_mission.project_evidence->>'previousMissionId'
 WHERE manager_job.id=p_job AND EXISTS(
SELECT 1 FROM mission_assignments target
 JOIN project_organization_assignments binding ON binding.assignment_id=target.id
 JOIN project_organization_nodes worker ON worker.id=binding.node_id
 JOIN mission_assignments candidate ON candidate.mission_id=target.mission_id AND candidate.job_key='compose' AND candidate.role='compose'
 JOIN mission_assignments first_review ON first_review.mission_id=target.mission_id AND first_review.job_key='review' AND first_review.role='review'
 WHERE target.mission_id=saved.id AND saved.project_id=p.id AND saved.project_kind='specification' AND saved.status='running' AND saved.deadline>now()
  AND saved.project_evidence->>'projectProfile'='game' AND saved.project_evidence#>>'{specificationBudget,version}'='1'
  AND position(E'\nExecutive source handoff: use the verified source reports supplied in projectEvidence.executiveSources.' in saved.objective)=0
  AND NOT (saved.objective ~* '(^|[^a-z0-9_])audit([^a-z0-9_]|$)' AND saved.objective ~* '(^|[^a-z0-9_])(workflow|operational|assignment histor|execution record)')
  AND CASE WHEN jsonb_typeof(saved.project_evidence#>'{specificationRecovery,priorReviews}')='array'
   THEN jsonb_array_length(saved.project_evidence#>'{specificationRecovery,priorReviews}')=0 ELSE true END
  AND target.status='queued' AND target.attempts=0 AND target.result IS NULL AND target.lease IS NULL AND target.lease_until IS NULL
  AND target.payload='{}'::jsonb AND worker.project_id=p.id AND worker.parent_id=n.id
  AND worker.kind='worker' AND worker.status='active' AND worker.deadline>now() AND 'analysis'=ANY(worker.tools)
  AND worker.agent_id=target.agent_id AND binding.contract_hash=encode(sha256(convert_to(project_canonical(worker.acceptance),'UTF8')),'hex')
  AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE target_assignment=target.id)
  AND NOT EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=target.id)
  AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=target.id)
  AND candidate.status='completed' AND candidate.agent_id<>first_review.agent_id
  AND candidate.result#>>'{specificationNormalization,operation}'='canonical-validation-and-contract-expansion'
  AND candidate.result#>>'{specificationNormalization,expandedHash}'=encode(sha256(convert_to(candidate.result->>'text','UTF8')),'hex')
  AND candidate.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb
  AND EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=candidate.id)
  AND first_review.status='completed' AND first_review.dependencies=ARRAY['compose']::text[]
  AND first_review.result->>'verdict'='changes_requested' AND jsonb_typeof(first_review.result->'findings')='array'
  AND first_review.result#>'{clarification,essential}' IS DISTINCT FROM 'true'::jsonb
  AND jsonb_array_length(CASE WHEN jsonb_typeof(first_review.result->'findings')='array' THEN first_review.result->'findings' ELSE '[]'::jsonb END)>0
  AND jsonb_array_length(CASE WHEN jsonb_typeof(first_review.result->'checks')='array' THEN first_review.result->'checks' ELSE '[]'::jsonb END)=6
  AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['requirement:assigned-outcome','criterion:1','criterion:2','overall-objective','factual-support','prior-findings']) expected(id)
   WHERE (SELECT count(*) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(first_review.result->'checks')='array' THEN first_review.result->'checks' ELSE '[]'::jsonb END) check_row
    WHERE check_row->>'id'=expected.id AND jsonb_typeof(check_row->'passed')='boolean' AND jsonb_typeof(check_row->'evidence')='string')<>1)
  AND EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(first_review.result->'checks')='array' THEN first_review.result->'checks' ELSE '[]'::jsonb END) check_row WHERE check_row->'passed'='false'::jsonb)
  AND (SELECT count(*) FROM mission_assignments stage WHERE stage.mission_id=saved.id AND stage.job_key IN ('compose','review','revision','review_again'))=4
  AND EXISTS(SELECT 1 FROM mission_assignments second_review WHERE second_review.mission_id=saved.id AND second_review.job_key='review_again'
   AND second_review.role='review' AND second_review.agent_id=first_review.agent_id AND second_review.dependencies=ARRAY['revision']::text[])

  AND EXISTS(SELECT 1 FROM project_worker_admissions WHERE assignment_id=first_review.id)
  AND EXISTS(SELECT 1 FROM mission_calls call WHERE call.job_id=first_review.id AND call.status='completed' AND call.actual_tokens>0
   AND call.provider_receipt->>'version'='1' AND call.provider_receipt#>>'{receipt,operation}'='execution'
   AND call.provider_receipt#>>'{receipt,responseStatus}'='completed' AND length(call.provider_receipt#>>'{receipt,id}')>0
   AND length(call.provider_receipt#>>'{receipt,requestId}')>0)
  AND (
   target.role='revise' AND target.job_key='revision' AND target.dependencies=ARRAY['review']::text[] AND target.agent_id=candidate.agent_id
   OR target.role='review' AND target.job_key='review_again' AND target.dependencies=ARRAY['revision']::text[]
    AND target.agent_id=first_review.agent_id AND NOT 'development'=ANY(worker.tools)
    AND EXISTS(SELECT 1 FROM mission_assignments revision JOIN project_worker_admissions admission ON admission.assignment_id=revision.id
     WHERE revision.mission_id=saved.id AND revision.role='revise' AND revision.job_key='revision' AND revision.status='completed'
      AND revision.agent_id=candidate.agent_id AND revision.dependencies=ARRAY['review']::text[]
      AND revision.result#>>'{specificationNormalization,operation}'='canonical-validation-and-contract-expansion'
      AND revision.result#>>'{specificationNormalization,expandedHash}'=encode(sha256(convert_to(revision.result->>'text','UTF8')),'hex')
      AND revision.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb)) AND worker.id=w.id)) THEN
  SELECT CASE WHEN target.role='revise' THEN 40000 ELSE 24000 END INTO stage_limit
  FROM mission_assignments manager_job JOIN agent_missions manager_mission ON manager_mission.id=manager_job.mission_id
   JOIN agent_missions saved ON saved.id::text=manager_mission.project_evidence->>'previousMissionId'
   JOIN mission_assignments target ON target.mission_id=saved.id JOIN project_organization_assignments binding ON binding.assignment_id=target.id
  WHERE manager_job.id=p_job AND binding.node_id=w.id AND target.status='queued' AND target.job_key IN ('revision','review_again')
   AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE target_assignment=target.id)
   AND NOT EXISTS(SELECT 1 FROM unnest(target.dependencies) dependency WHERE NOT EXISTS(SELECT 1 FROM mission_assignments done
    WHERE done.mission_id=target.mission_id AND done.job_key=dependency AND done.status='completed'));
  IF stage_limit IS NULL OR p_tokens>stage_limit THEN RETURN NULL;END IF;
 ELSE
 IF p.phase='specification' THEN
  stage_limit:=24000;
  IF p_tokens>stage_limit OR NOT EXISTS(
   SELECT 1 FROM mission_assignments manager_job JOIN agent_missions manager_mission ON manager_mission.id=manager_job.mission_id
    JOIN agent_missions saved ON saved.id::text=manager_mission.project_evidence->>'previousMissionId'
    JOIN mission_assignments review ON review.mission_id=saved.id JOIN project_organization_assignments binding ON binding.assignment_id=review.id
   WHERE manager_job.id=p_job AND saved.project_id=p.id AND saved.project_kind='specification' AND saved.status='running' AND saved.deadline>now()
    AND saved.project_evidence#>>'{specificationBudget,version}'='1' AND saved.project_evidence->>'projectProfile'='game'
   and position(E'\nExecutive source handoff: use the verified source reports supplied in projectEvidence.executiveSources.' in saved.objective)=0
   and not (saved.objective ~* '(^|[^a-z0-9_])audit([^a-z0-9_]|$)'
    and saved.objective ~* '(^|[^a-z0-9_])(workflow|operational|assignment histor|execution record)')
   and case when jsonb_typeof(saved.project_evidence#>'{specificationRecovery,priorReviews}')='array'
    then jsonb_array_length(saved.project_evidence#>'{specificationRecovery,priorReviews}')=0 else true end
    AND binding.node_id=w.id AND review.agent_id=w.agent_id AND review.job_key='review' AND review.role='review'
    AND review.status='queued' AND review.attempts=0 AND review.result IS NULL AND review.lease IS NULL AND review.lease_until IS NULL
    AND review.dependencies=ARRAY['compose']::text[] AND NOT 'development'=ANY(w.tools)
    AND NOT EXISTS(SELECT 1 FROM project_worker_contracts WHERE target_assignment=review.id)
    AND NOT EXISTS(SELECT 1 FROM mission_calls WHERE job_id=review.id)
    AND NOT EXISTS(SELECT 1 FROM mission_assignments WHERE mission_id=saved.id AND (role='revise' OR role='review' AND id<>review.id))
    AND EXISTS(SELECT 1 FROM mission_assignments candidate JOIN project_worker_admissions admission ON admission.assignment_id=candidate.id
     WHERE candidate.mission_id=saved.id AND candidate.job_key='compose' AND candidate.role='compose' AND candidate.status='completed'
      AND candidate.agent_id<>review.agent_id AND candidate.result#>>'{specificationNormalization,expandedHash}'=encode(sha256(convert_to(candidate.result->>'text','UTF8')),'hex')
      AND candidate.result#>'{specificationNormalization,independentReviewRequired}'='true'::jsonb)) THEN RETURN NULL;END IF;
 END IF;
 END IF;
 SELECT coalesce(sum(CASE WHEN call.status='completed' AND call.actual_tokens=0 THEN 0
  ELSE greatest(call.reserved_tokens,coalesce(call.actual_tokens,0)) END),0) INTO target_charged
  FROM mission_calls call JOIN project_organization_assignments binding ON binding.assignment_id=call.job_id WHERE binding.node_id=w.id;
 SELECT greatest(coalesce(sum(token_limit),0),target_charged+project_worker_unspent_commitments(w.id,null,0)) INTO target_floor
  FROM project_worker_contracts WHERE worker_id=w.id;
 available:=least(w.token_limit-target_floor,project_org_remaining_tokens(n.id)-project_worker_unspent_commitments(w.id,null,0),stage_limit);
 IF available>=p_tokens THEN RETURN jsonb_build_object('commands',commands,'availableTokens',available);END IF;
 SELECT coalesce(sum(CASE WHEN call.status='completed' AND call.actual_tokens=0 THEN 0
  ELSE greatest(call.reserved_tokens,coalesce(call.actual_tokens,0)) END),0) INTO manager_charged
  FROM mission_calls call JOIN project_organization_assignments binding ON binding.assignment_id=call.job_id WHERE binding.node_id=n.id;
 FOR sibling IN SELECT * FROM project_organization_nodes WHERE parent_id=n.id AND id<>w.id ORDER BY token_limit DESC,id LOOP
  SELECT coalesce(sum(CASE WHEN call.status='completed' AND call.actual_tokens=0 THEN 0
   ELSE greatest(call.reserved_tokens,coalesce(call.actual_tokens,0)) END),0) INTO charged
   FROM mission_calls call JOIN project_organization_assignments binding ON binding.assignment_id=call.job_id WHERE binding.node_id=sibling.id;
  proposed:=sibling.token_limit;
  IF sibling.kind='worker' AND sibling.status='active' AND sibling.deadline>now()
   AND NOT EXISTS(SELECT 1 FROM mission_assignments assignment JOIN project_organization_assignments binding ON binding.assignment_id=assignment.id
    WHERE binding.node_id=sibling.id AND (assignment.lease IS NOT NULL OR assignment.lease_until IS NOT NULL OR assignment.status IN ('running','waiting_external')))
  THEN
   SELECT greatest(1,coalesce(sum(token_limit),0),charged+project_worker_unspent_commitments(sibling.id,null,0)) INTO floor_tokens
    FROM project_worker_contracts WHERE worker_id=sibling.id;
   IF floor_tokens<sibling.token_limit THEN
    proposed:=floor_tokens;
    commands:=commands||jsonb_build_array(jsonb_build_object('action','amend_delegation','nodeId',sibling.id,
     'expectedTokens',sibling.token_limit,'tokens',proposed,'reason','Retain all prior worker charges and SMART ceilings while reallocating unused authority to the existing independent review.'));
   END IF;
  END IF;
  other_allocated:=other_allocated+proposed;
  other_unused:=other_unused+greatest(proposed-charged,0);
 END LOOP;
 target_allocation:=least(n.token_limit-manager_charged-other_allocated,
  target_charged+project_org_remaining_tokens(n.id)-other_unused);
 available:=least(target_allocation-target_floor,stage_limit);
 IF available<p_tokens OR target_allocation<=w.token_limit THEN RETURN NULL;END IF;
 commands:=commands||jsonb_build_array(jsonb_build_object('action','amend_delegation','nodeId',w.id,
  'expectedTokens',w.token_limit,'tokens',target_allocation,'reason','Commission the already-appointed independent reviewer inside the unchanged parent and owner token authority.'));
 RETURN jsonb_build_object('commands',commands,'availableTokens',available);
END $function$;

CREATE OR REPLACE FUNCTION public.project_package_admission(p_mission uuid, p_tokens bigint, p_cost numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare w project_work_packages;usage jsonb;begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select x.* into w from project_work_packages x join project_work_package_attempts a on a.package_id=x.id where a.mission_id=p_mission;
 if w.id is null then return;end if;
 usage:=project_package_usage(w.id);
 if w.status<>'running' or w.deadline<=now() or (usage->>'tokens')::bigint+p_tokens>w.token_limit or (usage->>'cost')::numeric+p_cost>w.ceiling_microusd
 or exists(select 1 from project_organization_nodes where id in(w.worker_id,w.writer_id,w.reviewer_id) and (parent_id<>w.manager_id or kind<>'worker' or status<>'active'))
 then raise exception 'Work package authority exhausted or changed';end if;
end $function$;

CREATE OR REPLACE FUNCTION public.project_package_settlement()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare mid uuid;w project_work_packages;usage jsonb;begin
 if tg_table_name='mission_calls' then select mission_id into mid from mission_assignments where id=new.job_id;
 else select j.mission_id into mid from benchmark_budget_accounts a join mission_assignments j on j.id=a.developer_task_id where a.id=new.account_id;end if;
 select x.* into w from project_work_packages x join project_work_package_attempts a on a.package_id=x.id where a.mission_id=mid;
 if w.id is null then return new;end if;
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));usage:=project_package_usage(w.id);
 if (usage->>'tokens')::bigint>w.token_limit or (usage->>'cost')::numeric>w.ceiling_microusd then
 update project_work_packages set status='review',evidence=null where id=w.id;
 update project_organization_nodes set decision_needed=true,status='active',evidence=null where id=w.manager_id;
 insert into project_organization_exceptions(project_id,origin_id,owner_id,reason,detail) values(w.project_id,w.worker_id,w.manager_id,'resources','Actual package exposure exceeded delegated capacity; settlement preserved. Package '||w.id);
 end if;return new;
end $function$;

CREATE OR REPLACE FUNCTION public.project_provider_dispatch_live(p_task uuid, p_scope text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
 select exists(
 select 1 from mission_assignments j join agent_missions m on m.id=j.mission_id
 join work_projects p on p.id=m.project_id and p.active_mission_id=m.id
 join project_provider_execution a on a.project_id=p.id
 join agent_tasks t on t.id=j.id and t.agent_id=j.agent_id and t.repository_id=p.repository_id
 join project_runs r on r.mission_id=m.id and r.project_id=p.id
 join project_work_package_attempts attempt on attempt.mission_id=m.id
 join project_work_packages w on w.id=attempt.package_id and w.project_id=p.id and w.scope_hash=p_scope
 join project_organization_nodes n on n.id=w.worker_id and n.agent_id=j.agent_id and n.parent_id=w.manager_id
 join project_worker_admissions admission on admission.assignment_id=j.id
 join project_worker_contracts contract on contract.id=admission.contract_id and contract.package_id=w.id
 join managed_agents agent on agent.id=j.agent_id
 where j.id=p_task and p_scope is not null and p.status='running' and m.status='running' and p.phase='development'
 and (not project_org_package_execution_required(p.id) or project_org_package_execution_assignment(j.id))
 and p_scope=p.approved_hash and p_scope=p.approval_hash and a.approved_scope=p_scope and r.binding->>'scopeHash'=p_scope
 and p.deadline>now() and m.deadline>now() and a.deadline>now() and ((w.deadline>now() and n.deadline>now() and contract.deadline>now()) or project_org_package_visual_correction_assignment(j.id))
 and j.role='development' and j.status in ('running','waiting_external') and t.kind='development' and t.status in ('dispatching','submitted')
 and t.repository_full_name='mfackrell/katie' and n.kind='worker' and n.status in ('active','accepted')
 and 'development'=any(n.tools) and w.status='running' and contract.scope_hash=p_scope
 and contract.worker_id=n.id and contract.manager_id=w.manager_id and contract.role='development'
 and agent.version=contract.agent_version and not agent.archived and (agent.config->>'development')::boolean
 and admission.fingerprint=project_smart_fingerprint(j) and r.binding->'allowedPaths'=contract.contract->'paths'
 and not exists(select 1 from project_work_package_dependencies d join project_work_packages predecessor on predecessor.id=d.depends_on
  where d.package_id=w.id and predecessor.status<>'accepted')
 )
$function$;

CREATE OR REPLACE FUNCTION public.recover_bounded_game_review(p_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare p work_projects; m agent_missions; j mission_assignments; charge bigint;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from work_projects where id=p_id for update;
 if not found or p.status<>'blocked' or p.profile<>'game' or p.phase<>'specification'
   or p.approved_hash is not null or p.active_mission_id is null or p.deadline<=now() then return false; end if;
 select * into m from agent_missions where id=p.active_mission_id and project_id=p.id for update;
 if not found or m.status<>'blocked' or m.project_kind<>'specification'
   or m.deadline<=now() or m.calls>=m.max_calls or greatest(m.reserved_tokens,m.actual_tokens)>=m.token_allowance then return false;end if;
 select * into j from mission_assignments where mission_id=m.id and role='review'
   and status='failed' and attempts=1 and detail='Mission evidence exceeds bounded context. Narrow the objective or deliverable.'
   for update;
 if not found or not exists(select 1 from mission_assignments where mission_id=m.id and job_key='compose' and status='completed') then return false;end if;
 if exists(select 1 from project_events where project_id=p.id and event='bounded_game_review_recovered') then return false;end if;
 select coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) into charge from agent_missions where project_id=p.id;
 if p.token_allowance-charge<10000 then return false;end if;
 update mission_assignments set status='queued',lease=null,lease_until=null,available_at=now(),
   detail='Retrying exact saved candidate with bounded independent review evidence.',
   result=coalesce(result,'{}'::jsonb)||jsonb_build_object('reviewPhase','comparison','boundedContextRetry',true),
   updated_at=now() where id=j.id;
 update agent_missions set status='running',detail='Rechecking saved specification against original requirements with bounded review context.',updated_at=now() where id=m.id;
 update work_projects set status='running',lease=null,lease_until=null,failures=0,
   detail='Independent review resumed on the same candidate. Original drafts, research and charges unchanged.',
   updated_at=now() where id=p.id;
 insert into project_events(project_id,event,data) values(p.id,'bounded_game_review_recovered',
   jsonb_build_object('missionId',m.id,'reviewJobId',j.id,'chargedTokens',charge));
 perform project_publish(p.id,'Independent review resumed with bounded evidence, unchanged candidate and original budget.');
 return true;
end $function$;

CREATE OR REPLACE FUNCTION public.recover_mission_credit_failure(p_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare p work_projects; m agent_missions; j mission_assignments; charged bigint;
 c benchmark_full_continuations; provider text; evidence jsonb;
 coordinator agent_missions; authority project_organization_authority; local_admission boolean:=false; specification_capacity_admission boolean:=false; specification_request bigint; specification_shared bigint; specification_worker bigint; specification_contract project_worker_contracts; retained_contract project_worker_contracts; resumed_deadline timestamptz; deadline_evidence jsonb; local_recovery_event project_events; watchdog_block_event project_events; watchdog_continuation boolean:=false; watchdog_prior_assignment jsonb;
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
 if m.id is null or m.status<>'blocked' or m.calls>=m.max_calls or greatest(m.reserved_tokens,m.actual_tokens)>=m.token_allowance then return false;end if;
 if exists(select 1 from benchmark_full_project_bindings where project_id=p.id) then
  select * into c from benchmark_full_continuations where project_id=p.id order by created_at desc,id desc limit 1;
  if not found or m.project_evidence->>'benchmarkContinuationId' is distinct from c.id::text
   or not benchmark_continuation_live(c.id,c.account_id,p.id) or m.created_at<c.created_at or m.deadline>c.deadline then return false;end if;
  provider:='openai';
 else provider:=null;end if;
 select * into j from mission_assignments where mission_id=m.id and status='failed'
  and role in ('review','compose','revise','work','plan') order by updated_at desc limit 1 for update;
 if not found then return false;end if;

 -- Classify only the recorded zero-call arithmetic defect. The unchanged
 -- owner receipt, live SMART identity, one-shot and financial guards below
 -- must still pass before the existing retained-assignment recovery writes.
 select contract.* into specification_contract from project_worker_contracts contract
  join project_worker_admissions admission on admission.contract_id=contract.id
  where admission.assignment_id=j.id and contract.target_assignment=j.id;
 if coalesce((p.organization_version=1 and p.status='blocked' and p.phase='specification'
  and p.active_mission_id=m.id and coordinator.id is null and m.project_kind='specification'
  and m.deadline>now() and m.project_evidence#>>'{specificationBudget,version}'='1'
  and m.token_allowance=120000 and m.calls=0 and m.routing_calls=0 and m.actual_tokens=0 and m.reserved_tokens=0
  and j.role='compose' and j.job_key='compose' and j.attempts=1 and j.lease is null and j.lease_until is null
  and j.detail='No eligible model request fits the remaining mission allowance. Saved work and all usage are preserved.'
  and j.result->>'detail'=j.detail and j.result->'admissionDenied'='true'::jsonb
  and j.result->'diagnostic'=jsonb_build_object('stage','compose','errorType','MissionModelFailure','acceptedIssue',false)
  and not j.result ?| array['text','partialText','output','rejectedDeliverableResponse','providerFailure','providerOutcomeUnresolved','providerAvailabilityRecovery']
  and jsonb_typeof(j.result->'attemptedModels')='array' and jsonb_array_length(j.result->'attemptedModels')>0
  and jsonb_typeof(j.result->'requestedTokens')='number' and j.result->>'requestedTokens'~'^[1-9][0-9]{0,8}$'
  and jsonb_typeof(j.result->'remainingTokens')='number' and j.result->>'remainingTokens'~'^[0-9]{1,9}$'
  and specification_contract.id is not null and specification_contract.project_id=p.id
  and specification_contract.deadline>now() and specification_contract.max_assignments=1
  and specification_contract.package_id is null and specification_contract.work_id is null
  and specification_contract.contract->>'capability' in ('analysis','writing')
  and not exists(select 1 from mission_calls mc join mission_assignments a on a.id=mc.job_id where a.mission_id=m.id)
 ),false) then
  specification_request:=(j.result->>'requestedTokens')::bigint-88000;
  specification_shared:=least(
   benchmark_effective_mission_allowance(m.id,benchmark_effective_mission_continuation(m.id))-greatest(m.reserved_tokens,m.actual_tokens),
   benchmark_effective_project_cap(p.id)-(select coalesce(sum(greatest(a.reserved_tokens,a.actual_tokens)),0) from agent_missions a where a.project_id=p.id));
  select least(project_org_remaining_tokens(specification_contract.worker_id),specification_contract.token_limit
   -coalesce((select sum(case when mc.status='completed' and mc.actual_tokens=0 then 0 else greatest(mc.reserved_tokens,coalesce(mc.actual_tokens,0)) end)
     from mission_calls mc join project_worker_admissions admission on admission.assignment_id=mc.job_id where admission.contract_id=specification_contract.id),0)
   -coalesce((select sum(greatest(bc.reserved_tokens,coalesce(bc.actual_tokens,0))) from benchmark_budget_calls bc
     join benchmark_budget_accounts account on account.id=bc.account_id join project_worker_admissions admission on admission.assignment_id=account.developer_task_id
     where admission.contract_id=specification_contract.id and bc.legacy_mission_call_id is null),0)) into specification_worker;
  specification_capacity_admission:=coalesce((specification_request>0
   and specification_request<=least(30000,specification_worker)
   and (j.result->>'remainingTokens')::bigint=least(specification_shared,specification_worker)
   and (j.result->>'requestedTokens')::bigint>(j.result->>'remainingTokens')::bigint
   and (j.result->>'requestedTokens')::bigint<=specification_shared
   and j.result->>'admissionReason'=format('Specification compose request needs %s tokens plus 0 execution-output headroom; stage allowance remaining 30000, mission allowance remaining %s, protected future stages 88000. No provider call was authorized.',specification_request,j.result->>'remainingTokens')
  ),false);
 end if;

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
   and (specification_capacity_admission or j.result->>'providerFailure'='true'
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
     and w.deadline>now() and manager.deadline>now() and worker_contract.deadline<=least(w.deadline,manager.deadline,p.deadline)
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


 -- The immutable receipt is the proof of the original local refusal. A lease
 -- expiration may replace only its operational detail, never its saved result.
 select * into local_recovery_event from project_events e
  where e.project_id=p.id and e.event='mission_provider_availability_recovered'
   and e.data->>'jobId'=j.id::text and e.data->>'missionId'=m.id::text
   and e.data->'localAdmissionRecovery'='true'::jsonb;
 if local_recovery_event.id is not null then
  select * into watchdog_block_event from project_events e
   where e.project_id=p.id and e.event='block' and e.created_at=p.updated_at
    and e.data->>'detail'=p.detail and e.data#>>'{impediment,kind}'='blocked'
    and e.data#>>'{impediment,step}'=p.phase;
  watchdog_continuation:=coalesce((
   p.organization_version=1 and p.status='blocked' and p.active_mission_id=m.id
   and coordinator.id is null and m.deadline>now()
   and m.detail='An assignment exhausted recovery attempts.'
   and p.detail='No new completed artifact or external execution transition for 00:45:00 in '||p.phase||'. Work is blocked; saved results and charges are retained.'
   and j.detail='Worker lease expired; prior model-call reservation remains charged.'
   and j.lease is null and j.lease_until is null
   and local_recovery_event.created_at>now()-interval '45 minutes'
   and watchdog_block_event.created_at>local_recovery_event.created_at
   and watchdog_block_event.created_at<=j.updated_at
   and local_recovery_event.data->>'priorAttempts'~'^[0-9]{1,9}$'
   and j.attempts=(local_recovery_event.data->>'priorAttempts')::integer+1
   and j.result=(local_recovery_event.data->'priorResult'||jsonb_build_object('providerAvailabilityRecovery',true))
   and exists(select 1 from project_worker_admissions a
    join project_worker_contracts contract on contract.id=a.contract_id
    where a.assignment_id=j.id and contract.target_assignment=j.id and contract.deadline>now())
   and not exists(select 1 from mission_calls call
    join mission_assignments assignment on assignment.id=call.job_id
    join agent_missions mission on mission.id=assignment.mission_id
    where mission.project_id=p.id and call.created_at>=local_recovery_event.created_at)
   and not exists(select 1 from project_provider_requests request
    where request.project_id=p.id and request.started_at>=local_recovery_event.created_at)
   and not exists(select 1 from project_events e where e.project_id=p.id
    and e.created_at>watchdog_block_event.created_at)
   and not exists(select 1 from project_events e where e.project_id=p.id
    and e.event='mission_local_admission_watchdog_continued' and e.data->>'jobId'=j.id::text)
  ),false);
  if not watchdog_continuation then return false;end if;
  watchdog_prior_assignment:=to_jsonb(j);
  -- Evaluate the unchanged native local-refusal proof against its authenticated
  -- saved receipt. These are local record fields only, not persisted rewrites.
  j.detail:=local_recovery_event.data->>'priorDetail';
  j.result:=local_recovery_event.data->'priorResult';
 end if;
 -- Older runtimes mislabeled the native SMART rejection as a provider outage.
 -- Reuse the existing one-shot resume only when every charged call proves
 -- routing, with no execution, partial output or unresolved provider outcome.
 local_admission:=specification_capacity_admission or coalesce((p.organization_version=1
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

 select contract.* into retained_contract from project_worker_contracts contract
  join project_worker_admissions admission on admission.contract_id=contract.id
  where admission.assignment_id=j.id and contract.target_assignment=j.id;
 if m.deadline<=now() or (p.organization_version=1 and retained_contract.deadline<=now()) then
  -- This is not a provider retry or a new execution grant. All identity,
  -- owner receipt and settled routing-only checks above must already pass.
  if not local_admission or retained_contract.id is null
   or retained_contract.package_id is not null or retained_contract.work_id is not null
   or retained_contract.max_assignments<>1
   or retained_contract.contract->>'deadline' is null
   or (retained_contract.contract->>'deadline')::timestamptz is distinct from retained_contract.deadline
   or coalesce(retained_contract.contract#>>'{estimate,seconds}','')!~'^[1-9][0-9]{0,8}$'
  then return false;end if;
  select least(p.deadline,w.deadline,n.deadline) into resumed_deadline
   from project_organization_nodes w join project_organization_nodes n on n.id=w.parent_id
   where w.id=retained_contract.worker_id and n.id=retained_contract.manager_id
    and w.project_id=p.id and n.project_id=p.id and w.status='active' and n.status='active';
  -- Preserve a still-live contract if only the enclosing mission expired.
  if retained_contract.deadline>now() then resumed_deadline:=least(resumed_deadline,retained_contract.deadline);end if;
  if resumed_deadline is null or resumed_deadline<=now()
   or resumed_deadline<greatest(m.deadline,retained_contract.deadline)
   or (retained_contract.contract#>>'{estimate,seconds}')::bigint*retained_contract.max_assignments>
      extract(epoch from resumed_deadline-now()) then return false;end if;
  deadline_evidence:=jsonb_build_object('priorContract',to_jsonb(retained_contract),
   'priorMission',to_jsonb(m),'deadline',resumed_deadline,'source','existing-parent-execution-windows');
 end if;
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
  or exists(select 1 from project_events where project_id=p.id and event in ('mission_credit_fallback_recovered','mission_provider_availability_recovered') and data->>'jobId'=j.id::text
   and (not watchdog_continuation or id<>local_recovery_event.id))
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
 if watchdog_continuation then
  if not local_admission or deadline_evidence is not null then return false;end if;
  insert into project_events(project_id,event,data) values(p.id,'mission_local_admission_watchdog_continued',
   jsonb_build_object('jobId',j.id,'missionId',m.id,'recoveryEventId',local_recovery_event.id,
    'watchdogBlockEventId',watchdog_block_event.id,'recoveryCreatedAt',local_recovery_event.created_at,
    'priorAssignment',watchdog_prior_assignment,'chargedTokens',charged,'priorAttempts',j.attempts));
 else
 insert into project_events(project_id,event,data) values(p.id,'mission_provider_availability_recovered',
  jsonb_build_object('jobId',j.id,'missionId',m.id,'chargedTokens',charged,'priorDetail',j.detail,'priorResult',j.result,'priorAttempts',j.attempts,'continuationId',c.id,'availabilityVerified',false,'localAdmissionRecovery',local_admission,'specificationCapacityRecovery',specification_capacity_admission,'priorActiveMissionId',p.active_mission_id,'retainedManagerMissionId',coordinator.id,'localAdmissionDeadlineContinuity',deadline_evidence));
 end if;

 -- Only after every existing one-shot, ledger and cumulative-budget guard has
 -- passed. The existing immutable recovery event contains the complete prior
 -- rows. No completed sibling, authority receipt, allocation or attempt moves.
 if deadline_evidence is not null then
  update project_worker_contracts set deadline=resumed_deadline,
   contract=jsonb_set(contract,'{deadline}',to_jsonb(resumed_deadline))
   where id=retained_contract.id and deadline is distinct from resumed_deadline;
  update agent_missions set deadline=resumed_deadline where id=m.id;
 end if;
 update mission_assignments set status='queued',lease=null,lease_until=null,available_at=now(),
  result=coalesce(result,'{}'::jsonb)||jsonb_build_object('providerAvailabilityRecovery',true),
  detail=case when local_admission then 'Local SMART request was refused before execution; rechecking the retained assignment under unchanged authority.' else 'Provider cooldown expired; rechecking availability through the original authorized mission and ledger.' end,updated_at=now() where id=j.id;
 update agent_missions set status='running',detail=case when local_admission then 'Rechecking local admission on the same bounded assignment.' else 'Rechecking provider availability on the same bounded assignment.' end,updated_at=now() where id=m.id;
 update work_projects set status='running',active_mission_id=m.id,lease=null,lease_until=null,
  failures=case when organization_version=1 then failures else 0 end,
  detail=case when local_admission then 'Resuming retained local admission after correction; budgets and provider accounting remain enforced.' else 'Resuming saved assignment after provider cooldown; model policy and accounting remain enforced.' end,updated_at=now() where id=p.id;
 perform project_publish(p.id,case when local_admission then 'Saved assignment queued to measure its request within existing authorization.' else 'Saved assignment queued to verify provider availability within existing authorization.' end);
 return true;
end $function$;

CREATE OR REPLACE FUNCTION public.recover_project_development_dispatch(p_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE j mission_assignments; m agent_missions; p work_projects; t agent_tasks; r project_runs;
 a managed_agents; frozen jsonb; reason text; action_needed text; used bigint; recovery_key text;
 attempted boolean; native_bound boolean:=false; source_failure jsonb;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 SELECT * INTO j FROM mission_assignments WHERE id=p_id;
 IF NOT FOUND OR j.role<>'development' THEN RETURN false; END IF;
 SELECT * INTO m FROM agent_missions WHERE id=j.mission_id FOR UPDATE;
 SELECT * INTO j FROM mission_assignments WHERE id=p_id FOR UPDATE;
 SELECT * INTO p FROM work_projects WHERE id=m.project_id FOR UPDATE;
 IF NOT FOUND OR project_provider_mode(p.id) OR p.phase<>'development' OR p.active_mission_id IS DISTINCT FROM m.id OR
   p.status NOT IN ('running','blocked') OR m.status NOT IN ('running','blocked') OR
   (j.status='running' AND j.lease IS NOT NULL AND j.lease_until>now()) OR j.status NOT IN ('running','failed','queued','waiting_external') THEN RETURN false; END IF;
 SELECT * INTO t FROM agent_tasks WHERE id=j.id FOR UPDATE;
 -- Ownership remains native even when an approval expires or is revoked.
 -- This exclusion authorizes no execution and changes no historical row.
 IF EXISTS(SELECT 1 FROM benchmark_native_spending_approvals native
  WHERE native.task_id=j.id AND native.trial_id IS NULL AND native.developer_authority IS NOT NULL)
  OR EXISTS(SELECT 1 FROM project_organization_native_delegations WHERE task_id=j.id)
 THEN RETURN false;END IF;

 IF j.status IN ('queued','waiting_external') AND p.status='running' AND m.status='running' AND
   (t.id IS NULL OR t.status IN ('draft','submitted') OR (t.status='dispatching' AND t.external ? 'attempted')) THEN RETURN false; END IF;
 -- Benchmark/native grant recovery belongs to its existing bound dispatcher.
 -- Never convert a possibly admitted native task into a GitHub issue dispatch.
 IF to_regclass('public.benchmark_development_dispatches') IS NOT NULL THEN
  EXECUTE 'select exists(select 1 from public.benchmark_development_dispatches where task_id=$1)' INTO native_bound USING j.id;
  IF native_bound THEN RETURN false; END IF;
 END IF;
 SELECT * INTO r FROM project_runs WHERE mission_id=m.id;
 SELECT * INTO a FROM managed_agents WHERE id=j.agent_id;
 SELECT v INTO frozen FROM jsonb_array_elements(m.team) v WHERE v->>'id'=j.agent_id::text;
 attempted:=coalesce((t.external->>'attempted')::boolean,false);
 source_failure:=coalesce(j.result->'dispatchRecoveryBlocker'->'sourceFailure',jsonb_build_object('detail',j.result->>'detail'));
 recovery_key:=encode(sha256(convert_to(project_canonical(jsonb_build_object('task',j.id,'scope',p.approved_hash,
   'request',t.request_id,'attempted',attempted,'issue',t.external->'issueNumber','receipt',t.external->'receipt',
   'failure',coalesce(t.external->'dispatchFailure',source_failure))),'UTF8')),'hex');
 IF j.status IN ('queued','waiting_external') AND p.status='running' AND m.status='running' AND EXISTS(SELECT 1 FROM project_events WHERE project_id=p.id AND event='development_dispatch_recovered' AND data->>'key'=recovery_key AND created_at=j.updated_at) THEN RETURN false;END IF;
 IF p.deadline IS NULL OR m.deadline IS NULL OR p.deadline<=now() OR m.deadline<=now() THEN reason:='The original project or mission authorization deadline expired.';action_needed:='Obtain an explicit owner deadline authorization for this saved scope; no deadline was extended.';
 ELSIF p.approved_hash IS NULL OR p.approved_hash IS DISTINCT FROM p.approval_hash OR r.binding->>'scopeHash' IS DISTINCT FROM p.approved_hash OR j.payload->>'approved' IS DISTINCT FROM 'true' THEN reason:='The saved scope or development approval is no longer valid.';action_needed:='Obtain approval for the current authoritative scope; the prior approval was not reissued.';
 ELSIF a.id IS NULL OR a.archived OR a.config IS DISTINCT FROM frozen->'config' OR a.version IS DISTINCT FROM (frozen->>'version')::integer OR coalesce((a.config->>'development')::boolean,false)=false THEN reason:='The saved development agent identity or permissions changed.';action_needed:='Restore the approved agent definition or obtain a new explicit scope approval.';
 ELSIF coalesce(length(j.payload->>'development_input'),0)=0 OR m.repository_id IS DISTINCT FROM p.repository_id OR (t.id IS NOT NULL AND (t.kind<>'development' OR t.agent_id<>j.agent_id OR t.snapshot IS DISTINCT FROM frozen->'config' OR t.definition_version IS DISTINCT FROM (frozen->>'version')::integer OR t.initial_input IS DISTINCT FROM j.payload->>'development_input' OR t.input IS DISTINCT FROM t.initial_input OR t.repository_id IS DISTINCT FROM p.repository_id OR t.repository_full_name IS DISTINCT FROM p.repository_full_name)) THEN reason:='The saved task identity, repository or frozen approved input does not match its parent.';action_needed:='Reconcile the conflicting saved task/binding before any execution.';
 ELSIF t.external->'receipt'->>'outcome'='BLOCKED' OR (t.external->'dispatchFailure'->>'kind'='permanent' AND (NOT attempted OR t.external->'dispatchFailure'->>'phase'='reconciliation')) THEN reason:=coalesce(t.details,'The trusted execution receipt records a permanent failure.');action_needed:='Resolve the recorded integration or independent verification failure against the saved checkpoint; another coding dispatch is not authorized.';
 ELSIF EXISTS(SELECT 1 FROM mission_assignments WHERE mission_id=m.id AND id<>j.id AND status='failed') THEN reason:='Another mandatory assignment in this mission remains failed.';action_needed:='Resolve that saved assignment failure before resuming this mission.';
 ELSE
  SELECT coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) INTO used FROM agent_missions WHERE project_id=p.id;
  IF p.token_allowance-used<8000 OR m.token_allowance-greatest(m.actual_tokens,m.reserved_tokens)<8000 OR m.calls>=m.max_calls THEN reason:=format('Insufficient authorized coordination capacity: project %s tokens remain after %s charged; mission %s tokens remain. Uncertain reservations remain charged.',greatest(0,p.token_allowance-used),used,greatest(0,m.token_allowance-greatest(m.actual_tokens,m.reserved_tokens)));action_needed:='Obtain explicit additional resources for this saved scope; no spending records were reset.';
  ELSIF EXISTS(SELECT 1 FROM project_events WHERE project_id=p.id AND event='development_dispatch_recovered' AND data->>'key'=recovery_key) OR (SELECT count(*) FROM project_events WHERE project_id=p.id AND event='development_dispatch_recovered' AND data->>'task'=j.id::text)>=2 THEN reason:='Equivalent dispatch recovery was already attempted or its two-recovery bound is exhausted.';action_needed:='Reconcile the saved execution/checkpoint and precise last failure before authorizing further recovery.';
  ELSIF NOT attempted AND (j.status='failed' OR t.status IN ('blocked','failed')) AND t.external->'dispatchFailure'->>'kind' IS DISTINCT FROM 'transient' AND coalesce(j.result->>'detail',j.detail,'')!~*'timeout|timed out|connection|fetch failed|worker lease expired|429|500|502|503|504' THEN reason:=coalesce(t.details,j.detail,'No evidence supports a safe transient dispatch recovery.');action_needed:='Resolve the recorded failure; automatic repetition of an unclassified failure is not authorized.';
  END IF;
 END IF;
 IF reason IS NOT NULL THEN
  IF j.result->'dispatchRecoveryBlocker'->>'key'=recovery_key THEN UPDATE mission_assignments SET available_at=now()+interval '15 minutes' WHERE id=j.id;RETURN false; END IF;
  UPDATE mission_assignments SET status='failed',lease=null,lease_until=null,available_at=now()+interval '15 minutes',
   result=coalesce(result,'{}')||jsonb_build_object('detail',reason,'dispatchRecoveryBlocker',jsonb_build_object('key',recovery_key,'minimumAction',action_needed,'sourceFailure',source_failure)),detail=reason,updated_at=now() WHERE id=j.id;
  UPDATE agent_missions SET status='blocked',detail=reason,updated_at=now() WHERE id=m.id;
  UPDATE work_projects SET status='blocked',detail=reason,impediment=jsonb_build_object('kind','blocked','step','development','impediment',reason,'attempted',jsonb_build_array('Inspected the saved task, scope, leases, checkpoints and max(actual,reserved) charges.'),'minimumAction',action_needed),lease=null,lease_until=null,updated_at=now() WHERE id=p.id;
  INSERT INTO project_events(project_id,event,data) VALUES(p.id,'development_dispatch_recovery_blocked',jsonb_build_object('task',j.id,'key',recovery_key,'reason',reason,'minimumAction',action_needed));
  RETURN false;
 END IF;
 -- Keep attempts, task/request IDs, approved payload, source receipts, execution
 -- marker and all calls/reservations intact. A fresh fenced worker only polls
 -- after attempted=true; it cannot submit a second issue.
 IF t.id IS NOT NULL THEN UPDATE agent_tasks SET status=CASE WHEN status='ready' THEN 'ready' WHEN attempted THEN 'dispatching' WHEN status='draft' THEN 'draft' ELSE 'dispatching' END,updated_at=now() WHERE id=t.id; END IF;
 UPDATE mission_assignments SET status='waiting_external',lease=null,lease_until=null,available_at=now(),updated_at=now() WHERE id=j.id;
 UPDATE agent_missions SET status='running',updated_at=now() WHERE id=m.id;
 UPDATE work_projects SET status='running',lease=null,lease_until=null,impediment=null,detail='Resuming the same approved development task from saved dispatch evidence; prior charges remain recorded.',updated_at=now() WHERE id=p.id;
 INSERT INTO project_events(project_id,event,data) VALUES(p.id,'development_dispatch_recovered',jsonb_build_object('task',j.id,'key',recovery_key,'reconcileOnly',attempted,'mission',m.id,'scope',p.approved_hash));
 RETURN true;
END $function$;

CREATE OR REPLACE FUNCTION public.retry_game_specification(p_id uuid, p_actor uuid, p_chat uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare p work_projects;m agent_missions;j mission_assignments;charged bigint;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from work_projects where id=p_id and actor_id=p_actor and chat_id=p_chat for update;
 if not found or p.status<>'blocked' or p.phase<>'specification' or p.profile<>'game' or p.deadline<=now() or p.active_mission_id is null then return false;end if;
 select * into m from agent_missions where id=p.active_mission_id and project_id=p.id for update;
 if not found or m.status<>'blocked' or m.project_kind<>'specification' or m.repository_id is not null or m.project_evidence->>'projectProfile' is distinct from 'game' or m.deadline<=now() or m.calls>=m.max_calls or greatest(m.reserved_tokens,m.actual_tokens)>=m.token_allowance then return false;end if;
 select coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) into charged from agent_missions where project_id=p.id;
 if charged>=p.token_allowance then return false;end if;
 select * into j from mission_assignments a where mission_id=m.id and role in ('compose','revise') and status='failed' and (
  (attempts=1 and result->>'detail'='Model output incomplete: incomplete' and (result->>'incompleteReason' is null or result->>'incompleteReason'='max_output_tokens')) or
  (attempts>=2 and attempts<m.max_calls and length(coalesce(result->>'rejectedSpecification','')) between 1 and 200000 and length(coalesce(result->>'specificationValidationFeedback',''))>0
   and not exists(select 1 from project_events e where e.project_id=p.id and e.event='game_specification_validation_retry' and e.data->>'jobId'=a.id::text and coalesce((e.data->>'attemptsUsed')::integer,a.attempts)=a.attempts)) or
  (attempts=2 and result->>'specificationValidationFeedback' like 'Specification exceeds the bounded approval/evidence package;%'
   and exists(select 1 from project_events e where e.project_id=p.id and e.event='game_specification_output_retry' and e.data->>'jobId'=a.id::text)
   and not exists(select 1 from project_events e where e.project_id=p.id and e.event='game_specification_validation_retry' and e.data->>'jobId'=a.id::text))
 ) order by created_at limit 1 for update;
 if not found then return false;end if;
 update mission_assignments set status='queued',lease=null,lease_until=null,available_at=now(),detail=case when j.attempts>=2 then 'Repairing the saved validation failure with its rejected draft and actionable feedback.' when j.result->>'incompleteReason' is null then 'Explicitly resumed legacy specification; original provider stop reason is unknown.' else 'Retrying the output-limited game specification with bounded compact JSON.' end,updated_at=now() where id=j.id;
 update agent_missions set status='running',detail='Retrying the incomplete specification; all prior usage remains charged.',updated_at=now() where id=m.id;
 update work_projects set status='running',lease=null,lease_until=null,detail=case when j.attempts>=2 then 'Repairing the saved specification once; all prior attempts, calls, charges and limits remain.' when j.result->>'incompleteReason' is null then 'Explicit Resume accepted for the saved legacy specification. Its original provider stop reason remains unknown; prior work, charges and limits remain.' else 'Completing the saved game specification; prior work, charges and limits remain.' end,updated_at=now() where id=p.id returning * into p;
 insert into project_events(project_id,event,data) values(p.id,case when j.attempts>=2 then 'game_specification_validation_retry' else 'game_specification_output_retry' end,jsonb_build_object('missionId',m.id,'jobId',j.id,'attemptsUsed',j.attempts,'chargedTokens',charged,'trigger','explicit_resume','classification',case when j.attempts>=2 then case when j.result->>'rejectedSpecification' is not null then 'saved_specification_validation' else 'shared_contract_size_validation' end when j.result->>'incompleteReason' is null then 'legacy_unknown_explicit_resume' else 'max_output_tokens' end,'sourceIncompleteReason',j.result->>'incompleteReason'));
 perform project_publish(p.id,p.detail);return true;
end $function$;

CREATE OR REPLACE FUNCTION public.retry_project_review(p_id uuid, p_actor uuid, p_chat uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare p work_projects;m agent_missions;j mission_assignments;charged bigint;begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into strict p from work_projects where id=p_id and actor_id=p_actor and chat_id=p_chat for update;
 if p.status<>'blocked' or p.active_mission_id is null or p.deadline<=now() then return null;end if;
 select * into m from agent_missions where id=p.active_mission_id and project_id=p.id for update;
 if not found or m.status<>'blocked' or m.project_kind is distinct from p.phase or m.deadline<=now() or m.calls>=m.max_calls or greatest(m.reserved_tokens,m.actual_tokens)>=m.token_allowance then return null;end if;
 select coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) into charged from agent_missions where project_id=p.id;
 if charged>=p.token_allowance then return null;end if;
 select * into j from mission_assignments where mission_id=m.id and role='review' and status='failed' and attempts=1
 and (result->>'detail'='Invalid task conflict provenance' or result->>'detail' like 'Independent assessment contract validation failed:%' or (m.project_kind='research' and m.project_evidence->'researchRecovery'->>'sourceMissionId' is not null and result->>'detail'='Mission evidence exceeds bounded context. Narrow the objective or deliverable.')) order by created_at limit 1 for update;
 if not found then return null;end if;
 update mission_assignments set status='queued',lease=null,lease_until=null,available_at=now(),
  result=coalesce(result,'{}'::jsonb)||case when j.result->>'detail'='Mission evidence exceeds bounded context. Narrow the objective or deliverable.' then jsonb_build_object('reviewPhase','comparison','contextRepairSource',j.result->>'detail') else jsonb_build_object('reviewPhase','assessment','reviewContractFeedback',left(j.result->>'detail',600)) end,
  detail='Retrying the failed independent review once against its original sources.',updated_at=now() where id=j.id;
 update agent_missions set status='running',detail='Retrying the failed independent review; existing calls, charges and deadline remain.',updated_at=now() where id=m.id;
 update work_projects set status='running',lease=null,lease_until=null,detail='Retrying source validation for the saved independent review. Prior work, attempts, usage charges and limits are preserved.',updated_at=now() where id=p.id returning * into p;
 insert into project_events(project_id,event,data) values(p.id,'review_retry',jsonb_build_object('mission_id',m.id,'job_id',j.id,'attempts_used',j.attempts,'charged_tokens',charged));
 perform project_publish(p.id,p.detail);return to_jsonb(p);
end $function$;

CREATE OR REPLACE FUNCTION public.specification_call_capacity(p_id uuid, p_lease uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare j mission_assignments; m agent_missions; capacity jsonb; stage_cap integer; spent bigint; version text;
begin
 capacity:=mission_call_capacity(p_id,p_lease);
 select * into j from mission_assignments where id=p_id;
 select * into m from agent_missions where id=j.mission_id;
 version:=m.project_evidence->'specificationBudget'->>'version';
 if capacity->>'authorized' is distinct from 'true' or m.project_kind is distinct from 'specification' or coalesce(version,'') not in ('1','2') then return null;end if;
 if version='2' then
  if not exists(select 1 from benchmark_full_continuations c where c.id::text=m.project_evidence->>'benchmarkContinuationId' and benchmark_continuation_live(c.id,c.account_id,m.project_id)) then return null;end if;
  
  select (c.plan->'specificationStages'->>(case when j.role='compose' then 'compose' when j.role='revise' then 'revision' when j.job_key='review_again' then 'reviewAgain' when j.role='review' then 'review' else '' end))::integer
   into stage_cap from benchmark_full_continuations c where c.id::text=m.project_evidence->>'benchmarkContinuationId';
  stage_cap:=coalesce(stage_cap,0);
 else stage_cap:=case when j.role='compose' then 30000 when j.role='revise' then 40000 when j.role='review' then 24000 else 0 end;end if;
 select coalesce(sum(case when status='completed' and actual_tokens is not null then actual_tokens else greatest(reserved_tokens,coalesce(actual_tokens,0)) end),0)
 into spent from mission_calls where job_id=j.id;
 return capacity||jsonb_build_object(
  'remainingTokens',capacity->'sharedRemainingTokens',
  'stageRemainingTokens',least(greatest(0,stage_cap-spent),(capacity->>'remainingTokens')::bigint));
end $function$;

CREATE OR REPLACE FUNCTION public.task4a_current_continuation_id(p_project uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
 with tips as (
  select a.id from public.project_continuation_authorizations a
  where a.project_id=p_project and not exists(
   select 1 from public.project_continuation_authorizations child
   where child.predecessor_id=a.id
  )
 )
 -- Cardinality-gated selection: UUID has no MAX aggregate on supported PG.
 -- A value is only returned for exactly one terminal authorization.
 select case when count(*)=1 then (array_agg(id))[1] else null::uuid end from tips;
$function$;

CREATE OR REPLACE FUNCTION public.try_reserve_mission_capacity(p_id uuid, p_lease uuid, p_call uuid, p_model text, p_tokens integer, p_routing boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
 j mission_assignments; m agent_missions; project_limit bigint; project_used bigint;
 authority project_continuation_authorizations; price model_registry;
 existing_tokens bigint; existing_calls integer; existing_dollars numeric;
 upper_dollars numeric; evidence jsonb; model_provider text; chosen_model text;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into j from mission_assignments where id=p_id;if not found then return false;end if;
 select * into m from agent_missions where id=j.mission_id for update;
 select * into j from mission_assignments where id=p_id for update;
 if m.project_id is not null then
  select benchmark_effective_project_cap(id) into project_limit from work_projects
   where id=m.project_id and status='running' and active_mission_id=m.id and deadline>now();
  if not found then return false;end if;
 end if;
 if m.status not in ('running','awaiting_approval')
  or benchmark_effective_mission_deadline(m.id)<=now()
  or j.status<>'running' or j.lease is distinct from p_lease or j.lease_until<=now()
 then return false;end if;
 if p_tokens is null or p_tokens not between 1 and 120000 or p_call is null or p_routing is null
  or coalesce(length(p_model),0) not between 1 and 300
  or exists(select 1 from mission_calls where id=p_call) then return false;end if;
 if (p_routing and m.routing_calls>=benchmark_effective_mission_call_limit(m.id,benchmark_effective_mission_continuation(m.id))*3)
  or (not p_routing and m.calls>=benchmark_effective_mission_call_limit(m.id,benchmark_effective_mission_continuation(m.id)))
  or greatest(m.reserved_tokens,m.actual_tokens)+p_tokens>benchmark_effective_mission_allowance(m.id,benchmark_effective_mission_continuation(m.id))
 then return false;end if;
 if m.project_id is not null then
  select coalesce(sum(greatest(reserved_tokens,actual_tokens)),0) into project_used
   from agent_missions where project_id=m.project_id;
  if project_used+p_tokens>project_limit then return false;end if;
  select * into authority from project_continuation_authorizations
   where id=public.task4a_current_continuation_id(m.project_id);
  -- Never turn missing or ambiguous Task 4A successor authority into an
  -- unmetered mission-call reservation. Unrelated ordinary projects keep
  -- their existing no-Task4A-continuation behavior.
  if m.project_id='6d1c29f1-b31e-47a5-aabb-cbcf1326f388'::uuid
     and authority.id is null and (exists(select 1 from public.project_continuation_authorizations existing
     where existing.project_id=m.project_id)
     or exists(select 1 from public.work_projects project_state
       where project_state.id=m.project_id and project_state.phase in ('development','assessment')))
  then return false;end if;
  if found then
   if authority.deadline<=clock_timestamp() or authority.revoked_at is not null or authority.authorized_at>clock_timestamp()
    or p_model<>all(authority.allowed_models) then return false;end if;
   model_provider:=split_part(p_model,':',1);
   chosen_model:=substring(p_model from length(model_provider)+2);
   select * into price from model_registry where provider_name=model_provider and model_id=chosen_model;
   if not found or price.is_active is distinct from true
    or price.pricing_status is distinct from 'verified'
    or price.pricing_verified_at is null or price.pricing_verified_at<now()-interval '24 hours'
    or price.pricing_verified_at>now()
    or coalesce(price.pricing_input_per_1m,0)<=0 or coalesce(price.pricing_output_per_1m,0)<=0
    or price.source_metadata->>'pricing_verification_source'
       is distinct from 'https://developers.openai.com/api/docs/models/'||chosen_model
    or model_provider<>'openai' then return false;end if;
   select coalesce(sum(greatest(c.reserved_tokens,coalesce(c.actual_tokens,0))),0),
          count(*),coalesce(sum(c.project_reserved_microusd),0)
     into existing_tokens,existing_calls,existing_dollars
    from mission_calls c where c.project_continuation_id=authority.id;
   if exists(select 1 from mission_calls c where c.project_continuation_id=authority.id
     and (c.status='uncertain' or c.actual_tokens>c.reserved_tokens)) then return false;end if;
   upper_dollars:=ceil(p_tokens*greatest(price.pricing_input_per_1m,price.pricing_output_per_1m)*1.65);
   if existing_tokens+p_tokens>authority.incremental_tokens
    or existing_calls+1>authority.incremental_calls
    or existing_dollars+upper_dollars>authority.incremental_microusd then return false;end if;
   -- Protect final assessment and completion capacity until the assigned stage.
   if m.project_kind<>'assessment' and
      (existing_tokens+p_tokens+authority.assessment_reserve_tokens+authority.completion_reserve_tokens>authority.incremental_tokens
       or existing_calls+1+authority.assessment_reserve_calls+authority.completion_reserve_calls>authority.incremental_calls)
    then return false;end if;
   if m.project_kind='assessment' and j.role<>'review' and
      (existing_tokens+p_tokens+authority.completion_reserve_tokens>authority.incremental_tokens
       or existing_calls+1+authority.completion_reserve_calls>authority.incremental_calls)
    then return false;end if;
   evidence:=jsonb_build_object('source',price.source_metadata->>'pricing_verification_source',
    'verifiedAt',price.pricing_verified_at,'model',p_model,
    'inputPerMillionUsd',price.pricing_input_per_1m,
    'outputPerMillionUsd',price.pricing_output_per_1m,
    'upperBoundMultiplier',1.65,'priceBasis','conservative_reserved_tokens',
    'phase',m.project_kind,'role',j.role);
  end if;
 end if;
 insert into mission_calls(id,job_id,lease,model,reserved_tokens,
  project_continuation_id,project_reserved_microusd,project_pricing_evidence)
 values(p_call,j.id,p_lease,p_model,p_tokens,
  authority.id,case when authority.id is null then null else upper_dollars end,evidence);
 update agent_missions set calls=calls+case when p_routing then 0 else 1 end,
   routing_calls=routing_calls+case when p_routing then 1 else 0 end,
   reserved_tokens=reserved_tokens+p_tokens,updated_at=now() where id=m.id;
 update mission_assignments set heartbeat_at=now(),lease_until=now()+interval '6 minutes' where id=j.id;
 return true;
end $function$;

-- The triggers that run them.
CREATE TRIGGER project_org_call_settle BEFORE UPDATE ON public.mission_calls FOR EACH ROW WHEN (((NOT (old.provider_receipt IS DISTINCT FROM new.provider_receipt)) OR ((to_jsonb(old.*) - 'provider_receipt'::text) IS DISTINCT FROM (to_jsonb(new.*) - 'provider_receipt'::text)))) EXECUTE FUNCTION project_org_call_settlement();
CREATE TRIGGER project_org_native_admission BEFORE INSERT ON public.benchmark_budget_calls FOR EACH ROW EXECUTE FUNCTION project_org_native_guard();
CREATE TRIGGER project_org_native_exposure BEFORE INSERT ON public.benchmark_dollar_exposures FOR EACH ROW EXECUTE FUNCTION project_org_native_guard();
CREATE TRIGGER project_org_native_settle AFTER UPDATE ON public.benchmark_dollar_exposures FOR EACH ROW EXECUTE FUNCTION project_org_native_settlement();
CREATE TRIGGER project_package_settled_call AFTER UPDATE ON public.mission_calls FOR EACH ROW WHEN (((NOT (old.provider_receipt IS DISTINCT FROM new.provider_receipt)) OR ((to_jsonb(old.*) - 'provider_receipt'::text) IS DISTINCT FROM (to_jsonb(new.*) - 'provider_receipt'::text)))) EXECUTE FUNCTION project_package_settlement();
CREATE TRIGGER project_package_settled_native AFTER UPDATE ON public.benchmark_dollar_exposures FOR EACH ROW EXECUTE FUNCTION project_package_settlement();
