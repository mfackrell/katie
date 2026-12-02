import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';

test('pending original owner renewal preserves history and executes only the fifth same-package correction after verified child delivery',{timeout:480000},async()=>{
 const env={...process.env,KATIE_TEST_ACCEPTED_VISUAL_CORRECTION:'1'};delete env.NODE_TEST_CONTEXT;
 const result=await new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,['--test','tests/coding-capacity-native-postgres.test.mjs'],{env,stdio:['ignore','pipe','pipe']});
  let output='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);child.on('error',reject);child.on('close',code=>resolve({code,output}));
 });
 assert.equal(result.code,0,result.output);
 for(const marker of ['ACCEPTED_VISUAL_PENDING_OWNER_NATIVE_PASS','ACCEPTED_VISUAL_FIFTH_DISPATCH_NATIVE_PASS','ACCEPTED_VISUAL_CORRECTED_DELIVERY_NATIVE_PASS']){
  assert.match(result.output,new RegExp(marker));console.log(marker);
 }
});
