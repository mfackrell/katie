// The browser stage of the verifier over a whole checkout, with everything real but the application server. A test can also
// move the clock forward, to see what the stage does when its time runs out.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {contractHash,projectMarker} from '../../scripts/project-context.mjs';
import {readVisualEvidence} from '../../scripts/project-visual-check.mjs';

const MISSING='<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width"><title>Not found</title></head><body><p>This page could not be found.</p></body></html>';
// Stands in for `next start`: the page of the checkout under one path, the application's own not-found answer elsewhere.
const SERVER=`const {createServer}=require('node:http'),{readFileSync}=require('node:fs'),port=Number(process.argv[process.argv.indexOf('--port')+1]);
createServer((request,response)=>{const known=request.url.split('?')[0]==='/game';response.writeHead(known?200:404,{'content-type':'text/html; charset=utf-8'});response.end(known?readFileSync('/app/app/game/page.html'):${JSON.stringify(MISSING)});}).listen(port,'127.0.0.1',()=>console.log('Ready in 1 ms'));`;
const CHECK=JSON.stringify(new URL('../../scripts/project-browser-check.mjs',import.meta.url).href),ENGINE=JSON.stringify(new URL('../../scripts/project-browser-engine.mjs',import.meta.url).href);
const PLAIN=`import {checkProject} from ${CHECK};await checkProject(JSON.parse(process.argv[1]).input);`;
// The clock jumps when browser number `opened` is about to open its page, or when browser number `closed` was closed. The
// stage starts one browser for each profile: ten for the control, ten for the matrix and six for the captures. It jumps by
// `by` milliseconds, or so far that `left` are left of the time of the whole stage.
const JUMPING=`import {chromium as playwright} from ${JSON.stringify(import.meta.resolve('playwright-core'))};
import {runIsolatedProjectCheck} from ${CHECK};import {acceptanceBudget,prepareTrustedChromium} from ${ENGINE};
const {input,contract,jump}=JSON.parse(process.argv[1]),browserExecutablePath=await prepareTrustedChromium(),now=Date.now,launch=playwright.launch.bind(playwright);
let browsers=0,ahead=0;const started=now(),total=acceptanceBudget(contract).totalMs,leap=()=>{ahead=jump.by??started+total-jump.left-now();};Date.now=()=>now()+ahead;
playwright.launch=async options=>{const browser=await launch(options),number=++browsers,close=browser.close.bind(browser),open=browser.newContext.bind(browser);
 browser.newContext=async settings=>{const context=await open(settings);if(number===jump.opened)leap();return context;};browser.close=async()=>{await close();if(number===jump.closed)leap();};return browser;};
await runIsolatedProjectCheck({...input,browserExecutablePath});process.exit(0);`;

export function browserStage(contract){
 const identity={projectId:'12345678-1234-4234-8234-123456789abc',contractHash:contractHash(contract)};
 const root=mkdtempSync(join(tmpdir(),'browser-stage-')),checkout=join(root,'checkout'),dependencies=join(root,'dependencies'),runtime=join(root,'runtime');
 for(const directory of [join(checkout,'app/game'),join(checkout,'node_modules'),join(dependencies,'.vite'),join(dependencies,'next/dist/bin'),runtime])mkdirSync(directory,{recursive:true});
 const git=(...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd:checkout,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 writeFileSync(join(dependencies,'next/dist/bin/next'),SERVER);git('init','-q');
 return {runtime,remove:()=>rmSync(root,{recursive:true,force:true}),
  async check(html,name,jump){
   writeFileSync(join(checkout,'app/game/page.html'),html);git('add','.');git('commit','-q','--allow-empty','-m',name);
   const headSha=git('rev-parse','HEAD'),baseSha=git('rev-list','--max-parents=0','HEAD'),request=join(runtime,'request.md'),output=join(runtime,name+'.json');
   writeFileSync(request,'# Coding request\n\n'+projectMarker({version:1,baseSha,baselineSha:baseSha,allowedPaths:['app/game/'],contract,...identity}));
   const child=spawn(process.execPath,['--input-type=module','-e',jump?JUMPING:PLAIN,JSON.stringify({input:{request,port:3110,output,dependencies},contract,jump})],{cwd:checkout,env:{PATH:process.env.PATH,HOME:'/tmp',TMPDIR:'/tmp'},stdio:['ignore','ignore','pipe']});
   let errors='';child.stderr.on('data',chunk=>{errors=(errors+chunk).slice(-4000);});
   assert.equal(await new Promise((done,failed)=>{child.once('error',failed);child.once('exit',done);}),0,errors);
   const report=JSON.parse(readFileSync(output,'utf8')),details=JSON.parse(readFileSync(join(runtime,'project-acceptance-details.json'),'utf8')),directory=join(runtime,'project-visual-'+headSha);
   return {report,details,directory,evidence:existsSync(directory)?readVisualEvidence(directory,{...identity,headSha}):null};
  }};
}
