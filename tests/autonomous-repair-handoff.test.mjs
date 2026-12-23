import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

// js-yaml is already installed by the locked ESLint toolchain.
const { load } = createRequire(import.meta.url)('js-yaml');
const workflow = load(readFileSync(new URL('../.github/workflows/autonomous-development.yml', import.meta.url), 'utf8'));
const step = (job, name) => {
  const found = workflow.jobs[job].steps.find(s => s.name === name);
  assert.ok(found, `Missing ${job} step: ${name}`);
  return found;
};
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'katie-repair-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'tests'));
  mkdirSync(join(root, 'temp', 'agent-task'), { recursive: true });
  const task = '[agent] Exact source repair\n\nOnly change authorized source.\nDo not add smoke tests.\nLiteral: $(touch injected) `touch injected`\n';
  writeFileSync(join(root, 'temp', 'agent-task', 'AGENT_REQUEST.md'), task);
  return { root, task };
}
function trustedTools(root){
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'temp', 'project-tools'), {recursive:true});
  for(const name of ['project-game-rules.mjs','project-game-check.mjs','project-game-probe.mjs','project-context.mjs','request-envelope.mjs','project-browser-check.mjs','project-sandbox.mjs','project-postgres-fixture.mjs','project-regression.mjs','project-ci.mjs','project-scope.mjs','project-browser-engine.mjs','project-visual-check.mjs','project-perception.mjs','recovery-scope.mjs']){const source=new URL('../scripts/'+name,import.meta.url);copyFileSync(source,join(root,'scripts',name));copyFileSync(source,join(root,'temp','project-tools',name));}
  // The trusted workflow now executes this fail-closed gate even for ordinary
  // tasks with no project marker. The disposable checkout must retain its
  // exact trusted imports; no model-authored or project branch files are used.
  mkdirSync(join(root,'scripts','benchmark'),{recursive:true});
  for(const name of ['developer-dispatch-contract.mjs','task4a-native-gate.mjs'])
   copyFileSync(new URL('../scripts/benchmark/'+name,import.meta.url),join(root,'scripts','benchmark',name));
}
function shell(script, root, mode, extra = {}) {
  return spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], {
    cwd: root, encoding: 'utf8', timeout: 10000,
    env: { ...process.env,GITHUB_WORKSPACE:process.cwd(), RUNNER_TEMP: join(root, 'temp'), REPAIR_SMOKE: mode, ...extra },
  });
}

test('the owner-validated task is preserved before the implementation agent runs', t => {
  const { root, task } = fixture(t);trustedTools(root);
  mkdirSync(join(root, 'bin'));
  writeFileSync(join(root, 'original-task'), task);
  writeFileSync(join(root, 'bin', 'gh'), '#!/bin/bash\nif [[ "$*" == *".author.login"* ]]; then echo owner; elif [[ "$1" == pr ]]; then echo "[]"; else cat original-task; fi\n', { mode: 0o755 });
  execFileSync('git', ['init', '-q'], { cwd: root });
  const taskStep = step('build', 'Create isolated branch and task');
  const result = shell(taskStep.run, root, 'false', {
    PATH: `${join(root, 'bin')}:${process.env.PATH}`, GITHUB_OUTPUT: join(root, 'outputs'),
    GITHUB_REPOSITORY_OWNER: 'owner', GITHUB_REPOSITORY: 'owner/repo', ISSUE: '23',
    GITHUB_RUN_ID: '55', GITHUB_RUN_ATTEMPT: '1',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(root, 'temp', 'agent-task', 'AGENT_REQUEST.md'), 'utf8'), task);
  writeFileSync(join(root, 'AGENT_REQUEST.md'), 'developer changed local input');
  assert.equal(readFileSync(join(root, 'temp', 'agent-task', 'AGENT_REQUEST.md'), 'utf8'), task);
  assert.match(readFileSync(join(root, 'outputs'), 'utf8'), /repair_smoke=false/);
  const steps = workflow.jobs.build.steps;
  assert.ok(steps.indexOf(step('build', 'Preserve original task before implementation')) < steps.indexOf(step('build', 'Autonomous developer')));
});

test('non-owner task cannot produce the preserved snapshot', t => {
  const { root } = fixture(t);
  rmSync(join(root, 'temp', 'agent-task', 'AGENT_REQUEST.md'));
  mkdirSync(join(root, 'bin'));
  writeFileSync(join(root, 'bin', 'gh'), '#!/bin/bash\necho intruder\n', { mode: 0o755 });
  const result = shell(step('build', 'Create isolated branch and task').run, root, 'true', {
    PATH: `${join(root, 'bin')}:${process.env.PATH}`, GITHUB_REPOSITORY_OWNER: 'owner',
    GITHUB_REPOSITORY: 'owner/repo', ISSUE: '23',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /Only owner-authored/);
  assert.throws(() => readFileSync(join(root, 'temp', 'agent-task', 'AGENT_REQUEST.md')));
});

test('repair and both reviewers consume the same run-scoped task artifact', () => {
  const upload = step('build', 'Preserve original task before implementation');
  assert.equal(upload.with.name, 'agent-task');
  assert.equal(upload.with['if-no-files-found'], 'error');
  for (const job of ['repair', 'review', 'final-review']) {
    const download = workflow.jobs[job].steps.find(s => s.uses === 'actions/download-artifact@v4' && s.with.name === 'agent-task');
    assert.ok(download, `${job} must load the original task`);
    assert.ok(!workflow.jobs[job].steps.some(s => s.run?.includes('gh issue view')));
  }
  assert.match(step('repair', 'Independent repair agent').with.prompt, /AGENT_REQUEST.md and AGENT_REPAIR_CONTEXT.md/);
});

test('fault injection and repair use the same explicit issue-event mode', () => {
  const task = step('build', 'Create isolated branch and task');
  assert.equal(task.env.REPAIR_SMOKE, "${{ github.event_name == 'issues' && contains(github.event.issue.title, '[repair-smoke]') }}");
  assert.equal(step('build', 'Controlled failing regression for repair-pipeline smoke test').if, "${{ steps.task.outputs.repair_smoke == 'true' }}");
  assert.equal(workflow.jobs.build.outputs.repair_smoke, '${{ steps.task.outputs.repair_smoke }}');
  assert.equal(step('repair', 'Prepare task-specific repair instructions').env.REPAIR_SMOKE, '${{ needs.build.outputs.repair_smoke }}');
});

for (const mode of ['false', 'true']) {
  test(`actual repair preparation preserves the original task for mode ${mode}`, t => {
    const { root, task } = fixture(t);
    const result = shell(step('repair', 'Prepare task-specific repair instructions').run, root, mode);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(join(root, 'AGENT_REQUEST.md'), 'utf8'), task);
    const instructions = readFileSync(join(root, 'AGENT_REPAIR_CONTEXT.md'), 'utf8');
    if (mode === 'true') {
      assert.match(instructions, /Retain that regression/);
      assert.match(instructions, /private: true/);
    } else {
      assert.match(instructions, /Do not create or reintroduce/);
      assert.doesNotMatch(instructions, /Retain that regression|private: true/);
    }
    assert.throws(() => readFileSync(join(root, 'injected')));
  });
}

test('repair preparation fails without the original task instead of proceeding from findings alone', t => {
  const { root } = fixture(t);
  rmSync(join(root, 'temp', 'agent-task', 'AGENT_REQUEST.md'));
  assert.notEqual(shell(step('repair', 'Prepare task-specific repair instructions').run, root, 'false').status, 0);
});

test('missing and malformed repair modes fail closed', t => {
  const { root } = fixture(t);
  for (const mode of ['', 'TRUE', 'false\ntrue', 'unknown']) {
    assert.notEqual(shell(step('repair', 'Prepare task-specific repair instructions').run, root, mode).status, 0);
    for (const job of ['build', 'repair']) {
      assert.notEqual(shell(step(job, 'Reject smoke artifacts in ordinary tasks').run, root, mode).status, 0);
    }
  }
});

for (const job of ['build', 'repair']) {
  test(`${job} publishing guard rejects smoke contamination, including dangling symlinks`, t => {
    const { root } = fixture(t);
    const guard = step(job, 'Reject smoke artifacts in ordinary tasks');
    assert.equal(shell(guard.run, root, 'false').status, 0);
    const smoke = join(root, 'tests', 'agent-repair-smoke.test.mjs');
    writeFileSync(smoke, 'unrelated smoke test');
    assert.notEqual(shell(guard.run, root, 'false').status, 0);
    assert.equal(shell(guard.run, root, 'true').status, 0);
    rmSync(smoke);
    symlinkSync('missing-target', smoke);
    assert.notEqual(shell(guard.run, root, 'false').status, 0);
    const steps = workflow.jobs[job].steps;
    const publish = step(job, job === 'build' ? 'Create draft pull request' : 'Push repairs');
    assert.ok(steps.indexOf(guard) < steps.indexOf(publish));
  });
}

test('repair inputs are removed before staging the repaired tree', t => {
  const { root } = fixture(t);trustedTools(root);
  mkdirSync(join(root, 'bin'));
  for (const file of ['AGENT_REQUEST.md', 'AGENT_REPAIR_CONTEXT.md', 'agent-test.log', 'agent-review.json']) writeFileSync(join(root, file), 'input');
  writeFileSync(join(root, 'bin', 'git'), `#!/bin/bash
if [[ "$1" == status ]]; then exit 0; fi
if [[ "$1" == add ]]; then
  for file in AGENT_REQUEST.md AGENT_REPAIR_CONTEXT.md agent-test.log agent-review.json; do
    [[ ! -e "$file" ]] || exit 42
  done
  touch staged-clean
fi
if [[ "$1" == diff ]]; then exit 1; fi
`, { mode: 0o755 });
  writeFileSync(join(root, 'bin', 'gh'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
  const result = shell(step('repair', 'Push repairs').run, root, 'false', {
    PATH: `${join(root, 'bin')}:${process.env.PATH}`, BRANCH: 'test-only',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(root, 'staged-clean'), 'utf8'), '');
});

test('native test and review steps record the immutable checkout they evaluated',t=>{
 const {root}=fixture(t);trustedTools(root);mkdirSync(join(root,'bin'));
 writeFileSync(join(root,'bin','npm'),'#!/bin/bash\necho "fixture gate passed"\n',{mode:0o755});
 execFileSync('git',['init','-q'],{cwd:root});execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.com','commit','--allow-empty','-qm','fixture'],{cwd:root});
 const sha=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
 writeFileSync(join(root,'agent-review.json'),'{"verdict":"pass"}');writeFileSync(join(root,'agent-final-review.json'),'{"verdict":"pass"}');
 for(const [job,name,output] of [['test','Independent verification','check'],['repair','Reverify repaired tree','retest'],['review','Verify review output','verdict'],['final-review','Validate result','verdict']]){
  const out=join(root,'outputs-'+job),result=shell(step(job,name).run,root,'false',{PATH:`${join(root,'bin')}:${process.env.PATH}`,GITHUB_OUTPUT:out});assert.equal(result.status,0,result.stderr);assert.match(readFileSync(out,'utf8'),new RegExp('head_sha='+sha));assert.equal(workflow.jobs[job].outputs.head_sha,'${{ steps.'+output+'.outputs.head_sha }}');
 }
});

test('actual report never publishes READY for mismatched or missing tested/reviewed commits',t=>{
 const {root}=fixture(t);mkdirSync(join(root,'bin'));writeFileSync(join(root,'bin','gh'),'#!/bin/bash\nexit 0\n',{mode:0o755});
 const a='a'.repeat(40),b='b'.repeat(40),base={PATH:`${join(root,'bin')}:${process.env.PATH}`,BUILD:'success',TEST:'true',REVIEW:'pass',REPAIR:'skipped',RETEST:'',FINAL:'',TEST_HEAD:a,REVIEW_HEAD:a,RETEST_HEAD:'',FINAL_HEAD:'',ISSUE:'23',PR:'https://github.com/owner/repo/pull/24',GITHUB_REPOSITORY:'owner/repo',GITHUB_SERVER_URL:'https://github.com',GITHUB_RUN_ID:'55'};
 const report=step('report','Report success or failure to the owner issue');
 for(const [extra,expected] of [[{},'READY'],[{REVIEW_HEAD:b},'BLOCKED'],[{TEST_HEAD:'',REVIEW_HEAD:''},'BLOCKED'],[{TEST:'false',REVIEW:'changes_requested',REPAIR:'success',RETEST:'true',FINAL:'pass',RETEST_HEAD:b,FINAL_HEAD:b},'READY'],[{REPAIR:'success',RETEST:'true',FINAL:'pass',RETEST_HEAD:a,FINAL_HEAD:b},'BLOCKED']]){
  const result=shell(report.run,root,'false',{...base,...extra});assert.equal(result.status,0,result.stderr);const receipt=JSON.parse(readFileSync(join(root,'temp','agent-result.json'),'utf8'));assert.equal(receipt.outcome,expected);if(expected==='READY')assert.equal(receipt.tested_head_sha,receipt.reviewed_head_sha);
 }
});


test('project report requires the exact approved contract, head and all scenario results, including repaired checks',t=>{
 const {root}=fixture(t);mkdirSync(join(root,'bin'));writeFileSync(join(root,'bin','gh'),'#!/bin/bash\nexit 0\n',{mode:0o755});
 const head='a'.repeat(40),contract='b'.repeat(64),project='11111111-1111-4111-8111-111111111111';
 const env={PATH:`${join(root,'bin')}:${process.env.PATH}`,BUILD:'success',TEST:'true',REVIEW:'pass',REPAIR:'skipped',RETEST:'',FINAL:'',TEST_HEAD:head,REVIEW_HEAD:head,RETEST_HEAD:'',FINAL_HEAD:'',ISSUE:'23',PR:'https://github.com/owner/repo/pull/24',GITHUB_REPOSITORY:'owner/repo',GITHUB_SERVER_URL:'https://github.com',GITHUB_RUN_ID:'55',PROJECT:'true',PROJECT_ID:project,CONTRACT_HASH:contract,SCENARIO_COUNT:'2'};
 const correct={version:1,projectId:project,contractHash:contract,headSha:head,passed:true,checks:[{name:'move',passed:true,detail:'Piece moved'},{name:'save',passed:true,detail:'State persisted'}]};
 const dir=join(root,'temp','project-browser','project-browser-test');mkdirSync(dir,{recursive:true});
 for(const [change,ready] of [[{},true],[{headSha:'c'.repeat(40)},false],[{contractHash:'d'.repeat(64)},false],[{projectId:'22222222-2222-4222-8222-222222222222'},false],[{passed:false},false],[{checks:[]},false],[{checks:[correct.checks[0]]},false],[{checks:[correct.checks[0],{...correct.checks[1],passed:false}]},false]]){
  writeFileSync(join(dir,'project-acceptance.json'),JSON.stringify({...correct,...change}));const r=shell(step('report','Report success or failure to the owner issue').run,root,'false',env);assert.equal(r.status,0,r.stderr);const receipt=JSON.parse(readFileSync(join(root,'temp','agent-result.json'),'utf8'));assert.equal(receipt.outcome,ready?'READY':'BLOCKED');if(ready)assert.equal(receipt.projectAcceptance.contractHash,contract);
 }
 // A repaired result cannot reuse a passing pre-repair artifact.
 writeFileSync(join(dir,'project-acceptance.json'),JSON.stringify(correct));
 const repaired={...env,REPAIR:'success',RETEST:'true',FINAL:'pass',RETEST_HEAD:head,FINAL_HEAD:head};let r=shell(step('report','Report success or failure to the owner issue').run,root,'false',repaired);assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(readFileSync(join(root,'temp','agent-result.json'),'utf8')).outcome,'BLOCKED');
 const repairDir=join(root,'temp','project-browser','project-browser-retest');mkdirSync(repairDir,{recursive:true});writeFileSync(join(repairDir,'project-acceptance.json'),JSON.stringify(correct));r=shell(step('report','Report success or failure to the owner issue').run,root,'false',repaired);assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(readFileSync(join(root,'temp','agent-result.json'),'utf8')).outcome,'READY');
});


test('cumulative project work starts at the approved immutable base and preserves trusted main acceptance tools',t=>{
 const {root}=fixture(t);trustedTools(root);mkdirSync(join(root,'bin'));
 const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
 git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.com');git('add','scripts');git('commit','-qm','trusted main tools');const main=git('branch','--show-current'),mainHead=git('rev-parse','HEAD');
 git('switch','-qc','prior-project-increment');writeFileSync(join(root,'prior-increment.txt'),'Verified prior project work');writeFileSync(join(root,'scripts','project-context.mjs'),'throw Error("Never execute a tool inherited from generated project code");');git('add','prior-increment.txt','scripts/project-context.mjs');git('commit','-qm','prior reviewed implementation');const base=git('rev-parse','HEAD');git('switch','-q',main);git('remote','add','origin',root);
 const contract={path:'/pilot',scenarios:[{name:'interaction',steps:[{action:'goto',path:'/pilot'},{action:'click',selector:'#move'},{action:'expectText',selector:'#state',value:'Moved'}]}]};
 const marker={version:1,projectId:'11111111-1111-4111-8111-111111111111',baseSha:base,baselineSha:base,allowedPaths:['app/pilot/'],contractHash:createHash('sha256').update(JSON.stringify(contract)).digest('hex'),contract};
 writeFileSync(join(root,'original-task'),'[agent] Continue verified project\n<!-- katie-project: '+Buffer.from(JSON.stringify(marker)).toString('base64url')+' -->\nPreserve prior work.');
 writeFileSync(join(root,'bin','gh'),'#!/bin/bash\nif [[ "$*" == *".author.login"* ]]; then echo owner; elif [[ "$1" == pr ]]; then echo "[]"; elif [[ "$1" == issue ]]; then cat original-task; fi\n',{mode:0o755});
 const result=shell(step('build','Create isolated branch and task').run,root,'false',{PATH:`${join(root,'bin')}:${process.env.PATH}`,GITHUB_OUTPUT:join(root,'outputs'),GITHUB_REPOSITORY_OWNER:'owner',GITHUB_REPOSITORY:'owner/repo',ISSUE:'23',GITHUB_RUN_ID:'55',GITHUB_RUN_ATTEMPT:'1'});assert.equal(result.status,0,result.stderr);assert.equal(git('rev-parse','HEAD'),base);assert.equal(git('rev-parse',main),mainHead);assert.equal(readFileSync(join(root,'prior-increment.txt'),'utf8'),'Verified prior project work');assert.match(readFileSync(join(root,'outputs'),'utf8'),/project=true/);assert.equal(readFileSync(join(root,'temp','project-tools','project-context.mjs'),'utf8'),readFileSync(new URL('../scripts/project-context.mjs',import.meta.url),'utf8'));
});

test('every module that a trusted tool loads is captured together with it',()=>{
 for(const file of ['autonomous-development.yml','project-reverify.yml']){
  const text=readFileSync(new URL('../.github/workflows/'+file,import.meta.url),'utf8'),lists=[...text.matchAll(/^ *cp ((?:scripts\/[a-z-]+\.mjs )+)"\$RUNNER_TEMP\/project-tools\/"$/gm)].map(found=>found[1].trim().split(' '));
  assert.equal(lists.length,1,file);const captured=lists[0].map(path=>path.replace('scripts/',''));
  // Beside the captured tools lies nothing else of this repository, so a module that is missing here fails every check.
  for(const tool of captured){const source=readFileSync(new URL('../scripts/'+tool,import.meta.url),'utf8');
   for(const [,name] of source.matchAll(/(?:\bfrom|\bimport\()\s*['"]\.\/([\w./-]+)['"]/g))assert.ok(captured.includes(name),file+': '+tool+' loads '+name);}
  for(const name of ['project-ci.mjs','project-game-check.mjs','project-game-probe.mjs','project-game-rules.mjs'])assert.ok(captured.includes(name),file+' captures '+name);
 }
});

test('initial verification checkout retains the prior verified ancestor in a fresh clone',t=>{
 const {root}=fixture(t),source=join(root,'source'),checkout=join(root,'checkout');mkdirSync(source);
 const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();git(source,'init','-q');git(source,'config','user.name','Fixture');git(source,'config','user.email','fixture@example.com');writeFileSync(join(source,'prior.txt'),'verified earlier stage');git(source,'add','.');git(source,'commit','-qm','base');const base=git(source,'rev-parse','HEAD');writeFileSync(join(source,'current.txt'),'next stage');git(source,'add','.');git(source,'commit','-qm','candidate');
 git(root,'clone','--quiet','--depth=1','file://'+source,checkout);assert.notEqual(spawnSync('git',['cat-file','-e',base],{cwd:checkout}).status,0,'the original shallow checkout cannot verify its base');
 const config=workflow.jobs.test.steps.find(s=>s.uses==='actions/checkout@v4').with;assert.equal(config['fetch-depth'],0);git(checkout,'fetch','--quiet','--unshallow','origin');assert.equal(git(checkout,'show',base+':prior.txt'),'verified earlier stage');assert.ok(execFileSync('git',['archive',base],{cwd:checkout}).length>0);
});
