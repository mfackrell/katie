import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {modules} from './helpers/load-project-modules.mjs';
import {gameFixture} from './fixtures/game-project.mjs';
import {frozenDispatchMarker,frozenNativeMarker} from './fixtures/start-composition-frozen.mjs';
import {parseProjectContext,projectMarker} from '../scripts/project-context.mjs';

// The two places of the dispatch that write the project marker, run as written, against the frozen composition each of
// them had before they shared one builder. The coding workflow signs and compares this text, so every byte counts.
const source=readFileSync('lib/agents/development.ts','utf8');
const load=modules(),{projectMarkerContext}=load('@/lib/projects/start-capacity'),{digest}=load('@/lib/projects/contract');
const between=(from,to)=>{
 const start=source.indexOf(from),end=source.indexOf(to,start);
 assert.ok(start>0&&end>start&&source.indexOf(from,start+1)<0,'The place is in the source once: '+from);
 return ts.transpileModule(source.slice(start,end+to.length),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
};
const dispatch=between('const routed=providerDeadline?',"toString('base64url')+' -->\\n\\n';"),native=between('const projectHeader=projectMarker(','reviewModel:a.model}));');
const text=json=>'<!-- katie-project: '+Buffer.from(json).toString('base64url')+' -->';

const fixture=gameFixture(),scope=['app/counter/','tests/counter.test.mjs'];
const binding=over=>({version:1,organizationVersion:1,projectId:'0f8fad5b-d9cb-469f-a165-70867728950e',scopeHash:'e'.repeat(64),baseSha:'a'.repeat(40),baselineSha:'b'.repeat(40),allowedPaths:['app/counter/'],contractHash:digest(fixture.contract),contract:fixture.contract,
 originalUserOutcome:'Build a counter.',approvedMilestone:{index:0},...over});
const bindings=[];
for(const paths of [{},{cumulativePaths:scope},{cumulativePaths:null}])for(const game of [{},{game:fixture.game,gameFinal:true},{game:fixture.game,gameFinal:false}])bindings.push(binding({...paths,...game}));

test('a dispatch writes the marker it wrote before, for every binding and every kind of dispatch',async()=>{
 let compared=0;const texts=new Set();
 for(const project of bindings)for(const providerDeadline of [null,'2099-01-01T00:00:00.000Z'])for(const benchmarkModel of [undefined,'gpt-5.3-codex'])for(const benchmarkContractHash of ['','f'.repeat(64)]){
  const chosen={codingModel:'gpt-5.3-codex',reviewModel:'gpt-5.4'},before=JSON.stringify(project);
  const written=await vm.runInNewContext(`(async()=>{let projectHeader='';${dispatch};return projectHeader;})()`,{project,providerDeadline,benchmarkModel,benchmarkContractHash,projectMarkerContext,Buffer,
   task:{input:'input',snapshot:{instructions:'instructions'}},chooseTrustedGithubModels:async request=>{assert.equal(request,'input\ninstructions');return chosen;}});
  const routed=providerDeadline||benchmarkModel?{codingModel:'gpt-5.3-codex',reviewModel:'gpt-5.3-codex'}:chosen;
  assert.equal(written,text(frozenDispatchMarker(project,routed,{benchmarkContractHash,providerDeadline}))+'\n\n');
  assert.equal(JSON.stringify(project),before);compared++;texts.add(written);
 }
 assert.equal(compared,72);assert.equal(texts.size,36,'Six bindings and six kinds of dispatch differ from each other; no wider scope and a null one are the same');
});
test('an approved coding run writes the marker it wrote before, for every binding',()=>{
 for(const c of bindings){
  const written=vm.runInNewContext(native+';projectHeader',{c,a:{model:'gpt-5.3-codex',id:'approval'},projectMarkerContext,projectMarker});
  assert.equal(written,text(frozenNativeMarker(c,{model:'gpt-5.3-codex'})));
 }
 assert.deepEqual(["'<!-- katie-project: '",'projectMarker('].map(text=>source.split(text).length-1),[1,1],'No third place writes a project marker');
});
test('the coding workflow reads both markers back',()=>{
 for(const c of bindings.filter(c=>c.cumulativePaths!==null)){
  const {version,projectId,baseSha,baselineSha,allowedPaths,contractHash,contract}=c;
  const read=parseProjectContext(vm.runInNewContext(native+';projectHeader',{c,a:{model:'gpt-5.3-codex'},projectMarkerContext,projectMarker}));
  assert.deepEqual(JSON.parse(JSON.stringify(read)),JSON.parse(JSON.stringify({version,projectId,baseSha,baselineSha,allowedPaths,...(c.cumulativePaths?{cumulativePaths:c.cumulativePaths}:{}),contractHash,contract,codingModel:'gpt-5.3-codex',reviewModel:'gpt-5.3-codex',...(c.game?{game:c.game,gameFinal:c.gameFinal}:{})})));
 }
});
