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
/** GitHub with these files and further entries of its tree; answers are what the chooser returns, round by round. */
function repositoryFixture({files={'lib/core.ts':SOURCE},entries=[],mode='100644',answers=[{paths:['lib/core.ts']}],truncated=false,failing=[]}={}){
 const reads=[],questions=[],options=[];let ref;
 const blobs=Object.entries({...files,'.env.production':'SECRET=1'});
 class GitHub {
  constructor(given){options.push(given);}
  repos={get:async()=>({data:{default_branch:'main'}}),getCommit:async args=>{ref=args.ref;return{data:{sha:'a'.repeat(40),commit:{tree:{sha:'tree'}}}};}};
  git={getTree:async args=>{reads.push(args);return{data:{truncated,tree:blobs.map(([path,text],index)=>({path,sha:'blob'+index,type:'blob',mode:path==='.env.production'?'100644':mode,size:text.length})).concat(entries)}};},
   getBlob:async args=>{reads.push(args);const [path,text]=blobs[Number(args.file_sha.slice(4))];if(failing.includes(path))throw Error('Blob unavailable');return{data:{encoding:'base64',content:Buffer.from(text).toString('base64')}};}};
  actions={listWorkflowRunsForRepo:async args=>{reads.push(args);return{data:{workflow_runs:[{id:1,head_sha:'a'.repeat(40),status:'completed',conclusion:'success'}]}};}};
 }
 const db={from:table=>({select:()=>({eq:(key,value)=>({maybeSingle:async()=>({data:{repository_full_name:'owner/repo'}})})})})};
 const api=modules({'@octokit/rest':{Octokit:GitHub},'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db}})('@/lib/missions/inspection');
 const choose=async input=>{const question=JSON.parse(input);questions.push(question);assert.doesNotMatch(input,/\.env\.production/);const answer=answers[questions.length-1];if(answer instanceof Error)throw answer;return typeof answer==='string'?answer:JSON.stringify(answer);};
 return{api,choose,reads,questions,options,ref:()=>ref,blobReads:()=>reads.filter(x=>x.file_sha).length,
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
test('inspection never reads secret paths, invented paths, paths outside the repository or symlinks',async()=>{
 const old=process.env.GITHUB_TOKEN;process.env.GITHUB_TOKEN='fixture-only';try{
  for(const path of ['.env.production','../file.ts','/etc/notes.md','lib/invented.ts']){const f=repositoryFixture({answers:[{paths:[path]}]});await assert.rejects(f.read({}),/outside the pinned/);assert.equal(f.blobReads(),0);}
  const f=repositoryFixture({answers:[{paths:['.env.production']}]});assert.deepEqual(Array.from((await f.run()).files,file=>file.path),['lib/core.ts']);assert.equal(f.blobReads(),1);
  assert.equal((await repositoryFixture({mode:'100755'}).run()).files.length,1,'an executable script is source');
  const link=repositoryFixture({mode:'120000'});await assert.rejects(link.run(),/outside the pinned/);assert.equal(link.blobReads(),0);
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

test('redaction takes no more time for long runs of letters and digits, and keeps the whole name before a secret',()=>{
 const {api}=repositoryFixture(),data=`const table = "${'0123456789abcdef'.repeat(15000)}";`,start=performance.now();
 assert.equal(api.redactInspection(data),data);assert.ok(performance.now()-start<4000,'embedded data of 240,000 characters');
 assert.equal(api.redactInspection('MY_SERVICE_API_KEY="abc"; const x_token: string = "abc"; {"refresh-token":"abc"}'),'MY_SERVICE_API_KEY="[REDACTED]"; const x_token: string = "[REDACTED]"; {"refresh-token":"[REDACTED]"}');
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
 assert.match(r.limitations.join(' '),/do not exist in this commit: lib\/zone\/invented\.ts\./);
}));
test('a file that the assignment names is offered first, and a file that the list leaves out can still be chosen',withToken(async()=>{
 // Real orders named a file that the list of a large repository did not reach, and failed as a whole.
 const many=Array.from({length:900},(_,i)=>`app/generated/section-${String(i).padStart(4,'0')}/page.tsx`),named='lib/developer/project-conversation.ts',other='src/deeper/zeta/far/last.css';
 const files=Object.fromEntries([...many,named,other].map(path=>[path,'export {};'])),order='Follow the path that starts at '+named+' to the end.';
 const inspect=async(answer,rounds)=>{const f=repositoryFixture({files,answers:[answer]}),r=await f.api.repositoryInspection({repository_id:'bound-repo'},order,f.choose,16000,rounds);return{f,r,paths:Array.from(r.files,x=>x.path),said:r.limitations.join(' ')};};
 for(const rounds of [1,2]){
  const {f,paths,said}=await inspect({paths:[named,other,'lib/developer/invented.ts','.env.production']},rounds),[question]=f.questions;
  assert.equal(question.files['lib/developer/'],'project-conversation.ts');assert.equal('src/deeper/zeta/far/' in question.files,false);
  assert.match(question.instruction,new RegExp(`closest to the assignment, without ${902-Object.keys(question.files).length} others, each with the names of its files; "\\(\\+N more\\)" counts`));
  assert.deepEqual(paths,[named,other]);
  assert.match(said,/do not exist in this commit: lib\/developer\/invented\.ts\./);assert.match(said,/whether they exist: \.env\.production\./);
  assert.doesNotMatch((await inspect({paths:[named]},rounds)).said,/do not exist|not read|instead/);
  assert.equal((await inspect({paths:[...many.slice(0,9),named]},rounds)).paths.length,6,'the first round never takes more than six files');
  // An order never fails only because its files were chosen badly: the file it names is read then.
  for(const wrong of [{paths:['lib/developer/invented.ts']},{paths:[]},{paths:null},{paths:[7]},'The file is '+named]){
   const {paths,said}=await inspect(wrong,rounds);assert.equal(paths[0],named);assert.match(said,/named none that can be read, so the files whose names are closest to the assignment were read instead/);
  }
 }
}));
test('only a path that a complete list of the commit does not know is reported as absent',withToken(async()=>{
 // The central file of an application is often its longest one, and only an excerpt of it is ever shown.
 const files={'lib/a.ts':'export const a = 1;','app/chat/route.ts':'export async function POST() {}\n'+'// line\n'.repeat(40000),'lib/huge.ts':'x'.repeat(1000001),'lib/Button.vue':'<template/>','package-lock.json':'{}'};
 const entries=[{path:'docs',type:'tree',mode:'040000',sha:'t1'},{path:'vendor/engine',type:'commit',mode:'160000',sha:'c1'}],read=['lib/a.ts','app/chat/route.ts'];
 const unread=['lib/huge.ts','lib','app/chat','lib/Button.vue','package-lock.json','.env.production','docs','vendor/engine/src/index.ts'],absent=['lib/invented.ts','lib/a','docs2'];
 const f=repositoryFixture({files,entries,answers:[{paths:[...read,...unread.map(path=>path==='lib'?'lib/':path),...absent]}]}),r=await f.run();
 assert.deepEqual(Array.from(r.files,file=>file.path),read);assert.match(r.files[1].excerpt,/^1: export async function POST/);
 assert.ok(r.limitations.includes(`These paths do not exist in this commit: ${absent.join(', ')}.`));
 assert.ok(r.limitations.includes(`These chosen paths were not read, which says nothing about whether they exist: ${unread.join(', ')}.`));
 const cut=await repositoryFixture({files,truncated:true,answers:[{paths:[...read,...absent]}]}).run();
 assert.doesNotMatch(cut.limitations.join(' '),/do not exist/);assert.match(cut.limitations.join(' '),/whether they exist: lib\/invented\.ts, lib\/a, docs2\./);
}));
test('a chosen path is understood however it is written, and nothing odd in one can spoil the record',withToken(async()=>{
 const files={'lib/a.ts':'export const a = 1;','docs/my notes.md':'# Notes'};
 const paths=[' ./lib/a.ts','/lib/a.ts','docs/"my notes.md"','','./','lib/\u0000none.ts','lib/\ud800.ts','y'.repeat(199)+'😀.ts',...Array.from({length:20},(_,i)=>`lib/none-${i}.ts`)];
 const f=repositoryFixture({files,answers:[{paths,find:null}]}),r=await f.run(),said=r.limitations.join('\n');
 assert.deepEqual(Array.from(r.files,file=>file.path),['lib/a.ts','docs/my notes.md']);
 assert.ok(said.isWellFormed());assert.equal(said.includes('\u0000'),false);
 const [absent]=/do not exist in this commit: (.*)\.$/m.exec(said).slice(1);
 assert.deepEqual(absent.split(', '),['lib/none.ts','lib/\ufffd.ts','y'.repeat(199),...Array.from({length:9},(_,i)=>`lib/none-${i}.ts`)]);
}));
test('an inspection with one choice stays as large as such work was planned with, and two choices show more',withToken(async()=>{
 const names=Array.from({length:2500},(_,i)=>`app/part-${String(i).padStart(4,'0')}.ts`),long=Array.from({length:900},(_,i)=>`export const line${i} = "${'q'.repeat(30)}";`).join('\n');
 const f=repositoryFixture({files:Object.fromEntries(names.map(name=>[name,long])),answers:[{paths:names.slice(0,9)},{paths:names.slice(0,9)}]}),shown=r=>r.files.reduce((sum,file)=>sum+JSON.stringify(file.excerpt).length-2,0);
 const once=await f.run(30000);
 // The sizes that the released inspection had for this repository and this choice.
 assert.ok(JSON.stringify(f.questions[0]).length<=17823);assert.ok(JSON.stringify(once).length<=21228);
 assert.equal(once.files.length,6);assert.ok(shown(once)>16500&&shown(once)<=18000);assert.equal('layout' in once,false);assert.doesNotMatch(once.limitations.join(' '),/layout/);
 f.questions.length=0;const twice=await f.run(30000,2);
 assert.equal(twice.files.length,8);assert.ok(shown(twice)>22000&&shown(twice)<=24000);assert.equal(twice.layout['app/'].split(' ')[0],'part-0000.ts');assert.match(twice.limitations.join(' '),/layout names/);
 assert.ok(JSON.stringify(f.questions[0].files).length>30000);
 assert.equal(f.questions.length,2);for(const question of f.questions)assert.ok(JSON.stringify(question).length<48000,'the list gives way to the first excerpts');
 f.questions.length=0;const least=shown(await f.run(-9000));assert.ok(least>3000&&least<=4000,'a full request still gets a view of the source, and its builder shortens it');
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
test('the words of both choices are looked for, at most twelve of each',withToken(async()=>{
 const long=Array.from({length:3000},(_,i)=>`  const line${i} = "${'q'.repeat(20)}";`).join('\n'),words=Array.from({length:20},(_,i)=>`line${1000+i*50} `);
 const f=repositoryFixture({files:{'lib/long.ts':long},answers:[{paths:['lib/long.ts'],find:words},{paths:[],find:['line2500 ']}]}),[{excerpt}]=(await f.read({allowance:3000})).files;
 for(const line of [1001,1551,2501])assert.match(excerpt,new RegExp(`^${line}: `,'m'));
 assert.doesNotMatch(excerpt,/^1601: /m);
}));
test('the first round leaves room for files that only the second one finds',withToken(async()=>{
 const files=Object.fromEntries(Array.from({length:12},(_,i)=>[`lib/f${i}.ts`,`export const f${i} = ${i};`])),names=Object.keys(files);
 const f=repositoryFixture({files,answers:[{paths:names.slice(0,8)},{paths:names.slice(8)}]}),r=await f.read({maxFiles:6});
 assert.match(f.questions[0].instruction,/at most 4 complete paths/);assert.match(f.questions[1].instruction,/at most 2 complete paths/);
 assert.deepEqual(Array.from(r.files,file=>file.path),[...names.slice(0,4),...names.slice(8,10)],'the first ones named count as the most important');
}));
test('the closest names replace only an answer that names nothing readable, and only where that is wanted',withToken(async()=>{
 const files={'lib/pay/refund.ts':'export const refund = 1;','lib/x/other.ts':'export {};','lib/x/image.ts':'\u0000binary'},assignment='The refund is wrong';
 for(const wrong of [{paths:['lib/none.ts'],find:['refund']},{paths:['lib/x/image.ts']},{paths:'lib/x/other.ts'},'No JSON']){
  const f=repositoryFixture({files,answers:[wrong,{paths:['lib/x/other.ts']}]}),r=await f.read({assignment,closest:true});
  assert.deepEqual(Array.from(r.files,file=>file.path),['lib/pay/refund.ts','lib/x/other.ts'],'the second choice still follows');assert.match(r.limitations.join(' '),/were read instead/);
  await assert.rejects(repositoryFixture({files,answers:[wrong]}).read({assignment}));
 }
 // A provider or a repository that does not answer is asked again by the next attempt; chance names must not take its place.
 const down=repositoryFixture({files,answers:[Error('provider down')]});await assert.rejects(down.read({assignment,closest:true}),/provider down/);assert.equal(down.blobReads(),0);
 await assert.rejects(repositoryFixture({files,failing:['lib/x/other.ts'],answers:[{paths:['lib/x/other.ts']}]}).read({assignment,closest:true}),/Blob unavailable/);
 const kept=await repositoryFixture({files,answers:[{paths:['lib/x/other.ts']},'No JSON']}).read({assignment,closest:true});
 assert.deepEqual(Array.from(kept.files,file=>file.path),['lib/x/other.ts']);assert.doesNotMatch(kept.limitations.join(' '),/were read instead/);
}));
test('one unreadable file does not take the others with it',withToken(async()=>{
 const files={'lib/a.ts':'export const a = 1;','lib/b.ts':'export const b = 2;','lib/c.ts':'\u0000binary'};
 const r=await repositoryFixture({files,failing:['lib/a.ts'],answers:[{paths:['lib/a.ts','lib/b.ts','lib/c.ts']}]}).run();
 assert.deepEqual(Array.from(r.files,file=>file.path),['lib/b.ts']);assert.match(r.limitations.join(' '),/were not read, which says nothing about whether they exist: lib\/a\.ts, lib\/c\.ts\./);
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
