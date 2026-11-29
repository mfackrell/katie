import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import postcss from 'postcss';
import tailwind from 'tailwindcss';
import {runVisualChecks} from '../../scripts/project-browser-engine.mjs';
import {nativeBenchmarkContext,nativeBenchmarkDirectory,nativeBenchmarkRoute} from './native-benchmark-fixture.mjs';

test('frozen benchmark shell renders the approved isolated synthetic route in all six profiles',{timeout:90000},async()=>{
 const baseline='0015bcdb8ac9ad94b7c74d1a4cd76737903b1319',native=createRequire(import.meta.url);
 const read=path=>execFileSync('git',['show',baseline+':'+path],{encoding:'utf8',stdio:'pipe'});
 const shellSource=read('components/application-shell.tsx'),layoutSource=read('app/layout.tsx');
 const css=(await postcss([tailwind({darkMode:['class'],content:[{raw:shellSource+layoutSource,extension:'tsx'}],theme:{extend:{}},plugins:[]})]).process(read('app/globals.css'),{from:undefined})).css;
 let route=nativeBenchmarkRoute,server;
 const load=(source,require)=>{const exports={};vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS}}).outputText,{exports,require,process:{env:{}}});return exports;};
 const shell=load(shellSource,name=>name==='next/navigation'?{usePathname:()=>route}:name==='next/link'?{default:props=>createElement('a',props)}:native(name));
 const layout=load(layoutSource,name=>name==='./globals.css'?{}:name==='@/components/application-shell'?shell:native(name));
 const context=nativeBenchmarkContext('11111111-1111-4111-8111-111111111111',baseline,{recovery:true});
 assert.equal(context.contract.path,nativeBenchmarkRoute);assert.equal(context.baselineSha,baseline);
 assert.deepEqual(context.allowedPaths,[nativeBenchmarkDirectory,'tests/native-recovery-synthetic.test.mjs']);
 try{
  server=createServer((req,res)=>{
   route=new URL(req.url,'http://fixture.local').pathname;
   const html=renderToStaticMarkup(createElement(layout.default,null,createElement('div',{id:'state'},'Recovered')));
   res.setHeader('content-type','text/html');res.end('<!doctype html>'+html.replace('<body>','<head><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'</style></head><body>'));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const profiles=await runVisualChecks(context.contract,origin,{timeout:60000});
  assert.equal(profiles.length,6);for(const profile of profiles)assert.equal(profile.passed,true,profile.id+JSON.stringify(profile.issues));
  const legacy=await runVisualChecks({...context.contract,path:'/pilot'},origin,{timeout:60000});
  assert.ok(legacy.some(profile=>!profile.passed),'The unchanged legacy chrome still fails the real audit; the test does not hide or relax it');
 }finally{if(server)await new Promise(resolve=>server.close(resolve));}
});
