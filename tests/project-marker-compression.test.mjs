import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {copyFileSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import vm from 'node:vm';
import {deflateSync,gzipSync,inflateSync} from 'node:zlib';
import ts from 'typescript';
import {PROJECT_MARKER_MAX_BYTES,PROJECT_MARKER_MAX_ENCODED,PROJECT_MARKER_MAX_JSON,PROJECT_MARKER_PLAIN_MAX,canonicalJSON,decodeProjectMarker,parseProjectContext,projectMarker,projectMarkerBytes} from '../scripts/project-context.mjs';
import {packDevelopmentRequest,unpackDevelopmentRequest} from '../scripts/request-envelope.mjs';
import {encodeDeveloperHandoff} from '../scripts/benchmark/developer-dispatch-contract.mjs';
import {nativeWorkerRequestView} from '../scripts/benchmark/native-worker-request.mjs';
import {modules} from './helpers/load-project-modules.mjs';
const capacity=modules({'@/lib/projects/organization':{organizationProjectEvidence:async()=>({})}})('@/lib/projects/start-capacity');

// A project marker holds its JSON, or its canonical JSON compressed where the JSON is longer than a plain marker. A real
// stored game (without the benchmark it was part of) is the small plan; the same game with more registered plays the large one.
const {benchmarkContractHash:_,...stored}=parseProjectContext(unpackDevelopmentRequest(readFileSync('tests/fixtures/take-eleven-frozen-development-request.md','utf8')));
const size=context=>Buffer.byteLength(JSON.stringify(context));
const larger=(limit=40000)=>{const context=structuredClone(stored),scenarios=context.game.acceptance.scenarios,model=scenarios.find(s=>s.kind==='model');
 for(let i=0;size(context)<=limit;i++)scenarios.push({...structuredClone(model),id:'more-'+i});return context;};
const large=larger();
const wrap=bytes=>'<!-- katie-project: '+Buffer.from(bytes).toString('base64url')+' -->';
const plain=context=>wrap(JSON.stringify(context)),packed=context=>deflateSync(canonicalJSON(context));
const held=marker=>Buffer.from(/: ([A-Za-z0-9_-]+) -->/.exec(marker)[1],'base64url');
// The same context with a JSON of exactly this many bytes.
const sized=bytes=>{const context=structuredClone(stored);context.game.rules.note='';context.game.rules.note='x'.repeat(bytes-size(context));assert.equal(size(context),bytes);return context;};
const reversed=value=>Array.isArray(value)?value.map(reversed):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).reverse().map(([key,item])=>[key,reversed(item)])):value;

test('a context that fits keeps the marker it always had; a longer one is compressed and read back complete',()=>{
 assert.equal(projectMarker(stored),plain(stored));
 assert.equal(projectMarker(sized(32000)),plain(sized(32000)));
 for(const context of [sized(32001),large,sized(PROJECT_MARKER_MAX_JSON)]){
  const marker=projectMarker(context);
  assert.equal(held(marker)[0],0x78);
  assert.ok(held(marker).length<=32000&&marker.length<42667);
  assert.equal(projectMarkerBytes(context),held(marker).length,'the measured size is the size of the marker');
  assert.equal(JSON.stringify(parseProjectContext('before\n'+marker+'\nafter')),canonicalJSON(context));
  assert.deepEqual(parseProjectContext(marker),context);
  // The order of the keys is no content: one context has one text and one size.
  assert.equal(projectMarkerBytes(reversed(context)),projectMarkerBytes(context));
  assert.equal(inflateSync(held(projectMarker(reversed(context)))).toString(),canonicalJSON(context));
 }
});

test('a context no marker can hold is refused by its size, and measured as too large',()=>{
 assert.deepEqual([PROJECT_MARKER_MAX_ENCODED,PROJECT_MARKER_MAX_BYTES,PROJECT_MARKER_MAX_JSON],[42667,32000,262144],'no limit of a marker is raised by accident');
 assert.equal(PROJECT_MARKER_PLAIN_MAX,32000,'part of the form: another number makes stored markers unreadable');
 assert.throws(()=>decodeProjectMarker('A'.repeat(42668)),/Project marker exceeds bounds/);
 const beyond=sized(PROJECT_MARKER_MAX_JSON+1);
 assert.equal(projectMarkerBytes(beyond),PROJECT_MARKER_MAX_JSON+1);
 assert.throws(()=>projectMarker(beyond),/Project marker exceeds bounds/);
 // Text that does not compress: the compressed size counts, and nothing is cut.
 const noise=structuredClone(large);let seed=7;noise.game.rules.note=Array.from({length:45000},()=>String.fromCharCode(35+(seed=seed*48271%2147483647)%57)).join('');
 assert.ok(projectMarkerBytes(noise)>32000&&projectMarkerBytes(noise)<size(noise));
 assert.throws(()=>projectMarker(noise),/Project marker exceeds bounds/);
 assert.throws(()=>parseProjectContext(wrap(packed(noise))),/exceeds bounds|Invalid project encoding/);
 assert.throws(()=>projectMarker({...large,contractHash:'0'.repeat(64)}),/digest mismatch/,'a marker is written only for a valid context');
});

test('a damaged, padded, endless, nested, needless or reordered compressed marker is an error, and so is a wrong context in one',()=>{
 const good=held(projectMarker(large)),flipped=at=>{const bytes=Buffer.from(good);bytes.writeUInt8(bytes.at(at)^1,at<0?bytes.length+at:at);return bytes;};
 const twice=canonicalJSON(large).replace('"version":1','"version":1,"version":1');
 for(const [name,bytes,reason] of [
  ['endless',deflateSync(Buffer.alloc(32_000_000,32)),/Invalid compressed project encoding/],
  ['one byte too long',deflateSync(Buffer.alloc(PROJECT_MARKER_MAX_JSON+1,32)),/Invalid compressed project encoding/],
  ['cut off',good.subarray(0,-9),/Invalid compressed project encoding/],
  ['changed data',flipped(200),/Invalid compressed project encoding|JSON|Invalid|mismatch|canonical/],
  ['changed checksum',flipped(-7),/Invalid compressed project encoding/],
  ['bytes after the end',Buffer.concat([good,Buffer.from('x')]),/Invalid compressed project encoding/],
  ['a zero byte after the end',Buffer.concat([good,Buffer.alloc(1)]),/Invalid compressed project encoding/],
  ['text behind a zero byte',Buffer.concat([good,Buffer.alloc(1),Buffer.from('{}')]),/Invalid compressed project encoding/],
  ['the rest of the room behind the end',Buffer.concat([good,Buffer.alloc(32000-good.length,65)]),/Invalid compressed project encoding/],
  ['two parts',Buffer.concat([good,good]),/Invalid compressed project encoding/],
  ['an empty part behind the end',Buffer.concat([good,deflateSync('')]),/Invalid compressed project encoding/],
  ['an empty part before it',Buffer.concat([deflateSync(''),good]),/Invalid compressed project encoding|JSON/],
  ['another container',gzipSync(canonicalJSON(large)),/utf-8/i],
  ['compressed twice',deflateSync(good),/JSON|utf-8/i],
  ['a context that fits',packed(stored),/without need/],
  ['the keys in another order',deflateSync(JSON.stringify(reversed(large))),/not canonical/],
  ['spaces between the keys',deflateSync(JSON.stringify(large,null,1)),/not canonical/],
  ['spaces after the end',deflateSync(canonicalJSON(large)+' '),/not canonical/],
  ['one key twice',deflateSync(twice),/not canonical/],
  ['a byte-order mark',deflateSync('\ufeff'+canonicalJSON(large)),/not canonical/],
  ['another spelling of a number',deflateSync(canonicalJSON(large).replace('"version":1','"version":1.0')),/not canonical/],
  ['no UTF-8',deflateSync(Buffer.concat([Buffer.from('{"a":"'),Buffer.from([0xff]),Buffer.from('"}'+' '.repeat(40000))])),/utf-8/i],
  ['no context',packed({version:1,note:'x'.repeat(40000)}),/Invalid project metadata fields/],
  ['an unknown key',packed({...large,extra:1}),/Invalid project metadata fields/],
  ['an unknown game key',packed({...large,game:{...large.game,encoding:'x'}}),/Game contract invalid/],
  ['a changed contract',packed({...large,contract:{...large.contract,path:large.contract.path+'x'}}),/digest mismatch/],
  ['a forbidden path',packed({...large,allowedPaths:['.github/workflows/ci.yml']}),/Invalid approved project paths/],
 ])assert.throws(()=>parseProjectContext(wrap(bytes)),reason,name);
 assert.throws(()=>parseProjectContext(wrap(good)+wrap(good)),/Malformed or duplicate/);
 // The last character of base64 text can carry unused bits; only the spelling with zero bits is accepted.
 const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';let spelled=0;
 for(const context of [large,larger(40200),larger(40600),larger(41000)]){const encoded=held(projectMarker(context)).toString('base64url');
  if(encoded.length%4){spelled++;assert.throws(()=>decodeProjectMarker(encoded.slice(0,-1)+alphabet[alphabet.indexOf(encoded.at(-1))^1]),/Invalid project encoding/);}}
 assert.ok(spelled);
});

// A marker written by this form stays readable whatever a later writer does: issues are read again long after they were written.
// The first stored marker holds the shortest JSON that is compressed. A later release may also raise the limits of a marker.
test('a stored compressed marker is read for ever, also after a limit was raised',async()=>{
 const saved=readFileSync('tests/fixtures/project-marker-compressed.txt','utf8').trim().split('\n'),contexts=[sized(32001),large];
 assert.deepEqual(saved.map(parseProjectContext),contexts);
 const directory=mkdtempSync(join(tmpdir(),'marker-')),source=readFileSync('scripts/project-context.mjs','utf8');
 try{
  const raised=source.replace('PROJECT_MARKER_MAX_BYTES = 32000;','PROJECT_MARKER_MAX_BYTES = 42000;').replace('PROJECT_MARKER_MAX_ENCODED = 42667;','PROJECT_MARKER_MAX_ENCODED = 56000;');
  assert.equal(raised.split('= 42000;').length+raised.split('= 56000;').length,4,'both limits are raised');
  copyFileSync('scripts/project-game-rules.mjs',join(directory,'project-game-rules.mjs'));writeFileSync(join(directory,'project-context.mjs'),raised);
  const later=await import(pathToFileURL(join(directory,'project-context.mjs')).href);
  assert.deepEqual(saved.map(later.parseProjectContext),contexts);
  for(const context of [stored,sized(32000),...contexts])assert.equal(later.projectMarker(context),projectMarker(context),'and written as before');
 }finally{rmSync(directory,{recursive:true,force:true});}
});

const KEY='synthetic-only-handoff-key-for-marker-tests';
const id='00000000-0000-4000-8000-000000000001',taskMarker='<!-- katie-managed-task:'+id+' -->';
const request=(context,marker)=>taskMarker+'\n\n'+encodeDeveloperHandoff({taskId:id,projectId:context.projectId,approvalId:id,accountId:id,scopeHash:'a'.repeat(64),contractHash:context.contractHash,baselineSha:context.baselineSha,releaseSha:'a'.repeat(40),expiresAt:4102444800000},KEY)+'\n'+marker+'\nBuild the game.\n'+JSON.stringify({title:'Milestone',contract:context.contract});

test('the dispatch check reads both forms, compares them with the signed handoff and refuses an unreadable one',()=>{
 const directory=mkdtempSync(join(tmpdir(),'marker-')),file=join(directory,'request.md'),out=join(directory,'out.json');
 const verify=text=>{writeFileSync(file,text);return spawnSync(process.execPath,['scripts/benchmark/native-dispatch-cli.mjs','verify',file,out],{encoding:'utf8',env:{...process.env,KATIE_NATIVE_HANDOFF_HMAC_KEY:KEY}});};
 try{
  for(const context of [stored,large]){assert.equal(verify(request(context,projectMarker(context))).status,0);assert.equal(JSON.parse(readFileSync(out,'utf8')).contractHash,context.contractHash);}
  const other=structuredClone(large);other.baselineSha='c'.repeat(40);
  assert.match(verify(request(large,projectMarker(other))).stderr,/NATIVE_HANDOFF_PROJECT_MISMATCH/);
  for(const bytes of [deflateSync(Buffer.alloc(32_000_000,32)),held(projectMarker(large)).subarray(0,-9),deflateSync(JSON.stringify(reversed(large)))])assert.match(verify(request(large,wrap(bytes))).stderr,/NATIVE_PROJECT_BINDING_INVALID/);
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('the coder reads the same content from both forms, also where the view falls back to the request itself',()=>{
 const view=(context,marker)=>nativeWorkerRequestView(request(context,marker),context);
 const compressed=view(large,projectMarker(large));
 assert.ok(!compressed.text.includes('katie-project'));
 assert.deepEqual(JSON.parse(compressed.text.trimEnd().split('\n').at(-1)).projectContext.game.acceptance.scenarios.filter(s=>s.kind==='model'),large.game.acceptance.scenarios.filter(s=>s.kind==='model'),'every expected state in full');
 assert.throws(()=>view({...large,baselineSha:'c'.repeat(40)},projectMarker(large)),/NATIVE_WORKER_REQUEST_CONTEXT_CHANGED/);
 assert.throws(()=>view(large,wrap(held(projectMarker(large)).subarray(0,-9))),/NATIVE_WORKER_REQUEST_CONTEXT_CHANGED/);
 // A plan whose text looks like a reference of the view gets the request itself, with the marker's JSON readable.
 const colliding=context=>{const same=structuredClone(context);same.game.acceptance.scenarios.find(s=>s.kind==='model').steps[0].action.note={$nativeRequestRef:'projectContext.contract'};return same;};
 for(const [context,readable] of [[colliding(stored),plain(colliding(stored))],[colliding(large),wrap(canonicalJSON(colliding(large)))]]){
  const fallback=view(context,projectMarker(context));
  assert.equal(fallback.metrics.fallback,'reserved_reference_collision');
  assert.equal(fallback.text,request(context,readable));
 }
});

// The coding workflow copies its trusted scripts to two places before it checks out the candidate. The copies find each other there.
test('the copied scripts of a coding run read a compressed marker',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'marker-')),file=join(directory,'request.md'),out=join(directory,'out.json'),lines=readFileSync('.github/workflows/autonomous-development.yml','utf8').split('\n').map(line=>line.trim());
 const copies=['cp scripts/project-game-rules.mjs ','cp scripts/benchmark/{native-run-policy,'].map(start=>{const found=lines.filter(line=>line.startsWith(start));assert.equal(found.length,1,start);return found[0];});
 try{
  execFileSync('bash',['-c','set -euo pipefail\nmkdir "$RUNNER_TEMP/project-tools" "$RUNNER_TEMP/native-host"\n'+copies.join('\n')],{env:{...process.env,RUNNER_TEMP:directory}});
  const text=request(large,projectMarker(large));writeFileSync(file,text);
  const checked=spawnSync(process.execPath,[join(directory,'native-host/native-dispatch-cli.mjs'),'verify',file,out],{encoding:'utf8',env:{...process.env,KATIE_NATIVE_HANDOFF_HMAC_KEY:KEY}});
  assert.equal(checked.status,0,checked.stderr);
  const copied=await import(pathToFileURL(join(directory,'native-host/native-worker-request.mjs')).href);
  assert.equal(copied.nativeWorkerRequestView(text,large).text,nativeWorkerRequestView(text,large).text);
 }finally{rmSync(directory,{recursive:true,force:true});}
});

// The reviewer of a re-verification reads the request as it was written, where a marker can be compressed.
test('the reviewer of a re-verified candidate gets the decoded project metadata beside the request',()=>{
 const workflow=readFileSync('.github/workflows/project-reverify.yml','utf8'),at=text=>{assert.equal(workflow.split(text).length,2,text);return workflow.indexOf(text);};
 const prepared=at('project-context.mjs prepare "$RUNNER_TEMP/agent-task/AGENT_REQUEST.md" > "$RUNNER_TEMP/project-context.json"\n');
 const copied=at('cp "$RUNNER_TEMP/project-context.json" "$RUNNER_TEMP/agent-task/PROJECT_CONTEXT.json"\n');
 const kept=at('name: original-project-request\n          path: ${{ runner.temp }}/agent-task/*\n'),told=at('in PROJECT_CONTEXT.json, which is');
 assert.ok(prepared<copied&&copied<kept&&kept<told);
});

// The lines of the dispatcher that write the marker and the request, run as written over a list of approvals.
test('a request that cannot be written is recorded for its approval and the next approval is served',async()=>{
 const source=readFileSync('lib/agents/development.ts','utf8'),fn=source.indexOf('async function dispatchOrdinaryNativeDevelopment(');
 const start=source.indexOf('  const source=c.originalUserOutcome&&',fn),end=source.indexOf('  const issue=Number(task.external.issueNumber);',start);
 assert.ok(fn>0&&start>fn&&end>start,'the dispatcher lines are sliceable');
 const code=ts.transpileModule('(async()=>{for(const a of approvals){const c=a.context,task=a.task,header="signed",refuse=async(reason,detail)=>{refused.push([a.id,reason,detail.message]);};\n'+source.slice(start,end)+'\nwritten.push([a.id,body]);}})()',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const approval=(name,context,input='Build it.')=>({id:name,model:'gpt-5.3-codex',context,task:{input,external:{},snapshot:{instructions:'Instructions'},definition_version:1}});
 const written=[],refused=[];
 let seed=11;const noise=Array.from({length:120000},()=>String.fromCharCode(35+(seed=seed*48271%2147483647)%57)).join('');
 await vm.runInNewContext(code,{approvals:[approval('too large',stored,noise),approval('invalid',{...stored,contractHash:'0'.repeat(64)}),approval('small',stored),approval('large',large)],written,refused,packDevelopmentRequest,projectMarker,projectMarkerContext:capacity.projectMarkerContext,marker:()=>taskMarker,Buffer,JSON});
 assert.deepEqual(refused.map(([name,reason])=>[name,reason]),[['too large','request_unavailable'],['invalid','request_unavailable']]);
 assert.deepEqual(written.map(([name])=>name),['small','large']);
 const {codingModel:_coding,reviewModel:_review,...bound}=large,read=parseProjectContext(unpackDevelopmentRequest(written[1][1]));
 assert.deepEqual(read,{...bound,codingModel:'gpt-5.3-codex',reviewModel:'gpt-5.3-codex'});
});

const plan=context=>({summary:'',requirements:['r'],allowedPaths:context.allowedPaths,milestones:[{title:'t',instruction:'i',contract:context.contract}],finalContract:context.contract,game:context.game});
const marker=capacity=>capacity.checks.find(check=>check.name==='development.marker').chars;
const measure=(trial=false)=>({rpc:async name=>({data:name==='project_provider_mode'?trial:{objective:{chars:1,limit:12000,composedChars:1},evidence:{chars:1,limit:30000},input:{chars:1,limit:16000,fixedChars:1},packageBound:false,packagePaths:null,fits:true},error:null})});
const projectOf=(context,over={})=>({id:context.projectId,objective:'o',clarifications:'',organization_version:1,profile:'game',spec:null,milestone_index:0,approved_hash:null,approval_hash:null,baseline_sha:'1'.repeat(40),verified_sha:null,preview:null,...over});

// A start is measured with what the plan does not hold yet standing in the text itself: a compressed size cannot be added up.
// The sizes are ordered while both are of one form. A plan just below the limit is measured compressed when it is approved and
// written plainly when it starts; both fit.
test('a marker that fits when its plan is approved or its start is measured fits when its coding run is written',async()=>{
 const db=measure();
 let seed=5;const next=()=>seed=seed*48271%2147483647,pick=(length,letters)=>Array.from({length},()=>letters[next()%letters.length]).join('');
 const printable=Array.from({length:57},(_,i)=>String.fromCharCode(35+i)).join('');
 // Small, just below the limit, compressed, and compressed to just below the limit with text that hardly compresses.
 const dense=(()=>{const context=structuredClone(large);context.game.rules.note='';const base=projectMarkerBytes(context);context.game.rules.note=pick(Math.floor((31000-base)/.777),printable);return context;})();
 for(const [name,context] of [['small',stored],['just below the limit',sized(31300)],['large',large],['hardly compressible',dense]]){
  const spec=plan(context),project=projectOf(context,{baseline_sha:pick(40,'0123456789abcdef')}),admitted=marker(await capacity.planCapacity(db,project,spec));
  for(let i=0;i<25;i++){
   const at={...project,spec,approved_hash:'a',approval_hash:'a',baseline_sha:pick(40,'0123456789abcdef'),verified_sha:i%2?pick(40,'0123456789abcdef'):null},paths=[context.game.enginePath,...Array.from({length:3},()=>context.allowedPaths[0]+pick(1+next()%160,'abcdefghijklmnopqrstuvwxyz-_')+'.ts')];
   const model=()=>'gpt-'+pick(20,'0123456789')+'.'+pick(4,'0123456789')+'-codex-mini',models=i%3?{codingModel:model(),reviewModel:model()}:{codingModel:'gpt-5.3-codex',reviewModel:'gpt-5.3-codex'};
   const write=paths=>held(projectMarker(capacity.projectMarkerContext(JSON.parse(JSON.stringify(capacity.developmentBinding(at,paths))),models))).length;
   const start=capacity.developmentStart(at,'s',null);
   const measured=marker(await capacity.measureStart(db,at,'development',start.objective,start.evidence)),plainly=name==='just below the limit';
   assert.ok(measured<=32000&&(plainly||measured>=write(null)),name+': the start, '+measured+' for '+write(null));
   assert.ok(admitted<=32000&&(plainly||admitted>=write(paths)),name+': the approval, '+admitted+' for '+write(paths));
  }
  if(name==='hardly compressible')assert.ok(admitted>31000&&admitted<=32000,'close to the limit: '+admitted);
 }
});

// Whoever cannot read a compressed marker, or whose coder reads the request as it was written, is measured with the JSON itself.
test('only the marker of an ordinary coding run is measured compressed',async()=>{
 const json=paths=>size(capacity.projectMarkerContext(capacity.developmentBinding(projectOf(large,{spec:plan(large),baseline_sha:'0'.repeat(40)}),paths),{codingModel:'m'.repeat(40),reviewModel:'m'.repeat(40)},{benchmarkContractHash:'0'.repeat(64)}));
 assert.ok(marker(await capacity.planCapacity(measure(),projectOf(large),plan(large)))<32000);
 assert.equal(marker(await capacity.planCapacity(measure(),projectOf(large,{organization_version:0}),plan(large))),json(null),'a project without a management organization');
 assert.equal(marker(await capacity.planCapacity(measure(true),projectOf(large),plan(large))),json(large.allowedPaths)+600,'an owner\'s provider trial');
 const at=projectOf(large,{spec:plan(large),approved_hash:'a',approval_hash:'a'});
 for(const [trial,fits] of [[false,true],[true,false]]){
  const start=capacity.developmentStart(at,await capacity.projectSource(at,trial),null);
  assert.equal((await capacity.measureStart(measure(),at,'development',start.objective,start.evidence)).fits,fits);
 }
});
