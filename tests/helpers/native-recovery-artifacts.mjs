// Disposable GitHub transport for actual captures made by the native host.
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,writeFileSync,chmodSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import JSZip from 'jszip';

export async function archiveNativeVisualEvidence(runtime,root,workflow){
 const staged=join(runtime,'native-recovery-visual-evidence'),archive=new JSZip();let captures=0;
 for(const directory of readdirSync(staged,{withFileTypes:true})){
  if(!/^native-visual-[a-f0-9]{40}-[A-Za-z0-9]{6}$/.test(directory.name))continue;
  assert.ok(directory.isDirectory(),'Captured screenshot directory must be regular');
  const files=readdirSync(join(staged,directory.name),{withFileTypes:true});
  assert.ok(files.some(file=>file.name==='manifest.json'),'Captured manifest is required');
  // The manifest records every picture of a checkpoint: captures, prior captures, review images and their panels.
  const {profiles}=JSON.parse(readFileSync(join(staged,directory.name,'manifest.json'),'utf8'));
  const recorded=profiles.flatMap(p=>[p.screenshot,p.previousScreenshot,p.reviewScreenshot,...(p.panels??[])]).filter(Boolean).map(record=>record.file);
  assert.deepEqual(files.map(file=>file.name).sort(),['manifest.json',...recorded].sort(),'Retain only the exact checkpoint image set');
  for(const file of files){
   assert.ok(file.isFile(),'Captured screenshot files must be regular');
   archive.file(directory.name+'/'+file.name,readFileSync(join(staged,directory.name,file.name)),{createFolders:false});
  }
  captures++;
 }
 assert.equal(captures,1,'Recovery must retain the exact host checkpoint capture');
 const bytes=await archive.generateAsync({type:'nodebuffer',compression:'STORE'});
 writeFileSync(join(root,'visual-artifact.zip'),bytes);
 const id=Number(workflow.id)*10+1;assert.ok(Number.isSafeInteger(id)&&id>0);
 return{id,name:'native-recovery-visual-evidence',expired:false,size_in_bytes:bytes.length,workflow_run:{id:workflow.id,head_sha:workflow.head_sha}};
}

// Retained owner re-entry requires two immutable workflow records simultaneously.
// Keep the earlier run in retained-runs/<runId> and the latest run at root.
// This is only a disposable external GitHub transport; no production authority.
export function readRecoveryArtifact(root,path,binary=false){
 const prefix='/repos/mfackrell/katie/actions/',history=join(root,'retained-runs');
 const dirs=[root,...(existsSync(history)?readdirSync(history,{withFileTypes:true}).map(d=>{
  assert.ok(d.isDirectory()&&/^[1-9][0-9]*$/.test(d.name),'Invalid retained fixture run directory');
  return join(history,d.name);
 }):[])];
 const runs=dirs.map(dir=>{const workflow=JSON.parse(readFileSync(join(dir,'workflow.json'),'utf8'));
  assert.ok(Number.isSafeInteger(workflow.id)&&workflow.id>0,'Invalid fixture workflow id');
  if(dir!==root)assert.equal(dir,join(history,String(workflow.id)),'Retained fixture directory/run mismatch');
  return {dir,workflow};
 });
 assert.equal(new Set(runs.map(r=>r.workflow.id)).size,runs.length,'Ambiguous fixture workflow id');
 const runMatch=runs.find(r=>path===prefix+'runs/'+r.workflow.id);
 if(!binary&&runMatch)return runMatch.workflow;
 const artifactListMatch=runs.find(r=>path===prefix+'runs/'+r.workflow.id+'/artifacts?per_page=100');
 const artifactsFor=r=>JSON.parse(readFileSync(join(r.dir,'artifacts.json'),'utf8'));
 if(!binary&&artifactListMatch)return artifactsFor(artifactListMatch);
 const jobsFor=r=>existsSync(join(r.dir,'jobs.json'))?JSON.parse(readFileSync(join(r.dir,'jobs.json'),'utf8')):null;
 const jobListMatch=runs.find(r=>path===prefix+'runs/'+r.workflow.id+'/jobs?filter=all&per_page=100');
 if(!binary&&jobListMatch){const jobs=jobsFor(jobListMatch);assert.ok(jobs,'Missing fixture job inventory');return jobs;}
 if(binary&&/^\/repos\/mfackrell\/katie\/actions\/jobs\/[1-9][0-9]*\/logs$/.test(path)){
  const matches=runs.flatMap(r=>(jobsFor(r)?.jobs??[]).filter(j=>path===prefix+'jobs/'+j.id+'/logs').map(job=>({r,job})));
  assert.equal(matches.length,1,'Unknown or ambiguous fixture GitHub job: '+path);
  const {r,job}=matches[0];assert.equal(Number(job.run_id),r.workflow.id,'Fixture job belongs to another run');
  return readFileSync(join(r.dir,'job-'+job.id+'.log'));
 }
 const matches=binary?runs.flatMap(r=>artifactsFor(r).artifacts.filter(a=>path===prefix+'artifacts/'+a.id+'/zip').map(artifact=>({r,artifact}))):[];
 assert.equal(matches.length,1,'Unknown or ambiguous fixture GitHub artifact: '+path);
 const {r,artifact}=matches[0];assert.equal(String(artifact.workflow_run.id),String(r.workflow.id));assert.equal(artifact.workflow_run.head_sha,r.workflow.head_sha);
 const files={'native-execution-diagnostics':'artifact.zip','native-recovery-visual-evidence':'visual-artifact.zip'};
 assert.ok(Object.hasOwn(files,artifact.name),'Unknown fixture artifact name');
 const bytes=readFileSync(join(r.dir,files[artifact.name]));assert.equal(bytes.length,artifact.size_in_bytes);return bytes;
}

export function installRecoveryGithubFixture(bin,root){
 const file=join(bin,'gh');
 writeFileSync(file,`#!/usr/bin/env node\nif(process.argv[2]==='auth')process.exit(0);import(${JSON.stringify(import.meta.url)}).then(({readRecoveryArtifact})=>{const path=process.argv[3],result=readRecoveryArtifact(${JSON.stringify(root)},path,path.endsWith('/zip')||path.endsWith('/logs'));process.stdout.write(Buffer.isBuffer(result)?result:JSON.stringify(result));}).catch(error=>{console.error(error);process.exitCode=1;});\n`);
 chmodSync(file,0o700);
}
