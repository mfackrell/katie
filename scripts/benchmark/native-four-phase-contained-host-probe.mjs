// True contained four-phase SDK qualification with a separate trusted Unix
// socket gateway. All responses are synthetic and cannot incur model charges.
import {createNativeHttpBridge} from './native-http-bridge.mjs';
import {sharedNativeContainerArgs} from './shared-native-container.mjs';
import {assertTrustedBoundary,protectedNativeMounts} from './native-trust-boundary.mjs';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
const root=mkdtempSync(join(tmpdir(),'four-phase-contained-'));
const workRoot=join(root,'workspaces'),socketdir=join(root,'socket'),socket=join(socketdir,'gateway.sock');
mkdirSync(workRoot);mkdirSync(socketdir);
execFileSync('git',['init','-q',workRoot]);mkdirSync(join(workRoot,'node_modules'));
const phases=['implementation','review','repair','final-review'];
let phase=null,forwarded=0;
const reservations=[],receipts=[];
const db={rpc:async(name,args)=>{
 if(name==='developer_gateway_execution_live')return {data:true,error:null};
 if(name==='developer_native_reserve'){
  reservations.push(args);
  return {data:'synthetic-operation-'+reservations.length,error:null};
 }
 throw Error('UNEXPECTED_RPC_'+name);
}};
const server=createNativeHttpBridge({
 db,grantToken:'synthetic-'+('z'.repeat(60)),developerProjectId:'synthetic-project',
 executionEpoch:1,providerNamespace:'synthetic',upperTokens:100,
 clientToken:'contained-fixture-token',recordReceipt:async r=>receipts.push(r),
 upstream:Object.assign(async request=>{
  forwarded++;
  assert.equal(phases[(forwarded-1)%4],phase,'unexpected SDK retry or continuation');
  const verdict=phase==='review'?'CHANGES_REQUESTED: synthetic defect':
   phase==='final-review'?'PASS: synthetic repair verified':'DONE';
  const item={id:'msg_'+forwarded,type:'message',role:'assistant',status:'completed',
   content:[{type:'output_text',text:verdict,annotations:[]}]};
  const response={id:'synthetic-response-'+forwarded,object:'response',created_at:1,
   model:request.model,status:'completed',output:[item],
   usage:{input_tokens:3,output_tokens:2,total_tokens:5}};
  const events=[
   ['response.created',{type:'response.created',response:{...response,status:'in_progress',output:[]}}],
   ['response.output_item.added',{type:'response.output_item.added',output_index:0,item}],
   ['response.output_item.done',{type:'response.output_item.done',output_index:0,item}],
   ['response.completed',{type:'response.completed',response}]
  ];
  return {providerRequestId:response.id,actualTokens:5,contentType:'text/event-stream',
   body:events.map(([event,data])=>'event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n').join('')+'data: [DONE]\n\n'};
 },{nonbillableFixture:true})
});
try{
 await new Promise(resolve=>server.listen(socket,resolve));
 for(const next of phases){
  phase=next;
  const reviewing=phase==='review'||phase==='final-review';
  const command='socat TCP-LISTEN:43181,bind=127.0.0.1,reuseaddr,fork UNIX-CONNECT:/gateway/gateway.sock & proxy=$!; trap "kill $proxy 2>/dev/null || :" EXIT; node /app/scripts/benchmark/native-four-phase-contained-client.mjs';
  const args=sharedNativeContainerArgs({
   workspace:workRoot,socketDir:socketdir,arm:'full',phase,command,
   readOnly:reviewing,
   extraMounts:[...protectedNativeMounts(assertTrustedBoundary(workRoot)),
    '--ro-bind',process.cwd(),'/app'],
   extraEnv:['--setenv','KATIE_NATIVE_MODEL','synthetic']
  });
  // The shared launcher runs from /work. Test code is in trusted /app.
  const child=spawn('bwrap',args,{env:{PATH:process.env.PATH||''}});
  let output='',errors='';
  child.stdout.on('data',x=>output+=x);
  child.stderr.on('data',x=>errors+=x);
  const code=await new Promise((resolve,reject)=>{
   child.once('error',reject);
   child.once('close',resolve);
  });
  assert.equal(code,0,phase+':'+errors+'\n'+output);
  assert.match(output,new RegExp('CONTAINED_PHASE_PASS='+phase));
 }
 assert.equal(forwarded,4);
 assert.equal(reservations.length,4,'unmetered native phase');
 assert.equal(receipts.length,4,'unreconciled native phase');
 assert.equal(new Set(reservations.map(x=>x.p_request_key)).size,4);
 assert.equal(receipts.reduce((n,x)=>n+x.actualTokens,0),20);
 console.log('NATIVE_CONTAINED_PHASES_PASS');
}finally{
 await new Promise(resolve=>server.close(resolve));
 rmSync(root,{recursive:true,force:true});
}
