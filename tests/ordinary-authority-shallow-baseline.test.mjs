import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {assertOrdinaryAuthority} from './helpers/assert-ordinary-authority.mjs';
import {accessibleNativeFixtureBaseline} from './helpers/native-accessible-fixture-baseline.mjs';
const declared='0015bcdb8ac9ad94b7c74d1a4cd76737903b1319';
test('SQL-only lifecycle setup works in a real shallow checkout while native source still requires its actual tree',async()=>{
 const root=mkdtempSync(join(tmpdir(),'ordinary-shallow-')),source=join(root,'source'),checkout=join(root,'checkout'),previousCwd=process.cwd(),previousHost=process.env.KATIE_TEST_ORDINARY_HOST;
 const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:'pipe'}).trim();
 try{
  mkdirSync(source);git(source,'init','-q');mkdirSync(join(source,'components'));mkdirSync(join(source,'app/pilot'),{recursive:true});
  writeFileSync(join(source,'components/application-shell.tsx'),'Historical controlled shell');writeFileSync(join(source,'app/pilot/page.tsx'),'Frozen controlled application');git(source,'add','.');git(source,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','Historical controlled source');const old=git(source,'rev-parse','HEAD');
  writeFileSync(join(source,'later.txt'),'Current checkout');git(source,'add','.');git(source,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','Later shallow tip');const tip=git(source,'rev-parse','HEAD');
  git(root,'clone','-q','--depth','1',pathToFileURL(source).href,checkout);assert.equal(git(checkout,'rev-parse','--is-shallow-repository'),'true');assert.throws(()=>git(checkout,'cat-file','-e',old+'^{tree}'));assert.throws(()=>git(checkout,'cat-file','-e',declared+'^{tree}'));
  process.chdir(checkout);delete process.env.KATIE_TEST_ORDINARY_HOST;
  // Execute the real ordinary fixture through its pre-approval baseline bind.
  // SQL transport stops at this boundary; the full PostgreSQL CI suite covers
  // authorization, caps and execution. No synthetic source receipt is created.
  const stop=Error('STOP_BEFORE_SCOPE_APPROVAL'),bound=[];let approvals=0;
  const db={query:async(sql,args=[])=>{
   if(sql.includes('developer_initial_snapshot'))throw Error('TASK4A_REQUIRES_CONTINUATION_BOUND_NATIVE_AUTHORITY');
   if(sql.includes('control_work_project'))approvals++;
   if(sql.startsWith("update work_projects set status='awaiting_approval'")){bound.push(args[2]);throw stop;}
   return{rows:[{id:'11111111-1111-4111-8111-111111111111',team:[],p:{}}]};
  }};
  await assert.rejects(assertOrdinaryAuthority(db,db,{schemaReady:true,initialLifecycle:async()=>assert.fail('Boundary must stop before continuation')}),error=>error===stop);
  assert.deepEqual(bound,[declared]);assert.equal(approvals,0);
  await assert.rejects(assertOrdinaryAuthority(db,db,{schemaReady:true,nativeSource:true,initialLifecycle:async()=>{}}),/failed to unpack tree/);
  process.env.KATIE_TEST_ORDINARY_HOST='1';await assert.rejects(assertOrdinaryAuthority(db,db,{schemaReady:true}),/failed to unpack tree/);assert.deepEqual(bound,[declared]);assert.equal(approvals,0);
  delete process.env.KATIE_TEST_ORDINARY_HOST;
  // No missing-tree fallback: after the explicitly fetched actual source is
  // available, the same helper creates a real descendant of exactly that tree.
  assert.throws(()=>accessibleNativeFixtureBaseline(old,checkout),/failed to unpack tree/);git(checkout,'fetch','-q','origin',old);
  const accessible=accessibleNativeFixtureBaseline(old,checkout);assert.equal(git(checkout,'rev-parse',accessible+'^'),old);assert.equal(git(checkout,'diff','--name-only',old,accessible),'components/application-shell.tsx');assert.equal(git(checkout,'show',accessible+':app/pilot/page.tsx'),'Frozen controlled application');assert.equal(git(checkout,'rev-parse','HEAD'),tip);assert.equal(git(checkout,'status','--porcelain'),'');
 }finally{process.chdir(previousCwd);if(previousHost===undefined)delete process.env.KATIE_TEST_ORDINARY_HOST;else process.env.KATIE_TEST_ORDINARY_HOST=previousHost;rmSync(root,{recursive:true,force:true});}
});
