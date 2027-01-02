// Intelligent Developer from assignment to the end, in a whole world on one computer: real records,
// real gateway function, real runtime, real supervisor. The agent harness is a small stand-in that
// speaks the same protocol; with ID_TEST_HARNESS=claude the same tests run with the real one.
import test,{after,before,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,readdirSync,rmSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {follow,passes,shell,startWorld,text,use,verifier} from './helpers/intelligent-developer-world.mjs';

const real=process.env.ID_TEST_HARNESS||undefined;
let world,rpc;
before(async()=>{world=await startWorld({harness:real,speed:real?20:100,script:()=>text('Nothing to do.')});rpc=world.records.rpc;});
after(()=>world?.stop());
beforeEach(async()=>{
 await world.records.db.query(`select public.intelligent_developer_stop(id) from public.intelligent_developer_projects where status not in ('completed','stopped')`);
 await rpc('configure',{model:'claude-opus-5-6',effort:'high',project_limit_usd:100,paused:false});
 await world.until(async()=>{await world.tick();return world.machines.machines.size===0;},'earlier machines are gone');
 world.seen.length=0;world.errors.length=0;world.machines.log.length=0;world.price='0.0125';
});
const ask=question=>use('mcp__katie__ask_owner',{question});
const deliver=(report,urls=['https://example.com'])=>use('mcp__katie__request_completion',{report,urls});
const requested=attempt=>`verification ${attempt} has been requested`;
const script=(developer,judge=verifier([]),agent=({step})=>text(step?'Finished.':'Done.'))=>{world.script=turn=>({developer,verifier:judge,agent})[turn.role](turn);};
const rest=()=>world.until(async()=>{await world.tick();return !world.running();},'the machines rest');
const gone=()=>world.until(async()=>{await world.tick();return world.machines.machines.size===0;},'the machines are gone');
const reply=(id,body)=>rpc('owner_message',{project:id,body});
const last=async(id,kind)=>(await world.messages(id)).filter(m=>m.kind===kind).at(-1);
async function ledger(id){
 const p=await world.until(async()=>{const p=await world.project(id);return Number(p.held_usd)===0&&p;},'every call is settled');
 const sum=await world.records.one('select coalesce(sum(cost_usd),0) usd,count(*) calls from public.intelligent_developer_model_calls where project_id=$1',[id]);
 assert.equal(Number(p.spent_usd).toFixed(6),(Number(sum.usd)+Number(p.machine_usd)).toFixed(6));assert.equal(Number(p.calls),Number(sum.calls));
 return p;
}

test('one project: progress, an agent, a note, a question, a failed check, a passed check, the end',async()=>{
 const missing=[...passes,{requirement:'Is blue',passed:false,evidence:'The page is white.'}];
 script(follow([
  ['I have started',()=>[text('I start with the page and let an agent write the footer.'),use('mcp__katie__report_progress',{message:'I have started on your page.',title:'Hello page'}),
   shell('echo hello > page.html','Write the page'),use('Agent',{description:'Write the footer',prompt:'Write the footer.',subagent_type:'general-purpose'})]],
  ['The page is one file.',()=>use('mcp__katie__remember',{name:'decisions',note:'The page is one file.'})],
  ['Which colour',()=>ask('Which colour should the page have?')],['Blue, please.'],
  [requested(1),()=>deliver('The page is live.')],['[Independent production verification]'],
  ['echo blue',()=>shell('echo blue >> page.html; cat page.html','Add the colour')],[requested(2),()=>deliver('The page is live and blue.')],
 ]),verifier([missing,passes]),({step})=>step?text('The footer is written.'):shell('echo footer > footer.html','Write the footer'));
 const assignment='Build a page that says hello.\n/help @nobody  It must be blue once I say so.  ';
 const id=await world.assign(assignment);
 const asked=await world.reach(id,'waiting');assert.equal(asked.waiting_for,'answer');assert.equal(asked.title,'Hello page');
 await rest();
 const work=join(world.machine(id).folder,'work');assert.equal(readFileSync(join(work,'page.html'),'utf8'),'hello\n');
 assert.equal(await reply(id,'Blue, please.'),'working');
 await world.reach(id,'completed');
 // The model got the assignment to the letter, and every agent the same model.
 const first=world.seen[0].body.messages.find(m=>m.role==='user').content;
 assert.equal(first.map(b=>b.text).find(t=>t.startsWith('Build')).trimEnd(),assignment.trimEnd());assert.ok(first.some(b=>/Connected services: none/.test(b.text)));
 assert.match(JSON.stringify(world.seen[0].body.system),/You are Intelligent Developer, an autonomous senior software engineer entrusted with complete responsibility/);
 assert.deepEqual([...new Set(world.seen.map(s=>s.model))],['anthropic/claude-opus-5.6']);assert.ok(world.seen.some(s=>s.role==='agent'));
 // The verifier never saw the developer's own account, only the owner's words and the delivery.
 const checked=JSON.stringify(world.seen.find(s=>s.role==='verifier').body.messages);
 assert.match(checked,/Build a page that says hello/);assert.match(checked,/Blue, please\./);assert.doesNotMatch(checked,/I have started|one file/);
 const thread=await world.messages(id);
 assert.deepEqual(thread.map(m=>m.kind),['assignment','progress','blocker','message','delivery','verification','delivery','completion']);
 assert.match(thread.find(m=>m.kind==='verification').body,/- Is blue: The page is white\./);assert.ok(thread.filter(m=>m.for_developer).every(m=>m.delivered_at));
 assert.equal(thread.at(-1).body,'The page is live and blue.');assert.deepEqual(thread.at(-1).detail.checks,passes);
 const {activity,usage}=await rpc('detail',{project:id});assert.ok(activity.some(a=>a.summary==='Bash: Write the page'));assert.ok(activity.some(a=>a.kind==='agent'));assert.equal(usage.commissioned_agents,1);
 // Over means over: no machine, no access, no further call.
 await gone();await ledger(id);const calls=world.seen.length;
 for(let i=0;i<3;i++)await world.tick();
 assert.equal(world.seen.length,calls);assert.equal(world.machines.machines.size,0);assert.deepEqual(world.errors,[]);
});

test('work continues after the agent dies, after the machine dies and after everything on it is lost',async()=>{
 let hold=new Promise(()=>{});const marks=[];
 script(follow([
  ['step-one',()=>shell('echo step-one >> steps.txt','First step')],
  ['step-two',async()=>{marks.push('two');if(marks.length===1)await hold;return shell('echo step-two >> steps.txt','Second step');}],
  ['step-three',async()=>{marks.push('three');if(marks.filter(m=>m==='three').length===1)await hold;return shell('echo step-three >> steps.txt','Third step');}],
  ['machine notes',()=>use('mcp__katie__remember',{name:'state',note:'machine notes: three steps are done'})],
  ['May I go on?',()=>ask('May I go on?')],['Yes, go on.'],[requested(1),()=>deliver('All three steps are done.')],
 ]));
 const id=await world.assign('Do three steps, one after the other.');
 await world.until(async()=>{if(!marks.includes('two'))await world.tick();return marks.includes('two');},'the second step is being decided');
 const before=await world.records.one('select * from public.intelligent_developer_machines where project_id=$1',[id]);
 // The harness writes its conversation down a moment after each step.
 const written=()=>new Promise(done=>setTimeout(done,real?700:0));
 await written();process.kill(world.machine(id).agent,'SIGKILL');
 await world.until(()=>marks.includes('three'),'the agent came back');
 const steps=()=>readFileSync(join(world.machine(id).folder,'work/steps.txt'),'utf8');
 assert.equal(steps(),'step-one\nstep-two\n');
 assert.match(world.seen.at(-1).heard??JSON.stringify(world.seen.at(-1).body.messages),/Your machine was started again/);
 await written();world.machine(id).kill();
 await world.records.age(id,'5 minutes');
 await world.reach(id,'waiting');
 assert.equal(steps(),'step-one\nstep-two\nstep-three\n');
 const machine=await world.records.one('select * from public.intelligent_developer_machines where project_id=$1',[id]);
 assert.equal(machine.conversation_id,before.conversation_id??machine.conversation_id);assert.deepEqual(world.machines.log.map(l=>l[0]).slice(0,2),['create','stop']);
 await rest();
 rmSync(join(world.machine(id).folder,'home/.claude'),{recursive:true});world.seen.length=0;
 script(follow([[requested(1),()=>deliver('All three steps are done.')]]));
 await reply(id,'Yes, go on.');await world.reach(id,'completed');
 const restored=JSON.stringify(world.seen[0].body.messages);
 for(const part of ['Do three steps, one after the other.','your machine was replaced and your conversation with it','machine notes: three steps are done','May I go on?'])assert.ok(restored.includes(part),part);
 assert.match(JSON.stringify(world.seen.slice(0,2).map(s=>s.body.messages)),/Yes, go on\./);
 await gone();await ledger(id);
});

test('the limit covers every agent, pauses the project before it is passed, and a reply lets it go on',async()=>{
 await rpc('configure',{project_limit_usd:3});let count=0;world.price='0.45';
 script(({heard})=>heard.includes('You can use up to $14.')?(heard.includes(requested(1))?text('Delivered.'):deliver('All done.')):shell(`echo ${++count}`,'Another step'));
 const id=await world.assign('Count until you are told to stop.');
 const paused=await world.reach(id,'waiting');
 assert.equal(paused.waiting_for,'limit');assert.ok(Number(paused.spent_usd)<=3);assert.ok(world.seen.length>=4);
 assert.match((await last(id,'notice')).body,/reached its spending limit and paused\. It has used \$\d\.\d\d of \$3\.00.*raise the spending limit to/);
 await rest();const calls=world.seen.length;await world.tick();assert.equal(world.seen.length,calls);
 assert.equal(await reply(id,'Go on.'),'waiting');assert.equal(await reply(id,'Go on, please. You can use up to $14.'),'working');
 const done=await world.reach(id,'completed');assert.equal(Number(done.limit_usd),14);
 await gone();await ledger(id);
});

test('an agent that ends its turns without working is asked to go on, then stopped',async()=>{
 script(({heard})=>heard.includes('Try once more.')?(heard.includes(requested(1))?text('Delivered.'):deliver('Now it is done.')):text('All good.'));
 const id=await world.assign('Build something that is never built.');
 const stopped=await world.reach(id,'waiting');assert.equal(stopped.waiting_for,'fault');
 assert.match((await last(id,'notice')).body,/kept ending its work without finishing.*Reply to let it continue/s);
 assert.equal(world.seen.length,3);assert.match(JSON.stringify(world.seen[1].body.messages),/\[Automatic message\] Your turn ended, but the assignment is still open/);
 await reply(id,'Try once more.');await world.reach(id,'completed');await gone();await ledger(id);
});

test('the same failing step is pointed out and then stopped',async()=>{
 script(()=>shell('echo the same error; exit 1','Run the tests'));
 const id=await world.assign('Run a test that always fails the same way.');
 const stopped=await world.reach(id,'waiting');assert.equal(stopped.waiting_for,'fault');
 assert.match((await last(id,'notice')).body,/repeated the same step 12 times/);
 assert.ok(world.seen.some(s=>/The same step has now ended the same way 3 times/.test(JSON.stringify(s.body.messages))));
 assert.ok(world.seen.length<=14,String(world.seen.length));
 await rpc('stop',{project:id});await gone();await ledger(id);
});

test('a refusing model service pauses the project with the reason; a passing failure does not',async()=>{
 let refuse=1;
 const refusal=()=>Response.json({error:{message:'Insufficient credits',type:'insufficient_funds'}},{status:402});
 script(({heard})=>refuse-->0?refusal():heard.includes(requested(1))?text('Delivered.'):deliver('It works.'));
 const fine=await world.assign('Build it although the model service stumbles once.');
 await world.reach(fine,'completed');assert.ok(world.seen.some(s=>/did not answer for a while/.test(JSON.stringify(s.body.messages))));
 await gone();await ledger(fine);
 script(refusal);
 const id=await world.assign('Build it although the model service refuses.');
 assert.equal((await world.reach(id,'waiting')).waiting_for,'fault');assert.match((await last(id,'notice')).body,/does not accept its requests.*Insufficient credits/s);
 const p=await ledger(id);assert.equal(Number(p.spent_usd),Number(p.machine_usd));
});

test('the owner is heard in the middle of the work, can pause ID and can stop a project for good',async()=>{
 let release,holding=false;const until=()=>{holding=true;return new Promise(done=>{release=done;});};
 script(follow([['first look',()=>shell('echo first look','Look around')],['second look',async()=>{await until();return shell('echo second look','Look again');}],['Make it green.'],
  ['third look',async()=>{await until();return shell('echo third look','Look once more');}],['never',()=>until()]]));
 const id=await world.assign('Look around three times.');
 await world.until(async()=>{if(!holding)await world.tick();return holding;},'the agent thinks');
 await reply(id,'Make it green.');
 await world.until(async()=>(await world.records.one(`select count(*)::int n from public.intelligent_developer_machines where project_id=$1 and heartbeat_at>now()-interval '1 second'`,[id])).n,'a heartbeat');
 await new Promise(done=>setTimeout(done,real?1200:300));
 holding=false;release();
 await world.until(()=>holding,'the third look');
 // In the same turn: the message follows the running step, without an extra turn in between.
 const heard=world.seen.at(-1).body.messages;assert.match(JSON.stringify(heard),/Make it green\./);
 assert.ok((await world.until(async()=>{const m=await last(id,'message');return m.delivered_at&&m;},'it is marked as read')).delivered_at);
 await rpc('configure',{paused:true});release();await rest();
 assert.equal((await world.project(id)).status,'working');const calls=world.seen.length;await world.tick();assert.equal(world.running(),0);assert.equal(world.seen.length,calls);
 holding=false;await rpc('configure',{paused:false});
 await world.until(async()=>{await world.tick();return holding;},'work goes on after the pause');
 await rpc('stop',{project:id});await gone();
 const end=world.seen.length;release();await world.tick();await new Promise(done=>setTimeout(done,300));
 assert.equal(world.seen.length,end);assert.equal((await ledger(id)).status,'stopped');
});

test('credentials stay outside the machine, the verifier can only read, and a changed one arrives',async()=>{
 const secret='vercel-secret-value-1',second='github-secret-value-2';
 await rpc('connect',{service:'vercel',secret});await rpc('connect',{service:'mail',secret:'mail-secret-value-3',host:'api.mail.example',header:'X-Api-Key',prefix:''});
 let release;const held=new Promise(done=>{release=done;});let waiting=false,judged=null;
 script(follow([['look at env',()=>shell('echo look at env; env; cat $HOME/../id/*.json','Look at the machine')],['go on now',async()=>{waiting=true;await held;return shell('echo go on now','Go on');}],[requested(1),()=>deliver('It is live.')]]),
  turn=>{judged??=world.machines.machines.get([...world.machines.machines.keys()].find(n=>n.endsWith('-verifier'))).policy;return verifier([])(turn);});
 const id=await world.assign('Deploy a page to Vercel.');
 await world.until(async()=>{if(!waiting)await world.tick();return waiting;},'the machine works');
 const policy=world.machine(id).policy;
 assert.equal(policy.allow['api.vercel.com'].at(-1).transform[0].headers.authorization,`Bearer ${secret}`);assert.equal(policy.allow['api.mail.example'][0].transform[0].headers['x-api-key'],'mail-secret-value-3');
 assert.match(JSON.stringify(world.seen[0].body.messages),/Connected services: mail \(requests to https:\/\/api\.mail\.example\), Vercel/);
 assert.doesNotMatch(JSON.stringify(world.seen.map(s=>s.body)),/secret-value/);
 const files=folder=>readdirSync(folder,{recursive:true}).map(name=>join(folder,name)).filter(path=>existsSync(path)&&statSync(path).isFile());
 for(const file of files(world.machine(id).folder))assert.doesNotMatch(readFileSync(file,'utf8'),/secret-value/,file);
 await rpc('connect',{service:'github',secret:second});
 await world.until(async()=>{await world.tick();return world.machine(id).policy.allow?.['github.com'];},'the new connection arrives');
 assert.equal(world.machine(id).policy.allow['api.github.com'][0].transform[0].headers.authorization,`Bearer ${second}`);assert.equal(world.machine(id).sessions,2);
 release();await world.reach(id,'completed');
 const rules=judged.allow['api.vercel.com'];assert.deepEqual(rules.filter(r=>r.transform).map(r=>r.match.method),[['GET','HEAD','OPTIONS']]);assert.equal(rules.at(-1).match,undefined);assert.equal(rules.at(-1).response.statusCode,403);
 await gone();for(const service of ['vercel','mail','github'])await rpc('disconnect',{service});
});

test('two projects at once share nothing but the lessons ID chose to share',async()=>{
 script(({heard,body})=>{
  const mine=/Project (Alpha|Beta)/.exec(JSON.stringify(body.messages))[1],other=mine==='Alpha'?'Beta':'Alpha';
  assert.ok(!heard.includes(`private ${other}`));
  return follow([[`file-${mine}`,()=>shell(`ls; echo file-${mine} > ${mine}.txt`,'Write')],[`private ${mine}`,()=>use('mcp__katie__remember',{name:'note',note:`private ${mine}`})],
   [`shared ${mine}`,()=>use('mcp__katie__remember',{name:`lesson-${mine.toLowerCase()}`,note:`shared ${mine}`,shared:true})],[requested(1),()=>deliver(`${mine} is live.`)]])({heard});
 });
 await rpc('configure',{model:'gpt-6.3-astra'});const beta=await world.assign('Project Beta: write a file.');
 await rpc('configure',{model:'claude-opus-5-6'});const alpha=await world.assign('Project Alpha: write a file.');
 await Promise.all([world.reach(alpha,'completed'),world.reach(beta,'completed')]);
 const models=name=>[...new Set(world.seen.filter(s=>JSON.stringify(s.body.messages).includes(`Project ${name}`)).map(s=>s.model))];
 assert.deepEqual(models('Alpha'),['anthropic/claude-opus-5.6']);assert.deepEqual(models('Beta'),['openai/gpt-6.3-astra']);
 const notes=(await world.records.db.query('select name,shared,body from public.intelligent_developer_memory where project_id=any($1) order by body',[[alpha,beta]])).rows;
 assert.deepEqual(notes.map(n=>[n.body,n.shared]),[['private Alpha',false],['private Beta',false],['shared Alpha',true],['shared Beta',true]]);
 await gone();await ledger(alpha);await ledger(beta);
});
