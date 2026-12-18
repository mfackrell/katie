-- Minimal schema for the controller hygiene regression tests: only the tables,
-- columns and collaborating functions that exception supersession, the owner
-- wait predicate, the stall watchdog and organization scheduling read or write.
-- Collaborators outside those paths are small stand-ins that record what the
-- real ones would be asked to do.
do $roles$
declare name text;
begin
 -- Roles are cluster-wide; a second fixture database in the same cluster reuses them.
 foreach name in array array['anon','authenticated','service_role'] loop
  if not exists(select 1 from pg_roles where rolname=name) then execute format('create role %I nologin',name); end if;
 end loop;
end
$roles$;

create table work_projects(
 id uuid primary key, actor_id uuid, chat_id uuid, active_mission_id uuid,
 status text not null default 'running', phase text not null default 'development',
 milestone_index integer not null default 0, organization_version integer not null default 1,
 deadline timestamptz not null default now()+interval '3 days',
 approved_hash text, approval_hash text, objective text not null default '', clarifications text not null default '',
 spec jsonb, baseline_sha text, verified_sha text, preview jsonb, completion_contract jsonb, result text, detail text, impediment jsonb,
 lease uuid, lease_until timestamptz, progress_signature text, progress_since timestamptz, error_signature text,
 repeated_errors integer not null default 0, failures integer not null default 0,
 cycles integer not null default 0, max_cycles integer not null default 8, max_missions integer not null default 120,
 token_allowance bigint not null default 600000, team uuid[],
 created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table agent_missions(
 id uuid primary key, project_id uuid, status text not null default 'running', project_kind text, project_evidence jsonb,
 result text, detail text, deadline timestamptz,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table mission_assignments(
 id uuid primary key, mission_id uuid, role text, job_key text, agent_id uuid, status text not null default 'queued',
 attempts integer not null default 0, result jsonb, detail text, payload jsonb not null default '{}'::jsonb,
 lease uuid, lease_until timestamptz, heartbeat_at timestamptz, available_at timestamptz,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table agent_tasks(
 id uuid primary key, kind text not null default 'development', status text not null default 'submitted',
 external jsonb not null default '{}'::jsonb, details text,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table mission_calls(
 id uuid primary key default gen_random_uuid(), job_id uuid, lease uuid, status text not null default 'completed',
 reserved_tokens bigint not null default 0, actual_tokens bigint, created_at timestamptz not null default now());

create table project_organization_authority(project_id uuid primary key, owner_id uuid, objective_hash text, autonomous_execution boolean not null default true);
create table project_organization_nodes(
 id uuid primary key, project_id uuid not null, parent_id uuid, kind text not null, status text not null default 'active',
 decision_needed boolean not null default false, deadline timestamptz not null default now()+interval '3 days',
 depth integer not null default 0, created_at timestamptz not null default now());
create table project_organization_assignments(assignment_id uuid not null, node_id uuid not null, contract_hash text, created_at timestamptz not null default now());
create table project_organization_exceptions(
 id uuid primary key default gen_random_uuid(), project_id uuid not null, origin_id uuid not null, owner_id uuid not null,
 reason text not null check (reason in ('routine','authority','scope','resources','dependency','security','objective')),
 detail text not null, status text not null default 'open' check (status in ('open','resolved','owner_required')),
 resolution text, created_at timestamptz not null default now());
create table project_organization_decisions(
 id uuid primary key default gen_random_uuid(), project_id uuid not null, node_id uuid not null, assignment_id uuid not null,
 decision jsonb not null, created_at timestamptz not null default now());
create table project_organization_scope_grants(node_id uuid not null, scope_hash text not null, paths text[] not null default '{}', parent_id uuid);
create table project_organization_work(id uuid primary key default gen_random_uuid(), project_id uuid, node_id uuid, mission_id uuid, status text);
create table project_scope_ratification_approvals(proposal_id uuid primary key default gen_random_uuid(), project_id uuid not null, scope_hash text not null, approved_at timestamptz not null default now());
create table project_work_packages(
 id uuid primary key, project_id uuid not null, manager_id uuid not null, worker_id uuid, milestone_index integer not null default 0,
 status text not null default 'queued', evidence jsonb, findings jsonb, created_at timestamptz not null default now());
create table project_work_package_attempts(package_id uuid not null, attempt integer not null, mission_id uuid not null, base_sha text);
create table project_events(
 id uuid primary key default gen_random_uuid(), project_id uuid not null, event text not null, data jsonb not null,
 created_at timestamptz not null default now());
create table project_runs(id uuid primary key default gen_random_uuid(), project_id uuid, mission_id uuid, kind text, outcome jsonb);
create table project_provider_requests(id uuid primary key default gen_random_uuid(), project_id uuid);
create table project_execution_windows(id uuid primary key default gen_random_uuid(), project_id uuid, owner_id uuid, cutoff timestamptz);
create table project_coding_capacity_authority(project_id uuid primary key);
create table project_provider_execution(project_id uuid primary key);

create table benchmark_native_spending_approvals(
 id uuid primary key, task_id uuid, project_id uuid, account_id uuid, owner_id uuid, actor_id uuid, chat_id uuid,
 mission_assignment_id uuid, trial_id uuid, revoked_at timestamptz, consumed_at timestamptz, deadline timestamptz,
 developer_authority jsonb, previous_developer_approval_id uuid, created_at timestamptz not null default now());
create table benchmark_budget_accounts(id uuid primary key, arm text, developer_project_id uuid, developer_task_id uuid, owner_actor_id uuid, frozen_at timestamptz);
create table benchmark_budget_calls(id uuid primary key default gen_random_uuid(), account_id uuid, legacy_mission_call_id uuid, state text not null);
create table benchmark_execution_grants(
 id uuid primary key, developer_approval_id uuid, account_id uuid, mission_assignment_id uuid,
 deadline timestamptz, revoked_at timestamptz, stopped_at timestamptz);
create table benchmark_lifecycle_proposals(
 id text primary key, owner_id uuid not null, task_id uuid not null, project_id uuid not null,
 proposal jsonb not null default '{}'::jsonb, checkpoint jsonb not null default '{}'::jsonb,
 created_at timestamptz not null default now(), expires_at timestamptz not null);
create table benchmark_lifecycle_decisions(
 proposal_id text primary key, owner_id uuid not null, decision text not null, developer_approval_id uuid,
 created_at timestamptz not null default now());
create table benchmark_full_continuations(id uuid primary key, project_id uuid, account_id uuid, plan_hash text);

-- Stand-ins for collaborators outside the tested paths.
create table fixture_published(project_id uuid, body text, created_at timestamptz not null default clock_timestamp());
create function project_publish(p_project uuid,p_body text) returns void language sql as
 $$insert into fixture_published(project_id,body) values(p_project,p_body)$$;
create function project_provider_mode(uuid) returns boolean language sql stable as $$select false$$;
create function project_org_accepted_assessment_window(uuid) returns jsonb language sql stable as $$select null::jsonb$$;
create function project_org_package_visual_correction_window(uuid) returns jsonb language sql stable as $$select null::jsonb$$;
create function project_org_package_visual_correction_activate(uuid) returns boolean language sql as $$select false$$;
create function benchmark_effective_project_cap(p_project uuid) returns bigint language sql stable as
 $$select token_allowance from work_projects where id=p_project$$;
create function project_org_retained_native_build_wait(uuid) returns boolean language sql stable as $$select false$$;
create function project_org_direct_package_evidence(uuid) returns jsonb language sql stable as $$select null::jsonb$$;
create function project_org_package_execution_required(uuid) returns boolean language sql stable as $$select false$$;
create function project_provider_continued(uuid) returns boolean language sql stable as $$select false$$;

-- The lifecycle writer: only the two outcomes the watchdog path produces, with
-- the same effects on the project row and its event log as the real one.
create function finish_work_project_lifecycle(p_id uuid,p_lease uuid,p_action text,p_data jsonb default '{}'::jsonb)
returns boolean language plpgsql set search_path to 'public' as $$
declare p work_projects;
begin
 select * into p from work_projects where id=p_id for update;
 if not found or p.status<>'running' or p.lease is distinct from p_lease or p.lease_until<=now() or p.deadline<=now() then return false; end if;
 if p_action='block' then update work_projects set status='blocked',detail=p_data->>'detail' where id=p.id;
 elsif p_action='wait' then update work_projects set detail=coalesce(p_data->>'detail',detail) where id=p.id;
 else raise exception 'Fixture lifecycle writer supports wait and block only';
 end if;
 insert into project_events(project_id,event,data) values(p.id,p_action,p_data);
 update work_projects set lease=null,lease_until=null,failures=0,updated_at=now() where id=p.id;
 return true;
end $$;

-- The lower scheduling boundary: commissions one management mission for the
-- deepest armed manager and makes it the active mission, as the real
-- hierarchy scheduler does, without purchasing inference.
create function project_org_schedule_hierarchy(p_project uuid,p_lease uuid) returns jsonb language plpgsql set search_path to 'public' as $$
declare p work_projects; n project_organization_nodes; mid uuid:=gen_random_uuid();
begin
 select * into p from work_projects where id=p_project and lease=p_lease and p_lease is not null and lease_until>now() and status='running' and deadline>now();
 if p.id is null then raise exception 'Project lease required'; end if;
 select * into n from project_organization_nodes where project_id=p.id and kind<>'worker' and status='active' and decision_needed and deadline>now()
  order by depth desc,created_at,id limit 1;
 if n.id is null then return null; end if;
 insert into agent_missions(id,project_id,status,project_kind,project_evidence)
  values(mid,p.id,'running','management',jsonb_build_object('organizationNodeId',n.id,'previousMissionId',p.active_mission_id));
 insert into mission_assignments(id,mission_id,role,status) values(gen_random_uuid(),mid,'work','queued');
 update work_projects set active_mission_id=mid where id=p.id;
 return jsonb_build_object('nodeId',n.id,'missionId',mid);
end $$;

-- The outer recovery wrapper adds nothing on these paths: it hands over to the
-- package review scheduling loaded from the predecessor.
create function project_org_schedule_before_exception_recovery(p_project uuid,p_lease uuid) returns jsonb language plpgsql set search_path to 'public' as $$
begin
 return project_org_schedule_before_director_recovery(p_project,p_lease);
end $$;
