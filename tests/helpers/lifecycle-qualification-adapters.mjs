// External transport adapters only. All planning/authorization/dispatch functions
// execute their production implementation against a disposable PostgreSQL DB.
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {readRecoveryArtifact} from './native-recovery-artifacts.mjs';
import {execFileSync} from 'node:child_process';
import {resolve} from 'node:path';
import {syntheticPreviewOrigin} from './lifecycle-preview-transport.mjs';
const identifier=x=>{assert.match(x,/^[a-z_][a-z_0-9]*$/);return '"'+x+'"';};
export function postgresClient(connection,trace=[]){
 const execute=async(sql,args)=>{try{return {data:(await connection.query(sql,args)).rows,error:null};}catch(error){trace.push({boundary:'database_error',sql:sql.slice(0,180),message:error.message,code:error.code});return {data:null,error:{message:error.message,code:error.code}};}};
 return {
  rpc(name,args={}){identifier(name);const keys=Object.keys(args);keys.forEach(identifier);trace.push({boundary:'rpc',name});const promise=execute(`select ${identifier(name)}(${keys.map((k,i)=>identifier(k)+'=>$'+(i+1)).join(',')}) value`,keys.map(k=>Array.isArray(args[k])?JSON.stringify(args[k]):args[k])).then(r=>({...r,data:r.data?.[0]?.value??null}));promise.abortSignal=()=>promise;return promise;},
  from(table){identifier(table);let filters=[],ordering=[],maximum=null,offset=0,single=false,values=null,operation='select',conflict=[];const args=[];
   const add=(key,op,value)=>{args.push(value);filters.push(identifier(key)+' '+op+' $'+args.length);return q;};
   const run=async()=>{let sql;if(operation==='upsert'){const rows=Array.isArray(values)?values:[values];assert.ok(rows.length);const keys=Object.keys(rows[0]);keys.forEach(identifier);assert.ok(!filters.length&&conflict.length);const tuples=rows.map(row=>{assert.deepEqual(Object.keys(row),keys);return '('+keys.map(key=>{args.push(row[key]);return '$'+args.length;}).join(',')+')';});sql=`insert into ${identifier(table)} (${keys.map(identifier).join(',')}) values ${tuples.join(',')} on conflict (${conflict.map(identifier).join(',')}) do update set ${keys.filter(k=>!conflict.includes(k)).map(k=>identifier(k)+'=excluded.'+identifier(k)).join(',')} returning *`;}else if(operation==='update'){const sets=Object.entries(values).map(([key,value])=>{args.push(value);return identifier(key)+'=$'+args.length;});sql=`update ${identifier(table)} set ${sets.join(',')}${filters.length?' where '+filters.join(' and '):''} returning *`;}
    else sql=`select to_jsonb(r) value from ${identifier(table)} r${filters.length?' where '+filters.join(' and '):''}${ordering.length?' order by '+ordering.join(','):''}${maximum!==null?' limit '+maximum:''}${offset?' offset '+offset:''}`;
    const r=await execute(sql,args);const rows=r.data?.map(x=>operation==='select'?x.value:x);return {...r,data:single?(rows?.[0]??null):rows};};
   const q={select:()=>q,range:(from,to)=>{assert.ok(Number.isSafeInteger(from)&&Number.isSafeInteger(to)&&from>=0&&to>=from);offset=from;maximum=to-from+1;return q;},or:expression=>{
    const split=value=>{let depth=0,start=0,parts=[];for(let i=0;i<value.length;i++){if(value[i]==='(')depth++;if(value[i]===')')depth--;assert.ok(depth>=0);if(value[i]===','&&depth===0){parts.push(value.slice(start,i));start=i+1;}}assert.equal(depth,0);parts.push(value.slice(start));return parts;};
    const clause=part=>{const group=/^(and|or)\((.*)\)$/.exec(part);if(group)return '('+split(group[2]).map(clause).join(group[1]==='and'?' and ':' or ')+')';const match=/^([a-z_][a-z_0-9]*)\.(eq|gt|gte|lt|lte|not\.is)\.(.+)$/.exec(part);assert.ok(match,'Unsupported qualification filter: '+part);if(match[2]==='not.is'){assert.equal(match[3],'null');return identifier(match[1])+' is not null';}args.push(match[3]);return identifier(match[1])+' '+({eq:'=',gt:'>',gte:'>=',lt:'<',lte:'<='}[match[2]])+' $'+args.length;};
    filters.push('('+split(expression).map(clause).join(' or ')+')');return q;},eq:(k,v)=>add(k,'=',v),neq:(k,v)=>add(k,'<>',v),gt:(k,v)=>add(k,'>',v),gte:(k,v)=>add(k,'>=',v),lt:(k,v)=>add(k,'<',v),lte:(k,v)=>add(k,'<=',v),in:(k,v)=>{args.push(v);filters.push(identifier(k)+'=any($'+args.length+')');return q;},is:(k,v)=>{assert.equal(v,null);filters.push(identifier(k)+' is null');return q;},order:(k,o={})=>{ordering.push(identifier(k)+(o.ascending===false?' desc':' asc'));return q;},limit:n=>{assert.ok(Number.isSafeInteger(n)&&n>=0);maximum=n;return q;},maybeSingle:()=>{single=true;return q;},single:()=>{single=true;return q;},returns:()=>q,abortSignal:()=>q,upsert:(v,o)=>{operation='upsert';values=v;conflict=o.onConflict.split(',');conflict.forEach(identifier);return q;},update:v=>{operation='update';values=v;return q;},then:(yes,no)=>run().then(yes,no)};return q;
  }
 };
}
export function zipJSON(name,value){
 const file=Buffer.from(name),body=Buffer.from(JSON.stringify(value)),local=Buffer.alloc(30),central=Buffer.alloc(46),end=Buffer.alloc(22);
 local.writeUInt32LE(0x04034b50);local.writeUInt32LE(body.length,18);local.writeUInt32LE(body.length,22);local.writeUInt16LE(file.length,26);
 central.writeUInt32LE(0x02014b50);central.writeUInt32LE(body.length,20);central.writeUInt32LE(body.length,24);central.writeUInt16LE(file.length,28);
 end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);end.writeUInt32LE(central.length+file.length,12);end.writeUInt32LE(local.length+file.length+body.length,16);
 return Buffer.concat([local,file,body,central,file,end]);
}
export function githubTransport({fixture,release,trace,issue}){
 const git=(...args)=>execFileSync('git',['--git-dir',fixture.remote,...args],{encoding:'utf8'}).trim();
 const verifiedFiles=(base=fixture.baseline,head=fixture.completion.reviewedHeadSha)=>git('diff','--name-status','--no-renames',base,head).split('\n').filter(Boolean).map(line=>{
  const [code,filename]=line.split('\t');
  assert.ok(['A','M','D'].includes(code)&&filename,'Unsupported synthetic source diff kind');
  const [added,deleted]=git('diff','--numstat','--no-renames',base,head,'--',filename).split('\t');
  assert.match(added,/^\d+$/);assert.match(deleted,/^\d+$/);
  return {filename,status:{A:'added',M:'modified',D:'removed'}[code],additions:Number(added),deletions:Number(deleted),patch:git('diff','--no-ext-diff','--no-renames',base,head,'--',filename)};
 });

 const workflow=()=>JSON.parse(readFileSync(fixture.root+'/workflow.json','utf8'));
 const artifacts=()=>JSON.parse(readFileSync(fixture.root+'/artifacts.json','utf8'));
 const binary=id=>id===2?zipJSON('agent-result.json',fixture.receipt):readFileSync(fixture.root+'/artifact.zip');
 const bound=args=>{assert.equal(args.owner,'mfackrell');assert.equal(args.repo,'katie');};
 return class GitHub{
  users={getAuthenticated:async()=>({data:{login:'mfackrell',type:'User'}})};
  request=async path=>{assert.ok(path.startsWith('GET /repos/mfackrell/katie/actions/'));if(existsSync(fixture.root+'/retained-runs')&&!path.endsWith('/artifacts/2/zip'))return {data:readRecoveryArtifact(fixture.root,path.slice(4),path.endsWith('/zip')||path.endsWith('/logs'))};return {data:path.endsWith('/zip')?binary(Number(path.match(/artifacts\/(\d+)/)[1])):path.includes('/artifacts?')?artifacts():workflow()};};
  repos={listDeployments:async args=>{bound(args);assert.equal(args.sha,fixture.completion.reviewedHeadSha);return {data:[{id:132,sha:args.sha,creator:{login:'vercel[bot]'},production_environment:false,environment:'Preview'}]};},listDeploymentStatuses:async args=>{bound(args);assert.equal(args.deployment_id,132);return {data:[{id:133,state:'success',creator:{login:'vercel[bot]'},environment:'Preview',environment_url:syntheticPreviewOrigin}]};},compareCommitsWithBasehead:async args=>{bound(args);assert.equal(args.basehead,fixture.baseline+'...'+fixture.completion.reviewedHeadSha);const base=fixture.baseline,head=fixture.completion.reviewedHeadSha;
    const mergeBase=git('merge-base',base,head);
    const [behind,ahead]=git('rev-list','--left-right','--count',base+'...'+head).split(/\s+/).map(Number);
    assert.ok(Number.isSafeInteger(behind)&&behind>=0&&Number.isSafeInteger(ahead)&&ahead>=0);
    const status=ahead&&behind?'diverged':ahead?'ahead':behind?'behind':'identical';
    return {data:{files:verifiedFiles(mergeBase,head),status,merge_base_commit:{sha:mergeBase},ahead_by:ahead,behind_by:behind}};},get:async args=>{bound(args);return {data:{full_name:'mfackrell/katie',owner:{login:'mfackrell',type:'User'},default_branch:'main',permissions:{push:true}}};},getCommit:async()=>({data:{sha:release}}),getContent:async({path,ref})=>{assert.equal(ref,release);return {data:{type:'file',content:readFileSync(resolve(path)).toString('base64')}};}};
  git={listMatchingRefs:async({ref})=>({data:git('for-each-ref','--format=%(refname) %(objectname)','refs/'+ref).split('\n').filter(Boolean).map(line=>{const[ref,sha]=line.split(' ');return {ref,object:{sha}};})}),getCommit:async({commit_sha})=>({data:{sha:git('rev-parse',commit_sha),tree:{sha:git('show','-s','--format=%T',commit_sha)},parents:git('show','-s','--format=%P',commit_sha).split(' ').map(sha=>({sha})),message:git('show','-s','--format=%B',commit_sha)}})};
  pulls={get:async args=>{bound(args);assert.equal(args.pull_number,829);assert.ok(fixture.completion);return {data:{number:829,html_url:'https://github.com/mfackrell/katie/pull/829',state:'open',draft:true,merged:false,changed_files:verifiedFiles().length,head:{sha:fixture.completion.reviewedHeadSha,ref:'agent/synthetic-task2c',repo:{full_name:'mfackrell/katie'}},base:{sha:fixture.baseline,repo:{full_name:'mfackrell/katie'}}}};}};
  actions={listJobsForWorkflowRun:async args=>{bound(args);assert.equal(args.run_id,workflow().id);assert.equal(fixture.completion.completed,true);return {data:{jobs:[{id:829,name:'build',conclusion:'success',html_url:'https://github.com/mfackrell/katie/actions/runs/132'}]}};},downloadJobLogsForWorkflowRun:async args=>{bound(args);assert.equal(args.job_id,829);return {data:fixture.verifierLog};},getWorkflow:async args=>{bound(args);assert.equal(args.workflow_id,'autonomous-development.yml');return {data:{state:'active',path:'.github/workflows/autonomous-development.yml'}};},listWorkflowRuns:async args=>{bound(args);assert.equal(args.workflow_id,'autonomous-development.yml');return {data:{workflow_runs:[workflow()]}};},getWorkflowRun:async({run_id})=>{assert.equal(run_id,workflow().id);return {data:workflow()};},listWorkflowRunArtifacts:async()=>({data:{artifacts:[...artifacts().artifacts,{id:2,name:'agent-completion',expired:false,size_in_bytes:10000}]}}),downloadArtifact:async({artifact_id})=>({data:binary(artifact_id)}),createWorkflowDispatch:async args=>{assert.equal(args.workflow_id,'autonomous-development.yml');assert.equal(args.ref,'main');trace.push({boundary:'workflow_dispatch',args,body:issue.body});}};
  issues={create:async args=>{bound(args);assert.ok(args.body.includes('katie-managed-task:')||args.body.includes('katie-task:'));issue.body=args.body;trace.push({boundary:'issue_created',task:fixture.context.projectId});return {data:issue};},get:async()=>({data:issue}),update:async({body})=>{issue.body=body;trace.push({boundary:'issue_handoff_updated'});return {data:issue};}};
 };
}
