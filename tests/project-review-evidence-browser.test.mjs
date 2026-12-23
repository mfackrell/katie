// The isolated browser check of a whole checkout, with everything real but the application server: what it reports about the
// first screen, and the pictures it leaves for the independent reviewer.
import test,{after,before} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sharp from 'sharp';
import {contractHash,projectMarker} from '../scripts/project-context.mjs';
import {MATRIX_PROFILES,VISUAL_PROFILES,bindVisualReview,createVisualComparison,readVisualEvidence} from '../scripts/project-visual-check.mjs';

const GREY=[90,90,90],GREEN=[30,150,60],GOLD=[140,100,0],css=([r,g,b])=>`rgb(${r},${g},${b})`;
const colour=async(image,x,y)=>{const {data,info}=await sharp(image).raw().toBuffer({resolveWithObject:true}),at=(Math.round(y)*info.width+Math.round(x))*info.channels;return Object.entries({GREY,GREEN,GOLD}).find(([,rgb])=>rgb.every((value,i)=>Math.abs(value-data[at+i])<14))?.[0]??String([...data.subarray(at,at+3)]);};
// A board that is grey at the start, green after a move and gold in a late position, and beside or below it the status.
const page=(direction,more='')=>`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Game</title><style>
html,body{margin:0;background:#fff;color:#111;font:16px sans-serif}main{display:flex;flex-direction:${direction};gap:10px;width:330px;background:#fff}
#board{width:300px;height:370px;border:0;background:${css(GREY)}}#status{margin:0;width:200px;height:24px;background:#eee}${more}</style></head><body><main>
<button id="board" aria-label="Board"></button><p id="status">Your turn</p></main><script>
const board=document.getElementById('board'),status=document.getElementById('status'),set=(colour,text)=>{board.style.background=colour;status.textContent=text;};
board.onclick=()=>set('${css(GREEN)}','Moved');if(new URLSearchParams(location.search).get('position')==='late')set('${css(GOLD)}','Draw');</script></body></html>`;
const MISSING='<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width"><title>Not found</title></head><body><p>This page could not be found.</p></body></html>';
// Stands in for `next start`: the page of the checkout under one path, the application's own not-found answer elsewhere.
const SERVER=`const {createServer}=require('node:http'),{readFileSync}=require('node:fs'),port=Number(process.argv[process.argv.indexOf('--port')+1]);
createServer((request,response)=>{const known=request.url.split('?')[0]==='/game';response.writeHead(known?200:404,{'content-type':'text/html; charset=utf-8'});response.end(known?readFileSync('/app/app/game/page.html'):${JSON.stringify(MISSING)});}).listen(port,'127.0.0.1',()=>console.log('Ready in 1 ms'));`;
const seen=(selector,text)=>({action:'expectText',selector,value:text}),shown=selector=>({action:'expectVisible',selector});
const contract={path:'/game',firstscreen:[{selector:'#board',cells:[3,3]},{selector:'#status'}],scenarios:[
 {name:'A move',steps:[seen('#status','Your turn'),shown('#board'),{action:'click',selector:'#board'},seen('#status','Moved')]},
 {name:'Late position',steps:[{action:'goto',path:'/game?position=late'},seen('#status','Draw'),shown('#board')]}]};
const identity={projectId:'12345678-1234-4234-8234-123456789abc',contractHash:contractHash(contract)},turned=MATRIX_PROFILES.map(profile=>profile.id).filter(id=>id.endsWith('-landscape'));

let root,checkout,dependencies,runtime;
const git=(...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd:checkout,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
before(()=>{
 root=mkdtempSync(join(tmpdir(),'review-evidence-'));checkout=join(root,'checkout');dependencies=join(root,'dependencies');runtime=join(root,'runtime');
 for(const directory of [join(checkout,'app/game'),join(checkout,'node_modules'),join(dependencies,'.vite'),join(dependencies,'next/dist/bin'),runtime])mkdirSync(directory,{recursive:true});
 writeFileSync(join(dependencies,'next/dist/bin/next'),SERVER);git('init','-q');
});
after(()=>rmSync(root,{recursive:true,force:true}));
async function check(html,name){
 writeFileSync(join(checkout,'app/game/page.html'),html);git('add','.');git('commit','-q','-m',name);
 const headSha=git('rev-parse','HEAD'),baseSha=git('rev-list','--max-parents=0','HEAD'),request=join(runtime,'request.md'),output=join(runtime,name+'.json');
 writeFileSync(request,'# Coding request\n\n'+projectMarker({version:1,baseSha,baselineSha:baseSha,allowedPaths:['app/game/'],contract,...identity}));
 const code=`import {checkProject} from ${JSON.stringify(new URL('../scripts/project-browser-check.mjs',import.meta.url).href)};await checkProject(JSON.parse(process.argv[1]));`;
 const child=spawn(process.execPath,['--input-type=module','-e',code,JSON.stringify({request,port:3110,output,dependencies})],{cwd:checkout,env:{PATH:process.env.PATH,HOME:'/tmp',TMPDIR:'/tmp'},stdio:['ignore','ignore','pipe']});
 let errors='';child.stderr.on('data',chunk=>{errors=(errors+chunk).slice(-4000);});
 assert.equal(await new Promise((done,failed)=>{child.once('error',failed);child.once('exit',done);}),0,errors);
 const report=JSON.parse(readFileSync(output,'utf8')),details=JSON.parse(readFileSync(join(runtime,'project-acceptance-details.json'),'utf8')),directory=join(runtime,'project-visual-'+headSha);
 return{report,details,directory,evidence:readVisualEvidence(directory,{...identity,headSha})};
}

test('a page that keeps its first screen passes, and the reviewer sees its last screens and the phone sideways',{timeout:170_000},async()=>{
 // On the wider phone in dark mode the page stands on a picture full of detail. Two of its pictures are too large for a sheet.
 const {width,height,id:detailed}=VISUAL_PROFILES.find(profile=>profile.width===430&&profile.colorScheme==='dark'),picture=await sharp({create:{width,height,channels:3,background:'#fff',noise:{type:'gaussian',mean:128,sigma:100}}}).jpeg({quality:75}).toBuffer();
 const {report,details,directory,evidence}=await check(page('row',`@media (prefers-color-scheme:dark) and (min-width:400px) and (min-height:400px) and (max-width:1000px){html{background:url(data:image/jpeg;base64,${picture.toString('base64')})}body{background:none}}`),'kept');
 assert.equal(report.passed,true,JSON.stringify([report,details]));
 assert.deepEqual(report.checks.map(({name,passed})=>[name,passed]),[['A move',true],['Late position',true]]);
 assert.deepEqual([details.matrix.failures,details.matrix.issues,details.expired],[[],[],false]);
 assert.deepEqual(details.notes,['review-sheets-skipped: larger than 200000 bytes ('+detailed+')']);
 // Two last screens for six pictures: the late position comes first, and each is shown three times.
 const last=['Late position','A move','A move','Late position','Late position','A move'].map(name=>`last screen of "${name}"`);
 assert.deepEqual(evidence.manifest.profiles.map(profile=>profile.panels?.map(panel=>panel.label)),VISUAL_PROFILES.map((profile,i)=>profile.id===detailed?undefined:profile.isMobile?[last[i],'landscape, as opened','landscape, '+last[i]]:[last[i]]));
 assert.deepEqual(evidence.images.map(image=>image.path.split('/').at(-1)),VISUAL_PROFILES.map(({id})=>(id===detailed?'':'review-')+id+'.jpg'));
 for(const profile of evidence.manifest.profiles)for(const {file,label} of [{file:profile.screenshot.file,label:'as opened'},...profile.panels??[]])
  assert.equal(await colour(readFileSync(join(directory,file)),150,150),label.includes('Late')?'GOLD':label.includes('A move')?'GREEN':'GREY',profile.id+' '+label);
 // A review is bound to these pictures: it counts only when the reviewer got exactly them.
 const decision={verdict:'pass',visualReview:{headSha:evidence.manifest.headSha,profiles:VISUAL_PROFILES.map(({id})=>({id,passed:true,findings:'Everything is visible.',comparison:null}))}};
 assert.equal(bindVisualReview(evidence,decision,new Set(evidence.images.map(image=>image.sha256))).passed,true);
 assert.throws(()=>bindVisualReview(evidence,decision,new Set(evidence.manifest.profiles.map(profile=>profile.screenshot.sha256))),/IMAGE_NOT_TRANSMITTED/);
});

test('a page whose status is below the window of a phone held sideways fails there, with the way out, and nowhere else',{timeout:170_000},async()=>{
 const {report,details,directory,evidence}=await check(page('column'),'lost');
 assert.equal(report.passed,false);
 const [issue,...others]=details.matrix.issues;assert.deepEqual([others,details.matrix.failures,details.expired],[[],[],false],JSON.stringify(details));
 assert.deepEqual([issue.code,issue.element,issue.scenarios,issue.source],['first-screen','#status',['A move','Late position'],'target']);
 // 390 px high: the board takes 370, the gap 10, the status 24. 430 px show all of it.
 assert.deepEqual(issue.profiles,turned.slice(0,2));assert.equal(issue.detail,'Not entirely on the first screen: bottom edge 14 px outside the visible area of 844x390 px.');
 assert.deepEqual(report.checks.map(({name,passed})=>[name,passed]),[['A move',false],['Late position',false]]);
 for(const {detail} of report.checks){assert.ok(detail.includes('#status: Not entirely on the first screen'),detail);assert.ok(detail.includes('Remedy: size and arrange the page so that every listed element'),detail);}
 // The captures are upright and see nothing of it. The reviewer sees the page sideways all the same.
 assert.equal(evidence.manifest.passed,true);
 for(const profile of evidence.manifest.profiles.slice(0,2))assert.deepEqual(profile.panels.map(panel=>panel.label).slice(1),['landscape, as opened']);
 // Compared with the candidate of the test before, a phone keeps its sheet, with a last screen sideways where the scenarios
 // passed. The one without a sheet at that time is compared as a pair, like a desktop.
 const before=readdirSync(runtime).map(name=>join(runtime,name)).find(name=>name.includes('project-visual-')&&name!==directory);assert.ok(before,'the test before left its evidence');
 const compared=await createVisualComparison(directory,before);
 assert.deepEqual(compared.manifest.profiles.map(profile=>profile.panels?.length??0),[2,2,3,0,0,0]);
});
