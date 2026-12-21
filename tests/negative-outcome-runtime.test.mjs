import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';

// The manager's side of a negative outcome. A final package reopened by a verified failed assessment or deployed
// check gets one decision: its bounded repair, within what the package already authorises. When no bounded repair
// remains, the decision is refused before any inference is bought. Lifecycle work that waits for its manager (a
// returned assignment, a failed job's one rerun, a mission stopped by its own window, a window shorter than the
// estimate) is listed for correction. Synthetic identifiers only.
const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>({from(){throw Error('no database in unit tests');}})},
 '@/lib/missions/store':{rpc:async name=>{throw Error('unexpected rpc '+name);}}});
const organization=load('@/lib/projects/organization');
const diagnostics=load('@/lib/projects/smart-diagnostics');
const head='d'.repeat(40),scope='b'.repeat(64);

function availability(overrides={},contract={}){
 const now=Date.now();
 return {packageId:'p1',managerId:'m1',available:true,limit:null,attempts:1,attemptLimit:2,contracts:[{role:'development',contractId:'c1',contractHash:'h'.repeat(64),
  admissions:1,assignmentLimit:2,packageAttemptLimit:2,estimateSeconds:3600,remainingSeconds:7200,deadline:new Date(now+7200e3).toISOString(),
  latestDeadline:new Date(now+4*3600e3).toISOString(),deadlineRequired:false,estimateTokens:1000,usedTokens:2000,tokenLimit:10000,...contract}],...overrides};
}

test('the reopened final package is found only by its manager, the approved scope and the verified head',()=>{
 const project={phase:'assessment',verified_sha:head,approved_hash:scope};
 const reopened={id:'p1',manager_id:'m1',status:'rejected',scope_hash:scope,evidence:{independentFailure:{head,source:'assessment_review',findings:['R2: Reset keeps the position',7]}}};
 assert.deepEqual(organization.reopenedPackageStage('m1',project,[reopened]),{packageId:'p1',source:'assessment_review',findings:['R2: Reset keeps the position']});
 assert.deepEqual(organization.reopenedPackageStage('m1',{...project,phase:'browser_check'},[reopened])?.packageId,'p1');
 for(const [name,principal,p,packages] of [
  ['another manager','m2',project,[reopened]],
  ['another phase','m1',{...project,phase:'development'},[reopened]],
  ['no verified head','m1',{...project,verified_sha:null},[reopened]],
  ['not reopened','m1',project,[{...reopened,status:'accepted'}]],
  ['another scope','m1',project,[{...reopened,scope_hash:'c'.repeat(64)}]],
  ['another head','m1',project,[{...reopened,evidence:{independentFailure:{head:'e'.repeat(40)}}}]],
  ['a rejection without an independent failure','m1',project,[{...reopened,evidence:{}}]],
  ['two candidates','m1',project,[reopened,{...reopened,id:'p2'}]],
 ])assert.equal(organization.reopenedPackageStage(principal,p,packages),null,name);
});

test('the reopened package decision accepts only its bounded repair, with an optional deadline within the listed limits',()=>{
 const stage={packageId:'p1',source:'deployed_browser',findings:['Reset board: Expected Ready']},a=availability();
 const accept=batch=>assert.doesNotThrow(()=>organization.assertReopenedPackageCommands(stage,a,batch));
 const refuse=(batch,pattern)=>assert.throws(()=>organization.assertReopenedPackageCommands(stage,a,batch),error=>{
  assert.ok(error instanceof organization.ManagementCommandRejection);assert.equal(error.evidence.code,'reopened_package_stage');assert.match(error.message,pattern);return true;});
 accept([{action:'repair_package',packageId:'p1'}]);
 accept([{action:'repair_package',packageId:'p1'},{action:'ready'}]);
 accept([{action:'repair_package',packageId:'p1',capacity:{development:{expectedContractHash:'h'.repeat(64),deadline:new Date(Date.now()+3*3600e3).toISOString()}}}]);
 refuse([{action:'ready'}],/exactly one repair_package/);
 refuse([{action:'repair_package',packageId:'p1'},{action:'repair_package',packageId:'p1'}],/exactly one repair_package/);
 refuse([{action:'ready'},{action:'repair_package',packageId:'p1'}],/exactly one repair_package/);
 refuse([{action:'repair_package',packageId:'p1'},{action:'plan',plan:{}}],/exactly one repair_package/);
 refuse([{action:'repair_package',packageId:'p2'}],/must name the reopened package/);
 refuse([{action:'repair_package',packageId:'p1',tokens:1}],/may carry only capacity/);
 refuse([{action:'repair_package',packageId:'p1',capacity:{}}],/capacity must name role contracts/);
 refuse([{action:'repair_package',packageId:'p1',capacity:{review:{expectedContractHash:'h'.repeat(64),deadline:'2099-01-01T00:00:00Z'}}}],/capacity.review must carry/);
 refuse([{action:'repair_package',packageId:'p1',capacity:{development:{expectedContractHash:'x'.repeat(64),deadline:'2099-01-01T00:00:00Z'}}}],/listed contractHash/);
 refuse([{action:'repair_package',packageId:'p1',capacity:{development:{expectedContractHash:'h'.repeat(64),deadline:'soon'}}}],/ISO8601 deadline/);
 refuse([{action:'repair_package',packageId:'p1',capacity:{development:{expectedContractHash:'h'.repeat(64),deadline:'2099-01-01T00:00:00Z',tokens:5}}}],/capacity.development must carry/);
 const text=organization.reopenedPackageInstruction(stage,availability({},{deadlineRequired:true}));
 assert.match(text,/CURRENT DECISION: BOUNDED REPAIR OF THE REOPENED FINAL PACKAGE\. The deployed browser check of the verified head failed/);
 assert.ok(text.includes(JSON.stringify(stage.findings)));assert.ok(text.includes('"deadlineRequired":true'));assert.ok(text.includes('h'.repeat(64)));
 assert.match(text,/tokens and cost unchanged/);
});

test('a refused bounded repair names the rule and the numbers that stopped it',()=>{
 const now=Date.parse('2026-12-20T12:00:00Z'),hour=3600e3;
 const a=availability({},{estimateSeconds:7200,deadline:new Date(now+hour).toISOString(),latestDeadline:new Date(now+3*hour).toISOString(),
  usedTokens:9500,estimateTokens:1000,tokenLimit:10000,admissions:2,assignmentLimit:2,packageAttemptLimit:2});
 const fields=Object.fromEntries(diagnostics.packageRepairCapacityFields(a,undefined,now).map(f=>[f.field,[f.actual,f.limit]]));
 assert.deepEqual(fields,{'development.estimate.seconds':[7200,3600],'development.usedTokens+estimate.tokens':[10500,10000],'development.maxAssignments':[3,2]});
 const later=diagnostics.packageRepairCapacityFields(a,{development:{deadline:new Date(now+4*hour).toISOString(),expectedContractHash:'h'.repeat(64)}},now);
 assert.deepEqual(later.find(f=>f.field==='capacity.development.deadline'),{field:'capacity.development.deadline',actual:now+4*hour,limit:now+3*hour});
 const earlier=diagnostics.packageRepairCapacityFields(a,{development:{deadline:new Date(now+0.5*hour).toISOString()}},now);
 assert.ok(earlier.some(f=>f.field==='capacity.development.deadline(not earlier)'));
 const short=diagnostics.packageRepairCapacityFields(availability({},{estimateSeconds:4*3600,deadline:new Date(now+hour).toISOString(),latestDeadline:new Date(now+3*hour).toISOString()}),undefined,now);
 assert.deepEqual(short.map(f=>f.field),['development.estimate.seconds','development.estimate.seconds(latest window)'],'even the latest window cannot hold the estimate');
 assert.deepEqual(diagnostics.packageRepairCapacityFields(null),[]);
 for(const message of ['Bounded package repair unavailable','Bounded package repair unavailable: the development contract window cannot hold one more assignment'])
  assert.deepEqual(diagnostics.smartSqlRejection(Error('Mission state operation failed: '+JSON.stringify({code:'P0001',message}))),{code:'package_repair_capacity',reason:message});
 assert.equal(diagnostics.smartSqlRejection(Error('Mission state operation failed: '+JSON.stringify({code:'P0001',message:'Bounded package repair unavailable: '+'x'.repeat(401)}))),null);
 assert.equal(diagnostics.smartSqlRejection(Error('Mission state operation failed: '+JSON.stringify({code:'P0001',message:'Bounded package repair unavailable soon'}))),null);
});

function correctionFixture(){
 const now=Date.parse('2026-12-20T12:00:00Z'),hour=3600e3,missionId=randomUUID();
 const worker={id:randomUUID(),agent_id:randomUUID(),parent_id:'m1',kind:'worker',status:'active',deadline:new Date(now+10*hour).toISOString()};
 const smart={objective:'Compose the assessment',estimate:{seconds:1800,tokens:1000},tokens:5000,deadline:new Date(now+2*hour).toISOString(),capability:'analysis'};
 const job={id:randomUUID(),mission_id:missionId,agent_id:worker.agent_id,role:'compose',status:'queued',result:null};
 const contract={id:randomUUID(),worker_id:worker.id,manager_id:'m1',target_assignment:job.id,contract:smart,package_id:null,work_id:null};
 const stage=(options={},jobs=[job],at=now)=>organization.workerResourceCorrectionStage('m1',missionId,'assessment',[worker],jobs,[contract],at,[],options);
 return {now,hour,worker,smart,job,contract,stage,missionId};
}

test('a contracted assignment whose own deadline is shorter than its estimate goes back to its manager',()=>{
 const f=correctionFixture();
 assert.deepEqual(f.stage(),[],'two hours left for a thirty-minute estimate');
 const [late]=f.stage({},[f.job],f.now+1.75*f.hour);
 assert.equal(late.assignmentId,f.job.id);assert.equal(late.expired,true);assert.equal(late.expectedContractHash.length,64);
 assert.equal(late.windowUnavailable,undefined,'a later contract deadline within the worker, manager and project deadlines holds the estimate');
 const [bounded]=f.stage({projectDeadline:new Date(f.now+2.5*f.hour).toISOString(),managerDeadline:new Date(f.now+2.5*f.hour).toISOString()},[f.job],f.now+1.75*f.hour);
 assert.equal(bounded.expired,true,'forty-five minutes within the bounds still hold the thirty-minute estimate');
});

test('an assignment that no deadline correction can admit is not offered to a management decision; its limit is named',()=>{
 const f=correctionFixture();
 for(const [options,what] of [[{projectDeadline:new Date(f.now+0.25*f.hour).toISOString()},'project'],
  [{managerDeadline:new Date(f.now+0.25*f.hour).toISOString()},'manager']]){
  const [item]=f.stage(options);
  assert.equal(item.expired,false,'the '+what+' deadline is the binding term, which a correction cannot move');
  assert.equal(item.windowUnavailable,true);assert.equal(item.estimateSeconds,1800);assert.equal(item.remainingSeconds,900);
  const windows=organization.workerWindowLimits([item]);
  assert.deepEqual(windows.offered,[]);
  assert.ok(windows.rejection instanceof organization.ManagementCommandRejection);
  assert.equal(windows.rejection.evidence.code,'worker_window_unavailable');
  assert.equal(windows.rejection.message,'Worker window unavailable within its bounded authority: the compose assignment needs 1800 seconds and the worker, manager and project deadlines leave 900. No management inference was purchased.');
 }
 f.worker.deadline=new Date(f.now+0.25*f.hour).toISOString();
 const [worker]=f.stage();
 assert.equal(worker.expired,false);assert.equal(worker.windowUnavailable,true,'and so is the worker deadline');
 // Work that a correction can admit is still offered beside it; only that work is listed.
 const other={...f.job,id:randomUUID()},otherContract={...f.contract,id:randomUUID(),target_assignment:other.id,
  contract:{...f.smart,deadline:new Date(f.now+0.1*f.hour).toISOString()}};
 f.worker.deadline=new Date(f.now+10*f.hour).toISOString();
 const mixed=organization.workerResourceCorrectionStage('m1',f.missionId,'assessment',[f.worker],[f.job,other],[f.contract,{...otherContract}],f.now,[],
  {attention:[{manager_id:'m1',assignment_id:f.job.id,reason:'returned_assignment'}]});
 assert.deepEqual(mixed.map(s=>[s.assignmentId===other.id,s.expired,Boolean(s.windowUnavailable)]).sort(),[[false,false,false],[true,true,false]]);
 assert.equal(organization.workerWindowLimits(mixed).rejection,null);
});

test('lifecycle work the database returns to its manager is listed with its reason, and only for that manager',()=>{
 const f=correctionFixture(),failed={...f.job,status:'failed',result:{detail:'Provider request timed out'},detail:'Provider request timed out'};
 assert.deepEqual(f.stage({},[failed]),[],'a failed job without its rerun is not offered');
 const [rerun]=f.stage({attention:[{manager_id:'m1',assignment_id:failed.id,reason:'lifecycle_rerun'}]},[failed]);
 assert.equal(rerun.rerun,true);assert.equal(rerun.expired,false);
 const [returned]=f.stage({attention:[{manager_id:'m1',assignment_id:f.job.id,reason:'returned_assignment'}]});
 assert.equal(returned.returned,true);assert.equal(returned.rerun,undefined);
 const [window]=f.stage({attention:[{manager_id:'m1',assignment_id:f.job.id,reason:'expired_window'}]});
 assert.equal(window.windowEnded,true);
 assert.deepEqual(f.stage({attention:[{manager_id:'m2',assignment_id:f.job.id,reason:'returned_assignment'}]}),[],'another manager\'s attention is not this decision');
 assert.deepEqual(f.stage({attention:[{manager_id:'m1',assignment_id:f.job.id,reason:'lifecycle_rerun'}]}),[],'a rerun applies to a failed job only');
});

test('a failed job the database returns for its resource correction is listed for sizing, and only while it is failed',()=>{
 const f=correctionFixture();
 const detail='Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"SMART cumulative token authority exhausted"}';
 const failed={...f.job,role:'work',status:'failed',result:{detail},detail};
 f.contract.contract={...f.smart,capability:'research',tokens:20000};
 assert.deepEqual(f.stage({},[failed]),[],'a local failure whose contract is neither expired nor underfunded is not listed on its own');
 const [corrected]=f.stage({attention:[{manager_id:'m1',assignment_id:failed.id,reason:'resource_correction'}]},[failed]);
 assert.equal(corrected.assignmentId,failed.id);assert.equal(corrected.corrected,true);assert.equal(corrected.rerun,undefined);
 assert.equal(corrected.expired,false);assert.equal(corrected.requestCorrection,undefined);
 assert.match(organization.workerResourceCorrectionInstruction([corrected]),/corrected: the assignment stopped on its own SMART resources before any provider output/);
 assert.deepEqual(f.stage({attention:[{manager_id:'m1',assignment_id:f.job.id,reason:'resource_correction'}]}),[],'a correction applies to a failed job only');
 assert.deepEqual(f.stage({attention:[{manager_id:'m2',assignment_id:failed.id,reason:'resource_correction'}]},[failed]),[],'only for the manager of its contract');
});

test('the read-only evidence ceiling of a lifecycle mission applies while it runs or when only its own window stopped it',()=>{
 const job={role:'compose',status:'queued',payload:{},lease:null,lease_until:null};
 const running={status:'running',project_kind:'assessment',deadline:new Date(Date.now()+3600e3).toISOString()};
 assert.equal(organization.boundReadOnlyCommissioning(job,running,'assessment'),true);
 const blocked={...running,status:'blocked',deadline:new Date(Date.now()-60e3).toISOString()};
 assert.equal(organization.boundReadOnlyCommissioning(job,blocked,'assessment'),false);
 assert.equal(organization.boundReadOnlyCommissioning(job,blocked,'assessment',Date.now(),true),true);
 assert.equal(organization.boundReadOnlyCommissioning(job,{...blocked,status:'completed'},'assessment',Date.now(),true),false);
});

// executeManagementClaim for the manager of a reopened final package, on a recording database.
function reopenedFixture({available=true,model=[{action:'repair_package',packageId:null}],decideError=null}={}){
 const projectId=randomUUID(),deadline=new Date(Date.now()+48*3600e3).toISOString();
 const principal={id:randomUUID(),agent_id:randomUUID(),project_id:projectId,kind:'project_director',parent_id:null,status:'active',objective:'Deliver the approved board',tools:['manage','analysis','development'],scope_paths:['app/pilot/'],deadline};
 const developer={id:randomUUID(),agent_id:randomUUID(),project_id:projectId,kind:'worker',parent_id:principal.id,status:'active',objective:'Implement the approved board',tools:['analysis','development'],scope_paths:['app/pilot/'],deadline};
 const reviewer={...developer,id:randomUUID(),agent_id:randomUUID(),objective:'Independently review the board',tools:['analysis']};
 const team=[developer,reviewer].map(n=>({id:n.agent_id,config:{name:n.objective,maxInputChars:16000,development:n===developer}}));
 const assessment={id:randomUUID(),project_id:projectId,project_kind:'assessment',status:'blocked',objective:'Assess the verified head',deadline,team};
 const review={id:randomUUID(),mission_id:assessment.id,agent_id:reviewer.agent_id,role:'review',status:'completed',instruction:'Review',payload:{},dependencies:[],
  result:{verdict:'changes_requested',checks:[{id:'R2',passed:false,evidence:'Reset keeps the position'}]}};
 const pkg={id:randomUUID(),project_id:projectId,manager_id:principal.id,status:'rejected',scope_hash:scope,milestone_index:1,max_attempts:2,
  findings:['R2: Reset keeps the position'],evidence:{head,independentFailure:{source:'assessment_review',head,findings:['R2: Reset keeps the position'],missionId:assessment.id}}};
 const project={id:projectId,objective:'Create a browser token board with a reset.',team:team.map(a=>a.id),phase:'assessment',deadline,approved_hash:scope,approval_hash:scope,
  verified_sha:head,milestone_index:2,cycles:1,max_cycles:8,profile:'web'};
 const claim={mission:{id:randomUUID(),project_id:projectId,project_kind:'management',project_evidence:{organizationNodeId:principal.id,previousMissionId:assessment.id},objective:'Manage this project.',calls:0},
  job:{id:randomUUID(),agent_id:principal.agent_id,role:'work',status:'running',instruction:'Manage the current project.',dependencies:[],lease:randomUUID(),payload:{organizationNodeId:principal.id}}};
 claim.job.mission_id=claim.mission.id;project.active_mission_id=claim.mission.id;
 const rows={work_projects:[project],project_organization_nodes:[principal,developer,reviewer],managed_agents:team,agent_missions:[assessment,claim.mission],
  mission_assignments:[review,claim.job],project_organization_assignments:[{assignment_id:review.id,node_id:reviewer.id,created_at:'2026-12-19T10:00:00Z'},
   {assignment_id:claim.job.id,node_id:principal.id,created_at:'2026-12-20T10:00:00Z'}],project_work_packages:[pkg]};
 const rpcCalls=[];let modelCalls=0,seenInstruction;
 const db={from(table){const filters=[];let columns='*',single=false,range;
  const q={select(value){columns=value;return q;},eq(key,value){filters.push({op:'eq',key,value});return q;},in(key,value){filters.push({op:'in',key,value});return q;},
   single(){single=true;return q;},order(){return q;},range(from,to){range=[from,to];return q;},then(ok){
    let data=(rows[table]??[]).filter(row=>filters.every(f=>f.op==='eq'?row[f.key]===f.value:f.value.includes(row[f.key])));
    if(range)data=data.slice(range[0],range[1]+1);
    if(columns!=='*')data=data.map(row=>Object.fromEntries(columns.split(',').filter(key=>key in row).map(key=>[key,row[key]])));
    return Promise.resolve({data:single?data[0]??null:data,error:null}).then(ok);}};return q;}};
 const measured=available?availability({packageId:pkg.id,managerId:principal.id}):availability({packageId:pkg.id,managerId:principal.id,available:false,
  limit:'the development contract window cannot hold one more assignment'},{deadlineRequired:true,estimateSeconds:7200,latestDeadline:new Date(Date.now()+3600e3).toISOString(),deadline:new Date(Date.now()+1800e3).toISOString()});
 const rpc=async(name,args)=>{rpcCalls.push({name,args});
  if(name==='project_provider_mode')return false;
  if(name==='project_org_package_repair_availability'){assert.deepEqual(args,{p_package:pkg.id});return measured;}
  if(name==='project_org_decide'){if(decideError)throw Error('Mission state operation failed: '+JSON.stringify({code:'P0001',message:decideError}));return true;}
  return null;};
 const run=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/missions/store':{rpc}})('@/lib/projects/organization');
 const commands=model.map(c=>c.action==='repair_package'&&c.packageId===null?{...c,packageId:pkg.id}:c);
 const execute=()=>run.executeManagementClaim(claim,async(_c,instruction)=>{modelCalls++;seenInstruction=instruction;return {text:JSON.stringify(commands)};});
 return {execute,rpcCalls,pkg,principal,run,get modelCalls(){return modelCalls;},get instruction(){return seenInstruction;}};
}

test('the manager of a reopened final package decides only its bounded repair',async()=>{
 const f=reopenedFixture();
 await f.execute();
 assert.equal(f.modelCalls,1);
 assert.match(f.instruction,/CURRENT DECISION: BOUNDED REPAIR OF THE REOPENED FINAL PACKAGE\. The final independent assessment of the verified head failed/);
 assert.ok(f.instruction.includes(JSON.stringify(['R2: Reset keeps the position'])));
 assert.deepEqual(f.rpcCalls.filter(c=>c.name==='project_org_decide').map(c=>c.args.p_commands),[[{action:'repair_package',packageId:f.pkg.id}]]);
 assert.equal(f.rpcCalls.some(c=>c.name==='project_org_attention'),false,'a reopened package decision lists no lifecycle work');
});

test('any other command for a reopened final package is refused before the database decision',async()=>{
 const f=reopenedFixture({model:[{action:'ready'}]});
 await assert.rejects(f.execute(),error=>error instanceof f.run.ManagementCommandRejection&&error.evidence.code==='reopened_package_stage');
 assert.equal(f.rpcCalls.some(c=>c.name==='project_org_decide'),false);
});

test('when no bounded repair remains the decision is refused with its numbers and no inference is bought',async()=>{
 const f=reopenedFixture({available:false});
 await assert.rejects(f.execute(),error=>{
  assert.ok(error instanceof f.run.ManagementCommandRejection);assert.equal(error.evidence.code,'package_repair_unavailable');
  assert.match(error.message,/^Final package repair unavailable within its bounded authority: the development contract window cannot hold one more assignment\. No management inference was purchased\.$/);
  assert.ok(error.evidence.capacityFields.some(c=>c.field==='development.estimate.seconds(latest window)'));return true;});
 assert.equal(f.modelCalls,0);assert.equal(f.rpcCalls.some(c=>c.name==='project_org_decide'),false);
});

test('a repair the package contracts cannot admit is returned with the measured capacity fields',async()=>{
 const f=reopenedFixture({decideError:'Bounded package repair unavailable: the development contract window cannot hold one more assignment'});
 await assert.rejects(f.execute(),error=>{
  assert.ok(error instanceof f.run.ManagementCommandRejection);assert.equal(error.evidence.code,'package_repair_capacity');
  assert.ok(Array.isArray(error.evidence.capacityFields));return true;});
 assert.equal(f.rpcCalls.filter(c=>c.name==='project_org_package_repair_availability').length,2,'measured before the decision and again for the refusal');
});
