import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';

test('retained invalid specification creates one bounded correction without changing source, charges or authority',{timeout:240000},async()=>{
 const env={...process.env,KATIE_TEST_PG_PORT:process.env.KATIE_TEST_PG_PORT||'55549',KATIE_TEST_COMPLETION_CONTROLS:'1',KATIE_TEST_AMENDMENT_SUCCESSOR:'1',KATIE_TEST_CAPACITY_RENEWAL:'1',KATIE_TEST_LIFECYCLE_AUTHORIZATION:'1',KATIE_TEST_ORDINARY_AUTHORITY:'1',KATIE_TEST_PROJECT_ORGANIZATION:'1',KATIE_TEST_DIRECT_PROJECT_COMMISSIONING:'1',KATIE_TEST_SPECIFICATION_EXECUTION_OWNER:'1',KATIE_TEST_SPECIFICATION_SHARED_CAPACITY:'1',KATIE_TEST_REJECTED_SPECIFICATION_CHECKPOINT:'1',KATIE_TEST_DETERMINISTIC_SPECIFICATION_COMMISSIONING:'1',KATIE_TEST_MANAGED_SPECIFICATION_REVIEW:'1'};
 delete env.NODE_TEST_CONTEXT;delete env.KATIE_TEST_DIRECT_PROJECT_COMPLETION;
 const result=await new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,['--test','tests/benchmark-renewal-postgres.test.mjs'],{env,stdio:['ignore','pipe','pipe']});
  let output='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);
  child.on('error',reject);child.on('close',code=>resolve({code,output}));
 });
 assert.equal(result.code,0,result.output);
 assert.match(result.output,/RETAINED_REJECTED_SPECIFICATION_PASS/);
 assert.match(result.output,/DETERMINISTIC_SPECIFICATION_COMMISSIONING_PASS/);
 assert.match(result.output,/MANAGED_SPECIFICATION_REVIEW_PASS/);
 assert.match(result.output,/SPECIFICATION_CORRECTION_COMMISSIONING_PASS/);
 assert.match(result.output,/BLOCKED_SPECIFICATION_CLOCK_PASS/);
 assert.match(result.output,/COMPLETED_SPECIFICATION_HANDOFF_PASS/);
 assert.match(result.output,/INITIAL_DEVELOPMENT_SCOPE_PASS/);
 assert.match(result.output,/APPROVED_MANAGEMENT_RETRY_PASS/);
 assert.match(result.output,/RETAINED_PACKAGE_COMMISSIONING_PASS/);
 assert.match(result.output,/ORDINARY_NATIVE_DISPATCH_WAIT_PASS/);
 if(process.env.KATIE_TEST_NATIVE_PACKAGE_RESOURCES==='1'){assert.match(result.output,/PACKAGE_NATIVE_RESOURCES_PASS/);assert.match(result.output,/RETAINED_NATIVE_RESOURCE_FLOOR_PASS/);assert.match(result.output,/RETAINED_NATIVE_RESOURCE_OWNER_RESUME_PASS/);assert.match(result.output,/RETAINED_NATIVE_RESOURCE_WATCHDOG_PASS/);assert.match(result.output,/ORDINARY_MANAGEMENT_ARCHIVE_PASS/);}
 console.log(result.output.split('\n').filter(line=>/RETAINED_REJECTED_SPECIFICATION_PASS|DETERMINISTIC_SPECIFICATION_COMMISSIONING_PASS|MANAGED_SPECIFICATION_REVIEW_PASS|SPECIFICATION_CORRECTION_COMMISSIONING_PASS|BLOCKED_SPECIFICATION_CLOCK_PASS|COMPLETED_SPECIFICATION_HANDOFF_PASS|INITIAL_DEVELOPMENT_SCOPE_PASS|APPROVED_MANAGEMENT_RETRY_PASS|RETAINED_PACKAGE_COMMISSIONING_PASS|ORDINARY_NATIVE_DISPATCH_WAIT_PASS|PACKAGE_NATIVE_RESOURCES_PASS|ORDINARY_MANAGEMENT_ARCHIVE_PASS|RETAINED_NATIVE_RESOURCE_FLOOR_PASS|RETAINED_NATIVE_RESOURCE_OWNER_RESUME_PASS|RETAINED_NATIVE_RESOURCE_WATCHDOG_PASS/.test(line)).join('\n'));
});
