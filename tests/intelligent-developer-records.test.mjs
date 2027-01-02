// Intelligent Developer's records on a real PostgreSQL: who may do what, what can never change,
// what a project may spend, and when it ends.
import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {migrationFile,startRecords} from './helpers/intelligent-developer.mjs';

let records,rpc,one,db;
before(async()=>{records=await startRecords();({rpc,one,db}=records);});
after(()=>records?.stop());

const sha=text=>createHash('sha256').update(text).digest('hex');
const access=()=>sha(randomUUID());
const hold=usd=>({'claude-opus-5-6':usd,'gpt-6.3-astra':usd*2});
const refused=(promise,code,message)=>assert.rejects(promise,error=>{assert.equal(error.code,code,error.message);if(message)assert.match(error.message,message);return true;});
const project=id=>one('select * from public.intelligent_developer_projects where id=$1',[id]);
const machine=(id,role='developer')=>one('select * from public.intelligent_developer_machines where project_id=$1 and role=$2',[id,role]);

// Other projects of this file never compete for a machine.
async function quiet(){await db.query(`select public.intelligent_developer_stop(id) from public.intelligent_developer_projects where status not in ('completed','stopped')`);
 await db.query(`update public.intelligent_developer_machines set state='off',session_id=null`);}
async function assign(text='Build a small page that says hello to the world.'){const request=randomUUID();return rpc('assign',{request,assignment:text});}
async function start(id,role='developer'){
 const claimed=await rpc('claim_machine');
 assert.equal(claimed?.project,id);assert.equal(claimed.role,role);
 const token=access();
 await rpc('machine_result',{project:id,role,state:'started',access:token,session:'sbx_1',expires:new Date(Date.now()+3600e3).toISOString()});
 return {token,claimed};
}
async function working(text){await quiet();const id=await assign(text);return {id,...await start(id)};}
async function verifying(text){
 const p=await working(text);
 const attempt=await rpc('request_completion',{access:p.token,report:'It is live.',delivery:{urls:['https://example.com']}});
 const v=await start(p.id,'verifier');
 return {...p,attempt,verifier:v.token};
}
const passed=[{requirement:'Says hello',passed:true,evidence:'Opened the page and read hello.'}];

test('only the server role calls the functions, and nobody reaches the tables',async()=>{
 const tables=(await db.query(`select relname,relrowsecurity from pg_class where relnamespace='public'::regnamespace and relkind='r'`)).rows;
 assert.equal(tables.length,10);
 for(const t of tables){
  assert.ok(t.relname.startsWith('intelligent_developer_')&&t.relrowsecurity,t.relname);
  for(const role of ['anon','authenticated','service_role'])
   assert.equal((await one('select has_table_privilege($1,$2,$3) x',[role,'public.'+t.relname,'select,insert,update,delete,truncate'])).x,false,role+' '+t.relname);
 }
 const functions=(await db.query(`select p.oid::regprocedure::text signature,p.proname,p.prosecdef,p.proconfig from pg_proc p where p.pronamespace='public'::regnamespace`)).rows;
 const internal=['refuse_change','guard_message','guard_project','say','caller','wanted','wait','usage'].map(n=>'intelligent_developer_'+n);
 for(const f of functions){
  assert.deepEqual(f.proconfig,['search_path=""'],f.signature);
  for(const role of ['anon','authenticated'])assert.equal((await one('select has_function_privilege($1,$2,$3) x',[role,f.signature,'execute'])).x,false,role+' '+f.signature);
  assert.equal((await one('select has_function_privilege($1,$2,$3) x',['service_role',f.signature,'execute'])).x,!internal.includes(f.proname),f.signature);
 }
});

test('the migration touches no record of another system',()=>{
 const sql=readFileSync('supabase/migrations/'+migrationFile,'utf8').replace(/--.*$/gm,'');
 const names=new Set([...sql.matchAll(/\b(?:public|vault|private|auth|storage)\.([a-z_%]+)/g)].map(m=>m[0]));
 for(const name of names)assert.match(name,/^(public\.(intelligent_developer_[a-z_]+|%)|vault\.(create_secret|update_secret|secrets|decrypted_secrets))$/,name);
 assert.doesNotMatch(sql,/\b(alter|drop)\s+(function|trigger|policy|role|schema|type)\b/i);
 assert.ok([...sql.matchAll(/alter table ([^ ]+)/g)].every(m=>m[1]==='public.%I'));
});

test('an assignment is kept word for word and can never be changed',async()=>{
 const text='  Build it exactly like this:\n\n* “quotes”, ümlauts and 🚀\n* a second line  \n',request=randomUUID();
 const id=await rpc('assign',{request,assignment:text});
 assert.equal(await rpc('assign',{request,assignment:'Something else entirely, sent again.'}),id);
 const kept=await one('select * from public.intelligent_developer_requirements where project_id=$1',[id]);
 assert.equal(kept.body,text);assert.equal(kept.sha256,sha(text));
 await refused(db.query(`update public.intelligent_developer_requirements set body='easier' where project_id=$1`,[id]),'42501');
 await refused(db.query('delete from public.intelligent_developer_requirements where project_id=$1',[id]),'42501');
 await refused(db.query('truncate public.intelligent_developer_requirements'),'42501');
 await refused(db.query(`update public.intelligent_developer_messages set body='easier' where project_id=$1`,[id]),'42501');
 await refused(db.query('delete from public.intelligent_developer_messages where project_id=$1',[id]),'42501');
 await refused(db.query(`update public.intelligent_developer_projects set model='gpt-6.3-astra' where id=$1`,[id]),'42501');
 await refused(rpc('assign',{request:randomUUID(),assignment:'   short '}),'22023');
 const detail=await rpc('detail',{project:id});
 assert.equal(detail.requirements.body,text);assert.equal(detail.project.title,'Build it exactly like this: * “quotes”, ümlauts and 🚀 * a second line');
 assert.equal(detail.messages[0].kind,'assignment');
});

test('a project keeps the model it was given when the setting changes',async()=>{
 const first=await assign();await rpc('configure',{model:'gpt-6.3-astra',effort:'max'});
 const second=await assign();await rpc('configure',{model:'claude-opus-5-6',effort:'high'});
 assert.equal((await project(first)).model,'claude-opus-5-6');assert.equal((await project(second)).model,'gpt-6.3-astra');assert.equal((await project(second)).effort,'max');
 await refused(rpc('configure',{model:'another-model'}),'23514');
});

test('a machine is started once, kept alive, restarted when silent and stopped when nobody needs it',async()=>{
 await quiet();const id=await assign();
 const claimed=await rpc('claim_machine');
 assert.equal(claimed.action,'start');assert.equal(await rpc('claim_machine'),null);
 const token=access();
 await rpc('machine_result',{project:id,role:'developer',state:'started',access:token,session:'sbx_1',expires:new Date(Date.now()+3600e3).toISOString()});
 assert.equal(await rpc('claim_machine'),null);
 assert.deepEqual(await rpc('sync',{access:token,conversation:'c1',activity:[{kind:'tool',summary:'Reading the repository'},{kind:'tool'}]}),{run:true,ended:false,status:'working',messages:[]});
 assert.equal((await rpc('detail',{project:id})).activity.length,1);
 await records.age(id,'25 minutes');await rpc('sync',{access:token});
 assert.equal((await rpc('claim_machine')).action,'extend');
 await rpc('machine_result',{project:id,role:'developer',state:'extended',expires:new Date(Date.now()+3600e3).toISOString()});
 assert.equal((await machine(id)).access_sha256,token);assert.equal((await machine(id)).starts,0);
 await records.age(id,'5 minutes');
 const again=await rpc('claim_machine');assert.equal(again.action,'restart');assert.equal(again.name,claimed.name);
 const next=access();await rpc('machine_result',{project:id,role:'developer',state:'started',access:next,expires:new Date(Date.now()+3600e3).toISOString()});
 assert.deepEqual(await rpc('sync',{access:token}),{run:false,ended:true,messages:[]});
 assert.equal((await rpc('brief',{access:next})).conversation,'c1');
 await rpc('ask',{access:next,body:'Which name should it have?'});
 assert.equal(await rpc('claim_machine'),null);
 assert.equal((await rpc('sync',{access:next,resting:true})).run,false);
 const stop=await rpc('claim_machine');assert.equal(stop.action,'stop');assert.equal(stop.ended,false);
 await rpc('machine_result',{project:id,role:'developer',state:'stopped'});
 assert.equal(await rpc('claim_machine'),null);
 await refused(rpc('brief',{access:next}),'28000');
});

test('a machine lives for a day at most and restarts for a changed connection',async()=>{
 const {id,token}=await working();
 await records.age(id,'23 hours');await rpc('sync',{access:token});
 await db.query(`update public.intelligent_developer_machines set expires_at=now()+interval '1 hour' where project_id=$1`,[id]);
 assert.equal((await rpc('claim_machine')).action,'renew');
 const next=access();await rpc('machine_result',{project:id,role:'developer',state:'started',access:next,expires:new Date(Date.now()+3600e3).toISOString()});
 assert.equal(await rpc('claim_machine'),null);
 await rpc('connect',{service:'vercel',secret:'token-of-vercel'});
 assert.equal((await rpc('claim_machine')).action,'renew');
});

test('a machine that never gets going is reported once, and the owner starts it again',async()=>{
 await quiet();const id=await assign();
 for(let i=0;i<5;i++){
  assert.equal((await rpc('claim_machine')).action,'start');
  await rpc('machine_result',{project:id,role:'developer',state:'failed',error:'no capacity'});
  assert.equal(await rpc('claim_machine'),null);
  await records.age(id,'20 minutes');
 }
 assert.equal(await rpc('claim_machine'),null);
 const p=await project(id);assert.equal(p.status,'waiting');assert.equal(p.waiting_for,'fault');
 assert.equal((await rpc('detail',{project:id})).messages.at(-1).kind,'notice');
 assert.equal(await rpc('owner_message',{project:id,body:'Try again'}),'working');
 assert.equal((await rpc('claim_machine')).action,'start');
});

test('secrets leave the vault only for a machine that is being started',async()=>{
 await quiet();const id=await assign();
 await rpc('connect',{service:'github',secret:'first-github-token'});await rpc('connect',{service:'github',secret:' second-github-token '});
 await rpc('connect',{service:'mail',secret:'mail-service-key',host:'API.mail.example',header:'X-Api-Key',prefix:''});
 await refused(rpc('connect',{service:'vercel',secret:'a secret\nwith a line'}),'22023');
 await refused(rpc('connect',{service:'vercel',secret:'token-of-vercel',host:'evil.example'}),'23514');
 await refused(rpc('connect',{service:'other',secret:'token-of-other'}),'23514');
 await refused(rpc('credentials',{project:id,role:'developer'}),'55000');
 assert.equal((await rpc('claim_machine')).project,id);
 const secrets=await rpc('credentials',{project:id,role:'developer'});
 assert.deepEqual(secrets.find(s=>s.service==='github'),{service:'github',host:null,header:null,prefix:null,secret:'second-github-token'});
 assert.deepEqual(secrets.find(s=>s.service==='mail'),{service:'mail',host:'api.mail.example',header:'X-Api-Key',prefix:'',secret:'mail-service-key'});
 await refused(rpc('credentials',{project:id,role:'verifier'}),'55000');
 const token=access();await rpc('machine_result',{project:id,role:'developer',state:'started',access:token});
 await refused(rpc('credentials',{project:id,role:'developer'}),'55000');
 for(const shown of [await rpc('overview'),await rpc('detail',{project:id}),await rpc('brief',{access:token})])assert.doesNotMatch(JSON.stringify(shown),/github-token|mail-service-key/);
 assert.equal((await one(`select count(*)::int n from vault.secrets where name='intelligent_developer:github'`)).n,1);
 for(const service of ['github','mail','vercel'])await rpc('disconnect',{service});
 assert.equal((await one('select count(*)::int n from vault.secrets')).n,0);
 assert.deepEqual((await rpc('overview')).connections,[]);
});

test('every call is held at its worst case and settled at its real cost',async()=>{
 const {id,token}=await working();
 const a=await rpc('reserve',{access:token,hold_usd:hold(2),agent:'researcher'});assert.equal(a.allowed,true);assert.equal(a.model,'claude-opus-5-6');
 assert.equal(Number((await project(id)).held_usd),2);
 await rpc('settle',{call:a.call,cost_usd:0.25,usage:{input_tokens:10,output_tokens:20,cache_read_tokens:30,cache_write_tokens:40},generation:'gen_1',http_status:200});
 await rpc('settle',{call:a.call,cost_usd:9});
 const r=await rpc('resources',{access:token});
 assert.equal(r.spent_usd,0.25);assert.equal(r.held_usd,0);assert.equal(r.remaining_usd,4.75);assert.equal(r.model_calls,1);assert.equal(r.commissioned_agents,1);
 assert.deepEqual([r.input_tokens,r.output_tokens,r.cache_read_tokens,r.cache_write_tokens],[10,20,30,40]);
 await rpc('sync',{access:token,seconds:60,machine_usd:0.01});
 assert.equal((await rpc('resources',{access:token})).spent_usd,0.26);
 const lost=await rpc('reserve',{access:token,hold_usd:hold(3)});
 await db.query(`update public.intelligent_developer_model_calls set created_at=now()-interval '21 minutes' where id=$1`,[lost.call]);
 await records.age(id,'1 minute');assert.equal(await rpc('tick'),true);assert.equal(await rpc('tick'),false);
 const after=await rpc('resources',{access:token});assert.equal(after.spent_usd,3.26);assert.equal(after.held_usd,0);
 await rpc('settle',{call:lost.call,cost_usd:1});assert.equal((await rpc('resources',{access:token})).spent_usd,3.26);
});

test('the developer, its agents and the verifier share one limit that concurrent calls cannot pass',async()=>{
 await rpc('configure',{project_limit_usd:100});const {id,token}=await working();await rpc('configure',{project_limit_usd:5});
 const connections=await Promise.all(Array.from({length:12},()=>records.connect()));
 const answers=await Promise.all(connections.flatMap(c=>Array.from({length:5},()=>records.call(c,'reserve',{access:token,hold_usd:hold(3)}))));
 const held=answers.filter(a=>a.allowed);
 assert.equal(held.length,33);assert.ok(answers.filter(a=>!a.allowed).every(a=>a.reason==='busy'));assert.equal((await project(id)).status,'working');
 await Promise.all(held.map((a,i)=>records.call(connections[i%12],'settle',{call:a.call,cost_usd:3})));
 const p=await project(id);assert.equal(Number(p.spent_usd),99);assert.equal(Number(p.held_usd),0);
 assert.deepEqual(await rpc('reserve',{access:token,hold_usd:hold(3)}),{allowed:false,reason:'limit'});
 const waiting=await project(id);assert.equal(waiting.status,'waiting');assert.equal(waiting.waiting_for,'limit');
 assert.match((await rpc('detail',{project:id})).messages.at(-1).body,/^This project reached its spending limit and paused\. It has used \$99\.00 of \$100\.00, .*reply "raise the spending limit to \$\.\.\."/);
 // Nothing but an amount in the owner's own words takes it up again.
 for(const body of ['Continue','Yes, go on.','Use two of the 3 designs.','Raise the spending limit to $99','It cost $5 and not $7'])assert.equal(await rpc('owner_message',{project:id,body}),'waiting',body);
 assert.match((await rpc('detail',{project:id})).messages.at(-1).body,/still waits for a new spending limit\. It has used \$99\.00/);
 await refused(rpc('owner_message',{project:id,body:'Raise the spending limit to $5000'}),'22023');
 assert.equal(await rpc('owner_message',{project:id,body:'Raise the spending limit to $110'}),'working');
 assert.equal(Number((await project(id)).limit_usd),110);assert.equal((await rpc('reserve',{access:token,hold_usd:hold(3)})).allowed,true);
});

test('a project may use five dollars, and only words about exactly its limit change that',async()=>{
 const {id,token}=await working();assert.equal(Number((await project(id)).limit_usd),5);
 const brief=await rpc('brief',{access:token});assert.deepEqual([brief.limit_usd,brief.used_usd],[5,0]);
 const amount=async(body,asked=false)=>{const {x}=await one('select public.intelligent_developer_amount($1,$2) x',[body,asked]);return x===null?null:Number(x);};
 for(const [body,total] of [['Raise the spending limit to $20',20],['please increase this project’s spending limit to 12.50 dollars.',12.5],['Set the spending budget for this project to $1,000 total',1000],['Raise my spending ceiling from $5 to $15 now!',15],['change the project budget to $8',8],
  ['Let users raise the spending limit to $20',null],['Set the limit to $20',null],['Raise the spending limit',null],['Raise the spending limit to $20 in the settings page',null],['The price is $20',null],['Continue',null]])assert.equal(await amount(body),total,body);
 // In reply to the stop at the limit, one amount is clear enough.
 for(const [body,total] of [['$12',12],['You can use up to $12.',12],['ok, 12 dollars',12],['go on',null],['12',null],['between $10 and $12',null],['Raise it from $5 to $12',null]])assert.equal(await amount(body,true),total,body);
 assert.equal(await rpc('owner_message',{project:id,body:'Set the price of the product to $20'}),'working');assert.equal(Number((await project(id)).limit_usd),5);
 assert.equal(await rpc('owner_message',{project:id,body:'Raise the spending limit to $20'}),'working');assert.equal(Number((await project(id)).limit_usd),20);
 // The hold is the one of the project's own model.
 await quiet();await rpc('configure',{model:'gpt-6.3-astra'});const other=await assign();await rpc('configure',{model:'claude-opus-5-6'});const astra=await start(other);
 await rpc('reserve',{access:astra.token,hold_usd:hold(2)});assert.equal(Number((await project(other)).held_usd),4);
 await refused(rpc('reserve',{access:astra.token,hold_usd:{'claude-opus-5-6':1}}),'22023');
});

test('after asking, delivering or a pause only the running sentence is finished',async()=>{
 const {id,token}=await working();
 await rpc('configure',{paused:true});
 assert.equal((await rpc('sync',{access:token})).run,false);
 assert.equal((await rpc('reserve',{access:token,hold_usd:hold(1)})).allowed,true);
 await records.age(id,'4 minutes');
 assert.deepEqual(await rpc('reserve',{access:token,hold_usd:hold(1)}),{allowed:false,reason:'ended'});
 await rpc('sync',{access:token});assert.equal((await rpc('claim_machine')).action,'stop');
 await rpc('machine_result',{project:id,role:'developer',state:'stopped'});assert.equal(await rpc('claim_machine'),null);
 await rpc('configure',{paused:false});assert.equal((await rpc('claim_machine')).action,'start');
});

test('questions, replies and reports reach the other side once',async()=>{
 const {id,token}=await working();
 await rpc('report',{access:token,body:'The first page works.',title:'Hello page'});
 assert.equal((await project(id)).title,'Hello page');
 await rpc('ask',{access:token,body:'Which colour?'});
 await refused(rpc('ask',{access:token,body:'Anyone?'}),'55000');
 assert.equal((await rpc('overview')).projects[0].id,id);
 assert.equal(await rpc('owner_message',{project:id,body:'Green'}),'working');
 const inbox=(await rpc('sync',{access:token})).messages;
 assert.deepEqual(inbox.map(m=>[m.author,m.body]),[['owner','Green']]);
 assert.ok(!(await rpc('brief',{access:token})).history.some(m=>m.body==='Green'));
 await refused(rpc('request_completion',{access:token,report:'Done.',delivery:{}}),'55000',/may not have read/);
 assert.deepEqual((await rpc('sync',{access:token,ack:inbox[0].id})).messages,[]);
 assert.ok((await rpc('brief',{access:token})).history.some(m=>m.body==='Green'));
 assert.equal((await rpc('detail',{project:id})).messages.find(m=>m.body==='Green').seen,true);
 assert.equal(await rpc('request_completion',{access:token,report:'Done.',delivery:{}}),1);
});

test('only an independent pass with evidence for everything completes a project, and then it is over',async()=>{
 const p=await verifying();
 await refused(rpc('submit_verdict',{access:p.token,passed:true,summary:'Trust me.',checks:passed}),'28000');
 await refused(rpc('report',{access:p.verifier,body:'I am the verifier.'}),'28000');
 await refused(rpc('remember',{access:p.verifier,name:'x',body:'y'}),'28000');
 await refused(db.query(`update public.intelligent_developer_projects set status='completed',finished_at=now() where id=$1`,[p.id]),'55000');
 const brief=await rpc('brief',{access:p.verifier});
 assert.equal(brief.role,'verifier');assert.equal(brief.memory,null);assert.equal(brief.delivery.report,'It is live.');assert.ok(!brief.history.some(m=>m.kind==='progress'||m.kind==='delivery'));
 for(const checks of [[],[{requirement:'Says hello',passed:true}],[{requirement:'Says hello',passed:true,evidence:' '}],[...passed,{requirement:'Is blue',passed:false,evidence:'It is red.'}],[{requirement:'Says hello',passed:'true',evidence:'Yes'}]])
  await refused(rpc('submit_verdict',{access:p.verifier,passed:true,summary:'Fine',checks}),'22023');
 await refused(rpc('submit_verdict',{access:p.verifier,passed:false,summary:'Bad',checks:passed}),'22023');
 await rpc('machine_result',{project:p.id,role:'developer',state:'stopped'});assert.equal(await rpc('claim_machine'),null);
 assert.equal(await rpc('submit_verdict',{access:p.verifier,passed:true,summary:'All good.',checks:passed}),'completed');
 const done=await project(p.id);assert.equal(done.status,'completed');assert.ok(done.finished_at);
 const report=(await rpc('detail',{project:p.id})).messages.at(-1);assert.equal(report.kind,'completion');assert.equal(report.body,'It is live.');assert.deepEqual(report.detail.checks,passed);
 for(const token of [p.token,p.verifier]){
  assert.deepEqual(await rpc('reserve',{access:token,hold_usd:hold(1)}),{allowed:false,reason:'ended'});
  assert.equal((await rpc('sync',{access:token})).ended,true);await refused(rpc('resources',{access:token}),'28000');
 }
 await refused(rpc('owner_message',{project:p.id,body:'One more thing'}),'55000');
 await refused(db.query(`update public.intelligent_developer_projects set status='working',finished_at=null where id=$1`,[p.id]),'55000');
 await rpc('stop',{project:p.id});assert.equal((await project(p.id)).status,'completed');
 // At once, and for the machine that was resting as well: nothing of the project keeps a credential.
 const stops=[await rpc('claim_machine'),await rpc('claim_machine')];
 assert.deepEqual(stops.map(s=>[s.action,s.ended]),[['stop',true],['stop',true]]);
 for(const s of stops)await rpc('machine_result',{project:p.id,role:s.role,state:'stopped'});
 await records.age(p.id,'1 day');assert.equal(await rpc('claim_machine'),null);
});

test('a failed verification goes back with its findings, and endless failing stops',async()=>{
 const p=await verifying();const failed=[...passed,{requirement:'Is blue',passed:false,evidence:'It is red.'}];
 assert.equal(await rpc('submit_verdict',{access:p.verifier,passed:false,summary:'Not yet.',checks:failed}),'working');
 const inbox=(await rpc('sync',{access:p.token})).messages;assert.equal(inbox[0].author,'verifier');assert.match(inbox[0].body,/- Is blue: It is red\./);assert.doesNotMatch(inbox[0].body,/- Says hello/);
 for(let i=2;i<=3;i++){
  await rpc('sync',{access:p.token,ack:Number.MAX_SAFE_INTEGER});
  assert.equal(await rpc('request_completion',{access:p.token,report:'Again.',delivery:{}}),i);
  const claimed=await rpc('claim_machine');assert.match(claimed.name,/-verifier$/);assert.equal(claimed.action,'start');
  const token=access();await rpc('machine_result',{project:p.id,role:'verifier',state:'started',access:token});
  assert.equal(await rpc('submit_verdict',{access:token,passed:false,summary:'Still not.',checks:failed}),i<3?'working':'waiting');
 }
 assert.equal((await project(p.id)).waiting_for,'fault');
 assert.equal(await rpc('owner_message',{project:p.id,body:'Make it blue, please'}),'working');
 await rpc('sync',{access:p.token,ack:Number.MAX_SAFE_INTEGER});
 await rpc('request_completion',{access:p.token,report:'Blue now.',delivery:{}});
 const token=access();await rpc('claim_machine');await rpc('machine_result',{project:p.id,role:'verifier',state:'started',access:token});
 assert.equal(await rpc('submit_verdict',{access:token,passed:false,summary:'Almost.',checks:failed}),'working');
});

test('the owner can write during a verification and can stop at any time',async()=>{
 const p=await verifying();
 assert.equal(await rpc('owner_message',{project:p.id,body:'Also add a footer'}),'working');
 await refused(rpc('submit_verdict',{access:p.verifier,passed:true,summary:'ok',checks:passed}),'55000');
 assert.deepEqual((await rpc('sync',{access:p.token})).messages.map(m=>m.author),['owner','system']);
 await rpc('stop',{project:p.id});
 const stopped=await project(p.id);assert.equal(stopped.status,'stopped');
 assert.equal((await rpc('sync',{access:p.token})).ended,true);
 await refused(rpc('owner_message',{project:p.id,body:'Hello?'}),'55000');
 await refused(rpc('detail',{project:null}).then(d=>{if(d===null)throw Object.assign(Error('none'),{code:'none'});}),'none');
});

test('a run that goes nowhere ends with one notice, for the developer and for the verifier',async()=>{
 const p=await verifying();
 await rpc('halt',{access:p.verifier,body:'The verifier stopped making progress.'});
 assert.equal((await project(p.id)).waiting_for,'fault');
 assert.equal((await one('select outcome from public.intelligent_developer_verifications where project_id=$1',[p.id])).outcome,'cancelled');
 await rpc('halt',{access:p.token,body:'Again.'});
 assert.equal((await rpc('detail',{project:p.id})).messages.filter(m=>m.kind==='notice').length,1);
});

test('memory belongs to a project, and lessons to all of them',async()=>{
 const a=await working();
 await rpc('remember',{access:a.token,name:'decisions',body:'Use Postgres.'});await rpc('remember',{access:a.token,name:'decisions',body:'Use SQLite.'});
 await rpc('remember',{access:a.token,name:'owner-style',body:'Short reports.',shared:true});
 await refused(rpc('remember',{access:a.token,name:'Not a name!',body:'x'}),'23514');
 assert.deepEqual((await rpc('recall',{access:a.token})).map(n=>[n.name,n.body,n.shared]),[['decisions','Use SQLite.',false],['owner-style','Short reports.',true]]);
 assert.deepEqual((await rpc('recall',{access:a.token,query:'sqlite'})).map(n=>n.name),['decisions']);
 const b=await working();
 assert.deepEqual((await rpc('brief',{access:b.token})).memory.map(n=>n.name),['owner-style']);
 assert.equal(await rpc('forget',{access:b.token,name:'decisions'}),false);
 assert.equal(await rpc('forget',{access:b.token,name:'owner-style',shared:true}),true);
 for(let i=0;i<100;i++)await rpc('remember',{access:b.token,name:'note-'+i,body:'x'});
 await refused(rpc('remember',{access:b.token,name:'one-more',body:'x'}),'54000');
 await rpc('remember',{access:b.token,name:'note-1',body:'updated'});
});
