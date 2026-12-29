import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
import {gameFixture} from './fixtures/game-project.mjs';
const overflow='Required management decision evidence exceeds bounded context; do not omit current contracts, unresolved exceptions, or necessary assignment results.';
function fixture(){
 const projectId=randomUUID(),managerId=randomUUID(),principalId=randomUUID(),workerId=randomUUID(),reviewerId=randomUUID(),managerAgent=randomUUID(),developerAgent=randomUUID(),reviewerAgent=randomUUID();
 const game=gameFixture(),scopeHash='a'.repeat(64),deadline=new Date(Date.now()+3600000).toISOString();
 const spec={name:'Approved counter',summary:'Preserve the approved counter behavior.',requirements:['Increment adds one'],allowedPaths:game.allowedPaths,milestones:[{title:'Complete increment',instruction:'Implement the approved increment.',contract:game.contract}],finalContract:game.contract,game:game.game};
 const project={id:projectId,organization_version:1,status:'blocked',phase:'development',objective:'Implement the approved counter.',team:[developerAgent,reviewerAgent],approved_hash:scopeHash,approval_hash:scopeHash,spec,milestone_index:0,active_mission_id:managerId,updated_at:new Date().toISOString(),deadline,cycles:0,max_cycles:8};
 const job={id:randomUUID(),mission_id:managerId,job_key:'plan',role:'work',agent_id:managerAgent,status:'failed',attempts:1,detail:overflow,result:{detail:overflow},payload:{organizationNodeId:principalId},dependencies:[],lease:null,lease_until:null};
 const mission={id:managerId,project_id:projectId,project_kind:'management',status:'blocked',detail:overflow,calls:0,routing_calls:0,actual_tokens:0,reserved_tokens:0,project_evidence:{organizationNodeId:principalId,previousMissionId:null}};
 const root={id:principalId,project_id:projectId,agent_id:managerAgent,kind:'project_director',parent_id:null,status:'active',tools:['manage','analysis','development'],objective:project.objective,deadline};
 const coder={id:workerId,project_id:projectId,agent_id:developerAgent,kind:'worker',parent_id:principalId,status:'active',tools:['analysis','development'],objective:project.objective,deadline};
 const reviewer={id:reviewerId,project_id:projectId,agent_id:reviewerAgent,kind:'worker',parent_id:principalId,status:'active',tools:['analysis'],objective:'Independently review the approved counter.',deadline};
 const proof={projectId,managerMissionId:managerId,principalId,workerId,scopeHash,paths:[...spec.allowedPaths]};let authority=proof,modelCalls=0,contextCalls=0;const calls=[];
 const rows={work_projects:[project],agent_missions:[mission],mission_assignments:[job],project_organization_nodes:[root,coder,reviewer],project_organization_assignments:[{assignment_id:job.id,node_id:principalId}],project_organization_scope_grants:[{node_id:principalId,parent_id:null,scope_hash:scopeHash,paths:[...spec.allowedPaths]}],project_organization_exceptions:[{id:randomUUID(),project_id:projectId,owner_id:principalId,origin_id:principalId,status:'open',reason:'scope',detail:'Historical scope exception remains recorded.'}],managed_agents:[{id:developerAgent,config:{development:true},archived:false},{id:reviewerAgent,config:{development:false},archived:false}]};
 const db={from(table){let selected=rows[table]??[],single=false;const q={select(){return q;},eq(k,v){selected=selected.filter(r=>r[k]===v);return q;},in(k,v){selected=selected.filter(r=>v.includes(r[k]));return q;},order(){return q;},range(a,b){selected=selected.slice(a,b+1);return q;},limit(n){selected=selected.slice(0,n);return q;},returns(){return q;},single(){single=true;return q;},maybeSingle(){single=true;return q;},then(ok){return Promise.resolve({data:single?selected[0]??null:selected,error:null}).then(ok);}};return q;}};
 const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/missions/store':{rpc:async(name,args)=>{calls.push({name,args});if(name==='project_provider_mode'||name==='project_usage_metered')return false;if(name==='project_org_initial_development_scope')return authority;if(name==='project_org_decide')return true;throw Error('Unexpected RPC '+name);}},'@/lib/projects/management-context':{...modules()('@/lib/projects/management-context'),buildManagementDecisionContext:()=>{contextCalls++;throw Error('Unnecessary management context forbidden');}}});
 return {project,mission,job,proof,rows,calls,load,principalId,setProof:value=>{authority=value;},stats:()=>({modelCalls,contextCalls}),
  command:()=>load('@/lib/projects/initial-development-scope').initialDevelopmentScopeCommand(project,managerId,principalId),
  run:()=>load('@/lib/projects/organization').executeManagementClaim({mission,job},async()=>{modelCalls++;throw Error('Unnecessary management inference forbidden');}),
  preflight:()=>load('@/lib/projects/management-context-preflight').preflightManagementResume(project)};
}
test('existing approved developer scope is delegated through the existing writer with no inference, appointment or package',async()=>{
 const f=fixture(),before=JSON.stringify(f.rows);await f.run();
 const commands=f.calls.find(c=>c.name==='project_org_decide').args.p_commands;
 assert.deepEqual(JSON.parse(JSON.stringify(commands)),[{action:'grant_scope',nodeId:f.proof.workerId,paths:f.project.spec.allowedPaths}]);
 assert.deepEqual(f.stats(),{modelCalls:0,contextCalls:0});assert.equal(JSON.stringify(f.rows),before);
});
test('authenticated resume validates the same exact scope propagation without purchasing management inference',async()=>{
 const f=fixture(),before=JSON.stringify(f.rows);assert.match(await f.preflight(),/^management-context-preparation-v1:/);
 assert.deepEqual(f.stats(),{modelCalls:0,contextCalls:0});assert.equal(JSON.stringify(f.rows),before);
});
test('scope propagation fails closed on changed scope, principal, worker, manager or native authority',async()=>{
 for(const mutate of [f=>{f.proof.projectId=randomUUID();},f=>{f.proof.managerMissionId=randomUUID();},f=>{f.proof.principalId=randomUUID();},f=>{f.proof.scopeHash='b'.repeat(64);},f=>{f.proof.workerId='invented';},f=>{f.proof.paths=['app/unapproved/'];}]){
  const f=fixture();mutate(f);await assert.rejects(f.command(),/scope proof changed/);assert.equal(f.calls.some(c=>c.name==='project_org_decide'),false);
 }
 const denied=fixture();denied.setProof(null);assert.equal(await denied.command(),null);
});
test('the first milestone of an approved plan with several milestones passes its scope on in the same way',async()=>{
 const f=fixture(),one=await fixture().command();f.project.spec.milestones.push(structuredClone(f.project.spec.milestones[0]));
 assert.deepEqual(Object.keys(await f.command()),Object.keys(one));
});
test('unapproved or unrelated phases retain their existing management workflow',async()=>{
 for(const mutate of [f=>{f.project.approval_hash='b'.repeat(64);},f=>{f.project.approved_hash=null;},f=>{f.project.phase='specification';},f=>{f.project.milestone_index=1;}]){
  const f=fixture();mutate(f);assert.equal(await f.command(),null);assert.equal(f.calls.length,0);
 }
});
