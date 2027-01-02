// Intelligent Developer's whole world on one computer: its records on a real PostgreSQL behind the
// real gateway function, its real runtime, machines that are folders with local processes behind
// their own firewall, and a model that follows a script.
import {execFileSync,spawn} from 'node:child_process';
import {createHash,createSign,generateKeyPairSync,randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {Readable} from 'node:stream';
import {pathToFileURL} from 'node:url';
import {startRecords} from './intelligent-developer.mjs';
import {createRuntime} from '../../intelligent-developer/src/runtime.mjs';

const ISSUER='https://oidc.vercel.com/mark-fackrells-projects';
const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const part=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
export const claims={iss:ISSUER,aud:'https://vercel.com/mark-fackrells-projects',owner_id:'team_fkQW9U6HmEWorlK5vgi0cOmb',project_id:'prj_ls0ZTbC5GAclFGbBhiYpwLEInTwX',environment:'production'};
export function identity(change={},header={}){
 const now=Math.floor(Date.now()/1000),text=part({alg:'RS256',kid:'test',...header})+'.'+part({...claims,nbf:now,iat:now,exp:now+3600,...change});
 return text+'.'+createSign('RSA-SHA256').update(text).sign(privateKey,'base64url');
}

// A web handler on a local port, with streaming and with the caller's departure passed on.
export async function serve(handler){
 const open=new Set();
 const server=createServer(async(req,res)=>{
  const gone=new AbortController();res.on('close',()=>{if(!res.writableFinished)gone.abort();});
  const body=['GET','HEAD'].includes(req.method)?undefined:Readable.toWeb(req);
  try{
   const response=await handler(new Request(`http://${req.headers.host}${req.url}`,{method:req.method,headers:Object.entries(req.headers).filter(([,v])=>typeof v==='string'),body,duplex:'half',signal:gone.signal}));
   res.writeHead(response.status,Object.fromEntries(response.headers));
   if(!response.body){res.end();return;}
   const reader=response.body.getReader();gone.signal.addEventListener('abort',()=>reader.cancel().catch(()=>{}));
   for(;;){const {done,value}=await reader.read();if(done)break;res.write(value);}
   res.end();
  }catch(error){if(!res.headersSent)res.writeHead(500);res.destroy(gone.signal.aborted?undefined:error);}
 });
 server.on('connection',socket=>{open.add(socket);socket.on('close',()=>open.delete(socket));});
 server.keepAliveTimeout=60000;
 await new Promise(done=>server.listen(0,'127.0.0.1',done));
 return {url:`http://127.0.0.1:${server.address().port}`,close:()=>new Promise(done=>{server.close(done);for(const socket of open)socket.destroy();})};
}

// The gateway function exactly as deployed, answered by a stand-in for the database's own interface.
async function startGateway(records,folder){
 const ts=createRequire(import.meta.url)('typescript');
 const lines=await Promise.all(Array.from({length:6},()=>records.connect()));let turn=0;
 const database=await serve(async request=>{
  if(request.headers.get('apikey')!=='service-key'||request.headers.get('authorization')!=='Bearer service-key')return new Response(null,{status:401});
  const name=new URL(request.url).pathname.split('/').pop().replace('intelligent_developer_','');
  const args=Object.fromEntries(Object.entries(await request.json()).map(([key,value])=>[key.replace(/^p_/,''),value]));
  try{const result=await records.call(lines[turn++%lines.length],name,args);return result===''?new Response(null,{status:204}):Response.json(result??null);}
  catch(error){return Response.json({code:error.code,message:error.message},{status:400});}
 });
 const file=join(folder,'gateway.mjs');
 writeFileSync(file,ts.transpileModule(readFileSync('supabase/functions/intelligent-developer-records/index.ts','utf8'),{compilerOptions:{module:99,target:9}}).outputText);
 const real=globalThis.fetch;
 globalThis.fetch=(url,init)=>String(url).startsWith(ISSUER)?Promise.resolve(Response.json({keys:[{...publicKey.export({format:'jwk'}),kid:'test',use:'sig',alg:'RS256'}]})):real(url,init);
 let handler;
 globalThis.Deno={env:{get:name=>({SUPABASE_URL:database.url,SUPABASE_SERVICE_ROLE_KEY:'service-key'})[name]},serve:value=>{handler=value;}};
 await import(pathToFileURL(file).href);
 const gateway=await serve(handler);
 return {url:gateway.url,close:async()=>{globalThis.fetch=real;await gateway.close();await database.close();}};
}

// Machines as the host offers them: named, resumable, each behind a firewall that adds credentials.
function startMachines({root,harness,speed,runtimeUrl,env}){
 const machines=new Map(),log=[];
 class Machine{
  constructor(options){Object.assign(this,{name:options.name,options,status:'running',policy:options.networkPolicy,folder:join(root,options.name),sessions:0,children:new Set()});}
  async boot(){
   this.status='running';this.sessions++;this.until=Date.now()+this.options.timeout;
   mkdirSync(join(this.folder,'home'),{recursive:true});
   // The firewall: only this process knows the access it adds.
   this.firewall=await serve(async request=>{
    const rules=this.policy?.allow?.[new URL(runtimeUrl()).host]??[],headers=new Headers(request.headers);
    for(const rule of rules)for(const t of rule.transform??[])for(const [name,value] of Object.entries(t.headers))headers.set(name,value);
    headers.delete('host');headers.delete('connection');headers.delete('content-length');headers.delete('transfer-encoding');
    const {pathname}=new URL(request.url);
    const upstream=await fetch(runtimeUrl()+pathname,{method:request.method,headers,body:request.body,duplex:'half',signal:request.signal});
    const back=new Headers(upstream.headers);back.delete('content-encoding');back.delete('content-length');back.delete('transfer-encoding');back.delete('connection');
    return new Response(upstream.body,{status:upstream.status,headers:back});
   });
  }
  get expiresAt(){return new Date(this.until);}
  currentSession(){return {sessionId:`${this.name}-${this.sessions}`};}
  // What the host sees of it: the supervisor and, below it, the agent.
  get supervisor(){return [...this.children][0]?.pid;}
  get agent(){try{return Number(execFileSync('pgrep',['-P',String(this.supervisor)],{encoding:'utf8'}).trim().split('\n')[0]);}catch{return undefined;}}
  async update({networkPolicy,...rest}){if(networkPolicy)this.policy=networkPolicy;Object.assign(this.options,rest);}
  async writeFiles(files){for(const {path,content} of files){const target=path.replace('/vercel/',this.folder+'/');mkdirSync(join(target,'..'),{recursive:true});writeFileSync(target,content);}}
  async runCommand({cmd,args,env:own}){
   assertOnlyUrl(own);
   const child=spawn(cmd,args.map(a=>a.replaceAll('/vercel/',this.folder+'/')),{detached:true,stdio:'inherit',cwd:this.folder,
    env:{PATH:process.env.PATH,HOME:join(this.folder,'home'),IS_SANDBOX:'1',ID_URL:this.firewall.url,ID_HOME:join(this.folder,'id'),ID_WORK:join(this.folder,'work'),ID_HARNESS:harness,ID_SPEED:String(speed),ID_BROWSER:'none',...env}});
   this.children.add(child);child.on('exit',()=>this.children.delete(child));
  }
  kill(){for(const child of this.children)try{process.kill(-child.pid,'SIGKILL');}catch{/* gone */}}
  async stop(){this.kill();this.status='stopped';await this.firewall.close();log.push(['stop',this.name]);return {};}
  async extendTimeout(ms){this.until+=ms;}
  async delete(){if(this.status==='running')await this.stop();machines.delete(this.name);rmSync(this.folder,{recursive:true,force:true});log.push(['delete',this.name]);}
 }
 const assertOnlyUrl=env=>{if(Object.keys(env).join()!=='ID_URL')throw new Error('A machine is told nothing but where its runtime is');};
 const Sandbox={
  async get({name,resume}){const m=machines.get(name);if(!m)throw Object.assign(new Error('Sandbox not found'),{response:{status:404}});if(resume&&m.status!=='running')await m.boot();return m;},
  async getOrCreate(options){
   if(machines.has(options.name))return Sandbox.get(options);
   const m=new Machine(options);machines.set(options.name,m);await m.boot();await options.onCreate?.(m);log.push(['create',options.name]);return m;
  },
 };
 return {Sandbox,machines,log,close:async()=>{for(const m of machines.values())if(m.status==='running')await m.stop();}};
}

// The model: answers with the next step of a script, as the real one answers.
export const text=value=>({type:'text',text:value});
export const use=(name,input)=>({type:'tool_use',id:'toolu_'+randomUUID().replaceAll('-','').slice(0,24),name,input});
export const shell=(command,description)=>use('Bash',{command,description});
// Follows a list by what the conversation already contains, so that a repeated or interrupted step counts once.
// An entry without an action is something the developer waits for.
export const follow=steps=>({heard})=>{const open=steps.find(([mark])=>!heard.includes(JSON.stringify(mark).slice(1,-1)));return open?.[1]?.(heard)??text('Waiting.');};
export const passes=[{requirement:'Works',passed:true,evidence:'Opened it and saw it work.'}];
// A verifier that looks once and then gives the verdict of this attempt.
export const verifier=verdicts=>{let attempt=-1;return ({step})=>{
 if(step===0){attempt++;return shell('echo checked','Open the page');}
 if(step>1)return text('Done.');
 const checks=verdicts[attempt]??passes,passed=checks.every(c=>c.passed);
 return use('mcp__katie__submit_verdict',{passed,summary:passed?'Everything holds.':'Something is missing.',checks});
};};
function startModel(script,seen,price){
 return serve(async request=>{
  const body=await request.json(),system=(Array.isArray(body.system)?body.system.map(s=>s.text).join('\n'):body.system)??'';
  const agent=request.headers.get('x-claude-code-agent-id'),role=agent?'agent':/independent production verifier/.test(system)?'verifier':'developer';
  const step=body.messages.filter(m=>m.role==='assistant').length,heard=JSON.stringify(body.messages);
  seen.push({role,agent,step,model:body.model,body,headers:Object.fromEntries(request.headers),at:Date.now()});
  const reply=await script({role,agent,step,body,heard,last:JSON.stringify(body.messages.filter(m=>m.role==='user').at(-1)?.content??'')});
  if(reply instanceof Response)return reply;
  const blocks=[reply].flat(),stop=blocks.some(b=>b.type==='tool_use')?'tool_use':'end_turn',usage={input_tokens:100,cache_read_input_tokens:1000,cache_creation_input_tokens:200};
  const gateway={provider_metadata:{gateway:{cost:price(),generationId:'gen_'+seen.length}}};
  const message={id:'msg_'+randomUUID(),type:'message',role:'assistant',model:body.model,content:[],stop_reason:null,stop_sequence:null,usage:{...usage,output_tokens:1}};
  if(!body.stream)return Response.json({...message,content:blocks,stop_reason:stop,usage:{...usage,output_tokens:50},...gateway});
  const events=[['message_start',{message}]];
  blocks.forEach((block,index)=>{
   events.push(['content_block_start',{index,content_block:block.type==='text'?{type:'text',text:''}:{...block,input:{}}}]);
   events.push(['content_block_delta',{index,delta:block.type==='text'?{type:'text_delta',text:block.text}:{type:'input_json_delta',partial_json:JSON.stringify(block.input)}}]);
   events.push(['content_block_stop',{index}]);
  });
  events.push(['message_delta',{delta:{stop_reason:stop,stop_sequence:null},usage:{output_tokens:50},...gateway}],['message_stop',{}]);
  return new Response(events.map(([type,data])=>`event: ${type}\ndata: ${JSON.stringify({type,...data})}\n\n`).join(''),{headers:{'content-type':'text/event-stream'}});
 });
}

export async function startWorld({script,harness=resolve('tests/helpers/intelligent-developer-harness.mjs'),speed=100,env={}}={}){
 const root=mkdtempSync(join(tmpdir(),'intelligent-developer-world-')),records=await startRecords(),gateway=await startGateway(records,root),seen=[];
 const world={script,price:'0.0125'};
 const model=await startModel(turn=>world.script(turn),seen,()=>world.price);
 let runtime;
 const machines=startMachines({root,harness,speed,runtimeUrl:()=>runtime.url,env}),errors=[];
 let handle;
 runtime=await serve(request=>handle(request));
 handle=createRuntime({url:runtime.url,recordsUrl:gateway.url,identity:async()=>identity(),gateway:model.url,Sandbox:machines.Sandbox,version:'test',log:{error:(...x)=>errors.push(x.join(' '))}});
 const until=async(check,what,ms=30000)=>{const end=Date.now()+ms;for(;;){const value=await check();if(value)return value;if(Date.now()>end)throw new Error(`Did not happen: ${what}`);await new Promise(done=>setTimeout(done,50));}};
 const project=id=>records.one('select * from public.intelligent_developer_projects where id=$1',[id]);
 const tick=async()=>{await records.db.query(`update public.intelligent_developer_settings set ticked_at='-infinity'`);return (await fetch(runtime.url+'/tick')).json();};
 return Object.assign(world,{records,runtime,machines,seen,errors,tick,until,project,root,gateway,
  // The minute passes until the project is where it should be.
  reach:(id,status,ms=40000)=>until(async()=>{const p=await project(id);if(p.status===status)return p;await tick();return null;},`${status} (${id})`,ms).catch(async error=>{
   const thread=await world.messages(id),calls=seen.slice(-8).map(s=>`${s.role} ${s.step}: ${JSON.stringify(s.body.messages.at(-1)).slice(0,300)}`);
   throw new Error([`${error.message}; it is ${(await project(id)).status}.`,...thread.slice(-3).map(m=>`${m.author} ${m.kind}: ${m.body}`),...calls,...errors.slice(-5)].join('\n'));
  }),
  machine:(id,role='developer')=>machines.machines.get(`id-${id.replaceAll('-','').slice(0,16)}${role==='verifier'?'-verifier':''}`),
  running:()=>[...machines.machines.values()].filter(m=>m.status==='running').length,
  messages:async id=>(await records.db.query('select * from public.intelligent_developer_messages where project_id=$1 order by id',[id])).rows,
  assign:(assignment,title)=>records.rpc('assign',{request:randomUUID(),assignment,title,test:true}),
  digest:token=>createHash('sha256').update(token).digest('hex'),
  stop:async()=>{await machines.close();await runtime.close();await model.close();await gateway.close();await records.stop();rmSync(root,{recursive:true,force:true});}});
}
