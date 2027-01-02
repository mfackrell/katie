import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {executeNativeDevelopmentLifecycle} from '../scripts/benchmark/native-development-lifecycle.mjs';
import {candidateCauses,repairsInVain,earlierRepairsText} from '../scripts/benchmark/native-verification-summary.mjs';
import {NATIVE_RUN_POLICY,nativeStop,unsolvedProblem,classifyNativeStop} from '../scripts/benchmark/native-run-policy.mjs';

// The sixteen repairs that one real project went through (reduced to what its verifier reported, each finding once).
const recorded=JSON.parse(readFileSync('tests/fixtures/repeated-repairs.json','utf8'));
const sha=n=>n.toString(16).padStart(40,'0');
const page=(...failures)=>({passed:false,structured:{version:1,passed:false,platformFindings:[],stages:[{id:'browser',status:'failed',failureCount:failures.length,failures}]}});
const hidden={code:'illegible-text',selector:'#model option:checked',element:'option one',detail:'Text is rendered but not painted.'};
const covered={code:'covered-control',element:'button Cell 1,0',detail:'Another element covers the control.'};

// A lifecycle whose verifications are given in their order; the last one stays. Every repair makes another commit.
// Commits of different runs are different: `commits` is how many there were before.
function project(verifications,{reports=[],reviews=[],commits=0,...options}={}){
 let checks=0,repairs=0,reviewed=0;const phases=[],prompts=[],iterations=[],published=[],efforts=[];
 const run=(more={})=>executeNativeDevelopmentLifecycle({
  runPhase:async(phase,findings,given)=>{phases.push(phase);
   if(phase==='repair'){prompts.push(findings);efforts.push(given.escalated);return {report:reports[repairs++]??'Changed the page.'};}
   return phase==='implementation'?null:{phase,reviewedHeadSha:given.candidateHead,...(reviews[reviewed++]??{verdict:'pass',findings:'verified'})};},
  commitCandidate:async()=>sha(++commits),verifyCandidate:async()=>verifications[Math.min(checks++,verifications.length-1)],
  describeChange:async(from,to)=>'diff '+from.slice(-2)+'..'+to.slice(-2),onIteration:entry=>{iterations.push(structuredClone(entry));},onCompleted:entry=>{published.push(structuredClone(entry));},...options,...more});
 return {run,phases,prompts,iterations,published,efforts};
}

test('the recorded repairs come down to a few causes, and the limit ends them after the third of sixteen',()=>{
 const stopped=recorded.findIndex((entry,index)=>{const inVain=repairsInVain(recorded.slice(0,index+1));return candidateCauses(entry.verification).some(({id})=>(inVain.get(id)?.failed??0)>=NATIVE_RUN_POLICY.repairsPerCause);});
 assert.equal(recorded.length,16);assert.equal(stopped+1,3);
 const causes=candidateCauses(recorded[2].verification).map(cause=>cause.label);
 assert.deepEqual(causes.slice(0,2),['#ai-model cannot be seen or used','#checkers-board cannot be reached']);assert.ok(causes.length<=5,String(causes));
 // The same dropdown, reported as a timeout, as a wrong tool and as unpainted text, is one cause to the end.
 const dropdown=candidateCauses(recorded[2].verification)[0].id;
 assert.equal(recorded.filter(entry=>candidateCauses(entry.verification).some(cause=>cause.id===dropdown)).length,16);
});

test('a cause is the element and the kind of defect, not the number of reports, the pixels, the profile or the words',()=>{
 const ids=(...failures)=>candidateCauses(page(...failures)).map(cause=>cause.id);
 assert.deepEqual(ids(covered,{...covered,element:'button Cell 7,6'}),ids({...covered,detail:'Covered at 12px.'}));
 assert.deepEqual(ids(hidden),ids({action:'expectText',selector:'#model option:checked',message:'locator.waitFor: Timeout 10000ms exceeded'}));
 assert.notDeepEqual(ids({code:'control-size',element:'button Cell 1,0',detail:'Control is 20x20px'}),ids(covered));
 const gate=(...failures)=>candidateCauses({passed:false,structured:{version:1,passed:false,platformFindings:[],stages:[{id:'typecheck',status:'failed',failures}]}});
 assert.equal(gate({file:'a.ts',line:3,code:'TS2345',message:'Argument 1 is no number'},{file:'a.ts',line:90,code:'TS2345',message:'Argument 2 is no number'}).length,1);
 assert.equal(gate({file:'a.ts',line:3,code:'TS2345',message:'x'},{file:'a.ts',line:90,code:'TS2345',message:'y'}).length,2);
 assert.equal(gate({file:'a.ts',code:'TS2345'},{file:'b.ts',code:'TS2345'}).length,2);
});

test('the second repair of a problem is told what the first one did and thinks harder; after it the run stops and says why',async()=>{
 const l=project([page(hidden)],{reports:['Changed the colour of the option.']});
 await assert.rejects(l.run(),error=>{
  assert.equal(classifyNativeStop({error}),'no_progress');
  assert.deepEqual(unsolvedProblem(nativeStop({kind:'no_progress',phase:'repair',detail:error.message}).detail),{defect:'application',text:'#model cannot be seen or used (Text is rendered but not painted.)'});return true;});
 assert.deepEqual(l.phases,['implementation','repair','repair']);assert.deepEqual(l.efforts,[false,true]);
 assert.doesNotMatch(l.prompts[0],/EARLIER REPAIR/);
 assert.match(l.prompts[1],/AN EARLIER REPAIR DID NOT SOLVE/);assert.match(l.prompts[1],/materially different approach/);
 assert.match(l.prompts[1],/Changed the colour of the option\./);assert.match(l.prompts[1],/diff 01\.\.02/);
 assert.equal(l.published.at(-1).stopReason,'no_meaningful_progress');
});

test('no new authority, plan, assignment or mission starts the count again; one recorded change of the failed part is good for one repair',async()=>{
 const first=project([page(hidden)]);await assert.rejects(first.run());
 const saved=first.published.at(-1),recovery={phase:'repair',completedCheckpointSha:saved.adaptiveRepair.candidateHead,lastCompleted:{...saved,verification:{...page(hidden),head:saved.adaptiveRepair.candidateHead}}};
 // Another authority for the same assignment.
 const again=project([page(hidden)]);
 await assert.rejects(again.run({recovery,freshAuthority:true,repairHistory:first.iterations}),/Two repairs did not solve/);assert.deepEqual(again.phases,[]);
 // Another mission, which has no checkpoint of its own.
 const other=project([page(hidden)]);
 await assert.rejects(other.run({repairHistory:first.iterations}),/Two repairs did not solve/);assert.deepEqual(other.phases,['implementation']);
 // The failed part was changed, or the owner said "continue": one more repair, and no second one.
 const further=project([page(hidden)]);
 await assert.rejects(further.run({recovery,freshAuthority:true,furtherAttempt:true,repairHistory:first.iterations}),/Two repairs did not solve/);assert.deepEqual(further.phases,['repair']);
 // A corrected check is noticed without any model call.
 const corrected=project([{passed:true,detail:'passed'}]);
 const result=await corrected.run({recovery,freshAuthority:true,repairHistory:first.iterations});
 assert.deepEqual(corrected.phases,['final-review']);assert.equal(result.finalReview.verdict,'pass');
});

test('different problems one after the other are repaired; one that comes back counts',async()=>{
 const size={code:'control-size',element:'#start',detail:'Control is 20x20px'};
 const l=project([page(hidden),page(covered),page(size),{passed:true,detail:'passed'}]);
 assert.equal((await l.run()).finalReview.verdict,'pass');assert.equal(l.phases.filter(phase=>phase==='repair').length,3);
 const back=project([page(hidden),page(covered),page(hidden),page(covered),page(hidden)]);
 await assert.rejects(back.run(),/Two repairs did not solve/);assert.ok(back.phases.filter(phase=>phase==='repair').length<=4);
 // A stage that could not run shows neither that a problem is solved nor that it stayed.
 const broken={passed:false,structured:{version:1,passed:false,platformFindings:[],stages:[{id:'typecheck',status:'failed',failures:[{file:'a.ts',code:'TS1005'}]},{id:'browser',status:'skipped',failures:[]}]}};
 const masked=project([page(hidden),broken,page(hidden),{passed:true,detail:'passed'}]);
 assert.equal((await masked.run()).finalReview.verdict,'pass');
});

test('a check that the worker measured as wrong ends the repairs as a defect of the check, and passes nothing',async()=>{
 const claim='The page is right.\nCHECK_DEFECT: #model - the chosen option is painted, and the check waits for an element that a closed list never shows.';
 const l=project([page(hidden)],{reports:[claim]});
 await assert.rejects(l.run(),error=>{assert.equal(unsolvedProblem(error.message).defect,'verification');return true;});
 assert.deepEqual(l.phases,['implementation','repair']);assert.equal(l.published.at(-1).verification.passed,false);
 // While something else fails as well, the application is repaired first.
 const both=project([page(hidden,covered),{passed:true,detail:'passed'}],{reports:[claim]});
 assert.equal((await both.run()).finalReview.verdict,'pass');
 const more=project([page(hidden,covered)],{reports:[claim]});
 await assert.rejects(more.run(),error=>unsolvedProblem(error.message).defect==='application');
});

test('a review that names an earlier finding as still open counts like a failed check; one that always finds something new ends as well',async()=>{
 const passed={passed:true,detail:'passed'},reject=findings=>({verdict:'changes_requested',findings});
 const open=project([passed],{reviews:[reject('The reset button is missing.'),reject('STILL OPEN: the reset button is missing.'),reject('STILL OPEN: the reset button is missing.')]});
 await assert.rejects(open.run(),/the independent review rejects the work/);assert.equal(open.phases.filter(phase=>phase==='repair').length,2);
 const fresh=project([passed],{reviews:['a','b','c','d','e'].map(name=>reject('Finding '+name))});
 await assert.rejects(fresh.run(),/the independent review rejects the work/);assert.equal(fresh.phases.filter(phase=>phase==='repair').length,3);
});

test('what only the complete suite finds counts for the repair before it, and ends the run like every other failure',async()=>{
 const passed={passed:true,detail:'passed'},suite={passed:false,structured:{version:1,passed:false,platformFindings:[],stages:[{id:'regression',status:'failed',failures:[{file:'tests/a.test.ts',message:'the total is wrong'}]}]}};
 const l=project([passed],{completeVerification:async()=>suite});
 await assert.rejects(l.run(),/Two repairs did not solve the same problem: tests\/a\.test\.ts/);
 assert.equal(l.phases.filter(phase=>phase==='repair').length,2);assert.deepEqual(l.iterations.map(entry=>entry.reason),['repair_required','repair_required']);
 // A run that ended before the suite answered: the next one asks the suite first and then records the repair.
 let down=true;
 const broken=project([passed],{completeVerification:async head=>head===sha(1)||!down?suite:{passed:false,inconclusive:true}});
 await assert.rejects(broken.run(),/NATIVE_INFRASTRUCTURE_FAILED/);assert.equal(broken.iterations.length,0);
 const saved=broken.published.at(-1);assert.equal(saved.adaptiveRepair.nextAction,'complete');down=false;
 const again=project([passed],{completeVerification:async()=>suite});
 await assert.rejects(again.run({recovery:{phase:'final-review',completedCheckpointSha:sha(2),lastCompleted:{...saved,verification:{...passed,head:sha(2)}}},freshAuthority:true}));
 assert.equal(again.iterations[0].iteration,1);assert.equal(again.phases.filter(phase=>phase==='repair').length,1);
});

test('a repair after which a problem breaks less than ever before was not in vain; a passed review settles the findings before it',async()=>{
 const wrong=(...scenarios)=>page(...scenarios.map(scenario=>({scenario,action:'expectText',selector:'#status',message:'Timeout'}))),passed={passed:true,detail:'passed'};
 const fewer=project([wrong('a','b','c','d','e','f'),wrong('a','b','c','d'),wrong('a','b'),wrong('a'),passed]);
 assert.equal((await fewer.run()).finalReview.verdict,'pass');
 const stuck=project([wrong('a','b','c'),wrong('a','b'),wrong('b','c'),wrong('a','b')]);
 await assert.rejects(stuck.run(),/Two repairs did not solve/);assert.equal(stuck.phases.filter(phase=>phase==='repair').length,3);
 const reject=findings=>({verdict:'changes_requested',findings}),pass={verdict:'pass',findings:'verified'};
 const first=project([passed],{reviews:[reject('a'),reject('b'),reject('c'),pass]});
 assert.equal((await first.run()).finalReview.verdict,'pass');
 const second=project([passed],{commits:10,reviews:[reject('d'),reject('e'),pass],repairHistory:first.iterations});
 assert.equal((await second.run()).finalReview.verdict,'pass');
});

test('the further attempt belongs to one recorded change and is used once by each problem, whatever ends the runs in between',async()=>{
 const first=project([page(hidden)]);await assert.rejects(first.run());
 const further=project([page(hidden)],{commits:10});await assert.rejects(further.run({furtherAttempt:'change-1',repairHistory:first.iterations}),/Two repairs did not solve/);
 assert.equal(further.phases.filter(phase=>phase==='repair').length,1);assert.equal(further.iterations[0].furtherAttempt,'change-1');
 const history=[...first.iterations,...further.iterations];
 const used=project([page(hidden)],{commits:20});await assert.rejects(used.run({furtherAttempt:'change-1',repairHistory:history}),/Two repairs did not solve/);assert.deepEqual(used.phases,['implementation']);
 const next=project([page(hidden)],{commits:30});await assert.rejects(next.run({furtherAttempt:'change-2',repairHistory:history}),/Two repairs did not solve/);assert.equal(next.phases.filter(phase=>phase==='repair').length,1);
});

test('the text about earlier repairs stays within its bound',()=>{
 const history=[1,2].map(n=>({iteration:n,candidateHead:sha(n),before:{head:sha(n-1),causes:candidateCauses(page(hidden))},verification:page(hidden),approach:'a'.repeat(800),change:'c'.repeat(NATIVE_RUN_POLICY.repairChangeLimit)}));
 const text=earlierRepairsText(candidateCauses(page(hidden)),repairsInVain(history));
 assert.ok(text.length<=NATIVE_RUN_POLICY.earlierRepairsLimit);assert.match(text,new RegExp(sha(1).slice(0,12)));assert.match(text,new RegExp(sha(2).slice(0,12)));
});
