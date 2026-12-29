import {spawnSync,spawn,execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,cpSync,mkdtempSync,mkdirSync,existsSync,rmSync,symlinkSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parseProjectContext} from './project-context.mjs';
import {sandboxArgs,sandboxFault,collectTestArtifacts} from './project-sandbox.mjs';
import {checkGameModel} from './project-game-check.mjs';
import {prepareLegacyPostgresFixture} from './project-postgres-fixture.mjs';
import {remedyFor} from './project-perception.mjs';
import {prepareRegression,OWN_FILES} from './project-regression.mjs';
import {testShortcuts} from './project-test-integrity.mjs';
// This entry point and its sibling tools come from the preserved main artifact,
// never from the writable candidate. Candidate commands run only in bwrap.
// `scope` says how much is run. `full`: everything. `related`: every stage, but of the suite only the files that concern what
// changed since `since` (and the files named in `tests`, which failed before). `suite`: the complete suite and nothing else, for
// a commit whose other stages have just passed.
export async function verifyProject({request,output,workspace=process.cwd(),scope='full',since=null,tests=[]}){
 const context=parseProjectContext(readFileSync(request,'utf8'));if(!context)throw Error('Project verifier requires owner-approved project context');
 const root=resolve(workspace),tools=dirname(fileURLToPath(import.meta.url)),deps=resolve(dirname(tools),'project-dependencies');
 if(tools.startsWith(root+'/')||deps.startsWith(root+'/'))throw Error('Trusted verifier/dependencies must be outside candidate checkout');
 const manifests=spawnSync('git',['-c','core.fsmonitor=false','diff','--no-ext-diff','--quiet',context.baseSha,'HEAD','--',':(glob)**/package.json',':(glob)**/package-lock.json',':(glob)**/.npmrc','package.json','package-lock.json','.npmrc'],{cwd:root,timeout:10000});
 if(manifests.status===1)throw Object.assign(Error('The candidate changed a dependency manifest'),{exitCode:1});
 if(manifests.status!==0)throw Error('Unable to compare the dependency manifests with the verified baseline');
 if(existsSync(deps))rmSync(deps,{recursive:true,force:true});mkdirSync(deps,{recursive:true});
 // Dependency data comes from the previous verified commit. Ignore all install
 // scripts, hide host files, and allow network only for this npm download stage.
 const changed=scope==='related'?[...execFileSync('git',['-c','core.fsmonitor=false','diff','--no-ext-diff','--no-renames','--name-only','-z',since??context.baseSha,'HEAD'],{cwd:root,encoding:'utf8',timeout:10000,maxBuffer:16*1024*1024}).split('\0').filter(Boolean),...tests]:null;
 const archive=spawnSync('git',['archive',context.baseSha],{cwd:root,maxBuffer:128*1024*1024,timeout:30000});if(archive.status)throw Error('Unable to read verified baseline dependencies');
 const extracted=spawnSync('tar',['-xf','-','--no-same-owner','-C',deps],{input:archive.stdout,timeout:30000});if(extracted.status)throw Error('Baseline extraction failed');
 // The package tree is extracted from the immutable, verified base commit,
 // and the candidate's dependency manifests were compared byte-for-byte above.
 // Fetch dependency tarballs in this trusted preparation stage, with scripts
 // disabled. The nested bwrap npm installer could not resolve registry packages
 // on GitHub's ephemeral runner ("Exit handler never called"), despite the
 // repository's regular npm ci succeeding. No generated application code runs
 // here, and no provider credentials are passed to the installer.
 const dependencyEnv={
   PATH:process.env.PATH??'/usr/bin:/bin',
   HOME:process.env.RUNNER_TEMP??'/tmp',
   TMPDIR:process.env.RUNNER_TEMP??'/tmp',
   CI:'true',
   npm_config_ignore_scripts:'true',
   npm_config_audit:'false',
   npm_config_fund:'false',
  };
 const install=spawnSync('npm',['ci','--ignore-scripts','--no-audit','--no-fund','--no-progress'],{cwd:deps,stdio:'inherit',timeout:300000,env:dependencyEnv});
 if(install.status!==0){
  // This receipt is written by trusted verifier code outside the isolated
  // candidate checkout. Failed application tests never create this marker.
  writeFileSync(resolve(dirname(output),'project-verification-failure.json'),JSON.stringify({
   version:1,kind:'infrastructure',stage:'baseline-install',
   projectId:context.projectId,baseSha:context.baseSha,
  }));
  throw Error('Trusted baseline dependency preparation failed; candidate tests were not run');
 }
 // The full offline suite exercises the real, pinned native SDK against
 // synthetic local responses. Install its tooling separately so baseline
 // dependency versions and lockfiles cannot be re-resolved or overwritten.
 const sdk=mkdtempSync(resolve(dirname(tools),'project-verifier-sdk-'));
 writeFileSync(resolve(sdk,'package.json'),JSON.stringify({private:true}));
 const sdkInstall=spawnSync('npm',['install','--no-save','--package-lock=false','--ignore-scripts','--no-audit','--no-fund','@openai/codex-sdk@0.164.0'],{cwd:sdk,stdio:'inherit',timeout:300000,env:dependencyEnv});
 try{
  if(sdkInstall.status!==0)throw Error('Trusted verifier SDK preparation failed');
  // This namespace is supplementary verifier tooling, never application data.
  // Fail closed rather than shadow any package in the immutable baseline.
  if(existsSync(resolve(deps,'node_modules/@openai')))throw Error('Verifier SDK conflicts with baseline dependency namespace');
  cpSync(resolve(sdk,'node_modules/@openai'),resolve(deps,'node_modules/@openai'),{recursive:true,force:false,errorOnExist:true});
 }catch(error){
  writeFileSync(resolve(dirname(output),'project-verification-failure.json'),JSON.stringify({version:1,kind:'infrastructure',stage:'verifier-sdk-install',projectId:context.projectId,baseSha:context.baseSha}));
  throw error;
 }
 const dependencies=resolve(deps,'node_modules');mkdirSync(resolve(dependencies,'.vite'),{recursive:true});mkdirSync(resolve(root,'node_modules'),{recursive:true});
 // Per-attempt diagnostics survive failed verification outside the candidate.
 const artifacts=mkdtempSync(resolve(process.env.RUNNER_TEMP??dirname(output),'project-test-artifacts-'));
 // The pictures of the tests are kept for people. What else the candidate's programs leave there decides nothing.
 const collect=folder=>{try{collectTestArtifacts(folder,resolve(diagnostics,'standalone-rail'));}catch(error){console.log('The artifacts of a test were not kept: '+String(error.message).slice(0,200));}};
 const diagnostics=mkdtempSync(resolve(process.env.RUNNER_TEMP??dirname(output),'project-test-diagnostics-'));
 // A test that does not find the PostgreSQL it asks for skips its work, which the runner counts as a failure. The repository's
 // own checks name it to every test (.github/actions/ci-environment).
 const postgres='/usr/lib/postgresql/16/bin';
 const environment=[...(existsSync(postgres+'/initdb')?['--setenv','KATIE_TEST_PG_BIN',postgres]:[]),'--setenv','CI','true','--setenv','VERCEL_ENV','development','--setenv','NEXT_PUBLIC_SUPABASE_URL','https://example.supabase.co','--setenv','NEXT_PUBLIC_SUPABASE_ANON_KEY','anon-placeholder','--setenv','SUPABASE_SERVICE_ROLE_KEY','service-role-placeholder'];
 const checkArgs=[...sandboxArgs(root,{dependencies,writable:true,artifacts}),...environment];
 // A frozen historical tree may still contain the exact known fixed-port
 // fixture. Mount only its hash-verified transport correction; do not alter
 // source, assertions, migrations, or the candidate's Git identity.
 const legacyFixture=prepareLegacyPostgresFixture({root,baseSha:context.baseSha,tempRoot:dirname(tools)});
 if(legacyFixture){
  const remount=checkArgs.indexOf('--remount-ro');
  if(remount<0){legacyFixture.cleanup();throw Error('Required verifier isolation boundary unavailable');}
  checkArgs.splice(remount,0,...legacyFixture.args);
  console.log('Using the exact isolated-port correction for the retained PostgreSQL fixture');
 }
 const headSha=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
 const npmTask=task=>[...checkArgs,process.execPath,'-e',`const r=require('node:child_process').spawnSync('npm',['run',${JSON.stringify(task)}],{stdio:'inherit'});process.exit(r.status??1);`];
 let result,regression=null;
 try{
  // The suite runs in several sandboxes beside each other, each over its own copy of the candidate's committed tree.
  regression=await prepareRegression({root,base:context.baseSha,changed,collect,sandbox:(tree,own)=>[...sandboxArgs(tree,{dependencies,writable:true,artifacts:own,repository:resolve(root,'.git')}),...environment]});
  if(!regression)console.log('The regression suite of this tree runs as one command');
  result=await runVerificationStages({context,headSha,output,scope,limits:verifierLimits(),regression,
   preflight:()=>runSandboxed([...sandboxArgs(root,{dependencies}),process.execPath,'-e','0'],60_000),
   gameModel:()=>{
    const model=checkGameModel(context,root,dependencies);
    if(model)writeFileSync(resolve(dirname(output),'project-game-model.json'),JSON.stringify({version:1,projectId:context.projectId,headSha,checkedAt:new Date().toISOString(),...model},null,2));
    return model;
   },
   npm:(task,limit)=>runSandboxed(npmTask(task),limit),
   shortcuts:()=>testShortcuts(execFileSync('git',['-c','core.fsmonitor=false','-c','core.quotePath=false','diff','--unified=0','--no-ext-diff','--no-textconv','--no-renames','--no-color',context.baseSha,'HEAD'],{cwd:root,encoding:'utf8',timeout:30000,maxBuffer:64*1024*1024})),
   unchanged:()=>execFileSync('git',['-c','core.fsmonitor=false','diff','--no-ext-diff','--exit-code','HEAD','--',...OWN_FILES],{cwd:root,timeout:10000}),
   unbuild:()=>rmSync(resolve(root,'.next'),{recursive:true,force:true}),
   built:()=>existsSync(resolve(root,'.next','BUILD_ID')),
   browser:async()=>{
    // Tools resolve only immutable baseline dependencies, inaccessible to tests.
    const modulePath=resolve(tools,'node_modules');if(existsSync(modulePath))rmSync(modulePath,{recursive:true,force:true});symlinkSync(dependencies,modulePath,'dir');
    const {checkProject,acceptanceDetailsPath}=await import(pathToFileURL(resolve(tools,'project-browser-check.mjs')).href);
    const report=await checkProject({request:resolve(request),port:3109,output:resolve(output),dependencies});
    const read=file=>{try{return JSON.parse(readFileSync(file,'utf8'));}catch{return null;}};
    return{report,details:read(acceptanceDetailsPath(resolve(output))),visual:read(resolve(dirname(output),'project-visual-'+headSha,'manifest.json'))};
   }});
 }finally{
  regression?.dispose();legacyFixture?.cleanup();collect(artifacts);
 }
 if(result.outcome==='inconclusive')writeFileSync(resolve(dirname(output),'project-verification-failure.json'),JSON.stringify({version:1,kind:'infrastructure',stage:result.stages.find(stage=>stage.status==='inconclusive').id,projectId:context.projectId,baseSha:context.baseSha}));
 if(result.outcome!=='passed')throw Object.assign(Error(result.message),{exitCode:result.exitCode});
 return result.browser;
}
export function verifierArguments(args){
 const [request,,output]=[args[1],args[2],args[3]],rest=args.slice(4),usage=()=>{throw Error('Usage: project-ci.mjs --request ORIGINAL --output REPORT [--scope full|related|suite] [--since COMMIT] [--tests FILE,FILE]');};
 if(args[0]!=='--request'||args[2]!=='--output'||!request||!output||rest.length%2)usage();
 const options={request,output};
 for(let i=0;i<rest.length;i+=2){
  const [name,value]=[rest[i],rest[i+1]];
  if(name==='--scope'&&['full','related','suite'].includes(value))options.scope=value;
  else if(name==='--since'&&/^[a-f0-9]{40}$/.test(value))options.since=value;
  else if(name==='--tests')options.tests=value.split(',').filter(Boolean);
  else usage();
 }
 return options;
}
// Named policy values. Each limit is far above what its stage needs, so a stage
// that does not end within it is stopped and has failed: what runs there is the
// candidate's own program, and a page that never ends its first rendering keeps
// the production build busy for ever. Called a fault of the platform, it would be
// repeated on every run and the coder would never learn of it. Defaults:
// typecheck 10 min; the repository gate 135 min for a tree whose suite runs as one
// command, one file after the other; the suite in several sandboxes
// (project-regression.mjs) 90 min, where every file has a time limit of
// its own, so that the end of this one says nothing about the candidate; a
// production build with what belongs to it 10 min. The suite keeps growing: a test
// in tests/project-verification-stages.test.mjs says when these limits, or the suite, have
// to change. The callers' outer limits (the workflow's test job and the native
// host's verification timeout) are kept above the sum of these limits plus the
// browser stages, so the stage that ran out of time is what is reported; raise
// those together with these.
export const VERIFIER_LIMITS=Object.freeze({typecheckMs:600_000,gateMs:8_100_000,suiteMs:5_400_000,buildMs:600_000});
const LIMIT_VARIABLES=Object.freeze({typecheckMs:'KATIE_VERIFIER_TYPECHECK_MS',gateMs:'KATIE_VERIFIER_GATE_MS',suiteMs:'KATIE_VERIFIER_SUITE_MS',buildMs:'KATIE_VERIFIER_BUILD_MS'});
export function verifierLimits(env=process.env){
 const limits={...VERIFIER_LIMITS};
 for(const [key,name] of Object.entries(LIMIT_VARIABLES)){
  if(env[name]===undefined)continue;
  const value=Number(env[name]);
  if(!Number.isInteger(value)||value<60_000||value>10_800_000)throw Error(name+' must be an integer number of milliseconds between 60000 and 10800000');
  limits[key]=value;
 }
 return limits;
}
// Runs a sandboxed command, streaming its output, and says whether it was the
// verifier's own limit or the sandbox that ended it.
export function runSandboxed(args,limit){
 return new Promise(done=>{
  const started=Date.now();let tail='',timedOut=false;
  const child=spawn('bwrap',args,{stdio:['ignore','pipe','pipe']});
  const keep=chunk=>{tail=(tail+chunk.toString()).slice(-40_000);};
  child.stdout.on('data',chunk=>{process.stdout.write(chunk);keep(chunk);});
  child.stderr.on('data',chunk=>{process.stderr.write(chunk);keep(chunk);});
  const timer=setTimeout(()=>{timedOut=true;child.kill('SIGKILL');},limit);
  child.once('error',error=>{clearTimeout(timer);done({status:null,timedOut,toolchain:String(error.message),tail,seconds:(Date.now()-started)/1000});});
  child.once('close',(status,signal)=>{clearTimeout(timer);done({status,signal,timedOut,toolchain:sandboxFault(status,tail),tail,seconds:(Date.now()-started)/1000});});
 });
}
const DETAIL_LIMIT=1200,STAGE_IDS=Object.freeze(['game-model','typecheck','gate','browser','visual']);
const bounded=(value,limit=DETAIL_LIMIT)=>{const text=String(value??'').replace(/\u001b\[[0-9;]*m/g,'').trim();return text.length>limit?'…'+text.slice(-(limit-1)):text;};
// One failure of a stage as its readers know it (scripts/benchmark/native-verification-summary.mjs): the named fields only,
// every text bounded, and the beginning kept because it names what failed.
const FAILURE_TEXTS=['file','scenario','action','selector','code','element','message','detail','evidence'],FAILURE_TEXT_LIMIT=600;
const clipped=value=>{const text=typeof value==='string'?value:JSON.stringify(value)??'';return text.length>FAILURE_TEXT_LIMIT?text.slice(0,FAILURE_TEXT_LIMIT-1)+'…':text;};
function failureRecord(failure){
 const kept={};
 for(const field of FAILURE_TEXTS)if(failure[field]!==undefined&&failure[field]!==null&&failure[field]!=='')kept[field]=clipped(failure[field]);
 for(const field of ['step','line','column'])if(Number.isSafeInteger(failure[field]))kept[field]=failure[field];
 if(Array.isArray(failure.profiles))kept.profiles=failure.profiles;
 if(failure.difference)kept.difference={path:clipped(failure.difference.path),expected:clipped(failure.difference.expected),actual:clipped(failure.difference.actual)};
 return kept;
}
// Every type error the check has named, not only those its last lines have room for.
const typeErrors=output=>[...output.matchAll(/^([^\s(][^\n(]*)\((\d+),(\d+)\): error (TS\d+): ([^\n]+)/gm)].map(([,file,line,column,code,message])=>({file,line:Number(line),column:Number(column),code,message}));
// A step that only ran out of time says nothing about the page, and a browser or a sandbox that did not start has not seen it.
const NOT_STARTED=/^(?:browserType\.launch\b|Trusted Chromium executable |Local Next application did not start [^:]*: bwrap: )/;
const aboutThePage=failure=>!/^budget-exceeded/.test(failure.message)&&!NOT_STARTED.test(failure.message);
// What the repair is told of a failed browser stage, one entry for each failed step and each finding.
const browserFailures=({failures=[],issues=[]})=>[...failures.filter(aboutThePage).map(({scenario,profiles,step,action,selector,message})=>({scenario,step,action,selector,message,profiles})),
 ...issues.map(({code,element,detail,profiles,selector,scenarios})=>({scenario:scenarios?.join(', '),selector,code,element,detail:[detail,remedyFor(code)].filter(Boolean).join(' '),profiles}))];
// The result file lists the first failures of a stage and counts all of them, and it stays far below the size its readers
// accept: a file above that is not read at all, and the repair would be told nothing.
const STAGE_FAILURES_LIMIT=40,RESULT_FILE_BYTES=200_000;
function verificationText(verification){
 const stages=verification.stages.map(stage=>stage?.failures?{...stage,failures:[...stage.failures]}:stage),text=()=>JSON.stringify({...verification,stages},null,2)+'\n';
 while(Buffer.byteLength(text())>RESULT_FILE_BYTES){const longest=stages.reduce((a,b)=>(b?.failures?.length??0)>(a?.failures?.length??0)?b:a);if(!longest?.failures?.length)break;longest.failures.pop();}
 return text();
}
// Runs every stage that does not depend on a failed one and classifies each:
// passed | failed (the candidate, also when it does not end in its time) |
// inconclusive (sandbox, toolchain, or no report of the browser) | skipped
// (with the reason). Overall outcome:
// passed (exit 0) | failed (exit 1, any stage failed) | inconclusive (exit 3,
// nothing failed but something could not be decided). Writes
// project-verification.json next to the acceptance output and prints one
// PROJECT_VERIFICATION_RESULT line.
// `regression` (project-regression.mjs) runs the repository's suite in several
// sandboxes and names the files that fail; without it the gate is one command.
export async function runVerificationStages({context,headSha,output,limits=VERIFIER_LIMITS,regression=null,scope='full',preflight,gameModel,npm,shortcuts=()=>[],unchanged,unbuild=()=>{},built,browser}){
 const stages=[],record=(id,status,seconds,detail,failures=[])=>{
  stages.push({id,status,seconds:Math.round(seconds*10)/10,detail:bounded(detail)});
  if(failures.length)Object.assign(stages.at(-1),{failureCount:failures.length,failures:failures.slice(0,STAGE_FAILURES_LIMIT).map(failureRecord)});
 };
 const timed=async run=>{const started=Date.now();try{return{value:await run(),seconds:(Date.now()-started)/1000};}catch(error){return{error,seconds:(Date.now()-started)/1000};}};
 const command=async(task,limit)=>{
  const {value:run,error}=await timed(()=>npm(task,limit));
  if(error||run.toolchain)return{status:'inconclusive',detail:'Sandbox or toolchain failure: '+(error?.message??run.toolchain)};
  if(run.timedOut)return{status:'failed',detail:`npm run ${task} did not end within ${Math.round(limit/60000)} min and was stopped. Last output: ${run.tail}`};
  if(run.status!==0)return{status:'failed',detail:`npm run ${task} exited with ${run.status??run.signal}. Last output: ${run.tail}`,failures:task==='typecheck'?typeErrors(String(run.tail)):[]};
  return{status:'passed',detail:`npm run ${task} passed.`};
 };
 // The steps of the gate, one after another. The stage before this one has just checked the types of the same tree.
 let unbuildable='',platformFindings=[];
 const gateSteps=async()=>{
  const said=[];
  for(const step of regression.steps.filter(step=>step!=='typecheck')){
   const result=step==='test'?await regression.suite(limits.suiteMs):await command(step,limits.buildMs);
   platformFindings.push(...result.platformFindings??[]);
   if(step==='build'&&result.status!=='passed')unbuildable=result.detail;
   if(result.status!=='passed')return result;
   said.push(result.detail);
  }
  return{status:'passed',detail:said.join(' ')};
 };
 const stage=async(id,run,{after}={})=>{
  const {value,error,seconds}=await timed(run);
  let {status,detail,failures}=error?{status:'inconclusive',detail:'Sandbox or toolchain failure: '+error.message}:value;
  if(status==='passed'&&after)try{after();}catch{status='failed';detail='The candidate\'s checks modified tracked files.';}
  return record(id,status,seconds,detail,failures),status;
 };
 // One run verifies several candidates in the same checkout: a build of an earlier one says nothing about this one.
 unbuild();
 const sandbox=await timed(preflight);
 const sandboxReady=!sandbox.error&&sandbox.value.status===0;
 const sandboxProblem='The isolation sandbox could not start: '+bounded(sandbox.error?.message??sandbox.value?.toolchain??sandbox.value?.tail??'',400);
 const suiteOnly=scope==='suite',already='The same commit has passed this stage before.';
 // game-model
 if(suiteOnly)record('game-model','skipped',0,already);
 else if(!context.game||context.gameFinal!==true)record('game-model','skipped',0,'No registered game model.');
 else if(!sandboxReady)record('game-model','inconclusive',0,sandboxProblem);
 else{
  const {error,seconds}=await timed(gameModel);
  if(!error)record('game-model','passed',seconds,'Registered game model conformance passed.');
  else record('game-model',/spawnSync bwrap (?!ETIMEDOUT)|ENOENT/.test(error.message)?'inconclusive':'failed',seconds,error.message);
 }
 // typecheck, then the repository gate (which repeats it, so it is skipped
 // when typecheck failed: it would fail identically).
 let typecheck='inconclusive',gate='inconclusive';
 if(suiteOnly){
  record('typecheck','skipped',0,already);
  if(!sandboxReady)record('gate','inconclusive',0,sandboxProblem);
  else gate=await stage('gate',()=>regression?regression.suite(limits.suiteMs):command('test',limits.gateMs),{after:unchanged});
 }
 else if(!sandboxReady){record('typecheck','inconclusive',0,sandboxProblem);record('gate','inconclusive',0,sandboxProblem);}
 else{
  typecheck=await stage('typecheck',()=>command('typecheck',limits.typecheckMs));
  if(typecheck==='failed'){gate='skipped';record('gate','skipped',0,'Skipped: the gate starts with the typecheck that failed.');}
  else gate=await stage('gate',async()=>{
   const found=shortcuts();
   if(found.length)return{status:'failed',detail:'The candidate avoids a check instead of passing it: '+[...new Set(found.map(failure=>failure.file))].join(', ')+'.',failures:found};
   return regression?gateSteps():command('ci:gate',limits.gateMs);
  },{after:unchanged});
 }
 // Browser acceptance needs the production build the gate makes. When the
 // gate failed, a production build is attempted on its own so that browser
 // findings are still reported (they can never produce a pass).
 let ready=gate==='passed',reason=unbuildable&&'Skipped: no production build could be made ('+unbuildable.split('. Last output: ')[0]+').';
 if(suiteOnly){ready=false;reason=already;}
 else if(!ready&&!reason&&sandboxReady&&typecheck==='passed'&&!built()){
  const run=await timed(()=>npm('build',limits.buildMs));
  ready=!run.error&&run.value.status===0&&!run.value.timedOut;
  if(!ready)reason='Skipped: no production build could be made ('+(run.error?.message??(run.value.timedOut?'time limit expired':'npm run build exited with '+run.value.status))+').';
 }else if(!ready&&!reason)ready=sandboxReady&&typecheck==='passed'&&built();
 if(!ready&&!reason)reason=sandboxReady?(typecheck==='passed'?'Skipped: no production build.':'Skipped: a production build requires a passing typecheck.'):sandboxProblem;
 let browserResult=null,notes=[];
 if(!ready){const status=sandboxReady||suiteOnly?'skipped':'inconclusive';record('browser',status,0,reason);record('visual',status,0,reason);}
 else{
  const {value,error,seconds}=await timed(browser);
  if(error||!value?.report){const detail='Browser acceptance did not complete: '+(error?.message??'no report');record('browser','inconclusive',seconds,detail);record('visual','inconclusive',0,detail);}
  else{
   browserResult=value.report;const details=value.details??{};
   if(Array.isArray(details.platformFindings))platformFindings.push(...details.platformFindings);notes=Array.isArray(details.notes)?details.notes.slice(0,8):[];
   const failures=details.matrix?.failures??[],issues=details.matrix?.issues??[],runner=value.report.checks.find(check=>['browser runner','network isolation'].includes(check.name)&&!check.passed);
   const absent=runner?.name==='network isolation'||NOT_STARTED.test(runner?.detail)?runner.detail:failures.find(f=>NOT_STARTED.test(f.message))?.message;
   const expired=details.expired===true||failures.some(f=>/^budget-exceeded/.test(f.message));
   // A page that answers slowly uses up the time of the approved scenarios, on every run again.
   const own=issues.length>0||failures.some(aboutThePage),slow=!own&&!absent&&expired&&details.expired!==true;
   const matrixSeconds=details.matrix?.seconds??seconds,first=value.report.checks.find(check=>!check.passed);
   // What was found on the page stays found, also when the check broke off after it.
   if(own||slow)record('browser','failed',matrixSeconds,(value.report.checks.filter(c=>!c.passed).map(c=>c.name+': '+c.detail)).join(' | ')+
    (slow?' | No step failed by itself, but the approved scenarios did not end in the time they have'+(details.matrix.budgetMs?' ('+Math.round(details.matrix.budgetMs/1000)+' s for all profiles together)':'')+'. The page has to answer faster.':''),browserFailures(details.matrix));
   else if(absent)record('browser','inconclusive',matrixSeconds,'Browser acceptance did not complete: '+absent);
   else if(runner)record('browser',details.expired?'inconclusive':'failed',matrixSeconds,runner.detail);
   else if(expired)record('browser','inconclusive',matrixSeconds,'The verifier\'s time limit for rendered acceptance expired: '+(failures[0]?.message??''));
   else if(details.matrix)record('browser','passed',matrixSeconds,'All approved scenarios passed in every matrix profile.');
   else record('browser',value.report.passed?'passed':'failed',seconds,first?first.detail:'Browser acceptance passed.');
   if(!value.visual)record('visual',runner?'skipped':'inconclusive',details.visual?.seconds??0,runner?'Skipped: browser acceptance did not reach the captures.':'No visual evidence was written.');
   else{
    const failing=value.visual.profiles.filter(p=>!p.passed),found=failing.flatMap(p=>p.issues.map(({code,element,detail})=>({code,element,detail,profiles:[p.id]})));
    record('visual',failing.length?'failed':'passed',details.visual?.seconds??0,failing.length?'The rendered captures of '+failing.length+' of '+value.visual.profiles.length+' profiles have findings.':'Rendered captures passed in every capture profile.',found);
   }
  }
 }
 const statuses=stages.map(stage=>stage.status);
 const outcome=statuses.includes('failed')?'failed':statuses.includes('inconclusive')?'inconclusive':'passed';
 // A failure of browser acceptance alone keeps its historical final message.
 const failed=stages.filter(stage=>stage.status==='failed').map(stage=>stage.id);
 const message=outcome==='passed'?'Project verification passed':outcome==='inconclusive'?'Project verification inconclusive (infrastructure): '+stages.filter(stage=>stage.status==='inconclusive').map(stage=>stage.id).join(', '):
  failed.every(id=>id==='browser'||id==='visual')?'Approved integrated browser acceptance failed':failed[0]==='game-model'&&failed.length===1?stages.find(stage=>stage.id==='game-model').detail:'Isolated project CI failed: '+failed.join(', ');
 const verification={version:1,kind:'project-verification',projectId:context.projectId,baseSha:context.baseSha,headSha,scope,outcome,passed:outcome==='passed',exitCode:{passed:0,failed:1,inconclusive:3}[outcome],limits,
  stages:STAGE_IDS.map(id=>stages.find(stage=>stage.id===id)),platformFindings:platformFindings.slice(0,32),notes};
 writeFileSync(resolve(dirname(output),'project-verification.json'),verificationText(verification));
 // One line, at most about 6.5 KB: five bounded stage details. The host keeps only the end of this output as its raw
 // detail, so the failures themselves stay in the file and only their number is printed.
 console.log('PROJECT_VERIFICATION_RESULT '+JSON.stringify({outcome,exitCode:verification.exitCode,stages:verification.stages.map(({failures,...stage})=>stage),platformFindings:platformFindings.length,notes}));
 return{...verification,message,browser:browserResult};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){try{await verifyProject(verifierArguments(process.argv.slice(2)));}catch(e){
 // The stages judge the candidate, and their result has an exit code. Whatever else ends the verifier (a full disk, a tree that
 // could not be copied) is its own fault: undecided, like stages without a result. This needs no room on the disk.
 console.error(String(e.message).slice(0,1000));process.exitCode=e.exitCode??3;}}
