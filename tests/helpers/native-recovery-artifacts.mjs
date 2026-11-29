// Disposable GitHub transport for actual captures made by the native host.
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,writeFileSync,chmodSync} from 'node:fs';
import {join} from 'node:path';
import JSZip from 'jszip';

export async function archiveNativeVisualEvidence(runtime,root,workflow){
 const staged=join(runtime,'native-recovery-visual-evidence'),archive=new JSZip();let captures=0;
 for(const directory of readdirSync(staged,{withFileTypes:true})){
  if(!/^native-visual-[a-f0-9]{40}-[A-Za-z0-9]{6}$/.test(directory.name))continue;
  assert.ok(directory.isDirectory(),'Captured screenshot directory must be regular');
  const files=readdirSync(join(staged,directory.name),{withFileTypes:true});
  assert.ok([7,19].includes(files.length),'Retain only the exact checkpoint image set');
  assert.ok(files.some(file=>file.name==='manifest.json'),'Captured manifest is required');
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

export function readRecoveryArtifact(root,path,binary=false){
 const workflow=JSON.parse(readFileSync(join(root,'workflow.json'),'utf8'));
 const prefix='/repos/mfackrell/katie/actions/';
 if(!binary&&path===prefix+'runs/'+workflow.id)return workflow;
 const artifacts=JSON.parse(readFileSync(join(root,'artifacts.json'),'utf8'));
 if(!binary&&path===prefix+'runs/'+workflow.id+'/artifacts?per_page=100')return artifacts;
 const matches=binary?artifacts.artifacts.filter(a=>path===prefix+'artifacts/'+a.id+'/zip'):[];
 assert.equal(matches.length,1,'Unknown or ambiguous fixture GitHub artifact: '+path);
 const artifact=matches[0];assert.equal(String(artifact.workflow_run.id),String(workflow.id));assert.equal(artifact.workflow_run.head_sha,workflow.head_sha);
 const files={'native-execution-diagnostics':'artifact.zip','native-recovery-visual-evidence':'visual-artifact.zip'};
 assert.ok(Object.hasOwn(files,artifact.name),'Unknown fixture artifact name');
 const bytes=readFileSync(join(root,files[artifact.name]));assert.equal(bytes.length,artifact.size_in_bytes);return bytes;
}

export function installRecoveryGithubFixture(bin,root){
 const file=join(bin,'gh');
 writeFileSync(file,`#!/usr/bin/env node\nif(process.argv[2]==='auth')process.exit(0);import(${JSON.stringify(import.meta.url)}).then(({readRecoveryArtifact})=>{const path=process.argv[3],result=readRecoveryArtifact(${JSON.stringify(root)},path,path.endsWith('/zip'));process.stdout.write(Buffer.isBuffer(result)?result:JSON.stringify(result));}).catch(error=>{console.error(error);process.exitCode=1;});\n`);
 chmodSync(file,0o700);
}
