// Disposable qualification only: establish an accessible neutral application
// shell BEFORE synthetic scope/financial authorization. Historical shared UI is
// outside app/pilot's repair scope and is not part of these lifecycle tests.
// This creates a real Git commit; no worktree, branch, game or approved source
// is rewritten. Native host execution still checks the exact authorized tree.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
const cache=new Map();
export function accessibleNativeFixtureBaseline(baseline,repository=resolve('.')){
 assert.match(baseline,/^[a-f0-9]{40}$/);const key=repository+':'+baseline;if(cache.has(key))return cache.get(key);
 const root=mkdtempSync(join(tmpdir(),'native-accessible-baseline-'));
 const env={...process.env,GIT_INDEX_FILE:join(root,'index'),GIT_AUTHOR_NAME:'Synthetic qualification',GIT_AUTHOR_EMAIL:'fixture@example.invalid',GIT_COMMITTER_NAME:'Synthetic qualification',GIT_COMMITTER_EMAIL:'fixture@example.invalid'};
 const git=(args,input)=>execFileSync('git',args,{cwd:repository,env,input,encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
 try{
  const source='// Synthetic neutral shell for nonbillable native lifecycle qualification only.\nimport type {ReactNode} from "react";\nexport function ApplicationShell({children}:{children:ReactNode;legacy?:boolean}){return <main id="main-content" style={{minHeight:"100dvh",padding:24,background:"#fff",color:"#111"}}>{children}</main>;}\n';
  const blob=git(['hash-object','-w','--stdin'],source);git(['read-tree',baseline]);git(['update-index','--cacheinfo','100644,'+blob+',components/application-shell.tsx']);
  if(process.env.KATIE_TEST_TASK2C==='1'||process.env.KATIE_TEST_REJECTED_RETAINED==='1'){
   for(const path of ['app/pilot/legacy.ts','app/pilot/legacy.spec.ts']){
    const legacy=git(['hash-object','-w','--stdin'],'export const legacy = true;\n');
    git(['update-index','--add','--cacheinfo','100644,'+legacy+','+path]);
   }
  }
  const tree=git(['write-tree']);const commit=git(['commit-tree',tree,'-p',baseline], 'Synthetic accessible neutral shell baseline before authorization\n');
  cache.set(key,commit);return commit;
 }finally{rmSync(root,{recursive:true,force:true});}
}
