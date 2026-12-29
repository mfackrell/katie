import test from 'node:test';
import assert from 'node:assert/strict';
import {sealNativeProductionRuntime,openNativeProductionRuntime} from '../scripts/benchmark/native-runtime-capsule.mjs';
import {encodeDeveloperHandoff,readDeveloperHandoff} from '../scripts/benchmark/developer-dispatch-contract.mjs';
const key='synthetic-native-signing-key-32-characters';
const now=Date.now();
const proof={authorityKind:'ordinary-developer',taskId:'11111111-1111-4111-8111-111111111111',approvalId:'33333333-3333-4333-8333-333333333333',projectId:'44444444-4444-4444-8444-444444444444',accountId:'22222222-2222-4222-8222-222222222222',scopeHash:'b'.repeat(64),contractHash:'a'.repeat(64),baselineSha:'c'.repeat(40),releaseSha:'d'.repeat(40),expiresAt:now+600000};
const secret='synthetic-production-service-credential';
test('production runtime survives authenticated handoff while no plaintext credential enters transport',()=>{
 const productionRuntime=sealNativeProductionRuntime(secret,proof,key,now);
 const body=encodeDeveloperHandoff({...proof,productionRuntime},key,now);
 assert.ok(!body.includes(secret));assert.ok(!Buffer.from(body.match(/:([\w-]+)\./)[1],'base64url').toString().includes(secret));
 const verified=readDeveloperHandoff(body,key,now);
 assert.deepEqual(openNativeProductionRuntime(verified.productionRuntime,verified,key,now),{url:'https://barclcqataqyvifoeyop.supabase.co',serviceRoleKey:secret});
 assert.notEqual(productionRuntime,sealNativeProductionRuntime(secret,proof,key,now));
});
test('capsule rejects wrong key, tampering, expiry and every changed authority field',()=>{
 const sealed=sealNativeProductionRuntime(secret,proof,key,now);
 for(const field of Object.keys(proof)){
  const changed={...proof,[field]:field==='expiresAt'?proof.expiresAt+1:proof[field]+'x'};
  assert.throws(()=>openNativeProductionRuntime(sealed,changed,key,now),/RUNTIME_INVALID/);
 }
 for(const [value,k,time] of [[sealed,key+'x',now],[sealed+'x',key,now],[sealed,key,proof.expiresAt],[sealed,key,now-1800001]])
  assert.throws(()=>openNativeProductionRuntime(value,proof,k,time),/RUNTIME_INVALID/);
 assert.throws(()=>readDeveloperHandoff(encodeDeveloperHandoff({...proof,productionRuntime:sealed},key,now),key+'x',now),/UNAUTHENTICATED/);
});
test('invalid runtime metadata is rejected',()=>{
 assert.throws(()=>readDeveloperHandoff(encodeDeveloperHandoff({...proof,productionRuntime:'https://other.invalid'},key,now),key,now),/INVALID/);
});
