BEGIN;
-- Explicit mode of the existing isolated reader, never an owner offer,
-- decision or dispatch. Existing arities and their bodies remain unchanged.
DO $patch$
DECLARE body text; original text; item record;
BEGIN
 body:=pg_get_functiondef('public.project_org_retained_wip_capacity_source(uuid,uuid)'::regprocedure);
 IF position('FUNCTION public.project_org_retained_wip_capacity_source(p_job uuid, p_package uuid)' IN body)=0
  OR position('AND manager.detail=''NATIVE_PACKAGE_CLEAN_BASELINE_DENIED: WIP inventory contradicts clean baseline diagnostics''' IN body)=0
  OR position('SELECT jsonb_build_object(''assignmentId''' IN body)=0
 THEN RAISE EXCEPTION 'Unexpected retained inspection source predecessor'; END IF;
 body:=replace(body,'FUNCTION public.project_org_retained_wip_capacity_source(p_job uuid, p_package uuid)',
  'FUNCTION public.project_org_retained_wip_capacity_source(p_job uuid, p_package uuid, p_inspection text)');
 body:=replace(body,'SELECT jsonb_build_object(''assignmentId''',
  'SELECT jsonb_build_object(''inspectionKind'',''rejected-checkpoint-inspection'',''assignmentId''');
 body:=replace(body,'AND manager.detail=''NATIVE_PACKAGE_CLEAN_BASELINE_DENIED: WIP inventory contradicts clean baseline diagnostics''',
  $new$AND p_inspection='rejected-checkpoint-inspection'
 AND offer.checkpoint->>'kind'='authenticated-retained-wip-capacity'
 AND manager.detail='NATIVE_WIP_RECOVERY_DENIED: diagnostics do not identify unfinished same-task WIP'$new$);
 EXECUTE body;
 FOR item IN SELECT * FROM (VALUES
  ('public.project_org_retained_wip_capacity_position(uuid,uuid,uuid)',
   'FUNCTION public.project_org_retained_wip_capacity_position(p_job uuid, p_lease uuid, p_package uuid)',
   'FUNCTION public.project_org_retained_wip_capacity_position(p_job uuid, p_lease uuid, p_package uuid, p_inspection text)',
   'project_org_retained_wip_capacity_source(p_job,p_package)',
   'project_org_retained_wip_capacity_source(p_job,p_package,p_inspection)'),
  ('public.developer_retained_wip_binding(uuid,uuid,uuid,uuid)',
   'FUNCTION public.developer_retained_wip_binding(p_owner uuid, p_task uuid, p_job uuid, p_package uuid)',
   'FUNCTION public.developer_retained_wip_binding(p_owner uuid, p_task uuid, p_job uuid, p_package uuid, p_inspection text)',
   'project_org_retained_wip_capacity_source(p_job,p_package)',
   'project_org_retained_wip_capacity_source(p_job,p_package,p_inspection)'),
  ('public.developer_retained_wip_snapshot(uuid,uuid,uuid,uuid)',
   'FUNCTION public.developer_retained_wip_snapshot(p_task uuid, p_owner uuid, p_job uuid, p_package uuid)',
   'FUNCTION public.developer_retained_wip_snapshot(p_task uuid, p_owner uuid, p_job uuid, p_package uuid, p_inspection text)',
   'developer_retained_wip_binding(p_owner,p_task,p_job,p_package)',
   'developer_retained_wip_binding(p_owner,p_task,p_job,p_package,p_inspection)')
 ) AS spec(signature,old_header,new_header,old_call,new_call)
 LOOP
  original:=pg_get_functiondef(item.signature::regprocedure);
  IF position(item.old_header IN original)=0 OR position(item.old_call IN original)=0
  THEN RAISE EXCEPTION 'Unexpected retained read-only predecessor: %',item.signature;END IF;
  body:=replace(replace(original,item.old_header,item.new_header),item.old_call,item.new_call);
  EXECUTE body;
 END LOOP;
 original:=pg_get_functiondef('public.project_retained_wip_capacity_inspect(uuid,uuid,uuid,uuid)'::regprocedure);
 IF position('FUNCTION public.project_retained_wip_capacity_inspect(p_owner uuid, p_task uuid, p_job uuid, p_package uuid)' IN original)=0
  OR position('project_org_retained_wip_capacity_source(p_job,p_package)' IN original)=0
  OR position('project_org_retained_wip_capacity_position(p_job,NULL,p_package)' IN original)=0
  OR position('developer_retained_wip_snapshot(p_task,p_owner,p_job,p_package)' IN original)=0
 THEN RAISE EXCEPTION 'Unexpected retained inspection entry predecessor';END IF;
 body:=replace(original,'FUNCTION public.project_retained_wip_capacity_inspect(p_owner uuid, p_task uuid, p_job uuid, p_package uuid)',
  'FUNCTION public.project_retained_wip_capacity_inspect(p_owner uuid, p_task uuid, p_job uuid, p_package uuid, p_inspection text)');
 body:=replace(body,'project_org_retained_wip_capacity_source(p_job,p_package)','project_org_retained_wip_capacity_source(p_job,p_package,p_inspection)');
 body:=replace(body,'project_org_retained_wip_capacity_position(p_job,NULL,p_package)','project_org_retained_wip_capacity_position(p_job,NULL,p_package,p_inspection)');
 body:=replace(body,'developer_retained_wip_snapshot(p_task,p_owner,p_job,p_package)','developer_retained_wip_snapshot(p_task,p_owner,p_job,p_package,p_inspection)');
 body:=replace(body,'DECLARE source jsonb;position jsonb;snapshot jsonb;',
  'DECLARE source jsonb;position jsonb;snapshot jsonb; prior_plan jsonb; reentry jsonb;');
 body:=replace(body,'RETURN jsonb_build_object(''source'',source,''capacity'',position,''lifecycle'',snapshot);',$reentry$
 SELECT o.proposal#>'{evidence,0,plan}' INTO prior_plan
 FROM benchmark_native_spending_approvals a JOIN benchmark_lifecycle_proposals o ON o.id=a.developer_proposal_id
 JOIN benchmark_lifecycle_decisions d ON d.proposal_id=o.id AND d.developer_approval_id=a.id AND d.owner_id=a.owner_id AND d.decision='approved'
 WHERE a.id::text=source->>'approvalId' AND a.owner_id=p_owner AND a.task_id=p_task AND o.checkpoint=a.developer_authority->'retainedCapacityEvidence';
 IF jsonb_typeof(prior_plan)='object' THEN
  SELECT jsonb_build_object('priorPlan',prior_plan,'projectTokens',p.token_allowance,'rootId',n.id,'rootTokens',n.token_limit,
   'workerId',worker.id,'workerTokens',worker.token_limit,
   'otherWorkerContractTokens',(SELECT coalesce(sum(c.token_limit),0) FROM project_worker_contracts c WHERE c.worker_id=worker.id AND NOT(c.package_id=w.id AND c.role='development')),
   'otherChildTokens',(SELECT coalesce(sum(x.token_limit),0) FROM project_organization_nodes x WHERE x.project_id=p.id AND x.parent_id=n.id AND x.id<>worker.id),
   'otherPackageTokens',(SELECT coalesce(sum(x.token_limit),0) FROM project_work_packages x WHERE x.manager_id=n.id AND x.id<>w.id))
  INTO reentry FROM work_projects p JOIN project_work_packages w ON w.project_id=p.id AND w.id=p_package
  JOIN project_organization_nodes n ON n.id=w.manager_id AND n.project_id=p.id AND n.kind='project_director' AND n.parent_id IS NULL
  JOIN project_organization_nodes worker ON worker.id=w.worker_id AND worker.project_id=p.id AND worker.parent_id=n.id
  WHERE p.id::text=source->>'projectId' AND n.id::text=source->>'principalId' AND n.token_limit=p.token_allowance;
  IF reentry IS NULL THEN RAISE EXCEPTION 'Retained parent resource position unavailable';END IF;
  position:=position||jsonb_build_object('rejectedReentry',reentry);
 END IF;
 RETURN jsonb_build_object('source',source,'capacity',position,'lifecycle',snapshot);$reentry$);
 EXECUTE body;
END $patch$;
REVOKE ALL ON FUNCTION public.project_org_retained_wip_capacity_source(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.project_org_retained_wip_capacity_position(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.developer_retained_wip_binding(uuid,uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.developer_retained_wip_snapshot(uuid,uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.project_retained_wip_capacity_inspect(uuid,uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.project_retained_wip_capacity_inspect(uuid,uuid,uuid,uuid,text) TO service_role;
COMMIT;
