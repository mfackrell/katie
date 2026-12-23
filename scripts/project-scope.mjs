import {execFileSync} from 'node:child_process';import {mkdtempSync,readFileSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';import {pathToFileURL} from 'node:url';import {parseProjectContext} from './project-context.mjs';
// What no candidate may ever change, and which paths one may change. The check and the two functions of the host share both.
const protectedName=p=>p==='.github'||p==='.git'||p==='node_modules'||p.startsWith('.env')||/^(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|\.npmrc|vercel\.json|next\.config\.[a-z]+)$/.test(p);
const within=(path,allowed)=>allowed.some(p=>path===p||p.endsWith('/')&&path.startsWith(p));
// Preserved main tool, executed only after staging, before every push. Inspect
// the entire staged tree against the original approved project baseline, so
// inherited, renamed, deleted and newly added paths cannot escape this scope.
export function assertProjectScope(request,workspace=process.cwd(),verifyCommitted=false){
 const c=parseProjectContext(readFileSync(request,'utf8'));if(!c)return;
 const git=args=>execFileSync('git',['-c','core.fsmonitor=false',...args],{cwd:workspace,encoding:'utf8',timeout:10000,maxBuffer:1024*1024});
 git(['merge-base','--is-ancestor',c.baselineSha,'HEAD']);git(['merge-base','--is-ancestor',c.baseSha,'HEAD']);
 const changed=git(['diff',...(verifyCommitted?[]:['--cached']),'--no-ext-diff','--no-renames','--name-only','-z',c.baselineSha,...(verifyCommitted?['HEAD']:['--'])]).split('\0').filter(Boolean);
 if(!changed.length)throw Error('No file was changed: the candidate is identical to the approved baseline');
 for(const path of changed){if(path.split('/').some(protectedName))throw Error('Project publishing denied: protected configuration '+path);if(!within(path,c.cumulativePaths??c.allowedPaths))throw Error('Project publishing denied: unapproved path '+path);const mode=git(['ls-files','--stage','--',path]).split(' ')[0];if(mode==='120000'||mode==='160000')throw Error('Project publishing denied: symlinks and submodules are unavailable');}
 if(c.cumulativePaths){
  const delta=git(['diff',...(verifyCommitted?[]:['--cached']),'--no-ext-diff','--no-renames','--name-only','-z',c.baseSha,...(verifyCommitted?['HEAD']:['--'])]).split('\0').filter(Boolean);
  for(const path of delta)if(!within(path,c.allowedPaths))throw Error('Package publishing denied: undelegated path '+path);
 }
 return changed;
}
// The changed paths that the check above refuses by their path alone. The trusted host leaves these files out of a save in
// the middle of a turn. Nothing is approved here.
export function refusedPaths(request,paths){
 const c=parseProjectContext(readFileSync(request,'utf8'));
 return c?paths.filter(path=>path.split('/').some(protectedName)||!within(path,c.cumulativePaths??c.allowedPaths)||!within(path,c.allowedPaths)):[];
}
// The trusted host calls this after every writing turn, before the work is saved. A change to HEAD that the check above
// refuses never leaves the runner: a committed file returns to its committed state and a new file is removed. Nothing is
// approved here either. The unchanged check still decides about what remains. A private index leaves the real one untouched.
export function discardRefusedChanges(request,workspace=process.cwd()){
 if(!parseProjectContext(readFileSync(request,'utf8')))return [];
 const scratch=mkdtempSync(join(tmpdir(),'project-scope-')),discarded=new Set();
 const git=(args,input)=>execFileSync('git',['--literal-pathspecs','-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',...args],{cwd:workspace,env:{...process.env,GIT_INDEX_FILE:join(scratch,'index')},input,encoding:'utf8',timeout:20000,maxBuffer:8*1024*1024,stdio:['pipe','pipe','pipe']});
 try{
  // An ignore file that returns to its committed state can uncover more changes, so the look is repeated.
  for(let look=0;look<3;look++){
   git(['read-tree','HEAD']);
   // A new folder that is a repository of its own would be staged as one link to a commit, and a later command that looks
   // into it would run the programs its settings name. Where the check refuses such a link, the folder becomes ordinary first.
   for(let nested;(nested=refusedPaths(request,git(['ls-files','--others','--exclude-standard','-z']).split('\0').filter(path=>path.endsWith('/')).map(path=>path.slice(0,-1)))).length;)
    for(const path of nested)rmSync(join(workspace,path,'.git'),{recursive:true});
   git(['add','-A']);
   const entries=git(['diff','--cached','--raw','--no-ext-diff','--no-renames','-z','HEAD','--']).split('\0'),changes=[];
   for(let i=0;i+1<entries.length;i+=2){const [before,after]=entries[i].split(' ');if(entries[i+1]!=='AGENT_REQUEST.md')changes.push({path:entries[i+1],added:before===':000000',link:after==='120000'});}
   const outside=new Set(refusedPaths(request,changes.map(({path})=>path))),refused=changes.filter(({path,link})=>link||outside.has(path));
   if(!refused.length)break;
   // New files go first, so that a committed file or folder whose place one of them took can return.
   for(const [args,added] of [[['rm','-f','-q'],true],[['restore','--source=HEAD','--staged','--worktree'],false]]){
    const paths=refused.filter(change=>change.added===added).map(({path})=>path);
    if(paths.length)git([...args,'--pathspec-from-file=-','--pathspec-file-nul'],paths.join('\0')+'\0');
   }
   for(const {path} of refused)discarded.add(path);
  }
  return [...discarded];
 }finally{rmSync(scratch,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){try{
 const [request,mode,...rest]=process.argv.slice(2);
 if(!request||rest.length||mode!==undefined&&!['--verify-committed','--refused','--discard-refused'].includes(mode))throw Error('Usage: project-scope.mjs PRESERVED_REQUEST [--verify-committed|--refused|--discard-refused]');
 if(mode==='--refused')process.stdout.write(refusedPaths(request,readFileSync(0,'utf8').split('\0').filter(Boolean)).join('\0'));
 else if(mode==='--discard-refused')process.stdout.write(JSON.stringify(discardRefusedChanges(request)));
 else assertProjectScope(request,process.cwd(),mode==='--verify-committed');
}catch(e){console.error(String(e.message).slice(0,700));process.exitCode=1;}}
