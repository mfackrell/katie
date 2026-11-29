-- Management remains nonexecuting. A Project Director may own the same bounded
-- SMART delegation used by subordinate managers, without inventing a department.
-- No authority, appointments, assignments or historical receipts change here.
BEGIN;
DO $patch$
DECLARE change record;body text;
BEGIN
 FOR change IN SELECT * FROM (VALUES
 ('project_org_reporting_guard()',
  $old$parent.kind='project_director' and (new.kind<>'manager' or new.management_level<>'functional_director')$old$,
  $new$parent.kind='project_director' and new.kind='manager' and new.management_level<>'functional_director'$new$),
 ('project_org_reporting_guard()',
  'Reporting level violation: Project Director commissions Functional Directors; supervisors commission workers only',
  'Reporting level violation: Project Director commissions workers or Functional Directors; supervisors commission workers only'),
 ('project_org_decide_hierarchy(uuid,uuid,jsonb)',
  $old$ if n.kind='project_director' and ((c->>'action'='appoint' and c->>'kind' is distinct from 'manager') or c->>'action'='assign') then
 raise exception 'Project Director may commission only Functional Directors and cannot assign execution work';end if;$old$,
  $new$ -- Direct worker delegation authenticates the same immediate management owner.
 -- Reporting, SMART contracts and execution identity remain independently guarded.$new$),
 ('project_org_decide_hierarchy(uuid,uuid,jsonb)',
  $old$ or (n.kind='project_director' and jsonb_array_length(c->'organizations')<1)$old$,
  ''),
 ('project_org_decide_before_exception_recovery(uuid,uuid,jsonb)',
  $old$where coalesce(command->>'action','') not in ('plan','appoint','ready')$old$,
  $new$where coalesce(command->>'action','') not in ('plan','appoint','ready')
  or command->>'action'='appoint' and (command->>'kind' is distinct from 'manager'
   or coalesce(command->>'managementLevel','functional_director')<>'functional_director')$new$),
 ('project_smart_contract(uuid,uuid,uuid,text,jsonb,uuid,uuid,uuid)',
  $old$n.kind<>'manager' or w.id is null$old$,
  $new$n.kind not in ('manager','project_director') or w.id is null$new$),
 ('project_smart_admit(uuid,bigint)',
  $old$id=c.manager_id and kind='manager' and status in ('active','accepted')$old$,
  $new$id=c.manager_id and kind in ('manager','project_director') and status in ('active','accepted')$new$),
 ('project_package_command(uuid,uuid,jsonb)',
  $old$if n.kind<>'manager' then raise exception 'Only the immediate Functional Director may commission or evaluate execution packages';end if;$old$,
  $new$if n.kind not in ('manager','project_director') then raise exception 'Only the immediate management owner may commission or evaluate execution packages';end if;
 if n.kind='project_director' and c->>'action'='commission_package' and (
  jsonb_typeof(p.spec->'milestones') is distinct from 'array'
  or jsonb_array_length(p.spec->'milestones')<>1
  or (c->>'milestoneIndex')::integer is distinct from 0
  or p.spec->'finalContract' is null or p.spec->'finalContract'='null'::jsonb
  or p.spec->'milestones'->0->'contract' is distinct from p.spec->'finalContract')
 then raise exception 'Direct Project Director package must cover the single approved whole-goal contract';end if;$new$),
 ('project_package_command(uuid,uuid,jsonb)',
  $old$then raise exception 'Package exceeds worker scope';end if;
 end loop;$old$,
  $new$then raise exception 'Package exceeds worker scope';end if;
 end loop;
 if n.kind='project_director' and (
  (select count(*) from project_organization_nodes where project_id=p.id and parent_id is not null)<>2
  or c->>'writerId' is distinct from c->>'workerId'
  or exists(select 1 from project_organization_nodes where project_id=p.id and kind='manager')
  or exists(select 1 from project_organization_nodes where id=(c->>'reviewerId')::uuid and 'development'=any(tools)))
 then raise exception 'Direct Project Director package requires exactly its developer/composer and an analysis-only independent reviewer';end if;$new$),
 ('finish_work_project_lifecycle(uuid,uuid,text,jsonb)',
  $old$id=wp.manager_id and org.kind='manager' and status='active'$old$,
  $new$id=wp.manager_id and org.kind in ('manager','project_director') and status='active'$new$),
 ('finish_work_project_lifecycle(uuid,uuid,text,jsonb)',
  $old$agents:=p.team;$old$,
  $new$agents:=p.team;
   -- The original default roster is not authority for unappointed workers.
   -- A direct two-worker organization supplies its actual capable identities.
   if p.organization_version=1 and kind in ('research','specification','assessment')
   and (select count(*) from project_organization_nodes where project_id=p.id and parent_id is not null)=2
   and not exists(select 1 from project_organization_nodes org where org.project_id=p.id and org.kind='manager') then
    select array[developer.agent_id,reviewer.agent_id] into agents
    from project_organization_nodes root
    join project_organization_nodes developer on developer.parent_id=root.id and developer.project_id=p.id
    join project_organization_nodes reviewer on reviewer.parent_id=root.id and reviewer.project_id=p.id and reviewer.id<>developer.id
    where root.project_id=p.id and root.kind='project_director' and root.status='active'
     and developer.kind='worker' and developer.status in ('active','accepted') and developer.deadline>now()
     and array['development','analysis']::text[]<@developer.tools
     and reviewer.kind='worker' and reviewer.status in ('active','accepted') and reviewer.deadline>now()
     and 'analysis'=any(reviewer.tools) and not 'development'=any(reviewer.tools);
    if agents is null then raise exception 'Direct project requires its appointed capable developer and independent reviewer';end if;
   end if;$new$),
 ('finish_work_project_lifecycle(uuid,uuid,text,jsonb)',
  $old$perform create_mission(mid,goal,agents,120,$old$,
  $new$perform create_mission(mid,goal,array(select agent from unnest(agents) with ordinality selected(agent,position) group by agent order by min(position)),120,$new$),
 ('project_org_amend_delegation(uuid,uuid,jsonb)',
  $old$(n.kind='project_director' and (ch.kind<>'manager' or ch.management_level<>'functional_director'))$old$,
  $new$(n.kind='project_director' and ch.kind='manager' and ch.management_level<>'functional_director')$new$)
 ) AS edits(signature,old_text,new_text) LOOP
  body:=pg_get_functiondef(('public.'||change.signature)::regprocedure);
  IF (length(body)-length(replace(body,change.old_text,'')))/length(change.old_text)<>1
  THEN RAISE EXCEPTION 'Unexpected direct commissioning guard: %',change.signature;END IF;
  EXECUTE replace(body,change.old_text,change.new_text);
 END LOOP;

 -- A real appointment/scope decision must be followed by a separate package
 -- decision. Preserve that existing lifecycle for a direct ordinary owner.
 body:=pg_get_functiondef('public.project_org_decide_hierarchy(uuid,uuid,jsonb)'::regprocedure);
 IF (length(body)-length(replace(body,
  $anchor$ update project_organization_nodes set decision_needed=(kind='project_director' and not project_org_plan_ready(n.id)) where id=n.id;$anchor$,'')))
  /length($anchor$ update project_organization_nodes set decision_needed=(kind='project_director' and not project_org_plan_ready(n.id)) where id=n.id;$anchor$)<>1
 THEN RAISE EXCEPTION 'Unexpected direct commissioning continuation';END IF;
 EXECUTE replace(body,
  $anchor$ update project_organization_nodes set decision_needed=(kind='project_director' and not project_org_plan_ready(n.id)) where id=n.id;$anchor$,
  $replacement$ update project_organization_nodes set decision_needed=(kind='project_director' and not project_org_plan_ready(n.id)) where id=n.id;
 if n.kind='project_director' and n.status='active' and p.phase='development'
 and p.approved_hash is not null and p.approved_hash=p.approval_hash
 and jsonb_array_length(p.spec->'milestones')=1
 and p.spec->'milestones'->0->'contract'=p.spec->'finalContract'
 and 'development'=any(n.tools)
 and exists(select 1 from project_organization_scope_grants g where g.node_id=n.id and g.scope_hash=p.approved_hash and cardinality(g.paths)>0)
 and not exists(select 1 from project_work_packages w where w.project_id=p.id and w.milestone_index=p.milestone_index)
 and exists(select 1 from project_organization_nodes w where w.parent_id=n.id and w.kind='worker' and w.status='active' and w.deadline>now() and 'development'=any(w.tools))
 and exists(select 1 from jsonb_array_elements(p_commands) cmd where
  (cmd->>'action'='appoint' and cmd->>'kind'='worker' and ((cmd->'tools')?'development' or (cmd->'tools')?'analysis'))
  or (cmd->>'action'='grant_scope' and exists(select 1 from project_organization_nodes w where w.id::text=cmd->>'nodeId' and w.parent_id=n.id and w.kind='worker' and 'development'=any(w.tools))))
 then update project_organization_nodes set decision_needed=true where id=n.id;end if;$replacement$);
END
$patch$;
COMMIT;
