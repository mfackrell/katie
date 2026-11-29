import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import vm from 'node:vm';
import ts from 'typescript';
import {createRequire} from 'node:module';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {accessibleNativeFixtureBaseline} from './helpers/native-accessible-fixture-baseline.mjs';
import {runVisualChecks} from '../scripts/project-browser-engine.mjs';
const native=createRequire(import.meta.url);
test('synthetic neutral baseline is immutable, limited to the shell and actually passes six visual profiles',{timeout:90000},async()=>{
 const root=mkdtempSync(join(tmpdir(),'neutral-baseline-test-'));let server;
 const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:'pipe'}).trim();
 try{
  git('init','-q');mkdirSync(join(root,'components'));mkdirSync(join(root,'app/pilot'),{recursive:true});
  writeFileSync(join(root,'components/application-shell.tsx'),'Historical unrelated shell');writeFileSync(join(root,'app/pilot/page.tsx'),'Frozen application source');
  git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','Original immutable fixture');const baseline=git('rev-parse','HEAD');
  const next=accessibleNativeFixtureBaseline(baseline,root);assert.notEqual(next,baseline);assert.equal(accessibleNativeFixtureBaseline(baseline,root),next);assert.equal(git('rev-parse','HEAD'),baseline);assert.equal(git('status','--porcelain'),'');
  assert.equal(git('rev-parse',next+'^'),baseline);assert.equal(git('diff','--name-only',baseline,next),'components/application-shell.tsx');assert.equal(git('show',next+':app/pilot/page.tsx'),'Frozen application source');assert.equal(git('show',baseline+':components/application-shell.tsx'),'Historical unrelated shell');
  const exports={},source=git('show',next+':components/application-shell.tsx'),code=ts.transpileModule(source,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS}}).outputText;vm.runInNewContext(code,{exports,require:native});
  const html='<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>'+renderToStaticMarkup(createElement(exports.ApplicationShell,null,createElement('div',{id:'state'},'Recovered')))+'</body></html>';
  server=createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end(html);});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const profiles=await runVisualChecks({path:'/',scenarios:[{name:'State',steps:[{action:'expectText',selector:'#state',value:'Recovered'}]}]},'http://127.0.0.1:'+server.address().port,{timeout:60000});
  assert.equal(profiles.length,6);for(const profile of profiles)assert.equal(profile.passed,true,profile.id+JSON.stringify(profile.issues));
 }finally{if(server)await new Promise(resolve=>server.close(resolve));rmSync(root,{recursive:true,force:true});}
});
