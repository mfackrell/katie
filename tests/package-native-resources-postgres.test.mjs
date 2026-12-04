import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';

test('ordinary native package capacity resumes the same paid attempt under its leased manager',{timeout:240000},async()=>{
 const env={...process.env,KATIE_TEST_PG_PORT:process.env.KATIE_TEST_PG_PORT||'55553',KATIE_TEST_NATIVE_PACKAGE_RESOURCES:'1'};
 delete env.NODE_TEST_CONTEXT;
 const result=await new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,['--test','tests/retained-rejected-specification-postgres.test.mjs'],{env,stdio:['ignore','pipe','pipe']});
  let output='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);
  child.on('error',reject);child.on('close',code=>resolve({code,output}));
 });
 assert.equal(result.code,0,result.output);
 assert.match(result.output,/PACKAGE_NATIVE_RESOURCES_PASS/);assert.match(result.output,/RETAINED_NATIVE_RESOURCE_FLOOR_PASS/);assert.match(result.output,/RETAINED_NATIVE_RESOURCE_OWNER_RESUME_PASS/);assert.match(result.output,/RETAINED_NATIVE_RESOURCE_WATCHDOG_PASS/);
 assert.match(result.output,/ORDINARY_MANAGEMENT_ARCHIVE_PASS/);
 console.log(result.output.split('\n').filter(line=>/PACKAGE_NATIVE_RESOURCES_PASS|ORDINARY_MANAGEMENT_ARCHIVE_PASS|RETAINED_NATIVE_RESOURCE_FLOOR_PASS|RETAINED_NATIVE_RESOURCE_OWNER_RESUME_PASS|RETAINED_NATIVE_RESOURCE_WATCHDOG_PASS/.test(line)).join('\n'));
});
