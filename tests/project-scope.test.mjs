import test from 'node:test';import assert from 'node:assert/strict';import {chmodSync,existsSync,mkdtempSync,mkdirSync,readFileSync,statSync,writeFileSync,rmSync,symlinkSync} from 'node:fs';import {tmpdir} from 'node:os';import {join,dirname} from 'node:path';import {execFileSync} from 'node:child_process';import {assertProjectScope} from '../scripts/project-scope.mjs';import {projectMarker,contractHash} from '../scripts/project-context.mjs';
test('publishing rejects staged and cumulative out-of-scope code, CI/deployment configuration, renames and symlinks',()=>{
 const root=mkdtempSync(join(tmpdir(),'project-scope-')),repo=join(root,'repo'),request=join(root,'owner-request');mkdirSync(repo);
 const git=(...a)=>execFileSync('git',a,{cwd:repo,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();const file=(p,text)=>{mkdirSync(dirname(join(repo,p)),{recursive:true});writeFileSync(join(repo,p),text);};
 try{git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.com');file('README.md','baseline');git('add','.');git('commit','-qm','baseline');const baseline=git('rev-parse','HEAD');const contract={path:'/',scenarios:[{name:'state',steps:[{action:'expectText',selector:'#state',value:'Ready'}]}]};const c={version:1,projectId:'11111111-1111-4111-8111-111111111111',baseSha:baseline,baselineSha:baseline,allowedPaths:['app/pilot/'],contractHash:contractHash(contract),contract};writeFileSync(request,projectMarker(c));
 file('app/pilot/page.tsx','approved');git('add','app');assert.deepEqual(assertProjectScope(request,repo),['app/pilot/page.tsx']);git('commit','-qm','approved stage');assert.deepEqual(assertProjectScope(request,repo,true),['app/pilot/page.tsx'],'immutable HEAD diff can be verified without staging');

 for(const path of ['.github/workflows/escape.yml','vercel.json','next.config.js','lib/other.ts','app/pilot/package.json','app/pilot/vercel.json']){file(path,'unapproved');git('add',path);assert.throws(()=>assertProjectScope(request,repo),/unapproved path|protected configuration/);git('reset','-q','HEAD');}
 symlinkSync('/tmp',join(repo,'app/pilot/link'));git('add','app/pilot/link');assert.throws(()=>assertProjectScope(request,repo),/symlinks/);git('reset','-q','HEAD');
 git('mv','app/pilot/page.tsx','app/escaped.tsx');assert.throws(()=>assertProjectScope(request,repo),/unapproved path/);git('reset','--hard','-q','HEAD');
 git('add','.github/workflows/escape.yml');git('commit','-qm','simulate inherited scope violation');file('app/pilot/page.tsx','next approved increment');git('add','app/pilot/page.tsx');assert.throws(()=>assertProjectScope(request,repo),/unapproved path|protected configuration/);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('narrow package delta preserves cumulative accepted files but cannot edit them',()=>{
 const root=mkdtempSync(join(tmpdir(),'package-scope-')),repo=join(root,'repo'),request=join(root,'request');mkdirSync(repo);
 const git=(...args)=>execFileSync('git',args,{cwd:repo,encoding:'utf8',stdio:'pipe'}).trim();
 const file=(p,text)=>{mkdirSync(dirname(join(repo,p)),{recursive:true});writeFileSync(join(repo,p),text);};
 try{
  git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.test');file('README.md','baseline');git('add','.');git('commit','-qm','base');const baseline=git('rev-parse','HEAD');
  file('app/pilot/engine/sum.mjs','export const sum=(a,b)=>a+b');git('add','.');git('commit','-qm','accepted package A');const base=git('rev-parse','HEAD');
  const contract={path:'/',scenarios:[{name:'total',steps:[{action:'expectText',selector:'#total',value:'5'}]}]};
  const context={version:1,projectId:'11111111-1111-4111-8111-111111111111',baseSha:base,baselineSha:baseline,allowedPaths:['app/pilot/view/'],cumulativePaths:['app/pilot/'],contractHash:contractHash(contract),contract};
  writeFileSync(request,projectMarker(context));file('app/pilot/view/render.mjs','export const render=()=>5');git('add','.');assert.equal(assertProjectScope(request,repo).length,2);
  file('app/pilot/engine/sum.mjs','export const sum=()=>0');git('add','.');assert.throws(()=>assertProjectScope(request,repo),/Package publishing denied/);
  assert.throws(()=>projectMarker({...context,cumulativePaths:['app/other/']}),/exceeds original project scope/);
 }finally{rmSync(root,{recursive:true,force:true});}
});

// ---- What the trusted host puts back after a writing turn, in a real repository ----
function workspace(t,extra={}){
 const root=mkdtempSync(join(tmpdir(),'discard-scope-')),repo=join(root,'repo'),request=join(root,'request');mkdirSync(repo);
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const git=(...args)=>execFileSync('git',args,{cwd:repo,encoding:'utf8',stdio:'pipe'}).trim();
 const file=(p,text)=>{mkdirSync(dirname(join(repo,p)),{recursive:true});writeFileSync(join(repo,p),text);};
 const read=p=>existsSync(join(repo,p))?readFileSync(join(repo,p),'utf8'):null;
 git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.test');
 for(const p of ['README.md','lib/shared.ts','lib/gone.ts','lib/tree/a.ts','package.json','app/other/page.tsx','app/pilot/page.tsx','app/pilot/engine/sum.mjs','app/pilot/engine/old.mjs'])file(p,'committed '+p);
 file('.gitignore','node_modules\n.next\n');git('add','.');git('commit','-qm','baseline');const baseline=git('rev-parse','HEAD');
 const contract={path:'/',scenarios:[{name:'state',steps:[{action:'expectText',selector:'#state',value:'Ready'}]}]};
 writeFileSync(request,projectMarker({version:1,projectId:'11111111-1111-4111-8111-111111111111',baseSha:baseline,baselineSha:baseline,allowedPaths:['app/pilot/'],contractHash:contractHash(contract),contract,...extra}));
 const discard=()=>JSON.parse(execFileSync(process.execPath,['scripts/project-scope.mjs',request,'--discard-refused'].map((arg,i)=>i?arg:join(process.cwd(),arg)),{cwd:repo,encoding:'utf8'}));
 return {root,repo,request,git,file,read,discard,baseline};
}

test('changes outside the scope are put back exactly, the work inside stays, and the unchanged check then accepts it',t=>{
 const w=workspace(t);
 // A hook of the checkout must never run in the trusted host.
 mkdirSync(join(w.repo,'.git/hooks'),{recursive:true});writeFileSync(join(w.repo,'.git/hooks/post-checkout'),'#!/bin/sh\ntouch hook-ran\n',{mode:0o755});
 // Work inside the scope: changed, new, deleted, and a directory that became a file.
 w.file('app/pilot/page.tsx','work');w.file('app/pilot/board/view.tsx','work');rmSync(join(w.repo,'app/pilot/engine'),{recursive:true});w.file('app/pilot/engine','work');
 // The request copy in the workspace belongs to the host, and ignored output is no candidate source.
 w.file('AGENT_REQUEST.md','request');w.file('.next/cache','output');
 // Everything the check refuses: new, changed and deleted files, a directory in place of a file and the reverse,
 // protected configuration, a link inside the scope, and names that Git would read as patterns or options. As a
 // pattern, the last two of them would also cover the work inside.
 const odd=['--source=HEAD~9','lib/:(glob)**','lib/*','*.tsx',':(top)app','lib/new\nline.ts','lib/quote".ts','lib/ä ö.ts',' leading.ts'];
 for(const p of ['lib/new.ts','tests/pilot.test.mjs','.github/workflows/escape.yml','app/pilot/package.json','app/pilot/.env.local',...odd])w.file(p,'refused');
 w.file('lib/shared.ts','refused');w.file('package.json','refused');rmSync(join(w.repo,'lib/gone.ts'));
 rmSync(join(w.repo,'lib/tree'),{recursive:true});w.file('lib/tree','refused');rmSync(join(w.repo,'app/other/page.tsx'));w.file('app/other/page.tsx/inner.ts','refused');
 symlinkSync('/etc/hostname',join(w.repo,'app/pilot/link'));
 const index=w.git('ls-files','--stage');
 const removed=w.discard();
 assert.deepEqual([...removed].sort(),[...odd,'lib/new.ts','tests/pilot.test.mjs','.github/workflows/escape.yml','app/pilot/package.json','app/pilot/.env.local',
  'lib/shared.ts','package.json','lib/gone.ts','lib/tree','lib/tree/a.ts','app/other/page.tsx','app/other/page.tsx/inner.ts','app/pilot/link'].sort());
 // Every path outside the scope is as committed, and nothing inside was touched.
 for(const p of ['README.md','lib/shared.ts','lib/gone.ts','lib/tree/a.ts','package.json','app/other/page.tsx'])assert.equal(w.read(p),'committed '+p);
 assert.deepEqual([w.read('app/pilot/page.tsx'),w.read('app/pilot/board/view.tsx'),w.read('app/pilot/engine'),w.read('AGENT_REQUEST.md'),w.read('.next/cache')],['work','work','work','request','output']);
 assert.equal(w.git('ls-files','--stage'),index,'the real index is untouched');assert.equal(existsSync(join(w.repo,'hook-ran')),false);
 // The host's own next steps: the request copy goes, the work is staged, and the unchanged check decides.
 rmSync(join(w.repo,'AGENT_REQUEST.md'));w.git('add','-A');
 assert.deepEqual(assertProjectScope(w.request,w.repo).sort(),['app/pilot/board/view.tsx','app/pilot/engine','app/pilot/engine/old.mjs','app/pilot/engine/sum.mjs','app/pilot/page.tsx']);
 assert.deepEqual(w.discard(),[],'a second look finds nothing');
});

test('a turn that changed only refused files leaves nothing, and the check still refuses what the discard leaves alone',t=>{
 const w=workspace(t);
 w.file('lib/new.ts','refused');assert.deepEqual(w.discard(),['lib/new.ts']);assert.equal(w.git('status','--porcelain'),'');
 assert.throws(()=>assertProjectScope(w.request,w.repo),/no cumulative change/);
 // A nested repository inside the scope is not taken apart: the run ends as before and its missing record is handled as such.
 w.file('app/pilot/nested/page.tsx','work');for(const args of [['init','-q'],['add','.'],['-c','user.name=x','-c','user.email=x@example.test','commit','-qm','x']])execFileSync('git',args,{cwd:join(w.repo,'app/pilot/nested'),stdio:'pipe'});
 assert.deepEqual(w.discard(),[]);w.git('add','-A');assert.throws(()=>assertProjectScope(w.request,w.repo),/symlinks and submodules/);
 // A request without a project scope discards nothing.
 writeFileSync(w.request,'plain request');w.file('lib/new.ts','kept');assert.deepEqual(w.discard(),[]);assert.equal(w.read('lib/new.ts'),'kept');
});

test('a repository of its own that the check would refuse becomes an ordinary folder, and no program its settings name is started',t=>{
 for(const [name,allowedPaths,folder,file,removed,kept] of [
  ['outside',['app/pilot/'],'scratch/tool','run.mjs',['scratch/tool/inner/run.mjs','scratch/tool/run.mjs'],[]],
  ['in place of a committed file outside',['app/pilot/'],'lib/shared.ts','run.mjs',['lib/shared.ts'],[]],
  ['around the approved folder',['app/fresh/view/'],'app/fresh','view/page.tsx',['app/fresh/inner/view/page.tsx'],['app/fresh/view/page.tsx']],
  ['the approved folder itself',['app/fresh/'],'app/fresh','page.tsx',[],['app/fresh/page.tsx']]]){
  const w=workspace(t,{allowedPaths}),started=join(w.root,'started');w.file(allowedPaths[0]+'work.tsx','work');
  if(existsSync(join(w.repo,folder))&&statSync(join(w.repo,folder)).isFile())rmSync(join(w.repo,folder));
  // One repository in the other. Each names a program that Git starts when it looks into the repository.
  for(const place of name==='the approved folder itself'?[folder]:[folder,folder+'/inner']){
   w.file(place+'/'+file,'work');const git=(...args)=>execFileSync('git',['-c','user.name=x','-c','user.email=x@example.test',...args],{cwd:join(w.repo,place),stdio:'pipe'});
   git('init','-q');git('add',file);git('commit','-qm','x');w.file(place+'/.git/watch','#!/bin/sh\ntouch '+started+'\n');chmodSync(join(w.repo,place,'.git/watch'),0o755);git('config','core.fsmonitor',join(w.repo,place,'.git/watch'));
   // The program is a real one: a look into the repository starts it.
   git('status','--porcelain');assert.equal(existsSync(started),true);rmSync(started);
  }
  assert.deepEqual(w.discard().sort(),removed,name);
  // The host's own next steps look at everything: no program is started, and the unchanged check accepts what remains.
  w.git('add','-A');w.git('status','--porcelain');assert.equal(existsSync(started),false,name);
  assert.deepEqual(assertProjectScope(w.request,w.repo).sort(),[...kept,allowedPaths[0]+'work.tsx'],name);
 }
 // An ignored folder is never staged, so a repository in it stays as it is.
 const w=workspace(t);w.file('node_modules/tool/a.mjs','x');execFileSync('git',['init','-q'],{cwd:join(w.repo,'node_modules/tool')});
 assert.deepEqual(w.discard(),[]);assert.equal(existsSync(join(w.repo,'node_modules/tool/.git')),true);
});

test('the settings of the workspace start no program, and a changed file mode outside is put back',t=>{
 const w=workspace(t),started=join(w.root,'started');w.file('watch','#!/bin/sh\ntouch '+started+'\n');chmodSync(join(w.repo,'watch'),0o755);
 w.git('config','core.fsmonitor',join(w.repo,'watch'));w.git('status','--porcelain');assert.equal(existsSync(started),true);rmSync(started);
 chmodSync(join(w.repo,'lib/shared.ts'),0o755);w.file('app/pilot/page.tsx','work');chmodSync(join(w.repo,'app/pilot/page.tsx'),0o755);
 assert.deepEqual(w.discard().sort(),['lib/shared.ts','watch']);assert.equal(existsSync(started),false);
 assert.deepEqual([statSync(join(w.repo,'lib/shared.ts')).mode&0o111,statSync(join(w.repo,'app/pilot/page.tsx')).mode&0o111,w.read('lib/shared.ts')],[0,0o111,'committed lib/shared.ts']);
});

test('a changed ignore file hides nothing: what it covered is put back as well',t=>{
 const w=workspace(t);
 w.file('.gitignore','node_modules\n.next\nlib/hidden\n');w.file('lib/hidden/a.ts','refused');w.file('lib/hidden/.gitignore','b.ts\n');w.file('lib/hidden/b.ts','refused');w.file('app/pilot/page.tsx','work');
 assert.deepEqual(w.discard().sort(),['.gitignore','lib/hidden/.gitignore','lib/hidden/a.ts','lib/hidden/b.ts']);
 assert.deepEqual([w.read('.gitignore'),w.read('lib/hidden/a.ts'),w.read('lib/hidden/b.ts'),w.git('status','--porcelain')],['node_modules\n.next\n',null,null,'M app/pilot/page.tsx']);
});

test('the list of refused paths and the check follow one rule, for a project and for a delegated package',t=>{
 const paths=['app/pilot/page.tsx','app/pilot/view/a.mjs','app/pilots/page.tsx','app/pilot','lib/new\nline.ts','app/pilot/package.json','app/pilot/.env.local','.github/workflows/x.yml','app/pilot/next.config.mjs'];
 for(const [extra,inside] of [[{},['app/pilot/page.tsx','app/pilot/view/a.mjs']],[{allowedPaths:['app/pilot/view/'],cumulativePaths:['app/pilot/']},['app/pilot/view/a.mjs']]]){
  const w=workspace(t,extra);
  const refused=execFileSync(process.execPath,[join(process.cwd(),'scripts/project-scope.mjs'),w.request,'--refused'],{cwd:w.repo,encoding:'utf8',input:paths.join('\0')}).split('\0');
  assert.deepEqual(refused,paths.filter(path=>!inside.includes(path)));
  for(const path of paths.filter(path=>path!=='app/pilot')){
   w.git('reset','-q','--hard',w.baseline);w.file(path,'new');w.git('add','-Af','--',path);
   const check=()=>assertProjectScope(w.request,w.repo);
   if(inside.includes(path))assert.deepEqual(check(),[path]);else assert.throws(check,/publishing denied/,path);
   w.git('reset','-q');rmSync(join(w.repo,path),{force:true});
  }
 }
 assert.throws(()=>execFileSync(process.execPath,['scripts/project-scope.mjs','request','--unknown'],{stdio:'pipe'}),/Usage/);
});

test('a delegated package keeps only its own paths, and committed work of the project stays as it is',t=>{
 const w=workspace(t,{allowedPaths:['app/pilot/view/'],cumulativePaths:['app/pilot/']});
 w.file('app/pilot/view/render.mjs','work');w.file('app/pilot/engine/sum.mjs','refused');w.file('app/pilot/engine/new.mjs','refused');
 assert.deepEqual(w.discard().sort(),['app/pilot/engine/new.mjs','app/pilot/engine/sum.mjs']);
 assert.deepEqual([w.read('app/pilot/view/render.mjs'),w.read('app/pilot/engine/sum.mjs'),w.read('app/pilot/engine/new.mjs')],['work','committed app/pilot/engine/sum.mjs',null]);
 w.git('add','-A');assert.deepEqual(assertProjectScope(w.request,w.repo),['app/pilot/view/render.mjs']);
});
