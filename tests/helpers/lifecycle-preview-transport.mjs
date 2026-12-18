// Disposable Preview transport: real local candidate/Chromium, real production
// receipt validator. GitHub/Vercel publication is synthetic and is NOT evidence
// of a deployed production task. No deployment or production mutation occurs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {readFileSync,writeFileSync,existsSync,statSync,cpSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {sanitizeEvidence} from '../../scripts/benchmark/native-execution-evidence.mjs';
// Keep the exact trusted runner receipt after the disposable candidate/runtime
// are removed by the outer qualification. No acceptance result is rewritten.
export function preserveFinalBrowserEvidence(runtime,destination,label){
 mkdirSync(destination,{recursive:true});
 for(const name of ['final-project-browser.json','final-project-browser-attempt.json']){
  const file=join(runtime,name);if(!existsSync(file))continue;
  const stat=statSync(file);if(!stat.isFile()||stat.size>128*1024)throw Error('Final browser diagnostic exceeds bounds');
  cpSync(file,join(destination,label+'-'+name));
 }
}
export const syntheticPreviewOrigin='https://katie-123456789-synthetic.vercel.app';
export function previewTransport(real,{fixture,trace}){
 const bound=(preview,contract,projectId)=>{
  assert.equal(new URL(preview.url).origin,syntheticPreviewOrigin);
  assert.equal(preview.headSha,fixture.completion.reviewedHeadSha);
  assert.equal(projectId,fixture.context.projectId);
  assert.deepEqual(JSON.parse(JSON.stringify(contract)),fixture.context.contract);
 };
 const transport=preview=>{
  const run=async(actualContract,origin,options)=>{
   assert.deepEqual(JSON.parse(JSON.stringify(actualContract)),fixture.context.contract);assert.equal(origin,syntheticPreviewOrigin);assert.equal(options.deployed,true);assert.ok(Array.isArray(options.cookies));assert.equal(options.cookies.length,1);assert.equal(options.cookies[0].url,syntheticPreviewOrigin+'/');assert.equal(Object.hasOwn(options.cookies[0],'domain'),false);
   const candidate=fixture.continued,output=join(candidate.runtime,'final-project-browser.json');
   const module=join(candidate.runtime,'project-tools/project-browser-check.mjs');
   const code=`import {checkProject} from ${JSON.stringify(module)}; const r=await checkProject(JSON.parse(process.argv[1])); if(!r?.passed)process.exitCode=1;`;
   const child=spawn(process.execPath,['--input-type=module','-e',code,JSON.stringify({request:join(candidate.runtime,'request.md'),port:3110,output,dependencies:join(candidate.runtime,'project-dependencies/node_modules')})],{cwd:candidate.workspace,env:{PATH:process.env.PATH,HOME:'/tmp',TMPDIR:'/tmp',NODE_ENV:'production'},stdio:['ignore','pipe','pipe']});
   let log='';for(const stream of [child.stdout,child.stderr])stream.on('data',b=>{log=(log+b).slice(-5000);});
   let timedOut=false;
   const timer=setTimeout(()=>{timedOut=true;child.kill('SIGKILL');},180000);
   const outcome=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal}));});clearTimeout(timer);
   let receipt,receiptReadError;
   try{if(statSync(output).size>64*1024)throw Error('Final browser receipt exceeds64KiB');receipt=JSON.parse(readFileSync(output,'utf8'));}
   catch(error){receiptReadError=String(error.message).slice(0,240);}
   const attempt={version:1,...outcome,timedOut,log:sanitizeEvidence(log,[],5000),...(receipt?{receipt}:{receiptReadError})};
   fixture.finalBrowserAttempt=attempt;
   writeFileSync(join(candidate.runtime,'final-project-browser-attempt.json'),JSON.stringify(attempt,null,2)+'\n');
   trace.push({boundary:'actual_local_final_browser_attempt',code:outcome.code,signal:outcome.signal,timedOut,passed:receipt?.passed});
   assert.equal(outcome.code,0,JSON.stringify(attempt).slice(0,12000));
   assert.ok(receipt,receiptReadError);
   assert.equal(receipt.passed,true);assert.equal(receipt.headSha,preview.headSha);assert.equal(receipt.contractHash,fixture.context.contractHash);
   fixture.finalBrowser=receipt;trace.push({boundary:'actual_local_final_browser',head:receipt.headSha,contractHash:receipt.contractHash});return receipt.checks;
  };
  const request=async (url,options)=>{
   assert.equal(new URL(url).origin,syntheticPreviewOrigin);
   if(options.headers?.['x-vercel-protection-bypass']){
    assert.equal(options.headers['x-vercel-protection-bypass'],'fixture-only-edge-secret');
    return new Response(null,{status:302,headers:{'set-cookie':'_vercel_jwt=fixture-host-cookie; Path=/; Secure; HttpOnly','location':'/'}});
   }
   assert.equal(options.headers?.cookie,'_vercel_jwt=fixture-host-cookie');
   return new Response('Synthetic deployment transport; actual candidate checked separately',{status:200});
  };
  const captures=async()=>{
   const dir=join(fixture.continued.runtime,'project-visual-'+preview.headSha),manifest=JSON.parse(readFileSync(join(dir,'manifest.json')));
   assert.equal(manifest.headSha,preview.headSha);assert.equal(manifest.contractHash,fixture.context.contractHash);
   return manifest.profiles.map(profile=>({...profile,image:readFileSync(join(dir,profile.screenshot.file))}));
  };
  return {run,request,captures};
 };
 // Synthetic edge authentication only. No real deployment or provider credential.
 const edge=async work=>{
  const priorSecret=process.env.PROJECT_PREVIEW_BYPASS_SECRET,priorPattern=process.env.PROJECT_PREVIEW_HOST_PATTERN;
  process.env.PROJECT_PREVIEW_BYPASS_SECRET='fixture-only-edge-secret';
  process.env.PROJECT_PREVIEW_HOST_PATTERN='^katie-([a-z0-9]{9})-synthetic\\.vercel\\.app$';
  try{return await work();}finally{
   if(priorSecret===undefined)delete process.env.PROJECT_PREVIEW_BYPASS_SECRET;else process.env.PROJECT_PREVIEW_BYPASS_SECRET=priorSecret;
   if(priorPattern===undefined)delete process.env.PROJECT_PREVIEW_HOST_PATTERN;else process.env.PROJECT_PREVIEW_HOST_PATTERN=priorPattern;
  }
 };
 return {...real,
  verifyDeployedPreview:async(preview,contract,projectId)=>{
   bound(preview,contract,projectId);const {run,request,captures}=transport(preview);
   return edge(()=>real.verifyDeployedPreview(preview,contract,projectId,request,run,captures));
  },
  // The scheduler's incremental acceptance over the same synthetic edge: the
  // actual local candidate is checked once, and every unit of the matrix is
  // answered from that one trusted receipt and its stored pictures. The
  // synthetic origin renders no control page, so nothing is excused.
  advanceDeployedPreview:async(preview,contract,projectId,deps,...rest)=>{
   bound(preview,contract,projectId);const {run,request,captures}=transport(preview);let checks=null,pictures=null;
   const runUnits=async(actualContract,origin,units,options)=>{
    for(const unit of units){
     let result;
     if(unit.kind==='control')result={id:unit.profile,available:false,reason:'Synthetic deployment transport renders no control page',issues:[]};
     else if(unit.kind==='scenario-matrix'){checks??=await run(actualContract,origin,options);result={check:checks[unit.scenario],record:null};assert.ok(result.check,'No trusted receipt for '+unit.id);}
     else{pictures??=await captures();result=pictures.find(capture=>capture.id===unit.profile);assert.ok(result,'No stored picture for '+unit.id);}
     await options.onUnit({unit,status:'complete',started:true,seconds:0,result});
    }
   };
   return edge(()=>real.advanceDeployedPreview(preview,contract,projectId,{...deps,request,runUnits},...rest));
  }};
}
