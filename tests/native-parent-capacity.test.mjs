import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import {lifecycleProposalFromSnapshot} from '../scripts/benchmark/lifecycle-owner-proposal.mjs';

const source=readFileSync('lib/agents/development.ts','utf8');
const start=source.indexOf('  const issue=Number(task.external.issueNumber);',source.indexOf('async function dispatchOrdinaryNativeDevelopment'));
const end=source.indexOf('\n if(rows.data.length<8)',start);
assert.ok(start>0&&end>start);
const dispatch=ts.transpileModule('(async()=>{for(const a of [approval]){'+source.slice(start,end)+'return false;})()',
 {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
function setup(){
 const events=[],release='b'.repeat(40),c={projectId:'project',scopeHash:'scope',baselineSha:'base',contractHash:'contract'};
 const previous={...c,authorityKind:'ordinary-developer',taskId:'task',approvalId:'parent',accountId:'account',releaseSha:'a'.repeat(40)};
 const task={id:'task',external:{issueNumber:1238,lifecycleProposalId:'proposal',developerApprovalId:'child'}};
 const checkpoint={kind:'native-unverified-wip',runId:'49347552887',approvalId:previous.approvalId,releaseSha:previous.releaseSha};
 let claimed=false;const refusals=[];
 const context={task,release,c,key:'test-only',retainedEvidence:undefined,authority:{authorityKind:'ordinary-developer'},
  refuse:async reason=>{refusals.push(reason);},
  postpaid:false,body:'new signed body',binding:{owner:'mfackrell',repo:'katie'},
  approval:{id:'child',account_id:'account',previous_developer_approval_id:'parent',
    developer_authority:{parentCapacityProposal:'proposal',checkpoint}},
  marker:()=> 'task-marker',unpackDevelopmentRequest:x=>x,readDeveloperHandoff:()=>previous,
  readTask:async()=>task,save:async()=>events.push('save'),
  db:{rpc:async(name,args)=>{assert.equal(name,'developer_claim_dispatch');assert.equal(args.p_approval,'child');
   assert.equal(args.p_release,release);events.push('claim');const accepted=!claimed;claimed=true;return {data:accepted,error:null};}},
  client:{issues:{get:async()=>({data:{user:{login:'mfackrell'},body:'task-marker\nprior signed request'}}),update:async()=>events.push('update')},
   actions:{createWorkflowDispatch:async()=>events.push('dispatch')}}};
 return {context,previous,checkpoint,events,refusals,task,run:()=>runInNewContext(dispatch,context)};
}
test('parent capacity continuation binds the prior signed issue and refuses stale transport or identity',async()=>{
 for(const key of ['authorityKind','projectId','taskId','scopeHash','contractHash','accountId','baselineSha','approvalId','releaseSha']){
  const f=setup();f.previous[key]='changed';assert.equal(await f.run(),false,key);assert.deepEqual(f.events,[]);
  assert.deepEqual(f.refusals,['one_off_predecessor_or_consent_mismatch'],'a refusal is recorded with a typed reason, never skipped silently');
 }
 for(const key of ['kind','runId','approvalId','releaseSha']){
  const f=setup();f.checkpoint[key]='changed';assert.equal(await f.run(),false,key);assert.deepEqual(f.events,[]);
 }
 for(const key of ['developerApprovalId','lifecycleProposalId','pregrantTransportRun']){
  const f=setup();f.task.external[key]='changed';assert.equal(await f.run(),false,key);assert.deepEqual(f.events,[]);
 }
});
test('parent amendment uses the ordinary single dispatch claim, including on uncertain acceptance',async()=>{
 for(const uncertain of [false,true]){
  const f=setup();
  if(uncertain){
   f.context.client.actions.createWorkflowDispatch=async()=>{f.events.push('dispatch');throw Error('uncertain');};
   await assert.rejects(f.run(),/uncertain/);
  }else assert.equal(await f.run(),true);
  assert.equal(await f.run(),false);
  assert.deepEqual(f.events,['claim','update','dispatch',...(uncertain?[]:['save']),'claim']);
  // The failed transport keeps its single claim and is recorded; the refused second claim is recorded too.
  assert.deepEqual(f.refusals,[...(uncertain?['dispatch_transport_failed']:[]),'claim_refused']);
 }
});
test('review displays shared capacity separately from unchanged developer limits',()=>{
 const ui=readFileSync('components/lifecycle-owner-approval.tsx','utf8');
 const render=ui.slice(ui.indexOf(' const reentry='),ui.lastIndexOf('}'));
 const js=ts.transpileModule('(()=>{'+render+'})()',{fileName:'approval.tsx',
  compilerOptions:{jsx:ts.JsxEmit.React,jsxFactory:'render',jsxFragmentFactory:'fragment',target:ts.ScriptTarget.ES2022}}).outputText;
 const p={binding:{},current:{},proposed:{},remaining:[],completed:[],shortages:['executionAuthority'],uncertainties:[],
  additions:{nativeCalls:0,tokens:0},evidence:[{kind:'native-parent-capacity-v1',
   parentAmendment:{projectTokens:{current:1950309,proposed:2115558},root:{current:1950309,proposed:2115558},worker:{current:759931,proposed:759931}},
   currentDelegated:{},resources:{},nativePreflight:{remainingTokens:153688,requiredCalls:13,requiredTokens:275574},restoredNativeRemaining:318937}]};
 const ctx={p,result:{state:'pending'},statuses:{},number:String,dollars:String,exactDollars:String,date:String,modal:x=>x,
  render:(tag,props,...children)=>tag==='pre'?'':children.flat(Infinity).join(''),fragment:'fragment'};
 const html=runInNewContext(js,ctx);
 for(const v of ['165249','153688','275574','318937','1950309','2115558','Dollar limits'])assert.ok(html.includes(v),v);
 assert.doesNotMatch(html,/0 additional cumulative tokens/);
 assert.match(html,/The deadline stays the same/);
 p.proposed.durationSeconds=86400;
 const renewed=runInNewContext(js,ctx);
 assert.match(renewed,/Renew the existing project, mission and delegated work for 24 hours starting when you approve/);
 assert.doesNotMatch(renewed,/deadline stays the same/);
 assert.match(renewed,/Dollar limits, call limits and protected reserves stay the same/);
 p.evidence[0].kind='delegated-review-capacity-v1';
 p.evidence[0].restoredNativeRemaining=230790;
 p.evidence[0].nativePreflight={remainingTokens:122424,requiredTokens:184632,requiredCalls:8};
 p.additions={nativeCalls:7,tokens:108366};
 const review=runInNewContext(js,ctx);
 for(const v of ['122424','184632','230790','Add 7 calls and 108366 tokens','Count it once','independent review'])assert.ok(review.includes(v),v);
 assert.doesNotMatch(review,/Four management decisions|call limits and protected reserves stay/);
 p.evidence[0].plan={version:'delivery-capacity-v2',nativeCalls:39,nativeTokens:1320000,initialReviewCalls:5,
  repairRounds:2,repairCallsPerRound:11,visualCallsPerRound:6,visualProfiles:6,openExceptions:26,
  directorTurns:9,directorTokens:540000,slotsRequired:10,missionSlots:10,organizationCeilingMicrousd:'300000000',
  directorExposureAtCurrentRates:'97200000',packageProposedMicrousd:'25617018',maximumNativeMicrousd:'18480000',
  composer:{current:18000,proposed:30000},reviewer:{current:22000,proposed:30000},assignmentTokens:30000,callsPerAssignment:2};
 p.proposed.ceilingMicrousd='22498701';p.conservativeIncrementalMicrousd='21840000';p.additions.nativeCalls=34;
 const full=runInNewContext(js,ctx);
 for(const v of ['21840000','18480000','25617018','22498701','97200000','300000000','2 repair rounds','39 available',
  '26 open exceptions','10 of 10','live verification','Count each charge once'])assert.ok(full.includes(v),v);
 assert.doesNotMatch(full,/Maximum additional native spending|dollar limits and protected/);
 p.additions={nativeCalls:0,tokens:0};
 p.evidence=[];assert.match(runInNewContext(js,ctx),/0 additional cumulative tokens/);
});

test('expired consumed capacity hold requests the original duration without a second native allowance',()=>{
 const now=Date.UTC(2026,11,16);
 const binding={taskId:'task',projectId:'project',baselineSha:'a'.repeat(40),scopeHash:'scope',contractHash:'contract'};
 const record={...binding,originalBaselineSha:binding.baselineSha,approvedScopeHash:'scope',approvedScope:binding,
  phase:'implementation',runId:'49347552887',approvalId:'consumed',grantId:'grant',checkpointSha:'b'.repeat(40)};
 const position={expiresAt:now-1,assessmentCalls:4,ceilingMicrousd:'8850954',completionCalls:4,assessmentTokens:60000,
  completionTokens:60000,cumulativeTokens:632211,developmentCalls:32,committedMicrousd:'348371',developmentTokens:572211,
  outstandingMicrousd:'0',accountEncumberedTokens:140238,assessmentConsumedCalls:0,developmentConsumedCalls:12,developmentEncumberedTokens:140238};
 const snapshot={binding,position,snapshotHash:'c'.repeat(64),scope:'original',acceptance:'original',authorityKind:'ordinary-developer',
  originalWindowSeconds:86400,exposureMicrousd:'348371',approvalId:'consumed',grantRenewable:true,
  snapshot:{calls:[],task:{id:'task',status:'blocked',external:{receipt:{outcome:'BLOCKED',run_id:record.runId}}},
   approval:{id:'consumed',consumed_at:'2026-12-14T17:26:00Z'},grants:[{id:'grant',developer_approval_id:'consumed',mission_assignment_id:'task'}]}};
 const {proposal,state}=lifecycleProposalFromSnapshot({snapshot,record,now});
 assert.equal(state,'awaiting_owner_approval');
 assert.equal(proposal.kind,'proposal_not_authorization');
 assert.equal(proposal.renewal,undefined,'a used grant is never an unused renewal');
 assert.equal(proposal.proposed.windowStartsAt,'authenticated_commit');
 assert.equal(proposal.proposed.durationSeconds,86400);
 assert.equal(proposal.proposed.expiresAt,null);
 assert.equal(proposal.proposed.ceilingMicrousd,position.ceilingMicrousd);
 assert.equal(proposal.checkpointSha,record.checkpointSha);
 assert.ok(Object.values(proposal.additions).every(n=>n===0));
 for(const key of ['frozen','revoked']){
  assert.equal(lifecycleProposalFromSnapshot({snapshot:{...snapshot,[key]:true},record,now}).state,'admission_denied');
 }
 assert.throws(()=>lifecycleProposalFromSnapshot({snapshot,record:{...record,taskId:'another'},now}),/binding differs/);
});
