import test from 'node:test';
import assert from 'node:assert/strict';
import {modules} from './helpers/load-project-modules.mjs';
const {managementScope,selectManagementEvidenceIds,buildManagementDecisionContext}=modules()('@/lib/projects/management-context');

const node=(id,parent=null,kind='manager',extra={})=>({
 id,agent_id:'agent-'+id,parent_id:parent,kind,management_level:kind==='project_director'?'project_director':'manager',
 objective:'Manage '+id,acceptance:['Preserve the original scope'],tools:['manage','analysis'],
 deadline:'2026-11-13T16:00:00Z',management_contract:{required:'verified child acceptance'},
 status:'active',...extra
});
function fixture(){
 const root=node('root',null,'project_director'),game=node('game','root'),qa=node('qa','root'),
 child=node('child','game'),worker=node('worker','child','worker');
 const topology=[root,game,qa,child,worker];
 const exceptions=[{id:'exception-game',origin_id:'game',owner_id:'root',status:'open',detail:'Development authority missing'},
 {id:'exception-qa',origin_id:'qa',owner_id:'root',status:'open',detail:'Independent QA must remain separate'},
 {id:'archived',origin_id:'qa',owner_id:'root',status:'resolved',detail:'Resolved prior issue'}];
 const bindings=[{assignment_id:'old',node_id:'game',created_at:'2026-11-01T00:00:00Z'},
  {assignment_id:'latest',node_id:'game',created_at:'2026-11-12T00:00:00Z'}];
 const statuses=[{id:'old',status:'completed'},{id:'latest',status:'completed'}];
 const evidence=[{id:'latest',status:'completed',mission_id:'mission-new',result:{detail:'The completed deliverable is saved'} }];
 return {principalId:'root',topology,scopedNodes:[root,game,qa],project:{objective:'Build a bounded original game',deadline:root.deadline,approved_hash:'hash',phase:'research'},
 executionTeam:[{id:'agent-root',config:{name:'Root',research:false,development:false,reviewMode:'always'}}],
 exceptions,bindings,statuses,evidence,plans:[{node_id:'root',purpose:'Owner purpose',direction:'Delegate delivery'}],
 dependencies:[{node_id:'game',depends_on:'qa'}],scopeGrants:[],workerContracts:[],workPackages:[],workPackageAttempts:[],work:[]};
}
test('regression: legacy project-wide evidence overflows 48k while current manager keeps owner objective and direct contracts',()=>{
 const x=fixture();
 for(let i=0;i<700;i++)x.topology.push(node('unrelated-'+i,'child','manager',{objective:'Archived organization '.repeat(18)}));
 const legacy=JSON.stringify({project:x.project,principal:x.scopedNodes[0],organization:x.topology,plans:x.plans,evidence:x.evidence,assignments:x.bindings});
 assert.ok(legacy.length>48000,'The project-wide serializer must reproduce the original overflow');
 const text=buildManagementDecisionContext(x,48000),ctx=JSON.parse(text);
 assert.ok(text.length<48000);
 assert.equal(ctx.project.objective,x.project.objective);
 assert.equal(ctx.principal.id,'root');
 assert.deepEqual(ctx.organization.map(n=>n.id),['game','qa']);
 assert.equal(ctx.reporting.organizationNodeCount,705);
 assert.deepEqual(ctx.reporting.directReportIds,['game','qa']);
 assert.equal(ctx.evidence[0].id,'latest');
 assert.equal(ctx.evidence.length,1);
 assert.deepEqual(ctx.dependencies,[{node_id:'game',depends_on:'qa'}]);
 assert.equal(ctx.exceptions.length,2);
 assert.equal(ctx.historyReferences.omittedHistoricalAssignments,1);
});
test('completed history grows without changing the manager input; latest accepted evidence is selected by provenance',()=>{
 const x=fixture();
 const original=buildManagementDecisionContext(x);
 for(let i=0;i<2500;i++){
  const id='history-'+i;
  x.bindings.unshift({assignment_id:id,node_id:'game',created_at:'2025-01-01T00:00:00Z'});
  x.statuses.push({id,status:'completed'});
  // The full historical results remain saved but are not re-fetched into context.
 }
 const after=buildManagementDecisionContext(x);
 const ctx=JSON.parse(after);
 assert.equal(ctx.evidence[0].id,'latest');
 assert.ok(Math.abs(after.length-original.length)<120,'Only aggregate history metadata may grow');
 assert.equal(ctx.historyReferences.omittedHistoricalAssignments,2501);
 assert.equal(ctx.historyReferences.byNode.find(n=>n.nodeId==='game').completed,2502);
});
test('nested management depth preserves exact ancestors and only the immediate superior/direct reports',()=>{
 const root=node('root',null,'project_director'),a=node('a','root'),b=node('b','a','manager',{evidence:'Archived parent result '.repeat(5000)}),c=node('c','b'),worker=node('worker','c','worker');
 const x=fixture();x.principalId='c';x.topology=[root,a,b,c,worker];x.scopedNodes=[b,c,worker];
 x.bindings=[];x.statuses=[];x.evidence=[];x.dependencies=[];x.exceptions=[];x.plans=[];
 const ctx=JSON.parse(buildManagementDecisionContext(x));
 assert.equal(ctx.principal.id,'c');
 assert.equal(ctx.reporting.immediateSuperior.id,'b');
 assert.deepEqual(ctx.reporting.ancestors.map(n=>n.id),['b','a','root']);
 assert.deepEqual(ctx.reporting.directReportIds,['worker']);
 assert.deepEqual(ctx.organization.map(n=>n.id),['worker']);
 assert.ok(!JSON.stringify(ctx).includes('Archived parent result'));
 assert.ok(JSON.stringify(ctx).length<48000);
 assert.ok(!ctx.organization.some(n=>n.id==='a'||n.id==='root'));
});
test('a manager reads the latest answers given in the place of the owner, and no other resolved exception',()=>{
 const x=fixture(),answer=i=>({id:'answered-'+i,origin_id:i===4?'qa':'root',owner_id:i===4?'qa':'root',status:'resolved',reason:'resources',detail:'D'.repeat(900),
  resolution:'answered:R7 standing authorization: Go on.',created_at:'2026-11-1'+i+'T00:00:00Z'});
 assert.equal('answeredExceptions' in JSON.parse(buildManagementDecisionContext(x,48000)),false,'absent without an answer');
 x.exceptions.push(...[0,1,2,3,4].map(answer),{id:'superseded',origin_id:'root',owner_id:'root',status:'resolved',detail:'Old',resolution:'superseded:R1 duplicate',created_at:'2026-11-19T00:00:00Z'});
 const read=JSON.parse(buildManagementDecisionContext(x,48000)).answeredExceptions;
 assert.deepEqual(read.map(e=>e.id),['answered-3','answered-2','answered-1'],'its own three latest');
 assert.equal(read[0].detail.length,400);assert.match(read[0].answer,/^answered:R7 /);
});
test('a manager reads the answers to what it raised itself and to what others raised to it',()=>{
 const x=fixture(),answer=(id,origin_id,owner_id,status='resolved')=>({id,origin_id,owner_id,status,reason:'resources',detail:'D',resolution:'answered:R7 standing authorization: Go on.',created_at:'2026-11-12T00:00:00Z'});
 x.exceptions=[answer('raised','root','above'),answer('received','qa','root'),answer('of-others','qa','game'),answer('still-open','root','above','open')];
 assert.deepEqual(JSON.parse(buildManagementDecisionContext(x,48000)).answeredExceptions.map(e=>e.id).sort(),['raised','received']);
});
test('unresolved owned exceptions, external dependency statuses and current activity cannot silently disappear',()=>{
 const x=fixture();
 x.exceptions.push({id:'unrelated',origin_id:'qa-deep',owner_id:'someone-else',status:'open',detail:'Not this reporting chain'});
 x.dependencies.push({node_id:'game',depends_on:'external'});
 x.topology.push(node('external','game','manager',{status:'blocked'}));
 x.bindings.push({assignment_id:'pending',node_id:'qa',created_at:'2026-11-12T04:00:00Z'});
 x.statuses.push({id:'pending',status:'running'});
 x.evidence.push({id:'pending',status:'running',mission_id:'mission-running'});
 const ctx=JSON.parse(buildManagementDecisionContext(x));
 assert.deepEqual(ctx.exceptions.map(e=>e.id),['exception-game','exception-qa']);
 assert.equal(ctx.externalDependencyStatuses[0].id,'external');
 assert.equal(ctx.externalDependencyStatuses[0].status,'blocked');
 assert.ok(ctx.evidence.some(e=>e.id==='pending'));
 assert.ok(ctx.assignments.some(e=>e.assignment_id==='pending'));
});
test('missing essential evidence fails before inference; no silent truncation or unauthorized decisions',()=>{
 const x=fixture();
 assert.throws(()=>buildManagementDecisionContext({...x,evidence:[]}),/selected assignment evidence/);
 assert.throws(()=>buildManagementDecisionContext({...x,statuses:[]}),/unreadable assignment status/);
 assert.throws(()=>buildManagementDecisionContext({...x,scopedNodes:[x.scopedNodes[0]]}),/immediate management contract/);
 assert.throws(()=>buildManagementDecisionContext({...x,project:{objective:''}}),/original owner objective/);
 assert.throws(()=>buildManagementDecisionContext({...x,dependencies:[{node_id:'game',depends_on:'missing'}]}),/unknown dependency/);
 x.exceptions.push({id:'huge',origin_id:'game',owner_id:'root',status:'open',detail:'E'.repeat(48000)});
 assert.throws(()=>buildManagementDecisionContext(x,48000),/exceeds bounded context/);
});
test('reporting cycle and worker management are not treated as delegable management',()=>{
 const x=fixture();
 assert.throws(()=>managementScope([node('a','b'),node('b','a')],'a'),/reporting cycle/);
 assert.throws(()=>managementScope(x.topology,'worker'),/missing management principal/);
 assert.throws(()=>managementScope([node('child','missing')],'child'),/missing reporting ancestor/);
});
test('selected evidence retains active assignments and only the latest terminal outcomes per report',()=>{
 const bs=[{assignment_id:'one',node_id:'child',created_at:'2026-01-01'},
 {assignment_id:'two',node_id:'child',created_at:'2026-02-01'},
 {assignment_id:'three',node_id:'child',created_at:'2026-03-01'},
 {assignment_id:'four',node_id:'root',created_at:'2026-04-01'},
 {assignment_id:'five',node_id:'child',created_at:'2026-04-02'}];
 const states=[{id:'one',status:'failed'},{id:'two',status:'completed'},{id:'three',status:'running'},
 {id:'four',status:'completed'},{id:'five',status:'failed'}];
 assert.deepEqual([...selectManagementEvidenceIds(bs,states,['root','child'])],['three','two','five'].sort());
 assert.throws(()=>selectManagementEvidenceIds(bs,states.slice(1),['root','child']),/unreadable assignment status/);
});

// One mission creates its assignments at one moment. Whatever their random ids are, the lead gets what it decides by.
for(const [name,jobs,expected] of [
 ['the coding assignment of a finished coding run',['plan','implement','compose'],'implement'],
 ['the coding assignment also after a corrected report',['plan','implement','compose',['revision','2026-03-02']],'implement'],
 ['the written plan and not its planning step',['plan','compose'],'compose'],
 ['the latest version of a returned plan',['plan','compose',['revision','2026-03-02']],'revision'],
 ['the second review',['review',['review_again','2026-03-02']],'review_again'],
 ['a planning step that is all there is',['plan'],'plan'],
])test('a lead sees '+name,()=>{
 for(const reversed of [false,true]){
  const now=jobs.map(j=>Array.isArray(j)?j:[j,'2026-03-01']),id=(m,i)=>m+'-'+(reversed?9-i:i);
  // An older mission with a coding assignment must not come back.
  const old=['plan','implement','compose'].map((job_key,i)=>({id:id('old',i),job_key,mission_id:'old',status:'completed',at:'2026-02-01'}));
  const current=now.map(([job_key,at],i)=>({id:id('new',i),job_key,mission_id:'new',status:'completed',at}));
  const rows=[...old,...current],bindings=rows.map(r=>({assignment_id:r.id,node_id:'child',created_at:r.at}));
  assert.deepEqual([...selectManagementEvidenceIds(bindings,rows,['root','child'])],[current.find(r=>r.job_key===expected).id],reversed?'reversed ids':'ids');
 }
});

test('paginated management evidence loads every historical row and fails closed on a broken page',async()=>{
 const {completeManagementRows}=modules()('@/lib/projects/organization');
 const source=Array.from({length:421},(_,i)=>({id:String(i).padStart(4,'0'),value:'verified'}));
 let calls=0;
 const factory=()=>{let from=0,to=199;const q={
  order(){return q;},range(a,b){from=a;to=b;return q;},
  then(resolve,reject){calls++;return Promise.resolve({data:source.slice(from,to+1),error:null}).then(resolve,reject);}
 };return q;};
 const rows=await completeManagementRows(factory,'id');
 assert.equal(rows.length,421);
 assert.equal(calls,3);
 assert.equal(rows[0].id,'0000');
 assert.equal(rows.at(-1).id,'0420');
 await assert.rejects(completeManagementRows(()=>({then(resolve){return Promise.resolve({data:null,error:{message:'incomplete'}}).then(resolve);}}),'id'),/database page unavailable/);
});

test('retired package history never consumes the current decision window; active contract and latest attempt remain',()=>{
 const x=fixture();
 x.workPackages=[
  {id:'accepted',manager_id:'game',status:'accepted',evidence:'archived acceptance '.repeat(4000)},
  {id:'cancelled',manager_id:'game',status:'cancelled',findings:'discarded '.repeat(4000)},
  {id:'open',manager_id:'game',status:'rejected',contract_hash:'contract-sha'}];
 // Use the actual PostgreSQL row shape: no id or timestamp field.
 x.workPackageAttempts=[
  {package_id:'accepted',attempt:1,mission_id:'archived-mission',base_sha:'archived'},
  {package_id:'open',attempt:1,mission_id:'first-mission',base_sha:'first'},
  {package_id:'open',attempt:2,mission_id:'latest-mission',base_sha:'latest'},
 ];
 const context=JSON.parse(buildManagementDecisionContext(x));
 assert.deepEqual(context.workPackages.map(p=>p.id),['open']);
 assert.equal(context.acceptedPackageCount,1);
 assert.equal(context.historyReferences.retiredPackageCount,2);
 assert.equal(context.workPackageAttempts.length,1);
 assert.equal(context.workPackageAttempts[0].attempt,2);
 assert.equal(context.workPackageAttempts[0].mission_id,'latest-mission');
 x.workPackageAttempts.reverse();
 assert.equal(JSON.parse(buildManagementDecisionContext(x)).workPackageAttempts[0].attempt,2);
 x.workPackageAttempts.push({package_id:'open',attempt:0,mission_id:'invalid',base_sha:'invalid'});
 assert.throws(()=>buildManagementDecisionContext(x),/invalid package attempt ordinal/);
 assert.ok(!JSON.stringify(context).includes('archived acceptance'));
});

test('current approved contract and latest failures survive ready and replacement decisions',()=>{
 const x=fixture();x.project={...x.project,phase:'development',milestone_index:0,spec:{requirements:['Original requirement'],allowedPaths:['app/game/'],milestones:[{instruction:'Original approved implementation',contract:{path:'/game'}}],finalContract:{path:'/game'}}};
 x.bindings.push({assignment_id:'failed',node_id:'game',created_at:'2026-11-11T00:00:00Z'});
 x.statuses.push({id:'failed',status:'failed'});x.evidence.push({id:'failed',status:'failed',detail:'Missing development capability'});
 x.decisions=[{id:'replacement',node_id:'root',created_at:'2026-11-10',decision:[{action:'replace_leader',nodeId:'game'}]},
 ...Array.from({length:100},(_,i)=>({id:String(i),node_id:'root',created_at:'2026-11-12',decision:[{action:'ready'}]}))];
 const ctx=JSON.parse(buildManagementDecisionContext(x));
 assert.equal(ctx.project.approvedContract.currentMilestone.instruction,'Original approved implementation');
 assert.equal(ctx.project.milestoneIndex,0);assert.equal(ctx.evidence.find(e=>e.id==='failed').detail,'Missing development capability');
 assert.equal(ctx.recentDecisions.length,2);assert.equal(ctx.latestReplacementDecisions[0].id,'replacement');
 assert.throws(()=>buildManagementDecisionContext({...x,project:{...x.project,spec:null}}),/approved current milestone/);
 assert.throws(()=>buildManagementDecisionContext({...x,project:{...x.project,milestone_index:99}}),/approved current milestone/);
});

test('shared acceptance contracts are referenced losslessly and historical decisions do not duplicate current contracts',()=>{
 const x=fixture(),contract={path:'/game',scenarios:[{name:'Exact accepted scenario',steps:[{action:'expectText',selector:'#status',value:'X'.repeat(8000)}]}]};
 x.project={...x.project,phase:'development',milestone_index:0,spec:{milestones:[{instruction:'Approved implementation',contract}],finalContract:contract}};
 x.exceptions[0]={...x.exceptions[0],project_id:'redundant-project',resolution:null};
 x.decisions=[{id:'decision',node_id:'root',assignment_id:'job',created_at:'2026-11-14',decision:[{action:'appoint',name:'Game',area:'game',kind:'manager',tools:['manage'],objective:'Archived repeated contract '.repeat(3000)},{action:'replace_leader',nodeId:'game',reason:'Actual saved reason'}]}];
 const ctx=JSON.parse(buildManagementDecisionContext(x));
 assert.deepEqual(ctx.project.approvedContract.currentMilestone.contract,contract);
 assert.equal(ctx.project.approvedContract.finalContract.$ref,'#/project/approvedContract/currentMilestone/contract');
 assert.equal(ctx.exceptions[0].detail,x.exceptions[0].detail);assert.equal(ctx.exceptions[0].id,x.exceptions[0].id);
 assert.equal(ctx.recentDecisions[0].assignment_id,'job');assert.equal(ctx.recentDecisions[0].decision[1].reason,'Actual saved reason');
 assert.ok(!JSON.stringify(ctx).includes('Archived repeated contract'));
 assert.equal(ctx.organization[0].objective,x.scopedNodes[1].objective);
});


// The persisted original Mission83 failure, at the management-context boundary
// before any provider request. The bulk content below is synthetic: it matches
// the measured production 40-exception/5-outcome/13-node shape and the observed
// 49,693-character reconstructed overflow, but is NOT the unretained provider
// prompt or an invented raw model response.
test('Mission83 saved pre-inference overflow: exact lossless references fit 48k with all 40 open exceptions and 5 assignment outcomes',()=>{
 const failed={missionId:'2289146a-5728-40e7-bc05-79c5c0bed12d',
  assignmentId:'95118a8e-8db5-465c-a8d7-98e35631ba30',
  attempts:1,providerCalls:0,missionStatus:'blocked',assignmentStatus:'failed',
  detail:'Required management decision evidence exceeds bounded context; do not omit current contracts, unresolved exceptions, or necessary assignment results.',
  diagnostic:{stage:'work',errorType:'Error',acceptedIssue:false}};
 const x=fixture();
 const root=node('root',null,'project_director',{
  objective:'Original same-device tic-tac-toe owner goal: preserve gameplay and original approval. '.repeat(6),
  acceptance:['Approved outcome and same-commit independent acceptance evidence']});
 const qa=node('qa','root','manager',{
  objective:'Independently verify the original browser game on its protected Preview.',
  acceptance:['Independent same-commit QA','No forbidden features','Evidence-backed acceptance']});
 const planning=node('qa-planning','qa','manager',{objective:'Coordinate QA planning in original authority',acceptance:['QA planning evidence','No development authority']});
 const execution=node('qa-execution','qa','manager',{objective:'Coordinate QA execution in original authority',acceptance:['Same-commit executed checks','No development authority']});
 // Match the measured current QA node objective/acceptance sizes while using
 // synthetic strings instead of publishing owner-private source contracts.
 for(const [n,objectiveChars,acceptanceChars] of [[qa,239,405],[planning,224,331],[execution,247,438]]){
  n.objective=n.objective.padEnd(objectiveChars,'q');
  n.acceptance=[n.acceptance.join(' | ').padEnd(acceptanceChars-4,'a')];
 }
 for(const n of [qa,planning,execution]){
  n.management_contract={
   purpose:'Verified independent scope',
   objectives:[n.objective],acceptance:structuredClone(n.acceptance),
   deliverables:['Authenticated, independently testable result'],
   reporting:n.id==='qa'?'Project Director':'QA Functional Director'
  };
 }
 x.principalId='qa';
 x.topology=[root,qa,planning,execution,...Array.from({length:9},(_,i)=>node('other-'+i,'root'))];
 x.scopedNodes=[root,qa,planning,execution];
 const contract={path:'/milestone-3-tic-tac-toe',
  scenarios:[{name:'Saved owner game test contract',steps:[{action:'expectText',selector:'#status',value:'X first'}]}],
  immutableAcceptance:'The exact approved input and on-page acceptance criteria must remain available. '.repeat(49)};
 x.project={objective:root.objective,approved_hash:'approved-original-scope',phase:'development',
  deadline:'2026-11-22T14:00:00Z',milestone_index:0,
  spec:{requirements:['Original owner gameplay and independent same-commit acceptance'],allowedPaths:['app/milestone-3-tic-tac-toe/'],
   milestones:[{instruction:'Implement the original approved game',contract}],finalContract:contract}};
 x.plans=[{node_id:'qa',purpose:'Preserve independent QA of approved milestone',direction:'Exact QA scope and verification requirements'},
  {node_id:'qa-planning',purpose:'Delegate QA planning',direction:'Use authenticated approved evidence'}];
 x.dependencies=[];x.scopeGrants=[];
 x.executionTeam=[{id:'qa-agent',config:{name:'QA',research:true,reviewMode:'always'}},
  {id:'game-agent',config:{name:'Game Delivery',development:true}},
  {id:'root-agent',config:{name:'Project Director',reviewMode:'always'}}];
 const identical='Management session failed twice; saved decisions and charges retained.';
 x.exceptions=Array.from({length:40},(_,i)=>({
  id:'saved-exception-'+i,owner_id:i%2?'qa':'qa-planning',origin_id:i%2?'qa-planning':'qa-execution',
  status:'open',reason:i<26?'objective':'routine',
  detail:i<26?identical:'Specific independent QA evidence and unresolved correction '+i+': '+('Unverified subordinate outcome. '.repeat(13)),
  created_at:'2026-11-13T20:00:00Z'
 }));
 x.bindings=[
  {assignment_id:failed.assignmentId,node_id:'qa',created_at:'2026-11-21T20:36:39Z'},
  {assignment_id:'qa-plan-accepted',node_id:'qa-planning',created_at:'2026-11-14T20:00:00Z'},
  {assignment_id:'qa-plan-failed',node_id:'qa-planning',created_at:'2026-11-15T20:00:00Z'},
  {assignment_id:'qa-exec-accepted',node_id:'qa-execution',created_at:'2026-11-14T20:00:00Z'},
  {assignment_id:'qa-exec-failed',node_id:'qa-execution',created_at:'2026-11-15T20:00:00Z'},
 ];
 x.statuses=x.bindings.map(b=>({id:b.assignment_id,status:b.assignment_id===failed.assignmentId||b.assignment_id.endsWith('failed')?'failed':'completed'}));
 x.evidence=x.bindings.map(b=>({id:b.assignment_id,
  status:x.statuses.find(z=>z.id===b.assignment_id).status,role:'work',mission_id:b.assignment_id===failed.assignmentId?failed.missionId:'saved-qa-mission',
  instruction:'Make bounded management decisions. Delegate all technical execution.',
  payload:{organizationNodeId:b.node_id},
  result:b.assignment_id===failed.assignmentId?{detail:failed.detail,diagnostic:failed.diagnostic}:{output:'Accepted subordinate decision',decisionId:'saved-decision-'+b.assignment_id}
 }));
 x.decisions=Array.from({length:6},(_,i)=>({id:'decision-'+i,node_id:i%2?'qa-planning':'qa',
  assignment_id:i%2?'qa-plan-accepted':failed.assignmentId,created_at:'2026-11-12T14:00:00Z',
  decision:[{action:'reject',nodeId:'qa-planning',reason:'Original bounded management decision reasoning and evidence '.repeat(5)}]}));
 // Pad only a synthetic plan field to the verified current-snapshot size.
 // The historical failed request was never saved, so no original raw prompt
 // bytes are claimed or written to the repository.
 const before0=buildManagementDecisionContext(x,100000);
 const padding=49693-before0.length;
 assert.ok(padding>0&&padding<20000,'Synthetic preflight shape must match the observed production size without huge artificial contracts');
 x.plans[0].direction+='Z'.repeat(padding);
 const original=buildManagementDecisionContext(x,100000);
 assert.equal(original.length,49693,'Measured current reconstructed QA context before compression');
 assert.ok(original.length>48000,'Original production 48k size check would fail before provider dispatch');
 const compactText=buildManagementDecisionContext(x,48000);
 assert.ok(compactText.length<48000,'All required evidence now fits the existing limit');
 const originalContext=JSON.parse(original),compact=JSON.parse(compactText);
 assert.equal(compact.exceptions.length,40);
 assert.equal(compact.exceptions.filter(e=>e.status==='open').length,40);
 assert.equal(compact.evidence.length,5);
 assert.ok(compact.evidence.some(e=>e.id===failed.assignmentId&&e.result.detail===failed.detail));
 assert.equal(compact.principal.objective,qa.objective,'SMART issuing manager objective remains verbatim');
 assert.equal(compact.reporting.organizationNodeCount,13);
 assert.deepEqual(compact.project.approvedContract.currentMilestone.contract,contract);
 assert.ok(compact.exceptions.some(e=>Number.isInteger(e.detailRef)));
 assert.match(compact.contextReferencePolicy,/Only contextReferencePaths/);
 const exact=structuredClone(compact);
 const resolvePointer=pointer=>{
  assert.match(pointer,/^#\//);
  return pointer.slice(2).split('/').map(v=>v.replace(/~1/g,'/').replace(/~0/g,'~'))
   .reduce((o,key)=>o[key],compact);
 };
 for(const k of ['principal',...compact.organization.map((_,i)=>'organization.'+i)]){
  const n=k==='principal'?exact.principal:exact.organization[Number(k.split('.')[1])];
  const m=n.management_contract;
  if(Array.isArray(m?.objectives))m.objectives=m.objectives.map(v=>v&&typeof v==='object'&&v.$ref?resolvePointer(v.$ref):v);
  if(m?.acceptance&&typeof m.acceptance==='object'&&!Array.isArray(m.acceptance)&&m.acceptance.$ref)
   m.acceptance=resolvePointer(m.acceptance.$ref);
 }
 if(exact.reporting.immediateSuperior?.objective?.$ref)
  exact.reporting.immediateSuperior.objective=resolvePointer(exact.reporting.immediateSuperior.objective.$ref);
 for(const e of exact.exceptions)if(e.detailRef!==undefined){
  e.detail=compact.exceptions[e.detailRef].detail;
  delete e.detailRef;
 }
 delete exact.contextReferencePolicy;delete exact.contextReferencePaths;
 assert.deepEqual(exact,originalContext,'All current node contracts, exception IDs/details, outcomes, original owner contract and authority round-trip without information loss');
 assert.equal(failed.providerCalls,0);
 console.log('MISSION83_CONTEXT_LOSSLESS_PASS '+JSON.stringify({
  originalChars:original.length,compactChars:compactText.length,limitChars:48000,
  savedChars:original.length-compactText.length,openExceptions:compact.exceptions.length,selectedAssignmentResults:compact.evidence.length,
  paidProviderCalls:0}));
});

test('a uniquely oversized unresolved exception still fails closed without truncation or a paid model call',()=>{
 const x=fixture();
 x.exceptions.push({id:'unique-unrepresentable',origin_id:'game',owner_id:'root',status:'open',detail:'Mandatory exact evidence: '+'E'.repeat(95000)});
 assert.throws(()=>buildManagementDecisionContext(x,48000),/Required management decision evidence exceeds bounded context/);
});


test('Mission106 signed package management preserves the complete oversized decision context',()=>{
 const {missionInputLimit,fitsMissionEnvelope,missionOutputLimit}=modules({'@/lib/missions/store':{}})('@/lib/missions/request-budget');
 const x=fixture();
 x.workPackages=[{id:'existing-package',manager_id:'root',status:'review',contract_hash:'unchanged',contract:{acceptance:['Original owner acceptance'],objective:'Deliver the original game'}}];
 x.workPackageAttempts=[{package_id:'existing-package',attempt:1,mission_id:'failed-development',base_sha:'saved-base'}];
 x.workerContracts=[{id:'worker-contract',worker_id:'game',manager_id:'root',role:'development',package_id:'existing-package',contract:{required:'Exact SMART contract',evidence:'E'.repeat(52000)}}];
 const claim={mission:{project_id:'saved-project',project_kind:'management',objective:'Evaluate the existing package',project_evidence:{packageExecutionAuthorizationId:'saved-owner-receipt'}},job:{role:'work',payload:{organizationNodeId:'root'}}};
 assert.throws(()=>buildManagementDecisionContext(x,48000),/exceeds bounded context/);
 const limit=missionInputLimit(claim);assert.equal(limit,96000);
 const input=buildManagementDecisionContext(x,limit);
 assert.equal(input,buildManagementDecisionContext(x,1000000),'No evidence is dropped or compressed when the complete context fits');
 assert.ok(input.length>48000&&input.length<96000);
 const decision=JSON.parse(input);assert.deepEqual(decision.workerContracts,x.workerContracts);assert.deepEqual(decision.workPackages,x.workPackages);assert.deepEqual(decision.workPackageAttempts,x.workPackageAttempts);assert.equal(decision.exceptions.length,2);assert.equal(decision.evidence[0].id,'latest');
 assert.equal(fitsMissionEnvelope('Evaluate the original package only',input,limit),true);
 assert.equal(missionOutputLimit(claim,input),3000);
 for(const invalid of [{...claim,mission:{...claim.mission,project_evidence:{}}},{...claim,mission:{...claim.mission,project_id:null}},{...claim,job:{...claim.job,role:'plan'}},{...claim,mission:{...claim.mission,project_kind:'development'}}])assert.equal(missionInputLimit(invalid),48000);
});


test('Mission109: a review-state manager is offered only evaluation of the current failed attempt',()=>{
 const {signedPackageDecisionStage,signedPackageDecisionInstruction,MANAGEMENT_INSTRUCTION}=modules()('@/lib/projects/organization');
 const id='f88d4d10-dfe4-479e-a2cf-41b3e8209e47',manager='a00de7ce-4159-49ac-9628-a070d5dbaffd',previous='a1ceb6af-6588-40e4-95c7-ca422f4701f0';
 const packages=[{id,manager_id:manager,status:'review',deadline:'2026-11-26T19:45:00Z'}],attempts=[{package_id:id,attempt:1,mission_id:'historical-attempt'},{package_id:id,attempt:2,mission_id:previous}];
 const originalResponse=[{action:'repair_package',packageId:id},{action:'ready'}];
 // Reproduce the observed failure: the old general management catalog offered
 // repair even when the native package state permitted evaluation only.
 assert.match(MANAGEMENT_INSTRUCTION,/repair_package:/);
 const stage=signedPackageDecisionStage(manager,previous,packages,attempts);
 const failedAssignment='316179b0-5dcf-4a05-aad1-9a040b270d58';
 const prompt=signedPackageDecisionInstruction(stage,{id:failedAssignment,status:'failed'});
 assert.match(prompt,/only substantive command available now is evaluate_package/);
 assert.match(prompt,new RegExp(failedAssignment));
 assert.match(prompt,/accepted must be false/);
 assert.ok(!prompt.includes(originalResponse[0].action),'The rejected repair command must not be offered');
 for(const forbidden of ['commission_package','appoint:','grant_scope:','authorize_assignment:'])assert.ok(!prompt.includes(forbidden));
 assert.throws(()=>signedPackageDecisionInstruction(stage,null),/assignment evidence required/);
 assert.throws(()=>signedPackageDecisionStage('other-manager',previous,packages,attempts),/owned signed package/);
 assert.throws(()=>signedPackageDecisionStage(manager,'historical-attempt',packages,attempts),/Latest signed package attempt/);
 for(const status of ['accepted','running','repair','pending'])assert.throws(()=>signedPackageDecisionStage(manager,previous,[{...packages[0],status}],attempts),/No signed package management action/);
 assert.throws(()=>signedPackageDecisionStage(manager,previous,[...packages,...packages],attempts),/owned signed package/);
 assert.throws(()=>signedPackageDecisionStage(manager,previous,packages,[...attempts,attempts[1]]),/Latest signed package attempt/);
});
test('Mission109: rejected state offers only bounded correction, never evaluation or new commissioning',()=>{
 const {signedPackageDecisionStage,signedPackageDecisionInstruction}=modules()('@/lib/projects/organization');
 const packageId='existing-package',previous='latest-failed-mission',now=Date.parse('2026-11-25T20:00:00Z');
 const packages=[{id:packageId,manager_id:'manager',status:'rejected',deadline:'2026-11-26T19:45:00Z'}];
 const attempts=[{package_id:packageId,attempt:1,mission_id:'first'},{package_id:packageId,attempt:2,mission_id:previous}];
 const stage=signedPackageDecisionStage('manager',previous,packages,attempts);
 const limits={attemptLimit:5,projectCycles:2,projectCycleLimit:5,now};
 const prompt=signedPackageDecisionInstruction(stage,null,limits);
 assert.match(prompt,/only substantive command available now is repair_package/);
 assert.ok(!prompt.includes('evaluate_package'));assert.ok(!prompt.includes('commission_package'));assert.ok(prompt.includes(packageId));
 for(const override of [{attemptLimit:2},{projectCycles:5},{now:Date.parse(packages[0].deadline)},{attemptLimit:NaN},{projectCycles:-1}])
  assert.throws(()=>signedPackageDecisionInstruction(stage,null,{...limits,...override}),/Bounded signed package correction unavailable/);
 assert.throws(()=>signedPackageDecisionInstruction(stage,null),/Bounded signed package correction unavailable/);
});
