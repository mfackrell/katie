import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';

test('native claim waits for genuine SMART commissioning without starving other work',{timeout:480000},async()=>{
 const env={...process.env,KATIE_TEST_UNCOMMISSIONED_SMART_CLAIM:'1',
  KATIE_TEST_PG_PORT:process.env.KATIE_TEST_PG_PORT||'55493',
  KATIE_TEST_COMPLETION_CONTROLS:'1',KATIE_TEST_AMENDMENT_SUCCESSOR:'1',
  KATIE_TEST_CAPACITY_RENEWAL:'1',KATIE_TEST_LIFECYCLE_AUTHORIZATION:'1',
  KATIE_TEST_ORDINARY_AUTHORITY:'1',KATIE_TEST_PROJECT_ORGANIZATION:'1',
  KATIE_TEST_MISSION79_RETRY:'1',KATIE_TEST_MISSION79_WATCHDOG:'1',
  KATIE_TEST_MISSION80_CONTINUATION:'1',KATIE_TEST_MISSION80_WATCHDOG:'1',
  KATIE_TEST_MISSION82_INDEPENDENT:'1',KATIE_TEST_ORIGINAL_BOUNDED_RECOVERY:'1',
  KATIE_TEST_CONTEXT_90_RETEST:'1',KATIE_TEST_FOLLOWUP_M95:'1',
  KATIE_TEST_CODING_CAPACITY:'1',KATIE_TEST_SINGLE_PACKAGE_CONTINUATION:'1',TZ:'UTC',PGTZ:'UTC'
 };
 delete env.NODE_TEST_CONTEXT;
 const result=await new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,['--test','tests/blocked-owner-committed-concurrency.test.mjs'],{env,stdio:['ignore','pipe','pipe']});
  let output='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);
  child.on('error',reject);child.on('close',code=>resolve({code,output}));
 });
 assert.equal(result.code,0,result.output);
 for(const marker of ['UNCOMMISSIONED_SMART_CLAIM_NATIVE_PASS','UNSTARTED_RESEARCH_MANAGEMENT_RESUME_NATIVE_PASS','BOUND_READONLY_SMART_CONTEXT_NATIVE_PASS','MANAGEMENT_CONTEXT_SAME_ASSIGNMENT_RESUME_NATIVE_PASS',
  'SINGLE_PACKAGE_CONSUMED_LIFECYCLE_NATIVE_PASS','SINGLE_PACKAGE_ACTUAL_FINAL_ASSESSMENT_NATIVE_PASS',
  'DIRECT_PACKAGE_ACTUAL_FINAL_CLOSURE_NATIVE_PASS','DIRECT_PACKAGE_REVISED_FINAL_CLOSURE_NATIVE_PASS']){
  assert.ok(result.output.includes(marker),marker+' must execute on the effective claim schema');
 }
 console.log(result.output);
});
