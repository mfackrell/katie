import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import pg from 'pg';

test('delegated review uses settled peaks across linked limits and rejects stale or unfunded proposals',{timeout:90000},async()=>{
 const bin=process.env.KATIE_TEST_PG_BIN||'/usr/lib/postgresql/16/bin';
 assert.ok(existsSync(join(bin,'initdb')),'Actual PostgreSQL required');
 const root=mkdtempSync(join(tmpdir(),'katie-review-capacity-')),data=join(root,'data'),log=join(root,'postgres.log');
 const port=await new Promise((resolve,reject)=>{const s=createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});
 const tcp=process.env.KATIE_TEST_PG_TCP==='1';
 const run=(name,args)=>{const r=spawnSync(join(bin,name),args,{encoding:'utf8',timeout:30000});assert.equal(r.status,0,[r.stderr,r.error?.message,existsSync(log)?readFileSync(log,'utf8'):''].filter(Boolean).join('\n'));};
 let db,started=false;
 try{
  run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','-E','UTF8']);
  run('pg_ctl',['-D',data,'-l',log,'-o',(tcp?"-h 127.0.0.1 -k ''":"-h '' -k "+root)+' -p '+port,'-w','start']);started=true;
  db=new pg.Client({host:tcp?'127.0.0.1':root,port,user:'postgres',database:'postgres',connectionTimeoutMillis:5000});await db.connect();
  const migration=readFileSync('supabase/migrations/20261216140000_delegated_review_capacity.sql','utf8');
  // Single-use cluster. The fixture owns no production identities, credentials or grants.
  // Exercise the two private calculations with the actual merged admission rules.
  await db.query(`
   create role anon;create role authenticated;create role service_role;
   create table work_projects(id uuid,organization_version integer,token_allowance bigint,deadline timestamptz,progress_since timestamptz);
   create table project_organization_nodes(id uuid,project_id uuid,parent_id uuid,kind text,token_limit bigint);
   create table project_worker_contracts(id uuid,package_id uuid,worker_id uuid,role text,token_limit bigint,contract jsonb);
   create table project_work_packages(id uuid,project_id uuid,worker_id uuid,manager_id uuid,token_limit bigint,contract jsonb,contract_hash text);
   create table project_worker_admissions(assignment_id uuid,contract_id uuid);
   create table agent_tasks(id uuid,status text,external jsonb);
   create table benchmark_execution_grants(id uuid,mission_assignment_id uuid,developer_approval_id uuid,revoked_at timestamptz);
   create table benchmark_native_spending_approvals(id uuid,project_id uuid,owner_id uuid,task_id uuid,developer_proposal_id text,previous_developer_approval_id uuid,deadline timestamptz);
   create table project_events(id uuid default gen_random_uuid(),project_id uuid,event text,created_at timestamptz default now(),data jsonb);
   create table project_organization_authority(project_id uuid,owner_id uuid,created_at timestamptz);
   create table ledger(s jsonb);
   create function developer_package_forecast_snapshot(uuid) returns jsonb language sql as 'select s from ledger';
   create function project_canonical(jsonb) returns text language sql as 'select $1::text';
  `);
  await db.query(migration.slice(0,migration.indexOf('DO $migration$'))+'COMMIT;');
  const [task,project,approval,owner,grant,director,worker,pkg,contract]=Array.from({length:9},()=>randomUUID());
  const expiresAt=Date.now()+3600000,release='a'.repeat(40),head='b'.repeat(40);
  const row=async(sql,...args)=>(await db.query(sql,args)).rows[0];
  await row('insert into work_projects values($1,1,2115558,$2,null)',project,new Date(expiresAt));
  await row("insert into project_organization_nodes values($1,$2,null,'project_director',2115558),($3,$2,$1,'worker',759931)",director,project,worker);
  await row("insert into project_worker_contracts values($1,$2,$3,'development',512211,$4)",contract,pkg,worker,{tokens:512211,scope:'original'});
  await row('insert into project_work_packages values($1,$2,$3,$4,572211,$5,null)',pkg,project,worker,director,{tokens:572211,scope:'original'});
  await row('insert into project_worker_admissions values($1,$2)',task,contract);
  await row("insert into agent_tasks values($1,'blocked',$2)",task,{receipt:{outcome:'BLOCKED',run_id:99},developerReleaseSha:release});
  await row('insert into benchmark_execution_grants values($1,$2,$3,null)',grant,task,approval);
  await row('insert into project_organization_authority values($1,$2,now())',project,owner);
  await row("insert into project_events(project_id,event,data,created_at) select project_id,'organization_financial_authority',$1,created_at from project_organization_authority",{terms:{limits:{modelTokens:2115558}}});
  const p={expiresAt,cumulativeTokens:632211,developmentTokens:572211,accountEncumberedTokens:285073,
   developmentEncumberedTokens:285073,developmentCalls:32,developmentConsumedCalls:23,completionTokens:60000,assessmentTokens:60000,
   completionCalls:4,assessmentCalls:4,ceilingMicrousd:'8850954',outstandingMicrousd:'0'};
  const s={authorityKind:'ordinary-developer',approvalId:approval,ownerId:owner,snapshotHash:'locked',position:p,
   binding:{taskId:task,projectId:project,scopeHash:'scope',contractHash:'contract'},exposureMicrousd:'658701',
   snapshot:{calls:Array.from({length:23},(_,i)=>({state:'settled',reserved_tokens:i===22?23079:16300}))},
   pricing:{status:'verified',serviceTier:'default',verifiedAt:Date.now(),inputUsdPerMillion:'1.75',outputUsdPerMillion:'14'},
   delegatedForecast:{version:'ordinary-delegated-forecast-v1',nativeRemaining:122424,packageMoneyRemainingMicrousd:'3542982',
    projectLimit:2115558,smartLimit:512211,packageLimit:572211,packageId:pkg}};
  const cp={taskId:task,projectId:project,scopeHash:'scope',kind:'native-unverified-wip',phase:'review',grantId:grant,approvalId:approval,
   runId:'99',releaseSha:release,approvedScope:{contractHash:'contract'},completedCheckpointSha:head,
   lastCompleted:{adaptiveRepair:{nextAction:'review',candidateHead:head},verification:{passed:false,head}}};
  const offer={currentPhase:'initial_review',completed:['implementation'],evidence:[{stage:'implementation'}]};
  await row('insert into ledger values($1)',s);
  const terms=async(check=cp,input=offer)=>(await row('select developer_review_terms($1,$2,$3) result',s,check,input)).result;
  const t=await terms();
  assert.deepEqual(await terms(cp,t),t);
  assert.equal(t.proposed.developmentCalls,39);assert.equal(t.additions.tokens,108366);
  assert.equal(t.evidence[0].restoredNativeRemaining,230790);
  for(const key of ['completionCalls','completionTokens','assessmentTokens','assessmentCalls','ceilingMicrousd','expiresAt'])assert.equal(t.proposed[key],p[key]);
  await assert.rejects(terms({...cp,completedCheckpointSha:release}),/authenticated/);
  await row("update ledger set s=jsonb_set(s,'{snapshot,calls,1,state}',to_jsonb('unresolved'::text))");
  await assert.rejects(terms(),/monetary limits/);
  await row("update ledger set s=jsonb_set($1,'{delegatedForecast,packageMoneyRemainingMicrousd}','100')",s);
  await assert.rejects(terms(),/monetary limits/);
  assert.equal((await row('select count(*) n from benchmark_native_spending_approvals')).n,'0');
  assert.equal((await row('select count(*) n from benchmark_execution_grants')).n,'1');
  {
  // Exercise the consolidated amendment in a rollback-only branch of the
  // same disposable cluster. Synthetic rows, no production grants or owner IDs.
  await db.query('begin');
  const md=readFileSync('supabase/migrations/20261216190000_delivery_capacity.sql','utf8');
  const mission=randomUUID(),reviewNode=randomUUID();
  const close=Date.now()+15*3600000;
  await db.query(`
   alter table work_projects add phase text default 'development',add status text default 'blocked',add active_mission_id uuid,
    add approved_hash text default 'scope',add approval_hash text default 'scope',add profile text default 'game',
    add cycles int default 1,add max_cycles int default 8,add max_missions int default 64;
   alter table project_organization_nodes add status text default 'active',add agent_id uuid default gen_random_uuid(),add deadline timestamptz;
   alter table project_organization_authority add autonomous_execution bool default true,add ceiling_microusd bigint default 300000000,
    add per_call_microusd bigint default 50000000;
   alter table project_work_packages add writer_id uuid,add reviewer_id uuid,add deadline timestamptz,
    add status text default 'running',add ceiling_microusd bigint default 9000000;
   alter table project_worker_contracts add project_id uuid,add deadline timestamptz,add agent_version int default 1,
    add max_assignments int default 1;
   create table agent_missions(id uuid,project_id uuid);
   create table mission_assignments(id uuid,mission_id uuid,agent_id uuid,role text,status text,attempts int,instruction text);
   create table mission_calls(job_id uuid,status text,organization_exposure_microusd bigint);
   create table project_organization_exceptions(id uuid,project_id uuid,owner_id uuid,status text);
   create table managed_agents(id uuid,version int);
   create table benchmark_budget_accounts(id uuid,developer_project_id uuid);
   create table benchmark_budget_calls(id uuid,account_id uuid,legacy_mission_call_id uuid);
   create table benchmark_dollar_exposures(call_id uuid,exposure_microusd bigint);
   create table model_registry(provider_name text,reasoning_tier text,capability_status text,is_active bool,routing_eligibility text,
    pricing_status text,pricing_verified_at timestamptz,capability_verified_at timestamptz,pricing_input_per_1m numeric,pricing_output_per_1m numeric);
   insert into model_registry values('openai','high','verified',true,'verified','verified',now(),now(),10,180);
   create function project_package_usage(uuid) returns jsonb language sql as 'select jsonb_build_object(''cost'',5457018)';
   create table benchmark_lifecycle_proposals(id text,owner_id uuid,project_id uuid,task_id uuid,proposal jsonb,checkpoint jsonb);
   create table benchmark_lifecycle_decisions(proposal_id text,decision text,developer_approval_id uuid);
   -- Minimal replicas of the three patch points. Keep the equality check
   -- active as a trigger to exercise the two different authenticated deltas.
   create function benchmark_lifecycle_offer(uuid,jsonb,jsonb) returns jsonb language plpgsql as $f$
    declare s jsonb; begin select ledger.s into s from ledger; return public.developer_review_terms(s,$2,$3); end $f$;
   create function developer_lifecycle_decide(uuid,uuid,text,text,text) returns boolean language plpgsql as $f$
    declare s jsonb; o benchmark_lifecycle_proposals; begin select ledger.s into s from ledger;
    select * into strict o from benchmark_lifecycle_proposals where id=$3;
    return public.developer_review_terms(s,o.checkpoint,o.proposal#-'{evidence,0}')=o.proposal; end $f$;
   create function project_org_identity_guard() returns trigger language plpgsql as $f$
    begin if exists(select from benchmark_lifecycle_proposals o join project_events e on e.data->>'proposalId'=o.id
      where e.event='worker_resource_amended' AND new.token_limit-old.token_limit=(o.proposal#>>'{additions,tokens}')::bigint)
      then return new; end if; raise exception 'Identity delta mismatch'; end $f$;

  `);
  await row('update work_projects set deadline=$1,active_mission_id=$2',new Date(close),mission);
  await row("insert into project_organization_nodes(id,project_id,parent_id,kind,token_limit) values($1,$2,$3,'worker',600000)",reviewNode,project,director);
  await row('update project_organization_nodes set deadline=$1',new Date(close));
  await row('create trigger guard before update on project_organization_nodes for each row execute function project_org_identity_guard()');
  await row('insert into managed_agents select agent_id,1 from project_organization_nodes');
  await row("update project_work_packages set deadline=$1,writer_id=worker_id,reviewer_id=$2,contract=contract||jsonb_build_object('ceilingMicrousd',9000000)",new Date(close),reviewNode);
  await row("update project_worker_contracts set contract=contract||jsonb_build_object('estimate',jsonb_build_object('seconds',21600))");
  await row(`insert into project_worker_contracts(id,package_id,worker_id,role,token_limit,contract) values
   (gen_random_uuid(),$1,$2,'compose',18000,'{"tokens":18000,"instruction":"compose"}'),
   (gen_random_uuid(),$1,$3,'review',22000,'{"tokens":22000,"instruction":"review"}')`,pkg,worker,reviewNode);
  await row('update project_worker_contracts set deadline=$1,project_id=$2',new Date(close),project);
  await row("insert into agent_missions select case when i=1 then $1::uuid else gen_random_uuid() end,$2 from generate_series(1,54) i",mission,project);
  await row("insert into mission_assignments select gen_random_uuid(),$1,n.agent_id,c.role,'queued',0,c.role from project_worker_contracts c join project_organization_nodes n on n.id=c.worker_id where c.role<>'development'",mission);
  await row("insert into project_organization_exceptions select gen_random_uuid(),$1,$2,'open' from generate_series(1,26)",project,director);
  const saved={...cp,runId:'49810453834'};
  await row("update agent_tasks set external=jsonb_set(external,'{receipt,run_id}',to_jsonb($1::text))",saved.runId);
  const live={...s,missionId:mission,model:'gpt-5.3-codex',frozen:false,revoked:false,position:{...p,expiresAt:close,assessmentConsumedCalls:0},
    snapshot:{...s.snapshot,approval:{developer_authority:{limits:{perCallMicrousd:'1680000'}},consumed_at:new Date().toISOString()}}};
  await row('update ledger set s=$1',live);
  await db.query(md.trim().replace(/^BEGIN;/,'').replace(/COMMIT;$/,''));
  const trial=(await row("select benchmark_lifecycle_offer($1,$2,$3) v",owner,saved,offer)).v;
  const signed=trial.evidence[0],plan=signed.plan;
  assert.deepEqual(trial.additions,{tokens:1317576,nativeCalls:34,developmentTokens:1257576,completionTokens:60000,
   assessmentTokens:60000,completionCalls:4,assessmentCalls:4});
  assert.deepEqual(trial.proposed,{expiresAt:close,durationSeconds:null,windowStartsAt:'unchanged',developmentCalls:70,
   developmentTokens:1829787,cumulativeTokens:1949787,completionTokens:120000,completionCalls:8,
   assessmentTokens:120000,assessmentCalls:8,ceilingMicrousd:'22498701'});
  assert.equal(plan.directorExposureAtCurrentRates,'97200000');
  assert.equal(plan.maximumNativeMicrousd,'18480000');
  assert.equal(plan.packageProposedMicrousd,'25617018');
  assert.equal(plan.slotsRequired,10);
  assert.equal(signed.parentAmendment.projectTokens.proposed,3973134);
  assert.equal(signed.parentAmendment.worker.proposed,2017507);
  const fresh=randomUUID();
  await row("insert into benchmark_lifecycle_proposals values('full',$1,$2,$3,$4,$5)",owner,project,task,trial,saved);
  const valid=async()=>(await row("select developer_lifecycle_decide($1,$2,'full','fixture','fixture') v",owner,task)).v;
  assert.equal(await valid(),true);
  const denied=async(query,pattern,action=valid)=>{
   await row('savepoint changed');
   if(query)await row(query);
   await assert.rejects(action(),pattern);
   await row('rollback to savepoint changed');
   await row('release savepoint changed');
  };
  await denied("update mission_assignments set attempts=1 where role='compose'",/Original director/);
  await denied("update work_projects set max_missions=63",/remaining mission slots/);
  await denied("update model_registry set pricing_verified_at=now()-interval '18 hours'",/Fresh pricing/);
  await denied("update project_organization_authority set ceiling_microusd=119039999",/organization coverage/);
  await row("update benchmark_lifecycle_proposals set proposal=jsonb_set(proposal,'{evidence,0,plan,directorTokens}','540001')");
  assert.equal(await valid(),false);
  await row("update benchmark_lifecycle_proposals set proposal=$1",trial);
  await row("insert into benchmark_native_spending_approvals values($1,$2,$3,$4,'full',$5,$6)",fresh,project,owner,task,approval,new Date(close));
  const settlePlan=async()=>row('select developer_apply_review_terms(a,$1) from benchmark_native_spending_approvals a',signed);
  await denied(null,/Exact delivery decision required/,settlePlan);
  await row("insert into benchmark_lifecycle_decisions values('full','approved',$1)",fresh);
  await row('update work_projects set token_allowance=token_allowance+$1',trial.additions.tokens);
  await denied(null,/did not reconcile/,settlePlan);
  assert.equal((await row('select count(*) n from project_events')).n,'1');
  assert.equal((await row("select token_limit from project_worker_contracts where role='compose'")).token_limit,'18000');
  const filled={...live,delegatedForecast:{...s.delegatedForecast,nativeRemaining:1320000,smartLimit:1709787,packageLimit:1829787,
   projectLimit:3973134,packageMoneyRemainingMicrousd:'20160000'}};
  await row('update ledger set s=$1',filled);
  await settlePlan();
  assert.equal((await row('select token_allowance from work_projects')).token_allowance,'3973134');
  assert.deepEqual((await row('select token_limit,ceiling_microusd,contract from project_work_packages')),
   {token_limit:'1829787',ceiling_microusd:'25617018',contract:{scope:'original',tokens:1829787,ceilingMicrousd:25617018}});
  assert.equal((await row("select count(*) n from project_worker_contracts where role in ('compose','review') and token_limit=30000 and contract->>'tokens'='30000'")).n,'2');
  assert.equal((await row("select count(*) n from benchmark_execution_grants")).n,'1');
  await denied(null,/no rows|Exact delivery decision/,settlePlan);
  await db.query('rollback');
  }
  // Model the already applied account delta and require exact reconciliation.
  await row("insert into benchmark_native_spending_approvals values(gen_random_uuid(),$1,$2,$3,'synthetic',$4,$5)",project,owner,task,approval,new Date(expiresAt));
  await row('update work_projects set token_allowance=token_allowance+$1',t.additions.tokens);
  const apply=()=>row('select developer_apply_review_terms(a,$1) from benchmark_native_spending_approvals a',t.evidence[0]);
  await assert.rejects(apply(),/did not reconcile/);
  assert.equal((await row('select token_limit from project_worker_contracts')).token_limit,'512211');
  await row('update ledger set s=$1',{...s,delegatedForecast:{...s.delegatedForecast,nativeRemaining:230790,smartLimit:620577,packageLimit:680577,projectLimit:2223924}});
  await apply();
  assert.deepEqual((await row('select contract from project_worker_contracts')).contract,{tokens:620577,scope:'original'});
  assert.deepEqual((await row('select contract from project_work_packages')).contract,{tokens:680577,scope:'original'});
  assert.equal((await row('select token_allowance from work_projects')).token_allowance,'2223924');
  assert.equal((await row('select count(*) n from benchmark_execution_grants')).n,'1');
  // The parked project must not receive an idle lease that changes its
  // approval snapshot. Exercise the real predicate under service_role.
  await db.query(`
   alter table work_projects add status text default 'running',add phase text default 'development',add lease_until timestamptz,
    add updated_at timestamptz default now(),add active_mission_id uuid,add approved_hash text default 'scope',
    add approval_hash text default 'scope',add actor_id uuid,add chat_id uuid,add objective text default 'test',add clarifications text default '';
   alter table project_organization_authority add objective_hash text default encode(sha256(convert_to('test','UTF8')),'hex');
   alter table benchmark_native_spending_approvals add account_id uuid,add trial_id uuid,add mission_assignment_id uuid,
    add revoked_at timestamptz,add consumed_at timestamptz default now(),add actor_id uuid,add chat_id uuid,add developer_authority jsonb;
   alter table benchmark_execution_grants add account_id uuid,add deadline timestamptz;
   create table agent_missions(id uuid,project_id uuid,project_kind text,status text);
   create table mission_assignments(id uuid,mission_id uuid,role text,status text,lease uuid,lease_until timestamptz);
   create table benchmark_budget_accounts(id uuid,arm text,developer_project_id uuid,developer_task_id uuid,owner_actor_id uuid,frozen_at timestamptz);
   create table benchmark_budget_calls(account_id uuid,state text);
   create table benchmark_lifecycle_proposals(id text,project_id uuid,task_id uuid,owner_id uuid,created_at timestamptz,expires_at timestamptz,proposal jsonb,checkpoint jsonb);
   create table benchmark_lifecycle_decisions(proposal_id text);
   create function claim_work_project() returns jsonb language plpgsql set search_path=public as $claim$
   declare p work_projects;
   begin
    select * into p from work_projects where status='running' and (lease_until is null or lease_until<=now()) order by updated_at limit 1 for update skip locked;
    return to_jsonb(p.id);
   end $claim$;
   grant select on all tables in schema public to service_role;
   grant update on work_projects to service_role;
  `);
  const historical=readFileSync('supabase/migrations/20261204031500_pending_native_owner_proposal_wait.sql','utf8');
  await db.query(historical.slice(historical.indexOf('CREATE FUNCTION'),historical.indexOf('FROM PUBLIC,anon,authenticated,service_role;')+'FROM PUBLIC,anon,authenticated,service_role;'.length));
  await db.query(migration.slice(migration.indexOf('DO $park$'),migration.lastIndexOf('COMMIT;')));
  const mission=randomUUID(),account=randomUUID(),chat=randomUUID(),actor=randomUUID();
  const checkpointSha='b'.repeat(40);
  await row('update work_projects set active_mission_id=$1,actor_id=$2,chat_id=$3',mission,actor,chat);
  await row("insert into agent_missions values($1,$2,'development','blocked')",mission,project);
  await row("insert into mission_assignments values($1,$2,'development','failed',null,null)",task,mission);
  await row("insert into benchmark_budget_accounts values($1,'developer',$2,$3,$4,null)",account,project,task,actor);
  await row("update agent_tasks set external=external||$1::jsonb",{developerApprovalId:approval});
  await row("update benchmark_execution_grants set account_id=$1,deadline=$2",account,new Date(expiresAt));
  await row('update benchmark_native_spending_approvals set id=$1,account_id=$2,mission_assignment_id=$3,actor_id=$4,chat_id=$5,developer_authority=$6,previous_developer_approval_id=null',
   approval,account,task,actor,chat,{binding:s.binding,limits:p});
  await row("insert into benchmark_lifecycle_proposals values('offer',$1,$2,$3,now(),now()+interval '1 hour',$4,$5)",project,task,owner,
   {version:'lifecycle-owner-proposal-v1',kind:'proposal_not_authorization',binding:s.binding,current:p,checkpointSha},
   {...cp,authorityKind:'ordinary-developer',verification:'unverified',approvedScopeHash:'scope',checkpointSha});
  assert.equal((await row('select project_org_native_owner_proposal_pending($1) held',project)).held,true);
  await db.query('set role service_role');
  assert.equal((await row('select claim_work_project() id')).id,null);
  await db.query("reset role;insert into benchmark_lifecycle_decisions values('offer');set role service_role;");
  assert.equal((await row('select claim_work_project() id')).id,project);
 }finally{
  await db?.end().catch(()=>{});if(started)run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);rmSync(root,{recursive:true,force:true});
 }
});
