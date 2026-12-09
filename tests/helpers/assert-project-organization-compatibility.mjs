import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const providerMigration='supabase/migrations/20261110010000_provider_controlled_game_trial.sql';

export async function installHistoricalProviderModeSchema(db){
 // The frozen historical fixtures do not install the management migrations.
 // Use the deployed mode lookup and an empty authority table for legacy rows.
 const source=readFileSync(providerMigration,'utf8');
 const end=source.indexOf('create function public.project_provider_enable(');
 assert.ok(source.startsWith('begin;')&&end>0,'Provider lookup schema must precede activation');
 await db.query(source.slice('begin;'.length,end)+'revoke all on function public.project_provider_mode(uuid) from public,anon,authenticated,service_role; grant execute on function public.project_provider_mode(uuid) to service_role;');
 // These frozen legacy projects have no follow-up provenance or organization
 // schema. Install the exact current read-only RPC, preserving its real null
 // result for original projects; full creation/guard DDL is qualified separately.
 const followup=readFileSync('supabase/migrations/20261129000000_project_followup_context.sql','utf8');
 const start=followup.indexOf('create function public.project_followup_source(p_project uuid)');
 const stop=followup.indexOf('create function public.create_project_followup(');
 assert.ok(start>0&&stop>start,'Follow-up reader must precede authenticated creation');
 assert.equal((await db.query("select count(*)::int n from project_events where event='project_change_requested'")).rows[0].n,0,'Historical lookup fixture contains no successor projects');
 await db.query(followup.slice(start,stop)+'revoke all on function public.project_followup_source(uuid) from public,anon,authenticated,service_role; grant execute on function public.project_followup_source(uuid) to service_role;');
 assert.equal((await db.query('select count(*)::int n from work_projects where project_followup_source(id) is not null')).rows[0].n,0);
}

export async function assertProjectOrganizationCompatibility(db,rival){
 await db.query('reset role');
 const snapshot=async()=>({
  projects:(await db.query("select to_jsonb(p)-'organization_version' row from work_projects p order by id")).rows,
  missions:(await db.query('select to_jsonb(m) row from agent_missions m order by id')).rows,
  accounts:(await db.query('select to_jsonb(a) row from benchmark_budget_accounts a order by id')).rows,
  calls:(await db.query('select to_jsonb(c) row from benchmark_budget_calls c order by id')).rows,
  exposures:(await db.query('select to_jsonb(e) row from benchmark_dollar_exposures e order by call_id')).rows,
 });
 const before=await snapshot();
 await db.query(readFileSync('supabase/migrations/20261109172739_project_management_hierarchy.sql','utf8'));
 await db.query(readFileSync('supabase/migrations/20261109192013_functional_director_reporting.sql','utf8'));
 await db.query(readFileSync('supabase/migrations/20261109204356_director_work_packages.sql','utf8'));
 await db.query(readFileSync('supabase/migrations/20261109215345_smart_worker_admission.sql','utf8'));
 assert.deepEqual(await snapshot(),before,'Historical projects, missions, spending and claims remain unchanged');
 assert.equal((await db.query('select count(*)::int n from project_organization_nodes')).rows[0].n,before.projects.length);
 assert.equal((await db.query('select count(*)::int n from work_projects where organization_version<>0')).rows[0].n,0);
 // Exercise the installed canonical native admission and reconciliation stack,
 // including its new organization triggers, without synthetic replacement RPCs.
 await db.query('begin');
 await db.query(readFileSync('tests/sql/benchmark-native-gateway-real-postgres.sql','utf8'));
 await db.query('rollback');
 assert.deepEqual(await snapshot(),before);
 await rival.query('set role service_role');
 await assert.rejects(rival.query("update project_organization_nodes set kind='worker'"),/permission denied/);
 await db.query(readFileSync(providerMigration,'utf8'));
 assert.deepEqual(await snapshot(),before,'Provider-controlled mode must not alter historical data');
 await db.query(readFileSync('supabase/migrations/20261110180000_one_shot_director_recovery.sql','utf8'));
 await db.query(readFileSync('supabase/migrations/20261110190600_director_recovery_cutoff_amendment.sql','utf8'));
 await db.query(readFileSync('supabase/migrations/20261111001700_director_explicit_cutoff_window.sql','utf8'));
 await db.query(readFileSync('supabase/migrations/20261111201431_provider_project_continuation.sql','utf8'));
 await db.query(readFileSync('supabase/migrations/20261112020746_organizational_contract_amendments.sql','utf8'));
 await db.query(readFileSync('supabase/migrations/20261112235000_existing_organization_scope_ratification.sql','utf8'));
 await db.query(readFileSync('supabase/migrations/20261113182500_expired_hierarchical_authority_recovery.sql','utf8'));
 await db.query(readFileSync('supabase/migrations/20261113210000_prework_hierarchy_delegation_priority.sql','utf8'));
 await db.query(readFileSync('supabase/migrations/20261022234500_authorize_saved_project_resources.sql','utf8'));
 await db.query(readFileSync('supabase/migrations/20261114170000_owner_scoped_mission_capacity_resume.sql','utf8'));
 await db.query(readFileSync('supabase/migrations/20261114174000_scoped_root_retry_epoch.sql','utf8'));
 const g6Snapshot=async()=>{
  const organization={};
  for(const table of ['project_organization_nodes','project_organization_leadership','project_organization_decisions','project_organization_assignments','project_organization_exceptions','project_organization_scope_grants','project_scope_ratification_approvals','project_organization_closures']){
   organization[table]=(await db.query('select to_jsonb(t) row from '+table+' t order by to_jsonb(t)::text')).rows;
  }
  return {
  records:await snapshot(),
  organization,
  privileges:(await db.query("select proacl,prosecdef,proconfig,proowner,provolatile from pg_proc where oid='public.project_org_decide_hierarchy(uuid,uuid,jsonb)'::regprocedure")).rows,
  amendment:(await db.query("select pg_get_functiondef('public.project_org_amend_delegation(uuid,uuid,jsonb)'::regprocedure) body")).rows[0].body,
 };};
 const beforeG6=await g6Snapshot();
 const beforeG6Body=(await db.query("select pg_get_functiondef('public.project_org_decide_hierarchy(uuid,uuid,jsonb)'::regprocedure) body")).rows[0].body;
 await db.query(readFileSync('supabase/migrations/20261114183104_g6_qa_identity_compatibility.sql','utf8'));
 assert.deepEqual(await g6Snapshot(),beforeG6,'G6 preserves data, identities, history, privileges and the existing amendment correction');
 const afterG6Body=(await db.query("select pg_get_functiondef('public.project_org_decide_hierarchy(uuid,uuid,jsonb)'::regprocedure) body")).rows[0].body;
 assert.equal(afterG6Body.replaceAll("in ('quality_assurance','independent_qa')","='quality_assurance'").replaceAll("area ='quality_assurance'","area='quality_assurance'").replace("c->>'area' ='quality_assurance'","c->>'area'='quality_assurance'"),beforeG6Body,'Only the four QA designation predicates may differ');
 assert.equal((afterG6Body.match(/in \('quality_assurance','independent_qa'\)/g)||[]).length,4);
 assert.match(beforeG6.amendment,/area in \('quality_assurance','independent_qa'\)/);

 assert.deepEqual(await snapshot(),before,'Recovery migrations must preserve existing records');
 await db.query(readFileSync('supabase/migrations/20261114204202_management_loop_recovery.sql','utf8'));
 assert.deepEqual(await snapshot(),before,'Management recovery migration never mutates existing records');
 const installed=JSON.parse(readFileSync('tests/fixtures/paused-window-installed-authority.json','utf8'));
 const bodies=(await db.query("select proname,md5(prosrc) hash from pg_proc where pronamespace='public'::regnamespace and proname=any($1)",[Object.keys(installed.prosrcMd5)])).rows;
 assert.deepEqual(Object.fromEntries(bodies.map(r=>[r.proname,r.hash])),installed.prosrcMd5,'Pre-renewal authority definitions match the read-only installed production baseline');
 console.log('PAUSED_RENEWAL_INSTALLED_BASELINE_PASS: six installed authority function bodies match production');
 await db.query(readFileSync('supabase/migrations/20261115183518_paused_expired_window_renewal.sql','utf8'));
 assert.deepEqual(await snapshot(),before,'Paused window migration never mutates existing records');
 const installedRecovery=async()=>(await db.query("select proname,md5(prosrc) prosrc_md5,prosecdef,proconfig,proacl::text from pg_proc where pronamespace='public'::regnamespace and proname in ('project_org_renew_paused_window','project_org_resume_management','project_org_hierarchy_recovery_state','project_org_renewed_management_source') order by proname")).rows;
 const beforeOwnerControls=await installedRecovery();
 await db.query(readFileSync('supabase/migrations/20261116132333_owner_management_activation_controls.sql','utf8'));
 assert.deepEqual(await installedRecovery(),beforeOwnerControls,'Reviewed recovery definitions, ACLs and security settings are unchanged');
 console.log('OWNER_RECOVERY_INSTALLED_DEFINITIONS_PASS: '+JSON.stringify(beforeOwnerControls));
 assert.deepEqual(await snapshot(),before,'Owner activation controls never mutate historical records during installation');

 const qaSnapshot=async()=>{
  const out={};
  for(const {tablename} of (await db.query("select tablename from pg_tables where schemaname='public' order by tablename")).rows){
   out[tablename]=(await db.query('select to_jsonb(t) r from public."'+tablename.replaceAll('"','""')+'" t order by to_jsonb(t)::text')).rows;
  }
  return out;
 };
 const qaBefore=await qaSnapshot();
 const qaAuthorityNames=['project_smart_contract','project_org_renew_paused_window','project_org_resume_management','project_org_management_activation_offer','project_org_resume_management_confirmed'];
 const qaDefinitions=async()=>(await db.query("select proname,prosrc,proacl::text,proconfig,prosecdef from pg_proc where pronamespace='public'::regnamespace and proname=any($1) order by proname",[qaAuthorityNames])).rows;
 const qaDefsBefore=await qaDefinitions();assert.equal(qaDefsBefore.length,5);
 const beforeCommissioning=(await db.query("select proname,md5(prosrc) hash from pg_proc where oid in ('project_org_schedule(uuid,uuid)'::regprocedure,'project_org_decide(uuid,uuid,jsonb)'::regprocedure) order by proname")).rows;
 await db.query(readFileSync('supabase/migrations/20261116172712_commissioning_exception_recovery.sql','utf8'));

 assert.deepEqual(await qaSnapshot(),qaBefore,'Every public table remains byte-for-byte equivalent after migration installation');
 assert.deepEqual(await qaDefinitions(),qaDefsBefore,'SMART and both owner-control adapters/writers preserve bodies and security settings');
 const qaAcl=(await db.query("select proname,prosecdef,proconfig,has_function_privilege('anon',oid,'EXECUTE') anon,has_function_privilege('authenticated',oid,'EXECUTE') authenticated,has_function_privilege('service_role',oid,'EXECUTE') service from pg_proc where pronamespace='public'::regnamespace and proname in ('project_org_schedule','project_org_decide','project_org_schedule_before_exception_recovery','project_org_decide_before_exception_recovery') order by proname")).rows;
 assert.equal(qaAcl.length,4);
 for(const f of qaAcl){assert.equal(f.prosecdef,true);assert.ok(f.proconfig.some(x=>x==='search_path=public, pg_temp'||x==='search_path=public'));assert.equal(f.anon,false);assert.equal(f.authenticated,false);assert.equal(f.service,!f.proname.endsWith('_before_exception_recovery'));}
 console.log('INDEPENDENT_QA_INSTALLATION_PASS: '+Object.keys(qaBefore).length+' public tables unchanged; SMART/owner writers and adapters unchanged; four function ACLs verified');
 const afterCommissioning=(await db.query("select replace(proname,'_before_exception_recovery','') proname,md5(prosrc) hash from pg_proc where oid in ('project_org_schedule_before_exception_recovery(uuid,uuid)'::regprocedure,'project_org_decide_before_exception_recovery(uuid,uuid,jsonb)'::regprocedure) order by proname")).rows;
 assert.deepEqual(afterCommissioning,beforeCommissioning,'Original scheduling and command authority bodies remain byte-identical under guarded wrappers');
 assert.deepEqual(await snapshot(),before,'Commissioning recovery installation never mutates historical records');
 assert.deepEqual(await installedRecovery(),beforeOwnerControls,'Commissioning recovery preserves owner activation authority');
 const recoveryAcl=(await db.query("select relrowsecurity,has_table_privilege('service_role','project_management_resume_receipts','INSERT') writable,has_function_privilege('anon','project_org_resume_management(uuid,uuid,text,text,text,uuid)','EXECUTE') anon,has_function_privilege('authenticated','project_org_resume_management(uuid,uuid,text,text,text,uuid)','EXECUTE') authenticated from pg_class where oid='project_management_resume_receipts'::regclass")).rows[0];
 assert.deepEqual(recoveryAcl,{relrowsecurity:true,writable:false,anon:false,authenticated:false});
 await (await import('./assert-project-scope-ratification.mjs')).assertProjectScopeRatification(db,rival);
 await (await import('./assert-project-qa-compatibility.mjs')).assertProjectQaCompatibility(db);
 if(process.env.KATIE_TEST_DIRECTOR_ONE_SHOT==='1'){
  await (await import('./assert-director-one-shot-recovery.mjs')).assertDirectorOneShotRecovery(db,rival);
 }else{
  await (await import('./assert-provider-controlled-game-trial.mjs')).assertProviderControlledGameTrial(db,rival);
 }
 if(process.env.KATIE_TEST_DIRECT_PROJECT_COMMISSIONING==='1'){
  await db.query('reset role');
  await db.query(readFileSync('supabase/migrations/20261128195641_direct_project_commissioning.sql','utf8'));
  await db.query(readFileSync('supabase/migrations/20261128202503_commissioned_package_initial_approval.sql','utf8'));
 }
 await (await import('./assert-project-native-delegation.mjs')).assertProjectNativeDelegation(db,rival);
 if(process.env.KATIE_TEST_DIRECT_PROJECT_COMMISSIONING==='1'){
  await db.query('reset role');
  await db.query(readFileSync('supabase/migrations/20261128195400_bind_project_owner_approval_terms.sql','utf8'));
  if(process.env.KATIE_TEST_REJECTED_RETAINED==='1')await (await import('./qualify-rejected-retained-history.mjs')).qualifyRejectedRetainedHistory(db,rival);
  else if(process.env.KATIE_TEST_DIRECT_PROJECT_COMPLETION==='1')await (await import('./assert-direct-project-completion.mjs')).assertDirectProjectCompletion(db,rival);
  else await (await import('./assert-direct-project-commissioning.mjs')).assertDirectProjectCommissioning(db,rival);
 }
 console.log('PROJECT_ORGANIZATION_COMBINED_SCHEMA_PASS: historical snapshots preserved; canonical native admission and settlement retained');
}
