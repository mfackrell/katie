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
 const calls=[],told=[],stats={model:0,proof:0};let covered=false,alterProof=false,retained=null,ineligible=false,authenticationError=false;
 const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/missions/store':{rpc:async(name,args)=>{
  calls.push({name,args:plain(args)});if(name==='project_provider_mode')return false;if(name==='project_usage_metered')return covered;if(name==='project_org_initial_development_scope')return null;if(name==='project_org_package_native_capacity')return capacity;
  if(name==='project_org_retained_package_commands')return retained;
  if(name==='benchmark_lifecycle_offer')return {id:'4'.repeat(64),proposal:args.p_proposal,checkpoint:args.p_checkpoint};if(name==='project_org_decide')return true;throw Error('Unexpected RPC '+name);
 }},'@/lib/agents/development':{authenticatedNativePackageCapacityCheckpoint:async(_task,_continuation,inspectEligibility)=>{stats.proof++;if(authenticationError)throw Error('Authentication failed');if(ineligible){assert.equal(inspectEligibility,true);return null;}return {snapshot,checkpoint:alterProof&&stats.proof>1?{...checkpoint,releaseSha:'5'.repeat(40)}:checkpoint};}}});
 const run=async(response=[command])=>load('@/lib/projects/organization').executeManagementClaim(claim,async(_claim,instruction)=>{stats.model++;told.push(instruction);if(job.payload.deterministicPackageCommissioning)throw Error('Retained decision must not call the model');if(ineligible)assert.doesNotMatch(instruction,/NATIVE PACKAGE RESOURCE DECISION/);else{assert.match(instruction,/NATIVE PACKAGE RESOURCE DECISION/);assert.ok(instruction.includes('"reservationTokens":24533'));assert.ok(instruction.includes('"smartTokens":69310'));}return {text:JSON.stringify(response)};});
 const retain=()=>{
  Object.assign(resources,{developmentTokens:145000,developmentCalls:6,packageTokens:235000});
  const sourceAssignmentId=id();job.payload.deterministicPackageCommissioning={receiptId:id(),sourceAssignmentId};
  retained={operation:'native-package-resource-repair',commands:[plain(command)],sourceAssignmentId,responseHash:'6'.repeat(64),sourceStateHash:'7'.repeat(64),
   developmentMissionId:sourceMission,packageId,taskId,scopeHash:scope,capacitySourceStateHash:sourceHash};
  return retained;
 };
 return {capacity,checkpoint,snapshot,resources,command,rows,calls,told,stats,load,run,retain,cover:()=>{covered=true;},alterProof:()=>{alterProof=true;},ineligible:()=>{ineligible=true;},authenticationError:()=>{authenticationError=true;}};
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

test('the decision about the resources of a coding run stands alone; without it the lead of a covered project is told that its package waits',async()=>{
 for(const stage of [true,false]){
  const f=fixture();f.rows.mission_assignments[0].job_key='implement';f.cover();if(!stage)f.ineligible();
  await f.run([{action:'ready'}]).catch(()=>{});
  assert.deepEqual([f.told[0].includes('NATIVE PACKAGE RESOURCE DECISION'),f.told[0].includes('PACKAGE THAT WAITS FOR YOU')],[stage,!stage]);
 }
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

function retainedPlanFixture(){
 const f=fixture(),{capacity,snapshot,resources}=f;
 const wip={kind:'native-unverified-wip',verification:'unverified',authorityKind:'ordinary-developer',phase:'implementation',
  taskId:capacity.taskId,projectId:snapshot.binding.projectId,scopeHash:capacity.scopeHash,approvedScopeHash:capacity.scopeHash,
  completedCheckpointSha:snapshot.binding.baselineSha,checkpointSha:'7'.repeat(40),runId:'47229985533'};
 Object.assign(capacity,{current:{developmentTokens:145000,packageTokens:205000,nativeCalls:12},
  usage:{nativeTokens:94788,smartTokens:131063,calls:8,packageTokens:131063},
  bounds:{maxDevelopmentTokens:455902,maxPackageTokens:515902}});
 Object.assign(snapshot.position,{cumulativeTokens:265000,developmentTokens:205000,developmentCalls:16,
  accountEncumberedTokens:94788,developmentEncumberedTokens:94788,developmentConsumedCalls:8,committedMicrousd:'223274',ceilingMicrousd:'3710000'});
 snapshot.snapshot.approval.developer_authority={checkpoint:wip};
 const reservations=[21198,20000,18000,16000,15000,14000,13000,13865];
 const actuals=[16000,14000,13000,12000,11000,10000,9000,9788];
 snapshot.snapshot.calls=reservations.map((reserved_tokens,i)=>({id:String(i),reserved_tokens,actual_tokens:actuals[i],state:'settled'}));
 Object.assign(resources,{developmentTokens:450000,developmentCalls:24,packageTokens:510000});
 const checkpoint={kind:'authenticated-retained-wip-capacity',version:1,retainedWip:wip,retainedDiagnosticsDigest:'9'.repeat(64),
  capacitySourceStateHash:capacity.sourceStateHash,latestFailure:{...f.checkpoint,baselineSha:wip.completedCheckpointSha,
   settledTokens:94788,accountingDigest:'8'.repeat(64),receiptHash:'6'.repeat(64),
   admission:{...f.checkpoint.admission,reservationTokens:18885}}};
 const plan={implementation:5,initialReview:3,repair:2,finalReview:3,flexibleCalls:3};
 return {...f,checkpoint,plan};
}

test('retained WIP proposal preserves both authenticated sources and exact bounded stage allocation, without authorizing',()=>{
 const f=retainedPlanFixture(),api=f.load('@/lib/projects/native-package-resources');
 const input=[f.snapshot,f.capacity,f.checkpoint,f.resources,f.plan],before=plain(input);
 const result=api.retainedNativePackageLifecycleProposal(...input);
 assert.equal(result.kind,'proposal_not_authorization');assert.equal(result.checkpointSha,f.checkpoint.retainedWip.checkpointSha);
 assert.equal(result.proposed.developmentTokens,510000);assert.equal(result.proposed.cumulativeTokens,570000);
 assert.equal(result.proposed.developmentCalls,28);assert.equal(result.proposed.ceilingMicrousd,'7980000');
 assert.equal(result.conservativeIncrementalMicrousd,'7756726');assert.equal(result.proposed.expiresAt,f.snapshot.position.expiresAt);
 assert.equal(result.proposed.windowStartsAt,'unchanged');assert.equal(result.guaranteedCompletion,false);
 assert.equal(result.evidence[0].plan.maxReservation,21198);assert.equal(result.evidence[0].plan.plannedCalls,13);
 assert.equal(result.evidence[0].plan.plannedTokens,275574);assert.equal(result.evidence[0].plan.contingencyTokens,43363);
 assert.equal(result.evidence[0].plan.availableCalls,16);assert.deepEqual(plain(input),before);
});

test('retained proposal fails closed for changed WIP, failure, balances, bounds, reserves and incomplete stage plan',()=>{
 for(const mutate of [
  f=>f.checkpoint.retainedWip={...f.checkpoint.retainedWip,checkpointSha:'a'.repeat(40)},
  f=>f.checkpoint.latestFailure.runId='wrong',
  f=>f.checkpoint.capacitySourceStateHash='0'.repeat(64),
  f=>f.snapshot.position.outstandingMicrousd='1',
  f=>f.snapshot.position.developmentConsumedCalls--,
  f=>f.snapshot.snapshot.calls[0].state='reserved',
  f=>f.snapshot.snapshot.calls[0].reserved_tokens=100000,
  f=>f.snapshot.snapshot.calls.pop(),
  f=>f.capacity.usage.smartTokens=180000,
  f=>f.resources.developmentTokens=455903,
  f=>f.resources.developmentTokens=400000,
  f=>f.resources.packageTokens=515903,
  f=>f.plan.flexibleCalls++,
  f=>f.plan.finalReview=0,
  f=>f.snapshot.position.completionCalls=3,
  f=>f.snapshot.position.expiresAt=Date.now()-1,
 ]){
  const f=retainedPlanFixture(),api=f.load('@/lib/projects/native-package-resources');mutate(f);
  assert.throws(()=>api.retainedNativePackageLifecycleProposal(f.snapshot,f.capacity,f.checkpoint,f.resources,f.plan));
 }
});

test('retained consolidated proposal requires an explicit prior window and offers 24 hours after expiry',()=>{
 const f=retainedPlanFixture(),api=f.load('@/lib/projects/native-package-resources'),now=Date.now();
 f.snapshot.position.expiresAt=now-1000;
 const args=[f.snapshot,f.capacity,f.checkpoint,f.resources,f.plan,now];
 assert.throws(()=>api.retainedNativePackageLifecycleProposal(...args));
 f.capacity.window={kind:'retained-wip-window-v1',priorWindowId:'old-window',priorDecisionId:'old-decision',priorReleaseSha:'a'.repeat(40),priorCutoff:new Date(now-1000).toISOString(),priorCutoffMs:now-1000,financialEventId:'event',minimumSeconds:30600,durationSeconds:86400,stateHash:'b'.repeat(64)};
 const r=api.retainedNativePackageLifecycleProposal(...args);
 assert.equal(r.proposed.windowStartsAt,'authenticated_commit');
 assert.equal(r.proposed.durationSeconds,86400);assert.equal(r.proposed.expiresAt,null);
 assert.equal(r.expiresAt,now+3600000);assert.deepEqual(plain(r.evidence[0].window),f.capacity.window);
 assert.equal(r.proposed.ceilingMicrousd,'7980000');assert.equal(r.conservativeIncrementalMicrousd,'7756726');
 f.capacity.window.priorCutoffMs++;assert.throws(()=>api.retainedNativePackageLifecycleProposal(...args),/window differs/);
});

test('rejected retained proposal restores the prior complete lifecycle allocation, not another partial paid retry',()=>{
 const f=retainedPlanFixture(),api=f.load('@/lib/projects/native-package-resources'),now=Date.now();
 const prior=api.retainedNativePackageLifecycleProposal(f.snapshot,f.capacity,f.checkpoint,f.resources,f.plan,now).evidence[0].plan;
 const {capacity,snapshot,checkpoint}=f,wip=checkpoint.retainedWip;
 const reservations=[14740,15340,14858,17273],actuals=[11000,11200,11500,11750];
 assert.equal(reservations.reduce((a,b)=>a+b,0),62211);
 assert.equal(actuals.reduce((a,b)=>a+b,0),45450);
 snapshot.snapshot.calls.push(...reservations.map((reserved_tokens,i)=>({id:String(i+8),reserved_tokens,actual_tokens:actuals[i],state:'settled'})));
 Object.assign(capacity,{current:{developmentTokens:450000,packageTokens:510000,nativeCalls:24},
  usage:{nativeTokens:140238,smartTokens:193274,calls:12,packageTokens:193274},
  remaining:{projectTokens:382628,parentTokens:422849,workerTokens:337059},
  commitments:{otherWorkerUnspentTokens:52333},
  rejectedReentry:{priorPlan:plain(prior),projectTokens:1894000,rootTokens:1894000,rootId:randomUUID(),workerId:randomUUID(),workerTokens:665720,otherWorkerContractTokens:187720,otherChildTokens:731541,otherPackageTokens:0}});
 Object.assign(snapshot.position,{cumulativeTokens:570000,developmentTokens:510000,developmentCalls:28,
  accountEncumberedTokens:140238,developmentEncumberedTokens:140238,developmentConsumedCalls:12,committedMicrousd:'348371',ceilingMicrousd:'7980000',expiresAt:now-1000});
 capacity.window={kind:'retained-wip-window-v1',priorWindowId:randomUUID(),priorDecisionId:randomUUID(),priorReleaseSha:'a'.repeat(40),
  priorCutoff:new Date(now-1000).toISOString(),priorCutoffMs:now-1000,financialEventId:randomUUID(),minimumSeconds:30600,durationSeconds:86400,stateHash:'b'.repeat(64)};
 checkpoint.lineage={approvalId:capacity.approvalId,lineageDigest:'a'.repeat(64),retainedCheckpointSha:wip.checkpointSha};
 checkpoint.latestFailure={...checkpoint.latestFailure,kind:'authenticated-rejected-checkpoint',version:1,settledTokens:140238,
  diagnostic:{kind:'rejected-retained-checkpoint-diagnostic',retainedCheckpointSha:wip.checkpointSha,runId:capacity.failedRunId,
   artifactSha256:'b'.repeat(64),diagnosticsDigest:'c'.repeat(64),unauthorized:[{status:' M',path:'app/legacy.ts'}]},
  history:{code:'NATIVE_WIP_CHECKPOINT_DENIED',runId:capacity.failedRunId,logDigest:'d'.repeat(64),maxObservedReservation:17273}};
 delete checkpoint.latestFailure.admission;
 const input=[snapshot,capacity,checkpoint,now],before=plain(input);
 const proposal=api.rejectedRetainedNativePackageLifecycleProposal(...input),entry=proposal.evidence[0];
 assert.equal(proposal.proposed.cumulativeTokens,632211);
 assert.equal(proposal.proposed.developmentTokens,572211);assert.equal(proposal.proposed.developmentCalls,32);
 assert.equal(proposal.proposed.ceilingMicrousd,'8850954');assert.equal(proposal.conservativeIncrementalMicrousd,'8502583');
 assert.equal(proposal.proposed.durationSeconds,86400);assert.equal(proposal.proposed.windowStartsAt,'authenticated_commit');
 assert.equal(entry.resources.developmentTokens,512211);assert.equal(entry.resources.packageTokens,572211);
 assert.equal(entry.parentAmendment.projectTokens.proposed,1950309);assert.equal(entry.parentAmendment.worker.proposed,759931);
 assert.equal(entry.parentAmendment.worker.proposed-entry.resources.developmentTokens-capacity.rejectedReentry.otherWorkerContractTokens,capacity.reserves.assessmentTokens);
 assert.equal(proposal.proposed.assessmentTokens,snapshot.position.assessmentTokens);assert.equal(proposal.proposed.assessmentCalls,snapshot.position.assessmentCalls);
 assert.match(proposal.uncertainties.join(' '),/delegated worker headroom/);
 assert.deepEqual(plain(entry.plan),plain(prior));assert.deepEqual(plain(input),before);
 // An unchanged tariff can get a new verification timestamp during review.
 // Only the review deadline and digest may move. Execution starts on approval.
 const withPricing=verifiedAt=>api.rejectedRetainedNativePackageLifecycleProposal(
  {...snapshot,snapshot:{...snapshot.snapshot,pricing:{status:'verified',verifiedAt}}},capacity,checkpoint,now);
 const near=withPricing(now-20*3600000+390000);
 assert.equal(near.expiresAt,now+390000);
 assert.notEqual(near.id,proposal.id);
 assert.deepEqual({...plain(near),expiresAt:proposal.expiresAt,id:proposal.id},plain(proposal));
 assert.equal(withPricing(now).expiresAt,now+3600000);
 assert.equal(withPricing(now-20*3600000).expiresAt,now+300000);
 assert.equal(withPricing(now-20*3600000-300000).expiresAt,now+3600000);
 capacity.rejectedReentry.otherChildTokens=1950309;assert.throws(()=>api.rejectedRetainedNativePackageLifecycleProposal(...input),/parent or protected allocation/);capacity.rejectedReentry.otherChildTokens=731541;
 capacity.usage.packageTokens++;assert.throws(()=>api.rejectedRetainedNativePackageLifecycleProposal(...input),/Settled retained usage differs/);capacity.usage.packageTokens--;
 capacity.rejectedReentry.priorPlan.availableTokens--;assert.throws(()=>api.rejectedRetainedNativePackageLifecycleProposal(...input),/Previous completion plan/);
});
