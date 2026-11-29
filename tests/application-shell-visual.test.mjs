import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdirSync} from 'node:fs';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import {chromium as playwright} from 'playwright-core';
import chromium from '@sparticuz/chromium';
import {VISUAL_PROFILES,inspectVisualPage} from '../scripts/project-visual-check.mjs';
const native=createRequire(import.meta.url);
test('actual shared shell target sizes and focus-only skip link pass every browser visual profile',{timeout:30000},async()=>{
 // Render the production component and production CSS. Only Next routing/link
 // transport is replaced; no source classes, computed styles or audit results.
 const source=readFileSync('components/application-shell.tsx','utf8'),exports={};
 const code=ts.transpileModule(source,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText;
 vm.runInNewContext(code,{exports,require:name=>name==='next/navigation'?{usePathname:()=>'/pilot'}:name==='next/link'?({children,...props})=>createElement('a',props,children):native(name)});
 const css=(await postcss([tailwindcss({darkMode:['class'],content:[{raw:source,extension:'tsx'}],theme:{extend:{}},plugins:[]})]).process(readFileSync('app/globals.css','utf8'),{from:'app/globals.css'})).css;
 const html='<!doctype html><html class="dark"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'</style></head><body>'+renderToStaticMarkup(createElement(exports.ApplicationShell,null,createElement('p',null,'Controlled generated application fixture')))+'</body></html>';
 const browser=await playwright.launch({executablePath:await chromium.executablePath(),args:chromium.args.filter(arg=>arg!=='--single-process'),headless:true});
 try{for(const profile of VISUAL_PROFILES){const page=await browser.newPage({viewport:{width:profile.width,height:profile.height},colorScheme:profile.colorScheme,isMobile:profile.isMobile});try{
  await page.setContent(html);const audit=await inspectVisualPage(page,profile);assert.deepEqual(audit.issues,[],profile.id+JSON.stringify(audit.issues));
  const target=profile.isMobile?page.locator('header a[href="/"]'):page.getByRole('link',{name:'Help & preferences'}),bounds=await target.boundingBox();assert.ok(bounds.width>=44&&bounds.height>=44,JSON.stringify(bounds));
  if(process.env.KATIE_SHELL_VISUAL_ARTIFACTS){mkdirSync(process.env.KATIE_SHELL_VISUAL_ARTIFACTS,{recursive:true});await page.screenshot({path:process.env.KATIE_SHELL_VISUAL_ARTIFACTS+'/'+profile.id+'.png'});}
  const skip=page.getByRole('link',{name:'Skip to content'});await skip.focus();const box=await skip.boundingBox();assert.ok(box.width>=44&&box.height>=44&&box.x>=0&&box.y>=0);assert.equal(await skip.evaluate(e=>getComputedStyle(e).clip),'auto');
  if(process.env.KATIE_SHELL_VISUAL_ARTIFACTS){mkdirSync(process.env.KATIE_SHELL_VISUAL_ARTIFACTS,{recursive:true});await page.screenshot({path:process.env.KATIE_SHELL_VISUAL_ARTIFACTS+'/'+profile.id+'-skip-focus.png'});}
 }finally{await page.close();}}}finally{await browser.close();}
});
