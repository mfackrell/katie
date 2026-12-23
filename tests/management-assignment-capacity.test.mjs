import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';

// PostgreSQL refuses an oversized assignment contract with one sentence that
// names the rule, not the number that broke it. These tests cover the server's
// own measurement of that refusal, which the next management decision reads.

const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>({})},'@/lib/missions/store':{rpc:async()=>true}});
const {smartAssignmentCapacityFields,smartJsonbChars}=load('@/lib/projects/smart-diagnostics');
const {boundReadOnlyCommissioning}=load('@/lib/projects/organization');

const NOW=Date.parse('2026-11-16T12:00:00Z');
const contract=(over={})=>({objective:'Assess the delivered result',deliverable:'One independent assessment',instruction:'Read the evidence and decide',
 parentObjective:'Owner objective',capability:'analysis',acceptance:[{criterion:'Criterion',evidence:'Verified evidence'}],
 inventory:[{item:'Saved evidence',contextChars:20000},{item:'Approved contract',contextChars:6000}],
 estimate:{basis:'declared_inventory',rationale:'Declared work',uncertainty:'Measured estimate only',tokens:30000,seconds:600},
 paths:[],tokens:60000,maxAssignments:2,deadline:'2026-11-16T13:00:00Z',...over});
const limits=(over={})=>({contextChars:48000,deadlines:['2026-11-16T14:00:00Z','2026-11-17T00:00:00Z','2026-11-18T00:00:00Z'],...over});

test('a contract inside every limit reports nothing',()=>{
 assert.deepEqual(smartAssignmentCapacityFields(contract(),limits(),NOW),[]);
});

test('an inventory declared up to the whole context limit is reported with both parts the manager controls',()=>{
 // The shape of a real refusal: a full-size inventory and a contract text of a few thousand characters.
 const smart=contract({instruction:'Read the saved evidence. '.repeat(125),inventory:[{item:'Saved evidence',contextChars:46500}]});
 const text=smartJsonbChars(smart);
 assert.ok(text>3000&&text<4500);
 const fields=smartAssignmentCapacityFields(smart,limits(),NOW);
 assert.deepEqual(fields,[
  {field:'smart.contextChars',actual:text+46500,limit:48000},
  {field:'smart.inventory[].contextChars(sum)',actual:46500,limit:48000-text},
  {field:'smart(contract JSON text)',actual:text,limit:1500},
 ]);
 // The remedy the numbers describe is exact: an inventory at the reported limit is admitted by the same rule.
 const corrected={...smart,inventory:[{item:'Saved evidence',contextChars:fields[1].limit-1}]};
 assert.ok(smartJsonbChars(corrected)+fields[1].limit-1<=48000);
 assert.deepEqual(smartAssignmentCapacityFields(corrected,limits(),NOW),[]);
});

test('the contract text is counted the way PostgreSQL stores it, and every inventory item is summed',()=>{
 const smart=contract({objective:'Prüfe das Ergebnis — genau',inventory:[{item:'A',contextChars:16000},{item:'B',contextChars:16000},{item:'C',contextChars:'16000'}]});
 const fields=smartAssignmentCapacityFields(smart,limits(),NOW);
 assert.equal(fields[0].field,'smart.contextChars');
 assert.equal(fields[0].actual,smartJsonbChars(smart)+48000);
 assert.equal(fields[1].actual,48000);
 // Separator spaces of jsonb text are part of the count, so it is larger than compact JSON.
 assert.ok(smartJsonbChars(smart)>JSON.stringify(smart).length);
});

test('without an exactly known context limit the context is not judged',()=>{
 const smart=contract({inventory:[{item:'Saved evidence',contextChars:900000}]});
 assert.deepEqual(smartAssignmentCapacityFields(smart,limits({contextChars:undefined}),NOW),[]);
});

test('an inventory that cannot be measured exactly is not reported as a number',()=>{
 for(const inventory of [[{item:'x',contextChars:'many'}],[{item:'x'}],['x'],'x'])
  assert.deepEqual(smartAssignmentCapacityFields(contract({inventory}),limits(),NOW),[]);
});

test('estimate, attempts, deadline and remaining time are measured against the same rule',()=>{
 assert.deepEqual(smartAssignmentCapacityFields(contract({tokens:50000}),limits(),NOW),
  [{field:'smart.estimate.tokens*maxAssignments',actual:60000,limit:50000}]);
 assert.deepEqual(smartAssignmentCapacityFields(contract({deadline:'2026-11-16T15:00:00Z'}),limits(),NOW),
  [{field:'smart.deadline',actual:Date.parse('2026-11-16T15:00:00Z'),limit:Date.parse('2026-11-16T14:00:00Z')}]);
 assert.deepEqual(smartAssignmentCapacityFields(contract({estimate:{...contract().estimate,seconds:2400}}),limits(),NOW),
  [{field:'smart.estimate.seconds*maxAssignments',actual:4800,limit:3600}]);
 // The earliest of the worker, manager and project deadlines is the cutoff.
 assert.deepEqual(smartAssignmentCapacityFields(contract(),limits({deadlines:['2026-11-16T12:30:00Z',undefined,null]}),NOW).map(f=>f.field),
  ['smart.deadline']);
 // No usable deadline: time is not judged.
 assert.deepEqual(smartAssignmentCapacityFields(contract({deadline:'2030-01-01T00:00:00Z'}),limits({deadlines:[undefined,'soon']}),NOW),[]);
});

test('an estimate is measured against what the share of the worker has left, as the tokens are',()=>{
 const over=(tokens,estimate,remainingTokens)=>smartAssignmentCapacityFields(contract({tokens,estimate:{...contract().estimate,tokens:estimate}}),limits({remainingTokens}),NOW),
  estimated=(actual,limit)=>({field:'smart.estimate.tokens*maxAssignments',actual,limit}),tokens=(actual,limit)=>({field:'smart.tokens',actual,limit});
 assert.deepEqual(over(60000,30000,60000),[]);
 assert.deepEqual(over(60001,30000,60000),[tokens(60001,60000)]);
 assert.deepEqual(over(60002,30001,60000),[estimated(60002,60000),tokens(60002,60000)]);
 // Both numbers can be met at once: an estimate at its limit needs exactly the tokens that are left.
 assert.deepEqual(over(50000,30000,60000),[estimated(60000,50000)]);
 assert.deepEqual(over(60000,30000,-5),[estimated(60000,0),tokens(60000,0)]);
});

test('something that is not a contract reports nothing and never throws',()=>{
 for(const value of [null,undefined,'text',7,[],{},{inventory:[{contextChars:1}],estimate:null}])
  assert.deepEqual(smartAssignmentCapacityFields(value,limits(),NOW),[]);
 assert.deepEqual(smartAssignmentCapacityFields(contract({objective:'bad \u0000 text',inventory:[{item:'x',contextChars:47990}]}),limits(),NOW),[]);
});

const mission=(over={})=>({id:randomUUID(),project_kind:'assessment',status:'running',deadline:'2026-11-16T13:00:00Z',...over});
const job=(over={})=>({id:randomUUID(),role:'plan',status:'queued',lease:null,lease_until:null,payload:{},...over});

test('the direct read-only ceiling applies only where PostgreSQL grants it',()=>{
 const yes=(j,m,phase='assessment')=>assert.equal(boundReadOnlyCommissioning(j,m,phase,NOW),true);
 const no=(j,m,phase='assessment')=>assert.equal(boundReadOnlyCommissioning(j,m,phase,NOW),false);
 yes(job(),mission());
 for(const role of ['plan','compose','review','revise'])yes(job({role}),mission());
 for(const capability of ['analysis','research','writing','repository_review'])yes(job({role:'work',payload:{capability}}),mission());
 yes(job({status:'awaiting_approval'}),mission());
 for(const phase of ['research','specification'])yes(job(),mission({project_kind:phase}),phase);
 // Not in a read-only phase, or the mission is of another phase.
 no(job(),mission({project_kind:'development'}),'development');
 no(job(),mission({project_kind:'specification'}),'assessment');
 // The mission no longer runs, or its window has ended: the worker's own limit applies instead.
 no(job(),mission({status:'blocked'}));
 no(job(),mission({deadline:'2026-11-16T12:00:00Z'}));
 no(job(),mission({deadline:null}));
 // The target is not waiting, is leased, carries development input or a model checkpoint, or is writing work.
 no(job({status:'running'}),mission());
 no(job({lease:randomUUID()}),mission());
 no(job({lease_until:'2026-11-16T12:10:00Z'}),mission());
 no(job({payload:{development_input:{}}}),mission());
 no(job({payload:{reviewModelCheckpoint:{}}}),mission());
 no(job({role:'work',payload:{capability:'development'}}),mission());
 no(job({role:'work'}),mission());
 no(undefined,mission());
 no(job(),undefined);
});

// One refused assign through the real decision path: the refusal keeps PostgreSQL's reason and gains the numbers.
function fixture(){
 const root={id:randomUUID(),kind:'project_director',agent_id:randomUUID(),objective:'Owner objective'};
 const manager={id:randomUUID(),parent_id:root.id,kind:'manager',agent_id:randomUUID(),objective:'Immediate manager objective',tools:['manage','analysis','development']};
 const worker={id:randomUUID(),parent_id:manager.id,kind:'worker',agent_id:randomUUID(),objective:'Worker objective',tools:['analysis','development'],deadline:'2099-01-01T00:00:00Z'};
 const rows={project_organization_nodes:[root,manager,worker],work_projects:{objective:'Owner objective',team:[],deadline:'2099-01-02T00:00:00Z'}};
 const calls=[];
 const db={from(table){const q={select(){return q;},eq(){return q;},in(){return q;},single(){return q;},then(ok){return Promise.resolve({data:rows[table]??[],error:null}).then(ok);}};return q;}};
 const scoped=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},'@/lib/missions/store':{rpc:async(name,args)=>{
  calls.push({name,args});
  if(name==='project_org_decide')throw Error('Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"SMART estimated workload exceeds single-worker context, resources or execution window; decompose before dispatch"}');
  return true;
 }}});
 const claim={mission:{id:randomUUID(),project_id:randomUUID(),project_kind:'management',calls:0},job:{id:randomUUID(),agent_id:manager.agent_id,lease:randomUUID(),payload:{organizationNodeId:manager.id}}};
 const smart={objective:'Bounded worker objective',deliverable:'One verified artifact',instruction:'Perform the bounded task',parentObjective:manager.objective,capability:'analysis',
  acceptance:[{criterion:'Criterion',evidence:'Verified evidence'}],inventory:[{item:'Known input',contextChars:123}],
  estimate:{basis:'declared_inventory',rationale:'Declared work',uncertainty:'Measured estimate only',tokens:100,seconds:30},paths:[],tokens:200,maxAssignments:2,deadline:'2099-06-01T00:00:00Z'};
 const run=commands=>scoped('@/lib/projects/organization').executeManagementClaim(claim,async()=>({text:JSON.stringify(commands)}));
 return {worker,calls,smart,run};
}

test('a refused assign keeps the database reason and records what was over, by how much',async()=>{
 const f=fixture();
 await assert.rejects(f.run([{action:'assign',nodeId:f.worker.id,capability:'analysis',smart:f.smart}]),e=>{
  assert.equal(e.evidence?.code,'smart_contract_capacity');
  assert.equal(e.evidence.action,'assign');assert.equal(e.evidence.position,1);
  assert.deepEqual(Array.from(e.evidence.smartFields),['smart.deadline']);
  assert.deepEqual(JSON.parse(JSON.stringify(e.evidence.capacityFields)),
   [{field:'smart.deadline',actual:Date.parse('2099-06-01T00:00:00Z'),limit:Date.parse('2099-01-01T00:00:00Z')}]);
  assert.match(e.evidence.proposalHash,/^[a-f0-9]{64}$/);
  return true;
 });
 assert.equal(f.calls.filter(c=>c.name==='project_org_decide').length,1);
});

test('a refusal the server cannot measure stays exactly as PostgreSQL gave it',async()=>{
 const f=fixture();f.smart.deadline='2098-06-01T00:00:00Z';
 await assert.rejects(f.run([{action:'assign',nodeId:f.worker.id,capability:'analysis',smart:f.smart}]),e=>{
  assert.equal(e.evidence?.code,'smart_contract_capacity');
  assert.equal(e.evidence.smartFields,undefined);assert.equal(e.evidence.capacityFields,undefined);
  return true;
 });
});
