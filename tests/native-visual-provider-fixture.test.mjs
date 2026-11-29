import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import sharp from 'sharp';
import {VISUAL_PROFILES,visualManifest,saveVisualEvidence,readVisualEvidence,createVisualComparison,bindVisualReview} from '../scripts/project-visual-check.mjs';
import {nativeVisualProviderFixture} from './helpers/native-visual-provider-fixture.mjs';

async function fixture(t,{failed=false,comparison=false}={}){
 const root=mkdtempSync(join(tmpdir(),'visual-provider-fixture-')),runtime=join(root,'runtime'),workspace=join(root,'source');
 t.after(()=>rmSync(root,{recursive:true,force:true}));mkdirSync(runtime);mkdirSync(workspace);
 const git=(...args)=>execFileSync('git',args,{cwd:workspace,encoding:'utf8',stdio:'pipe'}).trim();
 git('init','-q');writeFileSync(join(workspace,'fixture.txt'),'Synthetic image transport fixture');git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','Synthetic source');
 const identity={projectId:'11111111-1111-4111-8111-111111111111',headSha:git('rev-parse','HEAD'),contractHash:'b'.repeat(64)};
 const profiles=await Promise.all(VISUAL_PROFILES.map(async(p,i)=>({...p,passed:!failed||i!==0,issues:failed&&i===0?[{code:'text-contrast',element:'#state',detail:'Actual audit fixture failure'}]:[],controlsInspected:0,
  image:await sharp({create:{width:p.width,height:p.height,channels:3,background:p.colorScheme==='dark'?'#121212':'#ffffff'}}).jpeg().toBuffer()})));
 const directory=join(runtime,'native-visual-'+identity.headSha+'-fixture');saveVisualEvidence(directory,visualManifest(identity,profiles),profiles);
 if(comparison){const previous=join(root,'previous');saveVisualEvidence(previous,visualManifest({...identity,headSha:'a'.repeat(40)},profiles),profiles);await createVisualComparison(directory,previous);}
 const evidence=readVisualEvidence(directory,identity);
 const body={input:[{role:'user',content:[{type:'input_text',text:'Synthetic review of '+identity.headSha},...evidence.images.map(image=>({type:'input_image',image_url:'data:image/jpeg;base64,'+readFileSync(image.path).toString('base64'),detail:'high'}))]}]};
 const item={type:'message',role:'assistant',content:[{type:'output_text',text:'PASS Synthetic source assertions passed.'}]};
 const stream='event: response.output_item.done\ndata: '+JSON.stringify({type:'response.output_item.done',item})+'\n\nevent: response.completed\ndata: '+JSON.stringify({type:'response.completed',response:{output:[item]}})+'\n\ndata: [DONE]\n\n';
 const options={runtime,workspace,context:identity};
 const response=value=>JSON.parse(value.split('\n').find(line=>line.startsWith('data: ')).slice(6)).item.content[0].text;
 return{body,stream,options,evidence,response};
}

test('synthetic continuation review binds all six actually transmitted capture or comparison JPEGs',async t=>{
 for(const comparison of [false,true]){
  const f=await fixture(t,{comparison}),text=f.response(nativeVisualProviderFixture(f.stream,f.body,f.options));
  assert.match(text,/^PASS /);const review=JSON.parse(text.split('\nVISUAL_REVIEW=')[1]);
  const bound=bindVisualReview(f.evidence,{verdict:'pass',visualReview:review},new Set(f.evidence.images.map(image=>image.sha256)));
  assert.equal(bound.passed,true);assert.equal(bound.headSha,f.options.context.headSha);assert.equal(bound.profiles.length,6);
  assert.equal(Boolean(bound.previousHeadSha),comparison);assert.ok(bound.profiles.every(p=>p.findings.includes('Synthetic provider fixture')));
 }
});
test('synthetic provider preserves failed rendered audit and cannot manufacture a visual pass',async t=>{
 const f=await fixture(t,{failed:true}),text=f.response(nativeVisualProviderFixture(f.stream,f.body,f.options));
 assert.match(text,/^CHANGES_REQUESTED /);const review=JSON.parse(text.split('\nVISUAL_REVIEW=')[1]);
 assert.equal(review.profiles[0].passed,false);assert.match(review.profiles[0].findings,/Actual audit fixture failure/);
 assert.equal(bindVisualReview(f.evidence,{verdict:'changes_requested',visualReview:review},new Set(f.evidence.images.map(image=>image.sha256))).passed,false);
});
test('synthetic review rejects wrong bytes, order, scope and source while leaving nonvisual transport unchanged',async t=>{
 const f=await fixture(t);
 for(const mutate of [body=>body.input[0].content.pop(),body=>body.input[0].content[1].image_url='data:image/jpeg;base64,'+Buffer.from([255,216,255,217]).toString('base64'),body=>body.input[0].content.reverse()]){
  const body=structuredClone(f.body);mutate(body);assert.throws(()=>nativeVisualProviderFixture(f.stream,body,f.options),/six actual SDK images|exact current trusted capture/);
 }
 for(const field of ['projectId','contractHash'])assert.throws(()=>nativeVisualProviderFixture(f.stream,f.body,{...f.options,context:{...f.options.context,[field]:'wrong'}}),/candidate mismatch/);
 assert.equal(nativeVisualProviderFixture(f.stream,{input:[{role:'user',content:[{type:'input_text',text:'No captured visual input'}]}]},f.options),f.stream);
 writeFileSync(join(f.options.workspace,'fixture.txt'),'Different source');execFileSync('git',['add','.'],{cwd:f.options.workspace});execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','Different source'],{cwd:f.options.workspace});
 assert.throws(()=>nativeVisualProviderFixture(f.stream,f.body,f.options),/exact current trusted capture/);
});
