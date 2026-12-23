import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync,existsSync} from 'node:fs';import {createRequire} from 'node:module';import {resolve,dirname} from 'node:path';import vm from 'node:vm';import ts from 'typescript';import {randomUUID,webcrypto} from 'node:crypto';
const native=createRequire(import.meta.url);
// What the compiler makes of a source text depends on nothing but the text. A test file loads the same modules many times.
const translated=new Map();
const translate=text=>{
 if(!translated.has(text))translated.set(text,ts.transpileModule(text,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText);
 return translated.get(text);
};
export function modules(overrides={}){
 for(const [key,value] of Object.entries(overrides))if(key.startsWith('@/'))overrides[resolve(key.slice(2))]=value;
 // A single-shot deployed acceptance fake is also the incremental one that
 // completes in its first tick (lib/projects/preview advanceDeployed*).
 const preview=overrides[resolve('lib/projects/preview')];
 if(preview&&typeof preview==='object'){
  if(preview.verifyDeployedPreview&&!preview.advanceDeployedPreview)preview.advanceDeployedPreview=async(p,c,id)=>({state:'complete',result:await preview.verifyDeployedPreview(p,c,id),platformFindings:[]});
  if(preview.verifyDeployedVisual&&!preview.advanceDeployedVisual)preview.advanceDeployedVisual=async(p,c,id)=>({state:'complete',result:await preview.verifyDeployedVisual(p,c,id),platformFindings:[]});
 }
 const cache=new Map();
 const load=name=>{
  if(name in overrides)return overrides[name];
  if(!name.startsWith('@/')&&!name.startsWith('/')&&!name.startsWith('.'))return native(name);
  let path=name.startsWith('@/')?resolve(name.slice(2)):resolve(name);
  if(path.endsWith('.mjs')||path.endsWith('.json'))return native(path);
  if(!path.endsWith('.ts'))path=existsSync(path+'.ts')?path+'.ts':resolve(path,'index.ts');
  if(cache.has(path))return cache.get(path);
  const exports={};cache.set(path,exports);
  const code=translate(readFileSync(path,'utf8'));
  // Trusted project modules need ordinary Node object identity across imports:
  // separate VM realms make valid plain JSON fail the production accounting
  // prototype guard. A CommonJS function keeps module locals isolated while
  // preserving the real guard, custom imports, cache and test overrides.
  vm.compileFunction(code,['exports','require','crypto'],{filename:path})(exports,
   n=>n.startsWith('.')?load(resolve(dirname(path),n)):load(n),webcrypto);
  return exports;
 };
 return load;
}
