#!/usr/bin/env node
// A small stand-in for the agent harness on ID's machine. It speaks the same protocol: messages in
// and events out as lines of JSON, a transcript that can be resumed, the model over HTTP, ID's tools
// over MCP, a terminal, and commissioned agents. The real one runs the same test where it is installed.
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {createInterface} from 'node:readline';

const argument=name=>{const i=process.argv.indexOf(name);return i<0?undefined:process.argv[i+1];};
const {ANTHROPIC_BASE_URL:base,ANTHROPIC_MODEL:model,CLAUDE_CODE_SUBAGENT_MODEL:agentModel,HOME}=process.env;
const session=argument('--resume')??randomUUID(),folder=`${HOME}/.claude/projects/work`,file=`${folder}/${session}.jsonl`;
if(argument('--resume')&&!existsSync(file)){console.error('No conversation found');process.exit(1);}
mkdirSync(folder,{recursive:true});
const history=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):[];
const keep=()=>writeFileSync(file,JSON.stringify(history));
const out=event=>process.stdout.write(JSON.stringify({session_id:session,uuid:randomUUID(),...event})+'\n');
const tools=JSON.parse(readFileSync(argument('--mcp-config'),'utf8')).mcpServers.katie;
const system=readFileSync(argument('--system-prompt-file'),'utf8'),agentSystem=readFileSync(argument('--append-subagent-system-prompt-file'),'utf8');
const blocks=content=>typeof content==='string'?[{type:'text',text:content}]:content;

async function ask(messages,agent){
 const response=await fetch(base+'/v1/messages',{method:'POST',headers:{'content-type':'application/json','x-claude-code-session-id':session,...(agent&&{'x-claude-code-agent-id':agent})},
  body:JSON.stringify({model:agent?agentModel:model,max_tokens:32000,stream:true,system:agent?agentSystem:system,messages})});
 if(!response.ok)throw Object.assign(new Error(`API Error: ${response.status} ${await response.text()}`),{status:response.status});
 const found=[];
 for(const line of (await response.text()).split('\n')){
  if(!line.startsWith('data:'))continue;
  const event=JSON.parse(line.slice(5));
  if(event.type==='content_block_start')found[event.index]={...event.content_block,json:''};
  if(event.delta?.type==='text_delta')found[event.index].text+=event.delta.text;
  if(event.delta?.type==='input_json_delta')found[event.index].json+=event.delta.partial_json;
 }
 return found.map(({json,...block})=>block.type==='tool_use'?{...block,input:JSON.parse(json||'{}')}:block);
}
async function perform({name,input}){
 if(name==='Bash')return new Promise(done=>execFile('bash',['-c',input.command],{timeout:60000},(error,stdout,stderr)=>done({content:(stdout+stderr).trim()||'(no output)',is_error:!!error})));
 if(name==='Agent'){const agent='a'+randomUUID().slice(0,8);return {content:await loop([{role:'user',content:[{type:'text',text:input.prompt}]}],agent)};}
 const answer=await (await fetch(tools.url,{method:'POST',headers:{'content-type':'application/json',...tools.headers},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:name.replace('mcp__katie__',''),arguments:input}})})).json();
 return {content:answer.result.content,is_error:!!answer.result.isError};
}
const queue=[];let busy=false,held=[];
// Messages that arrive while it works are read after the running step, and confirmed when they are.
function read(messages){const taken=queue.splice(0);for(const m of taken){out({type:'user',message:m.message,isReplay:true,uuid:m.uuid});messages.push({role:'user',content:[...held.flatMap(h=>blocks(h.message.content)),...blocks(m.message.content)]});for(const h of held)out({type:'user',message:h.message,isReplay:true,uuid:h.uuid});held=[];}return taken.length;}
async function loop(messages,agent=null){
 for(;;){
  const content=await ask(messages,agent),parent_tool_use_id=agent;
  messages.push({role:'assistant',content});if(!agent)keep();
  out({type:'assistant',message:{role:'assistant',content},parent_tool_use_id});
  const calls=content.filter(block=>block.type==='tool_use');
  if(!calls.length){if(!agent&&read(messages)){keep();continue;}return content.filter(b=>b.type==='text').map(b=>b.text).join('\n');}
  const results=await Promise.all(calls.map(async call=>({type:'tool_result',tool_use_id:call.id,...await perform(call)})));
  messages.push({role:'user',content:results});
  out({type:'user',message:{role:'user',content:results},parent_tool_use_id});
  if(!agent){read(messages);keep();}
 }
}
async function work(){
 if(busy||!queue.length)return;
 busy=true;out({type:'system',subtype:'session_state_changed',state:'running'});out({type:'system',subtype:'init',model});
 // A turn that was cut off leaves calls without results: they count as interrupted.
 const last=history.at(-1);
 if(last?.role==='assistant'&&last.content.some(b=>b.type==='tool_use'))history.push({role:'user',content:last.content.filter(b=>b.type==='tool_use').map(b=>({type:'tool_result',tool_use_id:b.id,content:'Interrupted',is_error:true}))});
 read(history);keep();
 try{const result=await loop(history);out({type:'result',subtype:'success',is_error:false,result});}
 catch(error){out({type:'result',subtype:'success',is_error:true,api_error_status:error.status??null,result:error.message});}
 busy=false;out({type:'system',subtype:'session_state_changed',state:'idle'});work();
}
createInterface({input:process.stdin}).on('line',line=>{const message=JSON.parse(line);if(message.shouldQuery===false)held.push(message);else queue.push(message);work();}).on('close',()=>process.exit(0));
