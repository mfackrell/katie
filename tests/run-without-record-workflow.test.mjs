import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync,chmodSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,delimiter} from 'node:path';
import {spawnSync} from 'node:child_process';

// The workflow's own shell text, run with a synthetic `gh`. A native run that died after it opened its draft must not stop
// the next run of the task, and the finished work has one open draft. A run whose host completed the coding work, and
// whose workflow failed afterwards, reports a stop that the next run can continue.
const workflow=readFileSync('.github/workflows/autonomous-development.yml','utf8');
const steps=createRequire(import.meta.url)('js-yaml').load(workflow).jobs;
const block=(from,to)=>{const start=workflow.indexOf(from),end=workflow.indexOf(to,start);assert.ok(start>0&&end>start,from);return workflow.slice(start,end).split('\n').map(line=>line.replace(/^ {10}/,'')).join('\n');};
const first=block('# Reject duplicate issue dispatch','node scripts/project-context.mjs prepare');
const later=block('# Do not create another implementation PR for an issue that already','rm -f AGENT_REQUEST.md');
const replace=block('if [[ "$NATIVE" == true ]]; then\n            # The new draft holds','\n  test:\n');

function run(script,{native,prs,closeFails=false,env={}}){
 const root=mkdtempSync(join(tmpdir(),'workflow-drafts-'));
 try{
  writeFileSync(join(root,'prs.json'),JSON.stringify(prs));
  writeFileSync(join(root,'gh'),`#!/bin/bash
if [ "$1 $2" = "pr list" ]; then cat "${root}/prs.json"; exit 0; fi
if [ "$1 $2" = "pr close" ]; then echo "$3|$7" >> "${root}/closed"; cat > /dev/null; exit ${closeFails?1:0}; fi
exit 9
`);chmodSync(join(root,'gh'),0o755);
  const done=spawnSync('bash',['-c','set -euo pipefail\n'+script+'\necho PASSED'],{encoding:'utf8',env:{PATH:root+delimiter+process.env.PATH,GITHUB_REPOSITORY:'owner/repo',ISSUE:'7',BRANCH:'agent/issue-7-300-1',native:String(native),NATIVE:String(native),pr:'https://github.com/owner/repo/pull/50',...env}});
  return {passed:done.status===0&&done.stdout.endsWith('PASSED\n'),output:done.stdout+done.stderr,closed:existsSync(join(root,'closed'))?readFileSync(join(root,'closed'),'utf8').trim().split('\n'):[]};
 }finally{rmSync(root,{recursive:true,force:true});}
}
const pr=(number,headRefName,change={})=>({number,headRefName,title:'[agent] Implementation for issue #7',body:'Automated development for #7.',isDraft:true,isCrossRepository:false,...change});

test('an earlier draft of the task stops an ordinary run as before, and never a native run',()=>{
 const prs=[pr(41,'agent/issue-7-200-1')];
 for(const script of [first,later]){
  const ordinary=run(script,{native:false,prs});assert.equal(ordinary.passed,false);assert.match(ordinary.output,/#41/);
  assert.equal(run(script,{native:true,prs}).passed,true);
  assert.equal(run(script,{native:false,prs:[pr(42,'agent/issue-70-200-1',{title:'#70',body:'for #70'})]}).passed,true,'another issue');
 }
 // The choice is made after the signed handoff was verified, and before the branch is created.
 const verified=workflow.indexOf('native-dispatch-cli.mjs" verify'),chosen=workflow.indexOf('# Reject duplicate issue dispatch'),branch=workflow.indexOf('git switch -c "$branch"');
 assert.ok(verified>0&&verified<chosen&&chosen<branch);
});

test('the new draft of a native run replaces exactly the earlier drafts of the same task',()=>{
 const prs=[pr(50,'agent/issue-7-300-1'),pr(41,'agent/issue-7-200-1'),pr(43,'agent/issue-7-201-2'),pr(44,'agent/issue-7-202-1',{isDraft:false}),pr(45,'agent/issue-70-203-1'),pr(46,'feature/issue-7-204-1'),
  pr(47,'agent/issue-7-205-1',{isCrossRepository:true}),pr(48,'agent/issue-7-206-1-extra')];
 const native=run(replace,{native:true,prs});assert.equal(native.passed,true,native.output);
 assert.deepEqual(native.closed,['41|Replaced by https://github.com/owner/repo/pull/50, which continues the same task.','43|Replaced by https://github.com/owner/repo/pull/50, which continues the same task.']);
 assert.deepEqual(run(replace,{native:false,prs}).closed,[]);
 const failing=run(replace,{native:true,prs,closeFails:true});assert.equal(failing.passed,true,'a leftover draft never fails finished work');assert.equal(failing.closed.length,2);
});

test('the report states a continuable stop for a run whose coding work was completed, and never replaces a stop of the host',t=>{
 const root=mkdtempSync(join(tmpdir(),'workflow-report-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 mkdirSync(join(root,'temp','native-diagnostics'),{recursive:true});writeFileSync(join(root,'gh'),'#!/bin/bash\nexit 0\n',{mode:0o755});
 const report=steps.report.steps.find(step=>step.name==='Report success or failure to the owner issue').run,file=join(root,'temp','native-diagnostics','native-metered-review.json.diagnostics.json');
 const sha='a'.repeat(40),env={PROJECT:'false',PROJECT_ID:'project',CONTRACT_HASH:'',SCENARIO_COUNT:'0',PATH:root+delimiter+process.env.PATH,HOME:root,RUNNER_TEMP:join(root,'temp'),NATIVE:'true',PROVIDER_EXECUTION:'false',BUILD:'success',TEST:'false',REVIEW:'',REPAIR:'skipped',RETEST:'',FINAL:'',TEST_HEAD:'',REVIEW_HEAD:'',RETEST_HEAD:'',FINAL_HEAD:'',
  ISSUE:'7',PR:'https://github.com/owner/repo/pull/50',GITHUB_REPOSITORY:'owner/repo',GITHUB_SERVER_URL:'https://github.com',GITHUB_RUN_ID:'300'};
 const receipt=(diagnostics,change={})=>{
  if(diagnostics===null)rmSync(file,{force:true});else writeFileSync(file,typeof diagnostics==='string'?diagnostics:JSON.stringify(diagnostics));
  const done=spawnSync('bash',['-c',report],{cwd:root,encoding:'utf8',env:{...env,...change}});assert.equal(done.status,0,done.stderr);
  return JSON.parse(readFileSync(join(root,'temp','agent-result.json'),'utf8'));
 };
 const completed={runId:'300',completed:true},typed={kind:'infrastructure',phase:'completion',continuable:true,detail:'the run completed its coding work and a later step of its workflow failed'};
 // The independent tests, or the publication itself, failed after the host had finished.
 for(const change of [{},{BUILD:'failure'},{BUILD:'cancelled'}]){const result=receipt(completed,change);assert.deepEqual([result.outcome,result.stop],['BLOCKED',typed]);}
 // The stop the host wrote stands. An unfinished run, another run, a truncated file and a missing one get no such stop.
 const own={kind:'no_progress',phase:'repair',continuable:false,detail:'two rounds without a change'};assert.deepEqual(receipt({...completed,stop:own}).stop,own);
 for(const diagnostics of [{runId:'300',completed:false},{runId:'299',completed:true},{runId:'300',completed:'true'},'{"runId":"300","completed":tr',null])assert.equal(receipt(diagnostics).stop,undefined);
 assert.equal(receipt({runId:'300',completed:false},{BUILD:'cancelled'}).stop.kind,'run_time_exhausted');
 // Only a blocked native coding run is typed.
 assert.equal(receipt(completed,{NATIVE:'false'}).stop,undefined);assert.equal(receipt(completed,{PROVIDER_EXECUTION:'true'}).stop,undefined);
 mkdirSync(join(root,'temp','native-review'));writeFileSync(join(root,'temp','native-review','native-metered-review.json'),JSON.stringify({version:1,metered:true,completed:true,projectId:'project',reviewedHeadSha:sha,repairPerformed:false,review:{verdict:'pass'},
  finalReview:{verdict:'pass',visualEvidence:{passed:true,headSha:sha,projectId:'project',profiles:[1,2,3,4,5,6]}}}));
 const ready=receipt(completed,{TEST:'true',TEST_HEAD:sha});assert.deepEqual([ready.outcome,ready.stop],['READY',undefined]);
});
