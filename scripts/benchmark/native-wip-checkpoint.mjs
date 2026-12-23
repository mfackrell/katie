// Trusted host only. WIP tags preserve source, never execution authority or a
// reviewed candidate. No checkout, real-index mutation, grant or ledger writes.
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,openSync,closeSync,fstatSync,lstatSync,readSync,constants} from 'node:fs';
import {join} from 'node:path';
import {protectedGitConfig} from './native-trust-boundary.mjs';
import {sanitizeEvidence} from './native-execution-evidence.mjs';

// Linux native hosts: anchor each component to an already-open directory, so
// a concurrent rename/symlink swap cannot redirect a read outside the workspace.
function readSource(workspace,path){
 const descriptors=[];
 try{
  let fd=openSync(workspace,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);descriptors.push(fd);
  const parts=path.split('/');
  for(let i=0;i<parts.length;i++){
   fd=openSync(`/proc/self/fd/${fd}/${parts[i]}`,constants.O_RDONLY|constants.O_NOFOLLOW|
    (i<parts.length-1?constants.O_DIRECTORY:constants.O_NONBLOCK));descriptors.push(fd);
  }
  const st=fstatSync(fd);
  if(!st.isFile()||st.nlink!==1||st.size>4*1024*1024)throw Error('NATIVE_WIP_SOURCE_DENIED');
  const buffer=Buffer.alloc(4*1024*1024+1);let length=0,n;
  while(length<buffer.length&&(n=readSync(fd,buffer,length,buffer.length-length,null))>0)length+=n;
  if(length>4*1024*1024)throw Error('NATIVE_WIP_SOURCE_DENIED');
  return {content:buffer.subarray(0,length),mode:st.mode&0o111?'100755':'100644'};
 }catch(error){if(error.code==='ENOENT')return null;throw error;}
 finally{for(const fd of descriptors.reverse())closeSync(fd);}
}

export function createNativeWipCheckpointer({workspace,tempRoot,toolsRoot,requestFile,
 context,identity,secrets=[],expectedHead,leaveOutRefused=false}){
 const deny=()=>{throw Error('NATIVE_WIP_CHECKPOINT_DENIED');};
 if(!context?.allowedPaths?.length||context.projectId!==identity.projectId||
    !/^[a-f0-9-]{36}$/.test(identity.taskId)||
    !/^[0-9]+$/.test(identity.runId)||! /^[0-9]+$/.test(identity.runAttempt))deny();
 let sequence=0,last=null;
 const git=(args,env,input)=>execFileSync('git',[...protectedGitConfig,...args],{
  cwd:workspace,env, input,encoding:'utf8',timeout:20000,maxBuffer:8*1024*1024,stdio:['pipe','pipe','pipe']}).trim();
 const baseEnv={...process.env};
 // The trusted host, not a caller-supplied Git index, owns each snapshot.
 delete baseEnv.GIT_INDEX_FILE;
 // Changes that can never be part of the candidate: symbolic links, and every path that the scope check refuses. With
 // leaveOutRefused such a change does not end the run in the middle of a turn. It is left out of the saved work and is
 // never read. The host puts it back when the turn ends. Everything else is checked as before.
 const refused=changed=>{
  if(!leaveOutRefused||!changed.length)return new Set();
  const outside=execFileSync(process.execPath,[join(toolsRoot,'project-scope.mjs'),requestFile,'--refused'],{
   cwd:workspace,env:baseEnv,input:changed.join('\0'),encoding:'utf8',timeout:20000,maxBuffer:8*1024*1024,stdio:['pipe','pipe','pipe']}).split('\0').filter(Boolean);
  return new Set([...outside,...changed.filter(path=>{try{return lstatSync(join(workspace,path)).isSymbolicLink();}catch{return false;}})]);
 };
 // The bounds within which a later host restores a record (prepareRecovery), for everything that changed since the task began.
 const restorable=(tree,env)=>{
  const changes=git(['diff-tree','-r','--no-renames','-z',context.baseSha,tree],env).split('\0').filter(Boolean);
  const paths=changes.filter((_,i)=>i%2),blobs=changes.filter((_,i)=>i%2===0).map(entry=>entry.split(' ')[3]).filter(blob=>!/^0+$/.test(blob));
  const bytes=blobs.length?git(['cat-file','--batch-check=%(objectsize)'],env,blobs.join('\n')).split('\n').reduce((sum,size)=>sum+Number(size),0):0;
  return paths.length<=200&&bytes<=4*1024*1024&&!paths.some(path=>/[\x00-\x1f\x7f\\]/.test(path));
 };
 return {save({phase,reviewFindings='',lastCompleted={},boundary=false}){
  if(!(boundary?['implementation','review','repair','final-review','do_completion']:['implementation','repair']).includes(phase))return null;
  const scratch=mkdtempSync(join(tempRoot,'wip-'));
  const env={...baseEnv,GIT_INDEX_FILE:join(scratch,'index')};
  try{
   const head=git(['rev-parse','HEAD'],env);
   if(head!==expectedHead())deny();
   git(['read-tree',head],env);
   const changed=[...new Set(git(['ls-files','--modified','--deleted','--others','--exclude-standard','-z'],env).split('\0').filter(Boolean))];
   const left=refused(changed),paths=changed.filter(path=>!left.has(path));
   if(paths.length>200)deny();
   let bytes=0;
   for(const path of paths){
    if(path==='AGENT_REQUEST.md'&&!git(['ls-files','--',path],env))continue;
    if(path.startsWith('/')||path.split('/').some(p=>!p||p==='.'||p==='..')||
       !context.allowedPaths.some(p=>path===p||p.endsWith('/')&&path.startsWith(p)))deny();
    const source=readSource(workspace,path);
    if(!source){git(['update-index','--force-remove','--',path],env);continue;}
    const {content,mode}=source;bytes+=content.length;
    if(bytes>4*1024*1024||secrets.filter(s=>typeof s==='string'&&s.length>=8).some(s=>content.includes(Buffer.from(s))))deny();
    // Do not run repository-configured clean filters in the credentialed host.
    const blob=git(['hash-object','-w','--no-filters','--stdin'],env,content);
    git(['update-index','--add','--cacheinfo',mode,blob,path],env);
   }
   const tree=git(['write-tree'],env);
   const clean=tree===git(['rev-parse',head+'^{tree}'],env);
   if(clean&&!boundary)return null;
   // The next run of a plan starts from the newest record. One that every host refuses would stop the task for good.
   if(leaveOutRefused&&!restorable(tree,env))deny();
   // Validate the frozen cumulative scope using the unchanged trusted gates.
   for(const tool of boundary&&clean&&phase==='implementation'&&head===context.baseSha?[]:['project-scope.mjs','recovery-scope.mjs'])execFileSync(process.execPath,[join(toolsRoot,tool),requestFile],{
    cwd:workspace,env,timeout:20000,stdio:'pipe'});
   const metadata={version:boundary?2:1,kind:'native-unverified-wip',verification:'unverified',
    ...identity,originalBaselineSha:context.baselineSha,baseSha:context.baseSha,
    approvedScope:{hash:identity.approvedScopeHash,allowedPaths:context.allowedPaths,contractHash:context.contractHash},
    phase,sourceTreeSha:tree,completedCheckpointSha:head,
    // Adaptive v2 reconstructs complete repair instructions from authenticated
    // lifecycle evidence. This redundant display text is only a summary; legacy
    // checkpoints retain their original 12KB instruction transport.
    reviewFindings:sanitizeEvidence(reviewFindings,secrets,lastCompleted?.adaptiveRepair?.version===2?1600:12000),lastCompleted,
    savedAt:new Date().toISOString()};
   const message=JSON.stringify(metadata);
   if(Buffer.byteLength(message)>24000)throw Object.assign(Error('NATIVE_WIP_CHECKPOINT_DENIED: metadata exceeds byte limit'),{code:'NATIVE_WIP_METADATA_LIMIT',bytes:Buffer.byteLength(message),limit:24000});
   // Every request is saved before it is sent. Under a plan, one that changed neither the source nor the position names only a
   // later settled request: it leaves no further tag, because a task keeps all of its tags and every reader bounds their number.
   const settled=leaveOutRefused?last?.record.lastCompleted?.modelCall:null;
   const same=settled&&lastCompleted?.modelCall?{...metadata,lastCompleted:{...lastCompleted,modelCall:settled}}:metadata;
   if(last?.tree===tree&&last.phase===phase&&last.message===JSON.stringify({...same,savedAt:last.savedAt}))return last.record;
   const sha=git(['-c','user.name=katie-unverified-wip','-c','user.email=katie-native-checkpoint@users.noreply.github.com',
    'commit-tree',tree,'-p',head,...(last?['-p',last.record.checkpointSha]:[])],env,message+'\n');
   const ref=`refs/tags/katie-wip/${identity.taskId}/${identity.runId}-${identity.runAttempt}/${++sequence}`;
   // Immutable refs. A lost push response is success only if remote readback
   // confirms the exact object. A collision is never overwritten.
   try{git(['push','--force-with-lease='+ref+':','origin',sha+':'+ref],env);}catch{/* read back below */}
   if(git(['ls-remote','--refs','origin',ref],env).split(/\s/)[0]!==sha)deny();
   const record={checkpointSha:sha,ref,...metadata};
   last={tree,phase,message,savedAt:metadata.savedAt,record};
   return record;
  }finally{rmSync(scratch,{recursive:true,force:true});}
 }};
}
