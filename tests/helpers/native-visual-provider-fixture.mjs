// Synthetic provider transport only. Validate the actual trusted capture and
// SDK image bytes before supplying fixture protocol metadata. This does not
// replace Chromium, host provenance/settlement, or real-model visual judgment.
import assert from 'node:assert/strict';
import {readdirSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {readVisualEvidence,visualHash} from '../../scripts/project-visual-check.mjs';

export function nativeVisualProviderFixture(stream,body,{runtime,workspace,context}){
 const parts=body.input?.filter(item=>item.role==='user').flatMap(item=>item.content??[]).filter(item=>item.type==='input_image')??[];
 if(!parts.length)return stream;
 assert.equal(parts.length,6,'Synthetic review must receive all six actual SDK images');
 const images=parts.map(part=>{
  assert.match(part.image_url,/^data:image\/jpeg;base64,/);
  const bytes=Buffer.from(part.image_url.slice('data:image/jpeg;base64,'.length),'base64');
  return{sha256:visualHash(bytes),bytes:bytes.length};
 });
 const headSha=execFileSync('git',['rev-parse','HEAD'],{cwd:workspace,encoding:'utf8'}).trim();
 const identity={projectId:context.projectId,headSha,contractHash:context.contractHash};
 const captures=readdirSync(runtime,{withFileTypes:true}).filter(entry=>entry.isDirectory()&&entry.name.startsWith('native-visual-'+headSha+'-'))
  .map(entry=>readVisualEvidence(join(runtime,entry.name),identity));
 const evidence=captures.find(capture=>capture.images.every((image,i)=>image.sha256===images[i].sha256&&image.bytes===images[i].bytes));
 assert.ok(evidence,'Synthetic review images must match the exact current trusted capture');
 const {manifest}=evidence;
 const visualReview={headSha,profiles:manifest.profiles.map(p=>({id:p.id,passed:p.passed===true,
  findings:p.passed?'Synthetic provider fixture: actual bound JPEG received; rendered audit passed.':('Actual rendered audit failed: '+p.issues.map(issue=>issue.detail).join('; ')).slice(0,1200),
  comparison:manifest.previousHeadSha?{regression:!p.passed,findings:'Synthetic provider fixture received the exact bound prior/current comparison JPEG; no live-model judgment claimed.'}:null}))};
 const rewrite=value=>{
  if(!value||typeof value!=='object')return;
  if(value.type==='output_text'&&/^(PASS|CHANGES_REQUESTED)(?:\s|$)/.test(value.text??'')){
   assert.ok(!value.text.includes('VISUAL_REVIEW='),'Synthetic response must not supply a second visual verdict');
   if(!manifest.passed)value.text=value.text.replace(/^PASS(?=\s|$)/,'CHANGES_REQUESTED');
   value.text+='\nVISUAL_REVIEW='+JSON.stringify(visualReview);
  }
  for(const child of Object.values(value))if(typeof child==='object')rewrite(child);
 };
 return stream.split('\n').map(line=>{
  if(!line.startsWith('data: ')||line==='data: [DONE]')return line;
  const value=JSON.parse(line.slice(6));rewrite(value);return'data: '+JSON.stringify(value);
 }).join('\n');
}
