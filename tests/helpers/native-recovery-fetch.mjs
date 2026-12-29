// Test-only transport redirect. Loaded ONLY by the disposable host subprocess;
// never copied into the SDK/application sandbox or imported by production.
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
const endpoint=process.env.KATIE_RECOVERY_FIXTURE_ENDPOINT;
assert.match(endpoint??'',/^http:\/\/127\.0\.0\.1:\d+$/);
const transport=globalThis.fetch;
let adaptiveChild=null;
const redirect=target=>{
 const url=new URL(target);
 assert.ok(['api.openai.com','barclcqataqyvifoeyop.supabase.co'].includes(url.hostname),'Unexpected outbound destination');
 if(process.env.KATIE_TEST_ADAPTIVE_INTERRUPTION==='repair2'&&url.pathname.endsWith('/input_tokens')&&fs.existsSync('app/pilot/added.ts')){
  adaptiveChild?.kill('SIGTERM');throw Error('Synthetic runner interruption after durable repair writes, before admission');
 }
 return endpoint+'/'+(url.hostname==='api.openai.com'?'provider':'database')+url.pathname+url.search;
};
globalThis.fetch=async(input,init)=>transport(redirect(typeof input==='string'||input instanceof URL?input:input.url),init);
// The host asks the provider through node:https, which waits longer for a silent answer than fetch does.
https.request=(target,options,answered)=>http.request(redirect(target),options,answered);

// Observe the real verifier output immediately before normal host cleanup.
// No verifier result is replaced and cleanup still executes synchronously.
import fs from 'node:fs';
import {join,basename} from 'node:path';
import {syncBuiltinESMExports} from 'node:module';
const remove=fs.rmSync;
fs.rmSync=function(path,options){
 // The complete suite at the end of a run opens no page, and before it the host removes what the page showed.
 try{if(typeof path==='string'&&(basename(path).startsWith('katie-trusted-gateway-')||basename(path)==='project-acceptance.json')){
  const source=basename(path)==='project-acceptance.json'?path:join(path,'project-acceptance.json');
  if(fs.existsSync(source)){
   const bytes=fs.readFileSync(source);assert.ok(bytes.length<64000);
   fs.writeFileSync(join(process.env.RUNNER_TEMP,'qualification-browser-acceptance.json'),bytes);
  }
 }
 }finally{remove.call(this,path,options);}
};
// Keep the final verifier error in this synthetic fixture: the production bounded
// diagnostic may begin before the end of a verbose build log. Observe only;
// preserve the real subprocess, exit status, verifier and cleanup unchanged.
import childProcess from 'node:child_process';
const spawn=childProcess.spawn;
childProcess.spawn=function(command,args,options){
 const child=spawn.call(this,command,args,options);
 if(command==='bwrap')adaptiveChild=child;
 if(process.env.KATIE_TEST_ADAPTIVE_INTERRUPTION==='verification3'&&args?.[0]===join(process.env.RUNNER_TEMP,'project-tools','project-ci.mjs')){
  const d=JSON.parse(fs.readFileSync(process.env.KATIE_NATIVE_EVIDENCE_FILE+'.diagnostics.json'));
  if(d.wipCheckpoint?.lastCompleted?.adaptiveRepair?.iteration===3)child.kill('SIGTERM');
 }
 if(args?.[0]===join(process.env.RUNNER_TEMP,'project-tools','project-ci.mjs')){
  // The adequate lifecycle failed in one of 173 historical test files,
  // but a tail-only receipt omitted its name and assertion. Preserve the
  // bounded full transcript on failures in this synthetic-only fixture.
  let tail='',transcript='',truncated=false;
  const limit=2*1024*1024;
  for(const stream of [child.stdout,child.stderr])stream?.on('data',chunk=>{
   const value=chunk.toString();
   tail=(tail+value).slice(-8000);
   if(transcript.length+value.length>limit)truncated=true;
   transcript+=(value.slice(0,Math.max(0,limit-transcript.length)));
  });
  child.once('close',(code,signal)=>{
   fs.writeFileSync(join(process.env.RUNNER_TEMP,'qualification-verifier-tail.json'),JSON.stringify({code,signal,tail,...(code!==0||signal?{transcript,truncated}:{})}));
  });
 }
 return child;
};
syncBuiltinESMExports();
