import test from 'node:test';
import assert from 'node:assert/strict';
import {modules} from './helpers/load-project-modules.mjs';

test('project test modules share Node JSON identity without weakening accounting validation', t => {
  let network=0;
  t.mock.method(globalThis,'fetch',async()=>{network++;throw Error('Module import must not access the network');});
  const load=modules();
  // The hosted owner-renewal fixture reaches this real module through the
  // registry. Its default maintainer hashes ordinary imported JSON at load.
  const learning=load('@/lib/models/capability-learning');
  assert.equal(typeof learning.createCapabilityLearningMaintainer,'function');
  const estimate=load('@/lib/standalone-accounting/estimate');
  assert.equal(estimate.canonicalJson({value:[true,null,2],name:'fixture'}),'{"name":"fixture","value":[true,null,2]}');
  assert.equal(estimate,load('@/lib/standalone-accounting/estimate'),'the same loader retains its module cache');
  for(const value of [undefined,NaN,Infinity,{value:undefined},new Date(),new Map(),Object.create({value:1})]) {
    assert.throws(()=>estimate.canonicalJson(value),/Prepared request must contain only finite JSON values/);
  }
  assert.equal(network,0);
});

test('project test loader keeps explicit dependency overrides and separate module exports', () => {
  const scope=()=>({kind:'controlled-test-scope'});
  const load=modules({'@/lib/standalone-accounting/context':{getAccountingScope:scope}});
  assert.equal(load('@/lib/standalone-accounting/context').getAccountingScope,scope);
  const estimate=load('@/lib/standalone-accounting/estimate');
  const fresh=modules()('@/lib/standalone-accounting/estimate');
  assert.notEqual(estimate,fresh,'a new loader must retain independent module-local state');
  assert.equal(fresh.canonicalJson({finite:true}),'{"finite":true}');
});
