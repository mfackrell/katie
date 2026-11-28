import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';

test('ordinary direct director commissioning preserves native admission and complex delegated projects',{timeout:240000},async()=>{
 const env={...process.env,KATIE_TEST_PG_PORT:process.env.KATIE_TEST_PG_PORT||'55491',KATIE_TEST_COMPLETION_CONTROLS:'1',KATIE_TEST_AMENDMENT_SUCCESSOR:'1',KATIE_TEST_CAPACITY_RENEWAL:'1',KATIE_TEST_LIFECYCLE_AUTHORIZATION:'1',KATIE_TEST_ORDINARY_AUTHORITY:'1',KATIE_TEST_PROJECT_ORGANIZATION:'1',KATIE_TEST_DIRECT_PROJECT_COMMISSIONING:'1',KATIE_TEST_DIRECT_PROJECT_COMPLETION:'1'};
 delete env.NODE_TEST_CONTEXT;
 const result=await new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,['--test','tests/benchmark-renewal-postgres.test.mjs'],{env,stdio:['ignore','pipe','pipe']});
  let output='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);
  child.on('error',reject);child.on('close',code=>resolve({code,output}));
 });
 assert.equal(result.code,0,result.output);
 assert.match(result.output,/PROJECT_ORGANIZATION_NATIVE_DELEGATION_PASS/);
 assert.match(result.output,/DIRECT_PROJECT_COMMISSIONING_NATIVE_PASS/);
 assert.match(result.output,/DIRECT_PROJECT_REAL_ASSESSMENT_READY_PASS/);
 console.log(result.output.split('\n').filter(line=>/DIRECT_PROJECT_COMMISSIONING_NATIVE_PASS|PROJECT_ORGANIZATION_NATIVE_DELEGATION_PASS/.test(line)).join('\n'));
});
