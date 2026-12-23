import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync,execFileSync} from 'node:child_process';
import {sandboxArgs} from '../scripts/project-sandbox.mjs';
import {createNativeWipCheckpointer} from '../scripts/benchmark/native-wip-checkpoint.mjs';
import {projectMarker,contractHash} from '../scripts/project-context.mjs';

test('diagnostic mount rejects existing source, symlinks and overlapping checkout',t=>{
 const root=mkdtempSync(join(tmpdir(),'verifier-mount-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const repo=join(root,'candidate'),artifacts=join(root,'diagnostics');mkdirSync(repo);mkdirSync(artifacts);
 assert.throws(()=>sandboxArgs(repo,{artifacts:repo}),/outside/);
 assert.throws(()=>sandboxArgs(repo,{artifacts:root}),/outside/);
 mkdirSync(join(repo,'test-artifacts/standalone-rail'),{recursive:true});writeFileSync(join(repo,'test-artifacts/standalone-rail/source'),'preserve');
 assert.throws(()=>sandboxArgs(repo,{artifacts}),/hide candidate/);
 assert.equal(readFileSync(join(repo,'test-artifacts/standalone-rail/source'),'utf8'),'preserve');
 rmSync(join(repo,'test-artifacts'),{recursive:true});symlinkSync(artifacts,join(repo,'test-artifacts'));
 assert.throws(()=>sandboxArgs(repo,{artifacts}),/hide candidate/);
 rmSync(join(repo,'test-artifacts'));
 mkdirSync(join(repo,'test-artifacts/documents'),{recursive:true});writeFileSync(join(repo,'test-artifacts/documents/existing.pdf'),'preserve sibling');
 const args=sandboxArgs(repo,{artifacts});assert.ok(args.includes('/app/test-artifacts/standalone-rail'));assert.ok(!args.includes('/app/test-artifacts'));
 assert.equal(readFileSync(join(repo,'test-artifacts/documents/existing.pdf'),'utf8'),'preserve sibling');
 symlinkSync(artifacts,join(root,'alias'));
 assert.throws(()=>sandboxArgs(repo,{artifacts:join(root,'alias')}),/Invalid artifact/);
});

if(process.env.KATIE_VERIFY_NATIVE_ENV==='1')test('native isolation runs PostgreSQL concurrency and preserves clean WIP on passing and failing verification', {timeout:180000},t=>{
 // Explicit opt-in: this test is mandatory in the dedicated native verifier CI
 // job, where missing namespace/PG support is a failure, never a silent skip.
 const root=mkdtempSync(join(tmpdir(),'verifier-native-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const repo=join(root,'candidate'),artifacts=join(root,'diagnostics'),remote=join(root,'durable.git');mkdirSync(repo);mkdirSync(artifacts);
 const command=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:'pipe'}).trim();
 const git=(...args)=>command(repo,...args);
 command(root,'init','--bare','-q',remote);git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.com');
 writeFileSync(join(repo,'README.md'),'baseline');git('add','.');git('commit','-qm','baseline');const base=git('rev-parse','HEAD');
 mkdirSync(join(repo,'app/pilot'),{recursive:true});writeFileSync(join(repo,'app/pilot/page.tsx'),'export default function Page(){return null}');git('add','.');git('commit','-qm','saved application');const head=git('rev-parse','HEAD'),tree=git('rev-parse','HEAD^{tree}');git('remote','add','origin',remote);
 const contract={path:'/',scenarios:[{name:'state',steps:[{action:'expectText',selector:'#state',value:'Ready'}]}]};
 const context={version:1,projectId:'11111111-1111-4111-8111-111111111111',baseSha:base,baselineSha:base,allowedPaths:['app/pilot/'],contractHash:contractHash(contract),contract};
 const requestFile=join(root,'request');writeFileSync(requestFile,projectMarker(context));
 const wip=createNativeWipCheckpointer({workspace:repo,tempRoot:root,toolsRoot:resolve('scripts'),requestFile,context,identity:{projectId:context.projectId,taskId:'22222222-2222-4222-8222-222222222222',runId:'123',runAttempt:'1'},expectedHead:()=>head});
 // Actual server + simultaneous transactions inside exactly sandboxArgs used by
 // project-ci. The second update must block, then observe the first commit.
 const pg=`set -eu
BIN=/usr/lib/postgresql/16/bin
"$BIN/initdb" --version | grep ' 16\.'
"$BIN/initdb" -D /tmp/fixture -U postgres -A trust --no-locale
"$BIN/pg_ctl" -D /tmp/fixture -l /tmp/pg.log -o '-h 127.0.0.1 -k /tmp -p 55432' -w start
trap '"$BIN/pg_ctl" -D /tmp/fixture -m immediate -w stop' EXIT
"$BIN/psql" -h 127.0.0.1 -p 55432 -U postgres -c 'create table counter(n integer); insert into counter values(0)'
PGAPPNAME=fixture_first "$BIN/psql" -h 127.0.0.1 -p 55432 -U postgres -c 'begin; update counter set n=n+1; select pg_sleep(3); commit' > /tmp/first &
FIRST=$!
for i in {1..50}; do
  sleeping=$("$BIN/psql" -h 127.0.0.1 -p 55432 -U postgres -Atc "select count(*) from pg_stat_activity where application_name='fixture_first' and wait_event='PgSleep'")
  [ "$sleeping" = 1 ] && break
  sleep 0.05
done
test "$sleeping" = 1
PGAPPNAME=fixture_second "$BIN/psql" -h 127.0.0.1 -p 55432 -U postgres -c 'update counter set n=n+1' > /tmp/second &
SECOND=$!
for i in {1..50}; do
  blocked=$("$BIN/psql" -h 127.0.0.1 -p 55432 -U postgres -Atc "select count(*) from pg_stat_activity where application_name='fixture_second' and wait_event_type='Lock'")
  [ "$blocked" = 1 ] && break
  sleep 0.05
done
test "$blocked" = 1
wait "$FIRST"; wait "$SECOND"
test "$("$BIN/psql" -h 127.0.0.1 -p 55432 -U postgres -Atc 'select n from counter')" = 2
mkdir -p /app/test-artifacts/standalone-rail
printf diagnostics > /app/test-artifacts/standalone-rail/fixture.png
`;
 for(const passed of [true,false]){
  const r=spawnSync('bwrap',[...sandboxArgs(repo,{writable:true,artifacts}),'/bin/bash','-c',pg+`\nexit ${passed?0:17}\n`],{encoding:'utf8',timeout:60000});
  assert.equal(r.status,passed?0:17,r.stderr+r.stdout);assert.equal(readFileSync(join(artifacts,'fixture.png'),'utf8'),'diagnostics');
  assert.equal(git('status','--porcelain'),'');assert.equal(git('rev-parse','HEAD^{tree}'),tree);
  const record=wip.save({phase:'review',boundary:true,lastCompleted:{verification:{passed,head}}});
  assert.equal(record.sourceTreeSha,tree);assert.equal(record.verification,'unverified');
  assert.equal(record.lastCompleted.verification.passed,passed);
 }
 writeFileSync(join(repo,'test-artifacts/unrelated.ts'),'must still be rejected');
 assert.throws(()=>wip.save({phase:'review',boundary:true}),/NATIVE_WIP_CHECKPOINT_DENIED/);
});

if(process.env.KATIE_VERIFY_NATIVE_ENV==='1')test('the suite of a commit runs in several sandboxes: each has its own ports, and a failure counts only when the file fails alone', {timeout:180000},async t=>{
 const {prepareRegression}=await import('../scripts/project-regression.mjs');
 const root=mkdtempSync(join(tmpdir(),'verifier-suite-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const repo=join(root,'candidate'),temp=join(root,'temp');for(const folder of ['tests','scripts','packages/one'])mkdirSync(join(repo,folder),{recursive:true});mkdirSync(temp);
 for(const file of ['scripts/run-tests.mjs','scripts/test-reporter.mjs'])writeFileSync(join(repo,file),readFileSync(resolve(file)));
 const head="import test from 'node:test';\nimport assert from 'node:assert/strict';\n";
 // Beside each other on one machine these three would take the port from each other.
 for(const n of [1,2,3])writeFileSync(join(repo,'tests/port-'+n+'.test.mjs'),head+`import {createServer} from 'node:http';\ntest('a fixed port is free',async()=>{const server=createServer(()=>{});await new Promise((ok,no)=>{server.once('error',no);server.listen(43210,'127.0.0.1',ok);});await new Promise(ok=>setTimeout(ok,1500));server.close();});\n`);
 writeFileSync(join(repo,'tests/history.test.mjs'),head+`import {execFileSync} from 'node:child_process';\ntest('reads the commit it belongs to',()=>{assert.equal(execFileSync('git',['log','-1','--format=%s'],{encoding:'utf8'}).trim(),'candidate');assert.equal(execFileSync('git',['status','--porcelain'],{encoding:'utf8'}),'');});\n`);
 writeFileSync(join(repo,'packages/one/package.json'),'{}');writeFileSync(join(repo,'.gitignore'),'seen\n');
 const {scripts}=JSON.parse(readFileSync('package.json','utf8'));writeFileSync(join(repo,'package.json'),JSON.stringify({private:true,type:'module',scripts}));
 const git=(...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.com',...args],{cwd:repo,encoding:'utf8',stdio:'pipe'}).trim();
 git('init','-q');git('add','-A');git('commit','-qm','candidate');
 const suite=async lanes=>{
  const lines=[],regression=await prepareRegression({root:repo,temp,lanes,log:line=>lines.push(line.trim()),sandbox:tree=>sandboxArgs(tree,{writable:true,repository:resolve(repo,'.git')})});
  assert.ok(regression,'the runner of this repository answers inside the sandbox');
  try{return {...await regression.suite(120000),lines};}finally{regression.dispose();}
 };
 const passed=await suite(4);
 assert.deepEqual([passed.status,passed.detail],['passed','All 4 test files passed, 4 at a time.'],passed.lines.join('\n'));
 // The first attempt of `crowded` fails, as if something else had been in its way; `wrong` fails every time.
 git('rm','-q','tests/port-1.test.mjs','tests/port-2.test.mjs','tests/port-3.test.mjs');
 writeFileSync(join(repo,'tests/crowded.test.mjs'),head+`import {existsSync,writeFileSync} from 'node:fs';\ntest('has the machine to itself',()=>{const again=existsSync('seen');writeFileSync('seen','');assert.ok(again,'something else is running');});\n`);
 writeFileSync(join(repo,'tests/wrong.test.mjs'),head+"test('two and two are four',()=>{assert.equal(2+2,5);});\ntest('one is one',()=>{assert.equal(1,1);});\n");
 git('add','-A');git('commit','-qm','candidate');
 const failed=await suite(1);
 assert.deepEqual([failed.status,failed.detail],['failed','1 of 3 test files failed, each of them also when it ran alone: tests/wrong.test.mjs.']);
 assert.equal(failed.lines.filter(line=>/tests\/(crowded|wrong)\.test\.mjs failed beside others/.test(line)).length,2);
 assert.ok(failed.lines.some(line=>line.startsWith('[alone] tests/crowded.test.mjs passed')));
 assert.deepEqual(failed.failures,[{file:'tests/wrong.test.mjs',message:'test "two and two are four": AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n  4 !== 5\n      at TestContext.<anonymous> (tests/wrong.test.mjs:3:41)'}]);
 assert.equal(git('status','--porcelain'),'');
});

test('host diagnostic collection rejects symlinks and hardlinks; preserves normal output',async t=>{
 const {collectTestArtifacts}=await import('../scripts/project-sandbox.mjs');
 const {linkSync}=await import('node:fs');
 const root=mkdtempSync(join(tmpdir(),'verifier-collector-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const source=join(root,'source'),rail=source;mkdirSync(rail,{recursive:true});
 writeFileSync(join(source,'hidden-source.ts'),'out of scope');
 assert.throws(()=>collectTestArtifacts(source,join(root,'output')),/Invalid test artifact name/);
 rmSync(join(source,'hidden-source.ts'));mkdirSync(join(source,'other'));
 assert.throws(()=>collectTestArtifacts(source,join(root,'output')),/Invalid test artifact name/);
 rmSync(join(source,'other'),{recursive:true});
 writeFileSync(join(root,'secret'),'private');symlinkSync(join(root,'secret'),join(rail,'leak.png'));
 assert.throws(()=>collectTestArtifacts(source,join(root,'output')));
 rmSync(join(rail,'leak.png'));linkSync(join(root,'secret'),join(rail,'leak.png'));
 assert.throws(()=>collectTestArtifacts(source,join(root,'output')),/Invalid test artifact/);
 rmSync(join(rail,'leak.png'));rmSync(rail,{recursive:true});symlinkSync(root,rail);
 assert.throws(()=>collectTestArtifacts(source,join(root,'output')));
 rmSync(rail);mkdirSync(rail);writeFileSync(join(rail,'evidence.png'),'diagnostics');
 collectTestArtifacts(source,join(root,'output'));assert.equal(readFileSync(join(root,'output/evidence.png'),'utf8'),'diagnostics');
});
