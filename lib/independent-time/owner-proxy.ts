import type { BridgeConfig } from "./owner-signing";
import type { OwnerCommand, RecordSection } from "./owner-contract";

type Method="GET"|"POST";
type Authentication = {id:string; isAnonymous:boolean};
type ProxyDependencies = {
  config:()=>BridgeConfig|null;
  authenticate:(request:Request)=>Promise<Authentication>;
  verificationUnavailable:(error:unknown)=>boolean;
  headers:(config:BridgeConfig,method:Method,path:string,body:string,verifiedToken:string)=>Record<string,string>;
  verifiedWorkload:(request:Request)=>Promise<string|null>;
  parseCommand:(value:unknown)=>OwnerCommand|null;
  parseSnapshot:(value:unknown)=>unknown;
  parseRecords:(value:unknown,section:RecordSection)=>unknown;
  parseReceipt:(value:unknown,command:OwnerCommand)=>unknown;
  parseSection:(value:unknown)=>RecordSection|null;
  validCursor:(value:unknown)=>boolean;
  fetch:(input:string,init:RequestInit)=>Promise<Response>;
};
const noStore={"Cache-Control":"no-store, private, max-age=0","X-Content-Type-Options":"nosniff"};
const denied=(error:string,status:number)=>Response.json({error},{status,headers:noStore});
const json=(value:unknown)=>Response.json(value,{headers:noStore});
async function readBounded(source:Request|Response,maximum:number):Promise<string>{
  const size=source.headers.get("content-length");
  if(size && (!/^\d+$/.test(size)||Number(size)>maximum))throw Error("Body too large");
  if(!source.body)throw Error("Body unavailable");
  const reader=source.body.getReader(),decoder=new TextDecoder("utf-8",{fatal:true});
  let bytes=0,text="";
  try{
    for(;;){
      const result=await reader.read();
      if(result.done)return text+decoder.decode();
      bytes+=result.value.byteLength;
      if(bytes>maximum)throw Error("Body too large");
      text+=decoder.decode(result.value,{stream:true});
    }
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
const mediaJson=(headers:Headers)=>/^application\/json(?:\s*;|$)/i.test(headers.get("content-type")??"");

/** Native Request/Response implementation used by the Next route and exercised
 * directly in tests (including a protected-transport simulation). All
 * dependencies are fixed production imports supplied by app/api, never browser
 * parameters or dynamically selected destinations. */
export function createOwnerProxy(deps:ProxyDependencies){
  return async function proxy(request:Request,method:Method):Promise<Response>{
    const config=deps.config();
    if(!config)return denied("Independent Time is not enabled or configured.",503);
    const url=new URL(request.url);
    // Exact same-origin POST, including HttpOnly cookie authentication.
    if(method==="POST"&&request.headers.get("origin")!==url.origin)return denied("Origin denied.",403);
    // Independent Time intentionally requires the explicit, current owner
    // browser Bearer. An old HttpOnly workspace cookie alone must not grant
    // access after the owner signs out in this independent route.
    const bearer=request.headers.get("authorization");
    if(!bearer||bearer.length>8192||!/^Bearer [A-Za-z0-9._~-]+$/.test(bearer))return denied("Explicit verified owner session required.",403);
    try{
      const principal=await deps.authenticate(request);
      if(principal.isAnonymous||principal.id!==config.ownerId)return denied("Owner authorization required.",403);
    }catch(error){
      return deps.verificationUnavailable(error)?denied("Owner verification unavailable.",503):denied("Owner authorization required.",403);
    }
    let path="/v1/owner/snapshot",payload="",command:OwnerCommand|null=null,section:RecordSection|null=null;
    const query=url.searchParams;
    if(method==="GET"){
      if([...query.keys()].some(k=>!["section","cursor"].includes(k))||query.getAll("section").length>1||query.getAll("cursor").length>1)return denied("Invalid read parameters.",400);
      const requested=query.get("section"),cursor=query.get("cursor");
      if(requested!==null){
        section=deps.parseSection(requested);
        if(!section||(cursor!==null&&!deps.validCursor(cursor)))return denied("Invalid record collection.",400);
        path="/v1/owner/records?"+new URLSearchParams({section,...(cursor?{cursor}:{})}).toString();
      }else if(cursor!==null)return denied("Invalid read parameters.",400);
    }else{
      if(query.size!==0||!mediaJson(request.headers))return denied("Invalid command envelope.",400);
      try{command=deps.parseCommand(JSON.parse(await readBounded(request,128000)));}catch{}
      if(!command)return denied("Invalid owner command.",400);
      // UI/control access can be enabled well before trial release qualification.
      // Separate hard receiver release/approval checks remain authoritative.
      if(command.action==="activate_trial"&&!config.activationEnabled)return denied("Trial activation is locked pending release acceptance.",403);
      // Owner access can be commissioned in read-only mode. Never inhibit a
      // safety stop solely because release changes locked ordinary mutations.
      if(command.action!=="emergency_stop"&&!config.mutationsEnabled)return denied("Owner changes are locked during read-only commissioning.",403);
      path="/v1/owner/command";payload=JSON.stringify(command);
    }
    try{
      const token=await deps.verifiedWorkload(request);
      if(!token)return denied("Dedicated control transport identity unavailable.",503);
      // No owner Authorization, Cookie, user/actor/chat ID, origin, arbitrary
      // browser headers, production DB credentials or session token cross this
      // bridge. Verified Vercel workload identity and target-bound HMAC are the only
      // server-to-server credentials, never returned to the browser.
      const response=await deps.fetch(config.origin+path,{
        method,headers:deps.headers(config,method,path,payload,token),
        ...(method==="POST"?{body:payload}:{}),redirect:"error",cache:"no-store",signal:AbortSignal.timeout(12000)
      });
      if(!response.ok){
        await response.body?.cancel().catch(()=>{});
        if(response.status===409)return denied("Control state or revision changed. Refresh before another command.",409);
        if(response.status===400||response.status===403||response.status===422)return denied("Control plane rejected the request.",response.status);
        return denied(method==="POST"?"Command outcome unavailable; verify current state before attempting another command.":"Control plane unavailable.",503);
      }
      if(!mediaJson(response.headers))throw Error("Malformed control plane response");
      const body=JSON.parse(await readBounded(response,2_000_000));
      const parsed=command?deps.parseReceipt(body,command):section?deps.parseRecords(body,section):deps.parseSnapshot(body);
      if(!parsed)throw Error("Invalid control plane response");
      return json(parsed);
    }catch{
      return denied(method==="POST"?"Command outcome unavailable; verify current state before attempting another command.":"Control plane unavailable or response invalid.",503);
    }
  }
}
