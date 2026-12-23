import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { randomUUID, webcrypto } from 'node:crypto';
const native=createRequire(import.meta.url);
function modules(overrides={}){
 for(const [key,value] of Object.entries(overrides))if(key.startsWith('@/'))overrides[resolve(key.slice(2))]=value;
 const cache=new Map();
 const load=name=>{
  if(name in overrides)return overrides[name];
  if(!name.startsWith('@/')&&!name.startsWith('/')&&!name.startsWith('.'))return native(name);
  let path=name.startsWith('@/')?resolve(name.slice(2)):resolve(name);
  if(path.endsWith('.mjs'))return native(path);
  if(!path.endsWith('.ts'))path=existsSync(path+'.ts')?path+'.ts':resolve(path,'index.ts');
  if(cache.has(path))return cache.get(path);
  const exports={};cache.set(path,exports);
  const code=ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
  vm.runInNewContext(code,{exports,require:n=>n.startsWith('.')?load(resolve(dirname(path),n)):load(n),process,Buffer,Date,JSON,console,Set,Map,URL,URLSearchParams,TextEncoder,TextDecoder,Request,Response,Headers,ReadableStream,AbortController,AbortSignal,File,Blob,fetch,crypto:webcrypto,setTimeout,clearTimeout,setInterval,clearInterval},{filename:path});
  return exports;
 };
 return load;
}

const SOURCE='const API_KEY="sk-proj-abcdefghijklmnop";\nexport const value = 42;';
/** GitHub with these files; answers are what the chooser returns, round by round. */
function repositoryFixture({files={'lib/core.ts':SOURCE},mode='100644',answers=[{paths:['lib/core.ts']}],truncated=false,failing=[]}={}){
 const reads=[],questions=[],options=[];let ref;
 const blobs=Object.entries({...files,'.env.production':'SECRET=1'});
 class GitHub {
  constructor(given){options.push(given);}
  repos={get:async()=>({data:{default_branch:'main'}}),getCommit:async args=>{ref=args.ref;return{data:{sha:'a'.repeat(40),commit:{tree:{sha:'tree'}}}};}};
  git={getTree:async args=>{reads.push(args);return{data:{truncated,tree:blobs.map(([path,text],index)=>({path,sha:'blob'+index,type:'blob',mode:path==='.env.production'?'100644':mode,size:text.length}))}};},
   getBlob:async args=>{reads.push(args);const [path,text]=blobs[Number(args.file_sha.slice(4))];if(failing.includes(path))throw Error('Blob unavailable');return{data:{encoding:'base64',content:Buffer.from(text).toString('base64')}};}};
  actions={listWorkflowRunsForRepo:async args=>{reads.push(args);return{data:{workflow_runs:[{id:1,head_sha:'a'.repeat(40),status:'completed',conclusion:'success'}]}};}};
 }
 const db={from:table=>({select:()=>({eq:(key,value)=>({maybeSingle:async()=>({data:{repository_full_name:'owner/repo'}})})})})};
 const api=modules({'@octokit/rest':{Octokit:GitHub},'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db}})('@/lib/missions/inspection');
 const choose=async input=>{const question=JSON.parse(input);questions.push(question);assert.doesNotMatch(input,/\.env\.production/);const answer=answers[questions.length-1];if(answer instanceof Error)throw answer;return JSON.stringify(answer);};
 return{api,reads,questions,options,ref:()=>ref,blobReads:()=>reads.filter(x=>x.file_sha).length,
  run:(allowance,rounds)=>api.repositoryInspection({repository_id:'bound-repo'},'Inspect implementation',choose,allowance,rounds),
  read:request=>api.readRepositorySource({repositoryId:'bound-repo',assignment:'Inspect implementation',choose,allowance:20000,questionLimit:48000,maxFiles:6,rounds:2,...request})};
}
const withToken=run=>async()=>{const old=process.env.GITHUB_TOKEN;process.env.GITHUB_TOKEN='fixture-only';try{await run();}finally{if(old===undefined)delete process.env.GITHUB_TOKEN;else process.env.GITHUB_TOKEN=old;}};
test('repository inspection pins source, reads only selected regular blobs, redacts keys and records actual CI provenance',async()=>{
 const old=process.env.GITHUB_TOKEN;process.env.GITHUB_TOKEN='fixture-only';try{
  const f=repositoryFixture(),r=await f.run();assert.equal(r.sha,'a'.repeat(40));assert.equal(f.ref(),'main');
  assert.equal(r.files[0].blobSha,'blob0');assert.match(r.files[0].excerpt,/2: export const value = 42/);assert.doesNotMatch(r.files[0].excerpt,/sk-proj/);
  assert.equal(r.checks[0].headSha,r.sha);assert.equal(f.reads.at(-1).head_sha,r.sha);assert.match(r.limitations.join(' '),/No commands, writes/);
  assert.ok(r.files[0].url.includes('/blob/'+r.sha+'/lib/core.ts'));
 }finally{if(old===undefined)delete process.env.GITHUB_TOKEN;else process.env.GITHUB_TOKEN=old;}
});
test('inspection rejects secret paths, traversal, invented paths and symlinks before blob access',async()=>{
 const old=process.env.GITHUB_TOKEN;process.env.GITHUB_TOKEN='fixture-only';try{
  const f=repositoryFixture({answers:[{paths:['.env.production']}]});await assert.rejects(f.run(),/outside the pinned/);assert.equal(f.reads.some(x=>x.file_sha),false);
  const link=repositoryFixture({mode:'120000'});await assert.rejects(link.run(),/regular/);assert.equal(link.reads.some(x=>x.file_sha),false);
  for(const path of ['../file.ts','.env','config/credentials.json','config/private_key.ts','id.pem'])assert.equal(f.api.inspectablePath(path),false);
 }finally{if(old===undefined)delete process.env.GITHUB_TOKEN;else process.env.GITHUB_TOKEN=old;}
});
test('operational evidence is constrained to the bound Executive actor and conversation',async()=>{
 const filters=[];
 const rows={executive_delegations:[{id:'d',mission_id:'m',actor_id:'owner',chat_id:'conversation'}],agent_missions:[{id:'m',status:'running',detail:'CLIENT_SECRET = \"opaque-workflow-secret\"; sk-proj-abcdefghijklmnop '+'.'.repeat(13000)}],mission_assignments:[{id:'j',mission_id:'m'}]};
 const db={from:table=>{const q={select:()=>q,eq:(k,v)=>{filters.push([table,k,v]);return q;},in:(k,v)=>{filters.push([table,k,Array.from(v)]);return q;},order:()=>q,limit:()=>q,returns:async()=>({data:rows[table]}),maybeSingle:async()=>({data:rows[table][0]}),then:resolve=>Promise.resolve({data:rows[table]}).then(resolve)};return q;}};
 const api=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db}})('@/lib/missions/inspection');
 const evidence=await api.workflowInspection({id:'m',objective:'Audit operational workflow traces'});
 assert.doesNotMatch(JSON.stringify(evidence),/sk-proj|opaque-workflow-secret/);assert.ok(JSON.stringify(evidence).length<12000);
 assert.equal(evidence.actorId,'owner');assert.equal(evidence.chatId,'conversation');
 assert.ok(filters.some(x=>x[0]==='executive_delegations'&&x[1]==='actor_id'&&x[2]==='owner'));
 assert.ok(filters.some(x=>x[0]==='executive_delegations'&&x[1]==='chat_id'&&x[2]==='conversation'));
 assert.ok(filters.filter(x=>x[1]==='mission_id'&&Array.isArray(x[2])).every(x=>x[2].join(',')==='m'));
 assert.equal(await api.workflowInspection({id:'m',objective:'Write a letter'}),null);
});

test('generic credentials are scrubbed from code, JSON and raw Authorization headers',()=>{
 const {api}=repositoryFixture();
 const source='const AUTH_TOKEN = "opaque-token-123"; const CLIENT_SECRET = "opaque-secret-456"; '+
  '{"token":"opaque-json-789","apiKey":"opaque-key-123","refresh_token":"opaque-refresh-456"}\nAuthorization: Bearer opaque-bearer-789';
 const clean=api.redactInspection(source);
 for(const secret of ['opaque-token-123','opaque-secret-456','opaque-json-789','opaque-key-123','opaque-refresh-456','opaque-bearer-789'])assert.equal(clean.includes(secret),false,secret);
});

test('redaction preserves TypeScript primitive annotations instead of inventing syntax defects',()=>{
 const {api}=repositoryFixture();
 const source='export function signature(payload: string, secret: string): string {\n const token: string = "runtime-placeholder";\n return payload;\n}';
 assert.equal(api.redactInspection(source),source.replace('runtime-placeholder','[REDACTED]'));
 const redacted=api.redactInspection('const token = "opaque-value";');
 assert.equal(redacted,'const token = "[REDACTED]";');
});

test('a file far down a large repository can be chosen, and a path that does not exist is reported instead of failing the work',withToken(async()=>{
 const files=Object.fromEntries([...Array.from({length:900},(_,i)=>[`app/filler/part-${String(i).padStart(4,'0')}.ts`,'export {};']),['lib/zone/last.ts','export const last = true;\n']]);
 const f=repositoryFixture({files,answers:[{paths:['./lib/zone/last.ts','lib/zone/invented.ts','lib/zone/last.ts'],find:['last']}]}),r=await f.run();
 assert.match(f.questions[0].files['lib/zone/'],/last\.ts/,'the list reaches the end of the alphabet');
 assert.ok(JSON.stringify(f.questions[0]).length<48000);
 assert.deepEqual(Array.from(r.files,file=>file.path),['lib/zone/last.ts']);assert.equal(f.blobReads(),1);
 assert.match(r.limitations.join(' '),/do not exist among the readable files of this commit: lib\/zone\/invented\.ts\./);
 assert.equal(r.layout['app/filler/'],900);assert.equal(r.layout['lib/zone/'],'last.ts');
}));
test('excerpts of several files stay within their common room, and a small file leaves its share to a long one',withToken(async()=>{
 const long=Array.from({length:3000},(_,i)=>`const line${i} = "${'q'.repeat(20)}";`).join('\n');
 const f=repositoryFixture({files:{'lib/long.ts':long,'lib/short.ts':'export const short = 1;'},answers:[{paths:['lib/long.ts','lib/short.ts'],find:['line2500']}]}),r=await f.run(10000);
 const [first,second]=r.files,inside=text=>JSON.stringify(text).length-2;
 assert.equal(second.truncated,false);assert.equal(first.truncated,true);assert.equal(first.totalLines,3000);
 assert.ok(inside(first.excerpt)+inside(second.excerpt)<=10000);assert.ok(inside(first.excerpt)>9000,'the long file gets the rest');
 assert.match(first.excerpt,/^2501: const line2500/m,'the wanted word is shown wherever it stands');
}));
test('a second choice follows with the first excerpts at hand and adds files and words',withToken(async()=>{
 const files={'lib/a.ts':"import {b} from './b';\nexport const a = b;",'lib/b.ts':'export const b = 2;','lib/c.ts':'export const c = 3;'};
 const f=repositoryFixture({files,answers:[{paths:['lib/a.ts']},{paths:['lib/a.ts','lib/b.ts'],find:['b = 2']}]}),r=await f.run(18000,2);
 assert.equal('alreadyRead' in f.questions[0],false);assert.match(f.questions[1].alreadyRead[0].excerpt,/import \{b\}/);
 assert.deepEqual(Array.from(r.files,file=>file.path),['lib/a.ts','lib/b.ts']);assert.equal(f.blobReads(),2,'a file is fetched once');
 const once=repositoryFixture({files,answers:[{paths:['lib/a.ts']}]});await once.run();assert.equal(once.questions.length,1,'one round is the default');
 const failed=repositoryFixture({files,answers:[{paths:['lib/a.ts']},Error('provider down')]}),kept=await failed.run(18000,2);
 assert.deepEqual(Array.from(kept.files,file=>file.path),['lib/a.ts'],'the first choice stands when no second one comes');
 const late=repositoryFixture({files,answers:[{paths:['lib/a.ts']}]});await late.read({until:Date.now()-1});assert.equal(late.questions.length,1,'no second round starts after its time');
}));
test('the first round leaves room for files that only the second one finds',withToken(async()=>{
 const files=Object.fromEntries(Array.from({length:12},(_,i)=>[`lib/f${i}.ts`,`export const f${i} = ${i};`])),names=Object.keys(files);
 const f=repositoryFixture({files,answers:[{paths:names.slice(0,8)},{paths:names.slice(8)}]}),r=await f.read({maxFiles:6});
 assert.match(f.questions[0].instruction,/at most 4 complete paths/);assert.match(f.questions[1].instruction,/at most 2 complete paths/);
 assert.deepEqual(Array.from(r.files,file=>file.path),[...names.slice(0,4),...names.slice(8,10)],'the first ones named count as the most important');
}));
test('without an answer the closest names are read only where that is wanted; otherwise the failure is reported',withToken(async()=>{
 const files={'lib/pay/refund.ts':'export const refund = 1;','lib/x/other.ts':'export {};'};
 const f=repositoryFixture({files,answers:[Error('provider down'),Error('provider down')]}),r=await f.read({assignment:'The refund is wrong',closest:true});
 assert.deepEqual(Array.from(r.files,file=>file.path),['lib/pay/refund.ts']);
 await assert.rejects(repositoryFixture({files,answers:[Error('provider down')]}).read({}),/provider down/);
 await assert.rejects(repositoryFixture({files,answers:[{paths:['lib/none.ts']}]}).read({}),/outside the pinned/);
}));
test('one unreadable file does not take the others with it',withToken(async()=>{
 const files={'lib/a.ts':'export const a = 1;','lib/b.ts':'export const b = 2;'};
 const r=await repositoryFixture({files,failing:['lib/a.ts'],answers:[{paths:['lib/a.ts','lib/b.ts']}]}).run();
 assert.deepEqual(Array.from(r.files,file=>file.path),['lib/b.ts']);assert.match(r.limitations.join(' '),/could not be read: lib\/a\.ts\./);
 await assert.rejects(repositoryFixture({files,failing:['lib/a.ts'],answers:[{paths:['lib/a.ts']}]}).run(),/Blob unavailable/);
}));
test('a reading can be pinned to a commit and leaves the CI history to audits',withToken(async()=>{
 const f=repositoryFixture({answers:[{paths:['lib/core.ts']},{paths:[],find:[]}]}),r=await f.read({ref:'b'.repeat(40)});
 assert.equal(f.ref(),'b'.repeat(40));assert.equal('checks' in r,false);assert.doesNotMatch(r.limitations.join(' '),/CI/);
}));
test('every call to the repository host has its own time limit',withToken(async()=>{
 const f=repositoryFixture();await f.run();const [{request}]=f.options;
 const old=globalThis.fetch,seen=[];globalThis.fetch=async(url,init)=>{seen.push(init);return new Response('{}');};
 try{
  const api=modules({'@octokit/rest':{Octokit:class{constructor(given){this.given=given;}repos={get:async()=>{await this.given.request.fetch('https://api.example/x',{method:'GET'});throw Error('stop');}};}},
   '@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>({from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{repository_full_name:'owner/repo'}})})})})})}})('@/lib/missions/inspection');
  await assert.rejects(api.readRepositorySource({repositoryId:'x',assignment:'a',choose:async()=>'',allowance:1,questionLimit:9000,maxFiles:1,rounds:1}),/stop/);
 }finally{globalThis.fetch=old;}
 assert.equal(typeof request.fetch,'function');assert.equal(seen[0].method,'GET');assert.ok(seen[0].signal instanceof AbortSignal);
}));
