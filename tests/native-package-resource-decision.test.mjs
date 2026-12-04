import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';

const plain=value=>JSON.parse(JSON.stringify(value));
function fixture(){
 const id=randomUUID,projectId=id(),principal=id(),managerMission=id(),sourceMission=id(),managerAgent=id(),coder=id(),reviewer=id(),coderAgent=id(),reviewerAgent=id(),packageId=id(),taskId=id(),approvalId=id(),accountId=id();
 const deadline=new Date(Date.now()+72*3600000).toISOString(),scope='a'.repeat(64),contractHash='b'.repeat(64),packageHash='c'.repeat(64),sourceHash='d'.repeat(64);
 const project={id:projectId,objective:'Complete the approved software modification.',phase:'development',profile:'game',team:[coderAgent,reviewerAgent],approved_hash:scope,approval_hash:scope,deadline,max_cycles:8,cycles:1,milestone_index:0,spec:{requirements:['Preserve existing behavior'],milestones:[{title:'Approved change'}]}};
 const node=(id,agent_id,parent_id,kind,tools)=>({id,project_id:projectId,agent_id,parent_id,kind,management_level:kind,status:'active',tools,name:id,area:'implementation',objective:project.objective,acceptance:['Approved behavior'],deadline,token_limit:800000});
 const nodes=[node(principal,managerAgent,null,'manager',['manage','analysis','development']),node(coder,coderAgent,principal,'worker',['analysis','development']),node(reviewer,reviewerAgent,principal,'worker',['analysis'])];
 const source={id:taskId,mission_id:sourceMission,job_key:'development',role:'development',agent_id:coderAgent,status:'failed',result:{detail:'Native capacity denied'},payload:{},dependencies:[],attempts:1};
 const job={id:id(),mission_id:managerMission,job_key:'plan',role:'work',agent_id:managerAgent,status:'running',attempts:1,lease:id(),lease_until:deadline,payload:{organizationNodeId:principal},dependencies:[]};
 const claim={job,mission:{id:managerMission,project_id:projectId,project_kind:'management',calls:0,project_evidence:{organizationNodeId:principal,previousMissionId:sourceMission}}};
 const capacity={version:'ordinary-package-native-capacity-v1',packageId,taskId,approvalId,accountId,failedRunId:'47229985534',developmentContractHash:contractHash,packageContractHash:packageHash,scopeHash:scope,sourceStateHash:sourceHash,
  current:{developmentTokens:90000,packageTokens:180000,nativeCalls:8},usage:{nativeTokens:52178,smartTokens:69310,calls:4,packageTokens:69310},
  reserves:{completionTokens:60000,assessmentTokens:60000,completionCalls:4,assessmentCalls:4},bounds:{maxDevelopmentTokens:478000,maxPackageTokens:800000},limits:{developmentTokens:120000,completionTokens:60000},pricing:{rateMicrousdPerToken:14,maxCeilingMicrousd:9000000,perCallMicrousd:1680000}};
 const checkpoint={kind:'authenticated-clean-baseline',taskId,projectId,accountId,approvalId,runId:capacity.failedRunId,scopeHash:scope,releaseSha:'e'.repeat(40),admission:{code:'GATEWAY_ADMISSION_DENIED',reservationTokens:24533,requestHash:'f'.repeat(64)}};
 const snapshot={authorityKind:'ordinary-developer',approvalId,accountId,snapshotHash:'1'.repeat(64),binding:{taskId,projectId,scopeHash:scope,baselineSha:'2'.repeat(40),contractHash:'3'.repeat(64)},scope:{original:true},acceptance:{original:true},revoked:false,frozen:false,snapshot:{approval:{}},
  position:{cumulativeTokens:180000,developmentTokens:120000,developmentCalls:12,completionTokens:60000,completionCalls:4,assessmentTokens:60000,assessmentCalls:4,assessmentConsumedCalls:0,accountEncumberedTokens:52178,developmentEncumberedTokens:52178,developmentConsumedCalls:4,committedMicrousd:'640000',outstandingMicrousd:'0',ceilingMicrousd:'2520000',expiresAt:Date.parse(deadline)}};
 const resources={previousContractHash:contractHash,previousPackageHash:packageHash,developmentTokens:180000,developmentCalls:16,packageTokens:240000,reason:'Size the remaining native implementation and independent review from the measured request; future token usage is uncertain.'};
 const command={action:'repair_package',packageId,resources};
 const rows={work_projects:[project],project_organization_nodes:nodes,managed_agents:[{id:coderAgent,archived:false,config:{development:true}},{id:reviewerAgent,archived:false,config:{development:false}}],mission_assignments:[source,job],
  agent_missions:[{id:sourceMission,project_id:projectId,project_kind:'development',status:'blocked'}],project_organization_assignments:[{assignment_id:taskId,node_id:coder},{assignment_id:job.id,node_id:principal}],
  project_work_packages:[{id:packageId,project_id:projectId,manager_id:principal,status:'review',milestone_index:0}],project_work_package_attempts:[{package_id:packageId,attempt:1,mission_id:sourceMission}],project_worker_contracts:[]};
 const db={from(table){let selected=rows[table]??[],single=false;const q={select(){return q;},eq(k,v){selected=selected.filter(r=>r[k]===v);return q;},in(k,ids){selected=selected.filter(r=>ids.includes(r[k]));return q;},order(){return q;},range(a,b){selected=selected.slice(a,b+1);return q;},single(){single=true;return q;},then(ok){return Promise.resolve({data:single?selected[0]??null:selected,error:null}).then(ok);}};return q;}};
 const calls=[],stats={model:0,proof:0};let alterProof=false,retained=null,ineligible=false,authenticationError=false;
 const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/missions/store':{rpc:async(name,args)=>{
  calls.push({name,args:plain(args)});if(name==='project_provider_mode')return false;if(name==='project_org_initial_development_scope')return null;if(name==='project_org_package_native_capacity')return capacity;
  if(name==='project_org_retained_package_commands')return retained;
  if(name==='benchmark_lifecycle_offer')return {id:'4'.repeat(64),proposal:args.p_proposal,checkpoint:args.p_checkpoint};if(name==='project_org_decide')return true;throw Error('Unexpected RPC '+name);
 }},'@/lib/agents/development':{authenticatedNativePackageCapacityCheckpoint:async(_task,_continuation,inspectEligibility)=>{stats.proof++;if(authenticationError)throw Error('Authentication failed');if(ineligible){assert.equal(inspectEligibility,true);return null;}return {snapshot,checkpoint:alterProof&&stats.proof>1?{...checkpoint,releaseSha:'5'.repeat(40)}:checkpoint};}}});
 const run=async(response=[command])=>load('@/lib/projects/organization').executeManagementClaim(claim,async(_claim,instruction)=>{stats.model++;if(job.payload.deterministicPackageCommissioning)throw Error('Retained decision must not call the model');if(ineligible)assert.doesNotMatch(instruction,/NATIVE PACKAGE RESOURCE DECISION/);else{assert.match(instruction,/NATIVE PACKAGE RESOURCE DECISION/);assert.ok(instruction.includes('"reservationTokens":24533'));assert.ok(instruction.includes('"smartTokens":69310'));}return {text:JSON.stringify(response)};});
 const retain=()=>{
  Object.assign(resources,{developmentTokens:145000,developmentCalls:6,packageTokens:235000});
  const sourceAssignmentId=id();job.payload.deterministicPackageCommissioning={receiptId:id(),sourceAssignmentId};
  retained={operation:'native-package-resource-repair',commands:[plain(command)],sourceAssignmentId,responseHash:'6'.repeat(64),sourceStateHash:'7'.repeat(64),
   developmentMissionId:sourceMission,packageId,taskId,scopeHash:scope,capacitySourceStateHash:sourceHash};
  return retained;
 };
 return {capacity,checkpoint,snapshot,resources,command,rows,calls,stats,load,run,retain,alterProof:()=>{alterProof=true;},ineligible:()=>{ineligible=true;},authenticationError:()=>{authenticationError=true;}};
}

test('explicit manager resources preserve exact prior hashes and account history in a bounded lifecycle proposal',()=>{
 const f=fixture(),api=f.load('@/lib/projects/native-package-resources'),before=JSON.stringify(f);
 const proposal=api.nativePackageLifecycleProposal(f.snapshot,f.capacity,f.checkpoint,f.resources);
 assert.equal(proposal.checkpointSha,null,'No WIP checkpoint is invented');assert.equal(proposal.proposed.developmentTokens,240000);assert.equal(proposal.proposed.cumulativeTokens,300000);
 assert.equal(proposal.proposed.developmentCalls,20);assert.equal(proposal.proposed.completionTokens,60000);assert.equal(proposal.proposed.assessmentTokens,60000);
 assert.equal(proposal.proposed.ceilingMicrousd,'4200000');assert.equal(proposal.proposed.windowStartsAt,'unchanged');assert.deepEqual(plain(proposal.current),f.snapshot.position);assert.equal(JSON.stringify(f),before);
});

test('plain repair and invalid amounts cannot silently authorize new native capacity',()=>{
 const f=fixture(),api=f.load('@/lib/projects/native-package-resources');
 for(const commands of [[{action:'repair_package',packageId:f.capacity.packageId}],[{action:'ready'}],[f.command,{action:'evaluate_package'}],
  ...[r=>delete r.previousContractHash,r=>r.previousContractHash='0'.repeat(64),r=>r.developmentTokens=90000,r=>r.developmentTokens=478001,r=>r.packageTokens=180000,r=>r.developmentCalls=4,r=>r.deadline='later',r=>r.proposalId='invented'].map(mutate=>{const c=structuredClone(f.command);mutate(c.resources);return[c];})])
  assert.throws(()=>api.nativePackageRepairCommand(f.capacity,f.checkpoint,commands));
});

test('actual management execution requires the explicit decision then stores one existing proposal and same-package command',async()=>{
 const f=fixture(),before=JSON.stringify(f.rows);await f.run();assert.deepEqual(f.stats,{model:1,proof:2});assert.equal(JSON.stringify(f.rows),before);
 const offer=f.calls.find(c=>c.name==='benchmark_lifecycle_offer');assert.equal(offer.args.p_task,f.capacity.taskId);assert.equal(offer.args.p_checkpoint.capacitySourceStateHash,f.capacity.sourceStateHash);
 assert.deepEqual(f.calls.find(c=>c.name==='project_org_decide').args.p_commands,[{...f.command,resources:{...f.resources,proposalId:'4'.repeat(64)}}]);
});

test('actual management execution rejects a retained plain repair or changed failed-run proof before authorizing resources',async()=>{
 const plainRepair=fixture();await assert.rejects(plainRepair.run([{action:'repair_package',packageId:plainRepair.capacity.packageId}]));assert.equal(plainRepair.calls.some(c=>c.name==='benchmark_lifecycle_offer'||c.name==='project_org_decide'),false);
 const changed=fixture();changed.alterProof();await assert.rejects(changed.run(),/changed during/);assert.equal(changed.calls.some(c=>c.name==='benchmark_lifecycle_offer'||c.name==='project_org_decide'),false);
});

test('a lower requested call count retains only existing authorization and leaves the paid command unchanged',()=>{
 const f=fixture(),api=f.load('@/lib/projects/native-package-resources');f.retain();
 const before=plain(f.command),validated=api.nativePackageRepairCommand(f.capacity,f.checkpoint,[f.command]);
 assert.equal(validated,f.command);assert.deepEqual(plain(f.command),before);
 const proposal=api.nativePackageLifecycleProposal(f.snapshot,f.capacity,f.checkpoint,f.resources);
 assert.equal(proposal.proposed.developmentCalls,12);assert.equal(proposal.additions.nativeCalls,0);
 assert.equal(proposal.proposed.developmentTokens,205000);assert.equal(proposal.proposed.cumulativeTokens,265000);
 assert.equal(proposal.evidence[0].resources.developmentCalls,6);assert.equal(proposal.evidence[0].resources.packageTokens,235000);assert.deepEqual(plain(f.command),before);
 for(const value of [0,4,6.1,'6',10001]){f.resources.developmentCalls=value;assert.throws(()=>api.nativePackageRepairCommand(f.capacity,f.checkpoint,[f.command]));}
});

test('authenticated retained resources execute deterministically with exact raw calls and no new model inference',async()=>{
 const f=fixture(),retained=f.retain(),before=plain(retained);await f.run();
 assert.deepEqual(f.stats,{model:0,proof:2});assert.deepEqual(plain(retained),before);
 const offer=f.calls.find(c=>c.name==='benchmark_lifecycle_offer');assert.equal(offer.args.p_proposal.proposed.developmentCalls,12);
 assert.equal(offer.args.p_proposal.evidence[0].resources.developmentCalls,6);
 assert.deepEqual(f.calls.find(c=>c.name==='project_org_decide').args.p_commands,[{...f.command,resources:{...f.resources,proposalId:'4'.repeat(64)}}]);
});

test('retained resource operation rejects changed source authority and raw commands without inference or authorization',async()=>{
 for(const mutate of [r=>r.operation='unknown',r=>r.sourceAssignmentId=randomUUID(),r=>r.responseHash='wrong',r=>r.sourceStateHash='wrong',
  r=>r.developmentMissionId=randomUUID(),r=>r.packageId=randomUUID(),r=>r.taskId=randomUUID(),r=>r.scopeHash='8'.repeat(64),r=>r.capacitySourceStateHash='8'.repeat(64),
  r=>delete r.commands[0].resources,r=>r.commands[0].resources.developmentCalls=4]){
  const f=fixture();mutate(f.retain());await assert.rejects(f.run());assert.equal(f.stats.model,0);assert.equal(f.calls.some(c=>c.name==='benchmark_lifecycle_offer'||c.name==='project_org_decide'),false);
 }
 const changed=fixture();changed.retain();changed.alterProof();await assert.rejects(changed.run(),/changed during/);assert.equal(changed.stats.model,0);assert.equal(changed.calls.some(c=>c.name==='benchmark_lifecycle_offer'),false);
});

test('nonmatching native failures retain ordinary evaluation while authentication errors abort without inference',async()=>{
 const normal=fixture();normal.ineligible();const evaluation={action:'evaluate_package',packageId:normal.capacity.packageId,assignmentId:normal.capacity.taskId,accepted:false,findings:['Saved implementation failed before completion.']};
 await normal.run([evaluation]);assert.deepEqual(normal.stats,{model:1,proof:1});assert.equal(normal.calls.some(c=>c.name==='benchmark_lifecycle_offer'),false);
 assert.deepEqual(normal.calls.find(c=>c.name==='project_org_decide').args.p_commands,[evaluation]);
 const denied=fixture();denied.authenticationError();await assert.rejects(denied.run(),/Authentication failed/);assert.equal(denied.stats.model,0);assert.equal(denied.calls.some(c=>c.name==='project_org_decide'),false);
});
