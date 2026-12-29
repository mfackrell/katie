import test from 'node:test';
import assert from 'node:assert/strict';
import {executeNativeDevelopmentLifecycle} from '../scripts/benchmark/native-development-lifecycle.mjs';
import {readOrdinaryLifecycleCapacity} from '../scripts/benchmark/ordinary-native-authority.mjs';

// Offline only. Use the real adaptive controller and forecast, with synthetic
// operation IDs, metering, verification and review. Only the locked snapshot
// read is available here. No grant, transport, database write or browser.
const now=Date.parse('2026-01-01T12:00:00Z'),deadline=now+86400000;
const model='gpt-5.3-codex';
const binding={taskId:'task',projectId:'project',scopeHash:'s'.repeat(64),baselineSha:'a'.repeat(40),contractHash:'b'.repeat(64)};
const reviewHead='c'.repeat(40);
const recovery={phase:'review',checkpointSha:'d'.repeat(40),completedCheckpointSha:reviewHead,
 lastCompleted:{verification:{head:reviewHead,passed:false,detail:'Engine model mismatch'},
  repairPerformed:false,adaptiveRepair:{version:2,iteration:0,seen:[],stagnant:0,candidateHead:reviewHead,nextAction:'review'}}};
// Changed deliberately: the restored candidate gets one review (six calls with its images), not a first and a final one.
const nativeTokens=22*28000+18*47000;
const nativeCalls=6+2*(11+6);
const prior=389787,completion=120000,assessment=120000,management=540000;
const smart=prior+nativeTokens,development=smart+completion,cumulative=development+assessment;
const projectLimit=1873134+nativeTokens+completion+assessment+management;
const packageCeiling=development*14,accountCeiling=658701+14*(nativeTokens+completion+assessment);
const sum=(rows,fn)=>rows.reduce((n,r)=>n+fn(r),0);
const fill=(n,tokens)=>Array(n).fill(tokens);

function ledger(){
 const calls=[],observations=[];
 const settle=(reserved,output=4096)=>{
  const input=reserved-5120; // default output allowance plus protocol overhead
  calls.push({id:'op-'+calls.length,state:'settled',model,reserved_tokens:reserved,
   actual_tokens:input+output,provider_usage:{input_tokens:input,output_tokens:output}});
 };
 const record=(stage,rows,completed=true)=>{
  observations.push({id:'obs-'+rows[0].id,operationIds:rows.map(c=>c.id),stage,completed,
   binding,cohort:binding.scopeHash,source:'verified_phase_receipts',seconds:180,calls:rows.length,
   inputTokens:sum(rows,c=>c.provider_usage.input_tokens),outputTokens:sum(rows,c=>c.provider_usage.output_tokens)});
 };
 // Synthetic distribution preserving settled totals, measured peak, and the
 // retained 11-call implementation. No production IDs or response content.
 for(const r of [...fill(3,16106),...fill(4,16104),...fill(4,16108)])settle(r,700);
 settle(16108,704);
 for(const r of [...fill(9,17343),17347,23079])settle(r,422);
 record('implementation',calls.slice(-11));
 const approval={id:'new',previous_developer_approval_id:'prior',model,deadline:new Date(deadline).toISOString()};
 const grant={id:'grant',developer_approval_id:approval.id,deadline:approval.deadline};
 const price={inputUsdPerMillion:'1.75',outputUsdPerMillion:'14',serviceTier:'default',source:'test',status:'verified',verifiedAt:now-1000};
 const db={async rpc(name,args){
  assert.equal(name,'developer_package_forecast_snapshot');
  assert.deepEqual(args,{p_task:binding.taskId});
  const reserved=sum(calls,c=>c.reserved_tokens),spent=sum(calls,c=>c.actual_tokens);
  const cost=sum(calls,c=>Math.ceil(1.75*c.provider_usage.input_tokens+14*c.provider_usage.output_tokens));
  const position={cumulativeTokens:cumulative,developmentTokens:development,developmentCalls:23+nativeCalls+8,
   developmentConsumedCalls:calls.length,accountEncumberedTokens:spent,developmentEncumberedTokens:spent,
   completionCalls:8,completionTokens:completion,assessmentCalls:8,assessmentTokens:assessment,assessmentConsumedCalls:0,
   ceilingMicrousd:String(accountCeiling),committedMicrousd:String(cost),outstandingMicrousd:'0',expiresAt:deadline};
  const projectEncumbered=1873134+(reserved-prior);
  const nativeRemaining=Math.min(smart-reserved,development-reserved-completion,
   projectLimit-projectEncumbered-completion-assessment);
  return {data:{authorityKind:'ordinary-developer',binding,pricing:price,exposureMicrousd:String(cost),position,
   snapshot:{approval,calls,grants:[grant]},delegatedForecast:{version:'ordinary-delegated-forecast-v1',
    nativeRemaining,projectLimit,projectEncumbered,packageMoneyRemainingMicrousd:String(packageCeiling-reserved*14)}}};
 }};
 const forecast=(phase,saved=recovery,completedStages=[])=>readOrdinaryLifecycleCapacity({
  db,task:{id:binding.taskId},project:{id:binding.projectId,organization_version:1,approved_hash:binding.scopeHash},
  context:binding,approval,phase,recovery:saved,completedStages,observations,grantId:grant.id,now});
 return {calls,observations,grant,price,settle,record,forecast};
}

test('retained native review, failed mobile review and second repair reach completion at full planned pressure',async()=>{
 const {calls,observations,settle,record,forecast}=ledger();
 const done=new Set(),checks=[],reviewed=[],verified=[];
 let saved=recovery,repairs=0;
 const check=async phase=>{
  const f=await forecast(phase,saved,[...done]);
  const p=f.nativePreflight;
  assert.deepEqual(f.shortages,[],phase);
  assert.equal(p?.status,'bounded_plan_fits',phase);
  assert.equal(p.planned.find(s=>s.stage==='implementation').calls,0);
  assert.equal(f.stages.find(s=>s.stage==='implementation').status,'completed');
  assert.deepEqual(f.protectedReserves,{completionTokens:120000,completionCalls:8,assessmentTokens:120000});
  assert.equal(f.dimensions.completionCalls.authorizedRemaining,8);
  assert.equal(f.dimensions.assessmentCalls.authorizedRemaining,8);
  assert.equal(f.delegatedForecast.projectLimit-f.delegatedForecast.projectEncumbered-p.remainingTokens,780000);
  checks.push([phase,p.remainingCalls,p.remainingTokens]);
  return p;
 };
 const result=await executeNativeDevelopmentLifecycle({
  recovery,
  onCompleted(evidence){
   saved={...recovery,lastCompleted:evidence,phase:evidence.adaptiveRepair.nextAction};
  },
  async runPhase(phase,findings,{candidateHead}={}){
   assert.ok(['repair','final-review'].includes(phase));
   if(phase==='repair')for(const s of ['repair','verification','final_review'])done.delete(s);
   const p=await check(phase);
   const visual=phase==='final-review',count=visual?6:phase==='repair'?11:5;
   const request=visual?47000:28000;
   // Validate the entire planned phase independently of the runner's smaller
   // minimum. Preserve the package dollars earmarked for completion.
   assert.ok(p.remainingCalls>=count);
   assert.ok(p.remainingTokens>=count*request);
   assert.ok(p.remainingMoneyMicrousd>=14*(count*request+completion));
   for(let i=0;i<count;i++)settle(request);
   const stage=({review:'initial_review',repair:'repair','final-review':'final_review'})[phase];
   record(stage,calls.slice(-count),phase!=='repair');
   if(phase==='repair'){
    assert.match(findings,repairs===0?/Engine model mismatch/:/Mobile board/);
    return;
   }
   done.add(stage);
   reviewed.push(candidateHead);
   const pass=repairs===2;
   return {reviewedHeadSha:candidateHead,verdict:pass?'pass':'changes_requested',
    findings:pass?'Resolved':repairs===1?'Mobile board needs rework':'Engine model mismatch'};
  },
  async commitCandidate(){
   observations.at(-1).completed=true;
   done.add('repair');
   return String(++repairs).repeat(40);
  },
  async verifyCandidate(head){
   done.add('verification');
   verified.push(head);
   return {head,passed:true,detail:'Synthetic deterministic verification'};
  }
 });
 assert.equal(result.repairIterations,2);
 // Changed deliberately: a resumed candidate is verified again first (no model call), so the restored head leads the verified list.
 assert.deepEqual(verified.slice(0,1),[reviewHead]);
 assert.deepEqual(reviewed,[reviewHead,...verified.slice(1)]);
 assert.equal(result.finalReview.reviewedHeadSha,verified[2]);
 assert.equal(result.finalReview.verdict,'pass');
 const end=await check('do_completion');
 assert.equal(end.requiredCalls,0);
 assert.equal(end.requiredTokens,0);
 assert.equal(end.remainingMoneyMicrousd,1680000);
 assert.deepEqual(checks,[
  ['final-review',40,1462000],['repair',34,1180000],['final-review',23,872000],
  ['repair',17,590000],['final-review',6,282000],['do_completion',0,0]
 ]);
 assert.equal(calls.length,63);
 assert.equal(sum(calls,c=>c.reserved_tokens),1851787);
 assert.equal(sum(calls.slice(0,23),c=>c.actual_tokens),285073);
});

test('all linked limits cover the complete allocation without counting earlier spend or reserves twice',()=>{
 const {calls}=ledger();
 assert.equal(sum(calls,c=>c.reserved_tokens),prior);
 const spent=sum(calls,c=>Math.ceil(1.75*c.provider_usage.input_tokens+14*c.provider_usage.output_tokens));
 assert.equal(spent,658701);
 assert.deepEqual({development,cumulative,projectLimit,packageCeiling,accountCeiling},
  {development:1971787,cumulative:2091787,projectLimit:4115134,packageCeiling:27605018,accountCeiling:24486701});
 const closure=fill(4,[5208,24792]).flat(),acceptance=fill(4,[5208,24792]).flat();
 assert.equal(closure.length,8);assert.equal(acceptance.length,8);
 const sumTokens=requests=>sum(requests,t=>t);
 assert.equal(14*(prior+nativeTokens+sumTokens(closure)),packageCeiling);
 assert.equal(spent+14*(nativeTokens+sumTokens(closure)+sumTokens(acceptance)),accountCeiling);
 assert.equal(projectLimit-1873134-nativeTokens-sumTokens(closure)-sumTokens(acceptance),management);
});

test('native plan keeps its independent stale evidence, unsettled call and grant denials',async()=>{
 const f=ledger();
 f.price.verifiedAt=now-86400001;
 assert.equal((await f.forecast('review')).nativePreflight.status,'unavailable');
 f.price.verifiedAt=now-1000;
 f.calls[0].state='unresolved';
 assert.equal((await f.forecast('review')).nativePreflight.status,'unavailable');
 f.calls[0].state='settled';
 f.grant.stopped_at=new Date(now-10).toISOString();
 const stopped=await f.forecast('review');
 assert.equal(stopped.status,'insufficient');
 assert.ok(stopped.shortages.includes('executionAuthority'));
});
