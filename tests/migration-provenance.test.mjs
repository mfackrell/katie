import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {classifyMigrationHistory} from '../scripts/audit-migration-authority.mjs';
import {migrationFiles,migrationOrderErrors,provenanceManifest} from '../scripts/check-migration-order.mjs';

const manifest=JSON.parse(readFileSync(new URL('../scripts/migration-provenance.json',import.meta.url),'utf8'));
const a=manifest.accounting;
const make=()=>({
 expected:new Map([...manifest.native.map(x=>[x.filename,x.sha256]),[a.filename,a.repositorySha256]]),
 custom:[{filename:a.filename,checksum:a.recordedSha256,applied_at:a.appliedAt}],
 native:manifest.native.map(x=>({version:x.version,name:x.name,statement_count:x.statementCount,sha256:x.sha256})),
 catalog:structuredClone(a.catalog),invariants:structuredClone(a.invariants)
});
const plan=f=>classifyMigrationHistory(f.expected,f.custom,f.native,manifest,f.catalog,f.invariants);
test('committed historical sources match the verified immutable provenance bytes',()=>{
 for(const x of manifest.native){
  assert.equal(createHash('sha256').update(readFileSync(new URL('../supabase/migrations/'+x.filename,import.meta.url))).digest('hex'),x.sha256,x.filename);
 }
 assert.equal(createHash('sha256').update(readFileSync(new URL('../supabase/migrations/'+a.filename,import.meta.url))).digest('hex'),a.repositorySha256);
});
test('recognized historical discrepancy stays explicit and all exact native matches are read-only',()=>{
 const f=make(),p=plan(f);
 assert.deepEqual(p.errors,[]);
 assert.equal(p.applied.length,manifest.native.length+1);
 assert.deepEqual(p.pending,[]);
 assert.deepEqual(p.applied.find(x=>x.filename===a.filename),{filename:a.filename,source:'explicit-catalog-reconciliation',recordedSha256:a.recordedSha256,repositorySha256:a.repositorySha256,historicalBytesRecovered:false});
});
for(const [name,mutate] of [
 ['changed committed accounting bytes',f=>f.expected.set(a.filename,'0'.repeat(64))],
 ['changed original ledger checksum',f=>f.custom[0].checksum='0'.repeat(64)],
 ['changed original applied timestamp',f=>f.custom[0].applied_at='2026-11-20T00:00:00.000000+00:00'],
 ['missing original historical row',f=>f.custom=[]],
 ['changed accounting procedure body',f=>f.catalog[0].body_sha='0'.repeat(64)],
 ['changed function execute privileges',f=>f.catalog[0].acl='{postgres=X/postgres,=X/postgres}'],
 ['missing catalog entry',f=>f.catalog.pop()],
 ['changed accounting invariant',f=>f.invariants.uncertainty_trigger_absent=false],
 ['eligible historical finance pauses',f=>f.invariants.legacy_finance_pause_absent=false],
 ['missing native receipt',f=>f.native.pop()],
 ['changed native version',f=>f.native[0].version='20261128000000'],
 ['changed native name',f=>f.native[0].name+='-other'],
 ['native receipt with multiple statements',f=>f.native[0].statement_count=2],
 ['changed native digest',f=>f.native[0].sha256='0'.repeat(64)],
 ['duplicate native version',f=>f.native.push(f.native[0])],
 ['changed historical repository bytes',f=>f.expected.set(manifest.native[0].filename,'0'.repeat(64))],
 ['missing historical repository file',f=>f.expected.delete(manifest.native[0].filename)],
 ['unmapped older migration',f=>f.expected.set('20261101000000_unproven.sql','1'.repeat(64))],
 ['unrelated custom checksum mismatch',f=>{f.expected.set('20261001000000_other.sql','1'.repeat(64));f.custom.push({filename:'20261001000000_other.sql',checksum:'2'.repeat(64)});}]
]){
 test('fails closed: '+name,()=>{const f=make();mutate(f);const p=plan(f);assert.ok(p.errors.length);});
}
test('a new later file remains eligible for normal migration execution',()=>{
 const f=make(),name='20261129000000_new.sql';
 f.expected.set(name,'a'.repeat(64));
 const p=plan(f);assert.deepEqual(p.errors,[]);assert.deepEqual(p.pending,[name]);
});
test('follow-up context applies after the earlier qualified assessment migration',()=>{
 const f=make(),prior='20261128233000_assessment_coordination_resume.sql',next='20261129000000_project_followup_context.sql';
 const digest=name=>createHash('sha256').update(readFileSync(new URL('../supabase/migrations/'+name,import.meta.url))).digest('hex');
 f.expected.set(prior,digest(prior));f.custom.push({filename:prior,checksum:digest(prior)});
 f.expected.set(next,digest(next));
 assert.deepEqual(plan(f).errors,[]);assert.deepEqual(plan(f).pending,[next]);
 f.expected.delete(next);f.expected.set('20261128211500_project_followup_context.sql',digest(next));
 assert.match(plan(f).errors.join('\n'),/Unproven historical migration; do not replay: 20261128211500/);
});
test('runner uses the same full audit before any historical replay or migration application',()=>{
 const runner=readFileSync(new URL('../scripts/run-migrations.mjs',import.meta.url),'utf8');
 const audit=runner.indexOf('const plan = auditMigrationPlan(databaseUrl,migrationsDir)');
 const gate=runner.indexOf('if(plan.errors.length)',audit),pending=runner.indexOf('for(const file of plan.pending)',gate),apply=runner.indexOf('const apply = spawnSync',pending);
 assert.ok(audit>=0&&gate>audit&&pending>gate&&apply>pending);
 assert.doesNotMatch(runner,/UPDATE\s+(?:public\.)?schema_migrations|DELETE\s+FROM\s+(?:public\.)?schema_migrations/i);
});

// --- the order of migrations across changes -------------------------------------------------------------------------
// The audit refuses for good an unapplied file that sorts at or before the newest applied one, and then applies none.
// The pre-merge check asks the same audit what it would refuse once a change has merged, with the migrations of the
// default branch as the applied ones (the native history its provenance manifest describes, and a ledger of the
// others) and the migrations and manifest of the change as what the audit reads after the merge, so a change that the
// audit would refuse once merged fails its ci when ci runs after the conflicting merge; ci does not block a merge by
// itself.
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
// Production once every committed migration ran: native history for the mapped files, the reconciled accounting row,
// and a ledger row with its own checksum for every other file.
function migratedProduction(){
 const dir=new URL('../supabase/migrations/',import.meta.url);
 const files=new Map(readdirSync(dir).filter(x=>x.endsWith('.sql')).sort().map(x=>[x,digest(readFileSync(new URL(x,dir)))]));
 const native=new Set(manifest.native.map(x=>x.filename)),f=make();
 f.expected=new Map(files);
 for(const [filename,checksum] of files)if(!native.has(filename)&&filename!==a.filename)f.custom.push({filename,checksum,applied_at:'2026-12-01T00:00:00.000000+00:00'});
 return {f,files};
}
test('the pre-merge order check refuses exactly what the production audit refuses once the change has merged',()=>{
 const {f,files}=migratedProduction();
 assert.deepEqual(plan(f).errors,[]);assert.deepEqual(plan(f).pending,[]);
 assert.deepEqual(migrationOrderErrors(files,files,manifest,manifest),[]);
 const newest=[...files.keys()].sort().at(-1),shift=d=>String(BigInt(newest.slice(0,newest.indexOf('_')))+d)+'_merged_later.sql';
 const earlier=shift(-1n),later=shift(1n);
 const after=change=>{const g=migratedProduction().f,head=new Map(files);for(const [name,bytes] of change){g.expected.set(name,bytes);head.set(name,bytes);}return {audit:plan(g),check:migrationOrderErrors(files,head,manifest,manifest)};};
 // A new file named before the newest applied one: refused by both, and nothing would be applied.
 const refused=after([[earlier,'c'.repeat(64)],[later,'d'.repeat(64)]]);
 assert.deepEqual(refused.audit.errors,['Unproven historical migration; do not replay: '+earlier]);
 assert.deepEqual(refused.check,refused.audit.errors);
 // A new file named after it: pending for the audit, accepted by the check.
 const accepted=after([[later,'d'.repeat(64)]]);
 assert.deepEqual([accepted.audit.errors,accepted.audit.pending,accepted.check],[[],[later],[]]);
 // A changed migration of the default branch: refused by both.
 const changed=after([[newest,'e'.repeat(64)]]);
 assert.deepEqual(changed.audit.errors,['Historical migration checksum mismatch: '+newest]);
 assert.deepEqual(changed.check,changed.audit.errors);
 // A changed historical migration pinned in the provenance manifest: refused by both.
 const pinned=manifest.native[0].filename,changedPinned=after([[pinned,'e'.repeat(64)]]);
 assert.deepEqual(changedPinned.audit.errors,['Mapped historical repository bytes changed: '+pinned,'Historical native migration provenance mismatch: '+pinned]);
 assert.deepEqual(changedPinned.check,changedPinned.audit.errors);
 // A removed migration: refused by both where the manifest pins it; otherwise, also the accounting file, it stays
 // historical for both.
 const without=name=>{const g=migratedProduction().f,head=new Map(files);g.expected.delete(name);head.delete(name);return {audit:plan(g),check:migrationOrderErrors(files,head,manifest,manifest)};};
 const removedPinned=without(pinned);
 assert.deepEqual(removedPinned.audit.errors,['Mapped historical repository file missing: '+pinned]);
 assert.deepEqual(removedPinned.check,removedPinned.audit.errors);
 for(const name of manifest.native.map(x=>x.filename))assert.deepEqual(without(name).check,['Mapped historical repository file missing: '+name]);
 const ledgerFile=[...files.keys()].find(x=>!manifest.native.some(y=>y.filename===x)&&x!==a.filename);
 for(const name of [ledgerFile,a.filename]){
  const removed=without(name);
  assert.deepEqual([removed.audit.errors,removed.audit.historicalOnly,removed.check],[[],[name],[]]);
 }
});
// After the merge the audit reads the manifest of the merged commit against production's native history, which the
// manifest of the default branch describes (the audit accepted it there): an edit that no longer describes that
// history is refused by both, before it merges.
test('the pre-merge order check reads the manifest of each commit and refuses an edit of it that the production audit would refuse',()=>{
 const {files}=migratedProduction();
 const audit=edited=>{
  const g=migratedProduction().f,row=g.custom.find(x=>x.filename===edited.accounting.filename);
  const known=row?.checksum===edited.accounting.recordedSha256&&g.expected.get(edited.accounting.filename)===edited.accounting.repositorySha256;
  return classifyMigrationHistory(g.expected,g.custom,g.native,edited,known?g.catalog:null,known?g.invariants:null).errors;
 };
 const edit=change=>{const edited=structuredClone(manifest);change(edited);return {audit:audit(edited),check:migrationOrderErrors(files,files,manifest,edited)};};
 const first=manifest.native[0].filename,last=manifest.native.at(-1).filename;
 for(const [name,change,errors] of [
  ['an entry dropped while its file stays',m=>m.native.shift(),['Unproven historical migration; do not replay: '+first]],
  ['the last entry dropped while its file stays',m=>m.native.pop(),['Unproven historical migration; do not replay: '+last]],
  ['a changed version',m=>{m.native[0].version='20261128000000';},['Historical native migration provenance mismatch: '+first]],
  ['a changed name',m=>{m.native[0].name+='_other';},['Historical native migration provenance mismatch: '+first]],
  ['a changed digest',m=>{m.native[0].sha256='0'.repeat(64);},['Mapped historical repository bytes changed: '+first,'Historical native migration provenance mismatch: '+first]],
  ['a changed accounting record',m=>{m.accounting.recordedSha256='0'.repeat(64);},['Historical migration checksum mismatch: '+a.filename]],
  ['a changed accounting catalog',m=>{m.accounting.catalog[0].body_sha='0'.repeat(64);},['Historical migration checksum mismatch: '+a.filename]],
  ['a changed accounting applied time',m=>{m.accounting.appliedAt='2026-11-20T00:00:00.000000+00:00';},['Historical migration checksum mismatch: '+a.filename]],
  ['a changed accounting filename',m=>{m.accounting.filename=a.filename.replace('.sql','_renamed.sql');},['Historical migration checksum mismatch: '+a.filename]],
  ['a changed accounting invariant',m=>{m.accounting.invariants[Object.keys(a.invariants)[0]]=false;},['Historical migration checksum mismatch: '+a.filename]],
  ['accounting bytes said to be recovered',m=>{m.accounting.historicalBytesRecovered=true;},['Historical migration checksum mismatch: '+a.filename]],
  ['a recorded digest that is not the accounting file\'s',m=>{m.accounting.repositorySha256='1'.repeat(64);},['Historical migration checksum mismatch: '+a.filename]],
 ]){
  const result=edit(change);
  assert.deepEqual(result.audit,errors,name);
  assert.deepEqual(result.check,result.audit,name);
 }
 // An unchanged manifest is accepted by both, also where the default branch pins a file that the change removes with
 // its entry (as the audit, which then holds it as native history only).
 assert.deepEqual(edit(()=>{}),{audit:[],check:[]});
 const head=new Map(files);head.delete(first);
 const edited=structuredClone(manifest);edited.native.shift();
 const g=migratedProduction().f;g.expected.delete(first);
 assert.deepEqual([classifyMigrationHistory(g.expected,g.custom,g.native,edited,g.catalog,g.invariants).errors,migrationOrderErrors(files,head,manifest,edited)],[[],[]]);
 // A change that rewrites the accounting file and records its new digest in its manifest: the audit recognises the
 // mismatch by that manifest and reconciles it with the catalog production holds, and so does the check.
 const rewritten=new Map(files);rewritten.set(a.filename,'1'.repeat(64));
 const recorded=structuredClone(manifest);recorded.accounting.repositorySha256='1'.repeat(64);
 const r=migratedProduction().f;r.expected.set(a.filename,'1'.repeat(64));
 assert.deepEqual([classifyMigrationHistory(r.expected,r.custom,r.native,recorded,r.catalog,r.invariants).errors,migrationOrderErrors(files,rewritten,manifest,recorded)],[[],[]]);
 // Without its new digest recorded, the rewritten accounting file is refused by both.
 const unrecorded=classifyMigrationHistory(r.expected,r.custom,r.native,manifest,null,null).errors;
 assert.deepEqual([unrecorded,migrationOrderErrors(files,rewritten,manifest,manifest)],[['Historical migration checksum mismatch: '+a.filename],unrecorded]);
});
const gitEnv={...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0',GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'fixture@example.invalid',
 GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'fixture@example.invalid'};
const git=(cwd,...args)=>execFileSync('git',['-c','commit.gpgsign=false',...args],{cwd,encoding:'utf8',env:gitEnv,stdio:['ignore','pipe','pipe']}).trim();
const checkOrder=(cwd,...refs)=>{
 const run=spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/check-migration-order.mjs',import.meta.url)),...refs],{cwd,encoding:'utf8',env:gitEnv});
 let errors=null;try{errors=JSON.parse(run.stdout).errors;}catch{}
 return {status:run.status,errors,stderr:run.stderr};
};
test('two changes that each add a migration can merge only in an order the production audit accepts',()=>{
 const repo=mkdtempSync(join(tmpdir(),'migration-order-'));
 try{
  const commit=(branch,from,files)=>{
   git(repo,'checkout','-q','-b',branch,from);
   for(const [path,content] of Object.entries(files)){
    if(content===null)rmSync(join(repo,path));
    else{mkdirSync(dirname(join(repo,path)),{recursive:true});writeFileSync(join(repo,path),content);}
   }
   git(repo,'add','-A');git(repo,'commit','-q','-m',branch);
   return git(repo,'rev-parse','HEAD');
  };
  git(repo,'init','-q','-b','trunk');
  git(repo,'commit','-q','--allow-empty','-m','root');
  // The base pins one historical file as native history in its provenance manifest.
  const native='20260101120000_native.sql',pin={filename:native,version:'20260101120000',name:'native',sha256:digest('select 0;\n'),statementCount:1};
  const provenance=(entries,accounting={})=>JSON.stringify({version:1,native:entries,accounting},null,1)+'\n';
  const base=commit('base','trunk',{'supabase/migrations/20260101000000_first.sql':'select 1;\n','supabase/migrations/20260102060000_second.sql':'select 2;\n',
   ['supabase/migrations/'+native]:'select 0;\n','scripts/migration-provenance.json':provenance([pin]),
   'supabase/migrations/notes.md':'not a migration\n','supabase/migrations/archive/20260109000000_nested.sql':'select 9;\n','README.md':'readme\n'});
  const earlier=commit('earlier',base,{'supabase/migrations/20260102070000_earlier.sql':'select 7;\n'});
  const later=commit('later',base,{'supabase/migrations/20260102080000_later.sql':'select 8;\n'});
  // Only the .sql files directly in the directory count, as for the runner, each with the SHA-256 of its bytes (as the
  // audit hashes them); the manifest is read as committed.
  assert.deepEqual([...migrationFiles(later,repo).keys()],['20260101000000_first.sql',native,'20260102060000_second.sql','20260102080000_later.sql']);
  assert.deepEqual(migrationFiles(earlier,repo).get('20260101000000_first.sql'),digest('select 1;\n'));
  assert.deepEqual(provenanceManifest(later,repo).native,[pin]);
  const unproven='Unproven historical migration; do not replay: 20260102070000_earlier.sql';
  // The later-named change merged first: the check refuses the earlier-named one, alone or merged, until it is renamed.
  assert.equal(checkOrder(repo,later,earlier).status,1);
  assert.deepEqual(checkOrder(repo,later,earlier).errors,[unproven]);
  assert.match(checkOrder(repo,later,earlier).stderr,/rename each new file so that it sorts after the newest migration of /);
  git(repo,'checkout','-q','later');git(repo,'merge','-q','--no-ff','-m','merge earlier','earlier');
  const merged=git(repo,'rev-parse','HEAD');
  assert.deepEqual(checkOrder(repo,later,merged).errors,[unproven]);
  assert.deepEqual([checkOrder(repo,later).status,checkOrder(repo,later).errors],[1,[unproven]],'the head defaults to the checkout');
  assert.deepEqual(checkOrder(join(repo,'supabase'),later,merged).errors,[unproven],'the same from a subdirectory');
  const renamed=commit('renamed',earlier,{'supabase/migrations/20260102070000_earlier.sql':null,'supabase/migrations/20260102090000_earlier.sql':'select 7;\n'});
  assert.deepEqual([checkOrder(repo,later,renamed).status,checkOrder(repo,later,renamed).errors],[0,[]]);
  // The earlier-named change merged first: the later-named one applies after it.
  assert.deepEqual([checkOrder(repo,earlier,later).status,checkOrder(repo,earlier,later).errors],[0,[]]);
  assert.deepEqual([checkOrder(repo,base,earlier).status,checkOrder(repo,base,later).status],[0,0]);
  // A changed migration of the base is refused; a removed one stays historical, as for the audit, unless the provenance
  // manifest pins it as native history: then it is refused, as by the audit.
  const changed=commit('changed',later,{'supabase/migrations/20260102060000_second.sql':'select 22;\n'});
  assert.deepEqual([checkOrder(repo,later,changed).status,checkOrder(repo,later,changed).errors],[1,['Historical migration checksum mismatch: 20260102060000_second.sql']]);
  const removed=commit('removed',later,{'supabase/migrations/20260101000000_first.sql':null});
  assert.deepEqual([checkOrder(repo,later,removed).status,checkOrder(repo,later,removed).errors],[0,[]]);
  const unpinned=commit('unpinned',later,{['supabase/migrations/'+native]:null});
  assert.deepEqual([checkOrder(repo,later,unpinned).status,checkOrder(repo,later,unpinned).errors],[1,['Mapped historical repository file missing: '+native]]);
  assert.match(checkOrder(repo,later,unpinned).stderr,/keep every one pinned in scripts\/migration-provenance\.json/);
  assert.deepEqual([checkOrder(repo,later,later).status,checkOrder(repo,later,later).errors],[0,[]]);
  // The manifest of the base describes the native history, the manifest of the head is what the audit reads after the
  // merge: an entry dropped while its file stays, or one whose version or name changed, is refused; the same entries
  // written differently are not.
  for(const [name,entries,error] of [['dropped',[],'Unproven historical migration; do not replay: '],
   ['reversioned',[{...pin,version:'20260101130000'}],'Historical native migration provenance mismatch: '],
   ['renamed',[{...pin,name:'other'}],'Historical native migration provenance mismatch: ']]){
   const edited=commit('entry-'+name,later,{'scripts/migration-provenance.json':provenance(entries)});
   assert.deepEqual([checkOrder(repo,later,edited).status,checkOrder(repo,later,edited).errors],[1,[error+native]],name);
  }
  const rewritten=commit('rewritten',later,{'scripts/migration-provenance.json':JSON.stringify({accounting:{},native:[pin],version:1})});
  assert.deepEqual([checkOrder(repo,later,rewritten).status,checkOrder(repo,later,rewritten).errors],[0,[]]);
  // A base that cannot be read is refused, never passed; so is a commit whose manifest cannot be read.
  const missing=checkOrder(repo,'origin/trunk','HEAD');
  assert.deepEqual([missing.status,missing.errors],[1,null]);
  assert.match(missing.stderr,/Cannot read the migrations of origin\/trunk/);
  const bare=commit('bare',later,{'scripts/migration-provenance.json':null}),broken=commit('broken',later,{'scripts/migration-provenance.json':'{"native":{}}'});
  const unaccounted=commit('unaccounted',later,{'scripts/migration-provenance.json':JSON.stringify({version:1,native:[pin]})});
  for(const [from,to,reason] of [[bare,later,/^Cannot read the provenance manifest of [0-9a-f]{40}: /],[later,bare,/^Cannot read the provenance manifest of [0-9a-f]{40}: /],
   [later,broken,/^Cannot read the provenance manifest of [0-9a-f]{40}: it has no native entries or no accounting record/],
   [later,unaccounted,/^Cannot read the provenance manifest of [0-9a-f]{40}: it has no native entries or no accounting record/]]){
   const unreadable=checkOrder(repo,from,to);
   assert.deepEqual([unreadable.status,unreadable.errors],[1,null]);
   assert.match(unreadable.stderr,reason);
  }
  for(const refs of [[],[later,earlier,'extra']]){
   const misuse=checkOrder(repo,...refs);
   assert.deepEqual([misuse.status,misuse.errors],[1,null]);
   assert.match(misuse.stderr,/^Usage: node scripts\/check-migration-order\.mjs <base> \[<head>\]/);
  }
 }finally{rmSync(repo,{recursive:true,force:true});}
});
test('ci refuses, before it plans, a commit whose migrations the production audit would refuse once merged',()=>{
 const ci=readFileSync(new URL('../.github/workflows/ci.yml',import.meta.url),'utf8');
 const job=ci.slice(ci.indexOf('\n  plan:\n'),ci.indexOf('\n  regression:\n'));
 const head='      - name: Refuse migrations the production audit would refuse after the merge\n        env:\n'
  +'          DEFAULT_BRANCH: ${{ github.event.repository.default_branch }}\n'
  +'          MERGE_GROUP_BASE: ${{ github.event.merge_group.base_sha }}\n        run: |\n';
 const at=job.indexOf(head),step=job.slice(at+head.length,job.indexOf('\n      - ',at)+1);
 assert.ok(at>0&&at<job.indexOf('run: node scripts/ci/qualify.mjs plan'),'the step runs before the planner');
 const script=step.split('\n').filter(Boolean).map(line=>{assert.match(line,/^ {10}\S/);return line.slice(10);}).join('\n')+'\n';
 assert.match(job,/fetch-depth: 0/);
 assert.doesNotMatch(job,/continue-on-error|if: /);
 assert.match(ci,/\n  gate:\n[\s\S]*?needs: \[plan, /);
 // The step's script, run as ci runs it from the checkout, on a repository where two changes each add a migration.
 const repo=mkdtempSync(join(tmpdir(),'migration-order-ci-'));
 try{
  const commit=(from,path,content)=>{
   git(repo,'checkout','-q','--detach',from);
   mkdirSync(dirname(join(repo,path)),{recursive:true});writeFileSync(join(repo,path),content);
   git(repo,'add','-A');git(repo,'commit','-q','-m',path);
   return git(repo,'rev-parse','HEAD');
  };
  const merge=(onto,change)=>{git(repo,'checkout','-q','--detach',onto);git(repo,'merge','-q','--no-ff','-m','merge',change);return git(repo,'rev-parse','HEAD');};
  git(repo,'init','-q','-b','trunk');
  mkdirSync(join(repo,'scripts'));writeFileSync(join(repo,'scripts/migration-provenance.json'),JSON.stringify({version:1,native:[],accounting:{}}));
  git(repo,'add','-A');git(repo,'commit','-q','-m','root');
  const base=commit('trunk','supabase/migrations/20260102060000_second.sql','select 2;\n');
  const earlier=commit(base,'supabase/migrations/20260102070000_earlier.sql','select 7;\n');
  const later=commit(base,'supabase/migrations/20260102080000_later.sql','select 8;\n');
  const run=(defaultBranch,checkout,mergeGroupBase='')=>{
   git(repo,'update-ref','refs/remotes/origin/trunk',defaultBranch);
   git(repo,'checkout','-q','--detach',checkout);
   const result=spawnSync('bash',['-c',script],{cwd:fileURLToPath(new URL('..',import.meta.url)),encoding:'utf8',
    env:{...gitEnv,GIT_DIR:join(repo,'.git'),PATH:dirname(process.execPath)+':'+process.env.PATH,DEFAULT_BRANCH:'trunk',MERGE_GROUP_BASE:mergeGroupBase}});
   return [result.status,result.stdout+result.stderr];
  };
  const unproven=/"Unproven historical migration; do not replay: 20260102070000_earlier\.sql"/;
  // A pull request is refused once the default branch holds a later-named migration, and accepted before.
  const pull=run(later,merge(later,earlier));
  assert.equal(pull[0],1);assert.match(pull[1],unproven);
  assert.deepEqual([run(base,merge(base,earlier))[0],run(base,merge(base,later))[0]],[0,0]);
  // A merge group is also checked against its parent commit: queued after a group that adds a later-named
  // migration, it is refused although the default branch does not hold that migration yet.
  const laterGroup=merge(base,later),earlierAfterLater=merge(laterGroup,earlier);
  assert.equal(run(base,earlierAfterLater)[0],0,'the default branch alone does not hold the later-named migration');
  const queued=run(base,earlierAfterLater,laterGroup);
  assert.equal(queued[0],1);assert.match(queued[1],unproven);
  const earlierGroup=merge(base,earlier),laterAfterEarlier=merge(earlierGroup,later);
  assert.equal(run(base,laterAfterEarlier,earlierGroup)[0],0);
  // A parent that cannot be read is refused, never passed.
  const unreadable=run(base,laterAfterEarlier,'0'.repeat(40));
  assert.equal(unreadable[0],1);assert.match(unreadable[1],/Cannot read the migrations of 0{40}/);
 }finally{rmSync(repo,{recursive:true,force:true});}
});
// What the order check enforces, said the same way wherever it is described: ci fails a pull request's run once that
// run comes after the conflicting merge, it does not block a merge by itself, and the check is run again right before
// merging. Nothing claims that a merge queue, or the groups queued in it, is covered.
test('every description of the order check says what it enforces and what it does not',()=>{
 for(const path of ['docs/deployment.md','docs/migration-authority.md','docs/developer-orchestrator/general-delivery.md','CLAUDE.md',
  'scripts/check-migration-order.mjs','.github/workflows/ci.yml']){
  const text=readFileSync(new URL('../'+path,import.meta.url),'utf8').replace(/\n[ \t]*(?:\/\/|#)?[ \t]*/g,' ').replace(/\s+/g,' ');
  assert.match(text,/fails (?:a pull request's `?ci`? once that `?ci`? runs after (?:the|a) conflicting merge|ci for a commit whose migrations the audit would refuse once merged)/,path);
  assert.match(text,/does not block a merge by itself/,path);
  assert.match(text,/a pull request's run is not repeated when/,path);
  assert.match(text,/right before merging/i,path);
  assert.doesNotMatch(text,/groups queued before it|refuses? (?:that|its|the) pull request until/i,path);
 }
 // The migration authority document says what the check covers: production emulated from the manifest of the base, the
 // manifest of the head read as after the merge, and how each edit of it is refused.
 const authority=readFileSync(new URL('../docs/migration-authority.md',import.meta.url),'utf8').replace(/\s+/g,' ');
 for(const covered of ['It emulates production from `base`, which the audit accepted: the native history that the provenance manifest of `base` (`scripts/migration-provenance.json` as committed there) describes',
  'The audit then reads the migrations and the manifest of `head`, as it does after the merge.',
  'an entry dropped while its file stays ("Unproven historical migration; do not replay")',
  'a changed migration of `base` other than the accounting file,',
  'or an entry whose version, name or digest changed ("Historical native migration provenance mismatch")',
  'It refuses an accounting record of `head` that no longer matches production\'s ledger row, the accounting file of `head` or the reconciled catalog '
   +'and invariants ("Historical migration checksum mismatch"): a changed recorded checksum, applied time, filename, catalog or invariant (or '
   +'`historicalBytesRecovered`), or an accounting file whose digest is not the one recorded.',
  'A rewrite of the accounting file whose new digest the manifest of `head` records is accepted by both the check and the audit, because the audit '
   +'reconciles it by that manifest.',
  'A commit whose manifest cannot be read is refused.'])
  assert.ok(authority.includes(covered),covered);
});
