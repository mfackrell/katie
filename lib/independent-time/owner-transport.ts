import {createPublicKey,verify} from "node:crypto";

const TEAM_ID="team_fkQW9U6HmEWorlK5vgi0cOmb";
const TEAM_SLUG="mark-fackrells-projects";
const PROJECT_ID="prj_HuonAMnD6OhPAZ8tYVlyqQ5OjcEL";
const SUBJECT="owner:"+TEAM_SLUG+":project:katie:environment:production";
const AUDIENCE="https://vercel.com/"+TEAM_SLUG;
const GLOBAL_ISSUER="https://oidc.vercel.com";
const TEAM_ISSUER=GLOBAL_ISSUER+"/"+TEAM_SLUG;
const FRESH_MS=60_000;
const MAX_BODY=256_000;
type Obj=Record<string,unknown>;
type ResolvedKeys={keys:Obj[];until:number};
type FetchFn=(input:string,init:RequestInit)=>Promise<Response>;
const obj=(v:unknown):v is Obj=>!!v&&typeof v==="object"&&!Array.isArray(v);
const cache=new Map<string,ResolvedKeys>();

async function boundedJson(url:string,fetcher:FetchFn,signal:AbortSignal):Promise<unknown>{
  // Only public issuer metadata/JWKs; never attach a workload or user token.
  const response=await fetcher(url,{method:"GET",redirect:"error",cache:"no-store",signal,headers:{Accept:"application/json"}});
  if(!response.ok||!response.body)throw Error("Issuer metadata unavailable");
  const length=response.headers.get("content-length");
  if(length&&(!/^\d+$/.test(length)||Number(length)>MAX_BODY))throw Error("Issuer response too large");
  const reader=response.body.getReader(),decoder=new TextDecoder("utf-8",{fatal:true});
  let count=0,t="";
  try{
    for(;;){
      const item=await reader.read();
      if(item.done)break;
      count+=item.value.byteLength;if(count>MAX_BODY)throw Error("Issuer response too large");
      t+=decoder.decode(item.value,{stream:true});
    }
    return JSON.parse(t+decoder.decode());
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
function tokenObject(part:string):Obj{
  const b=Buffer.from(part,"base64url");
  if(b.toString("base64url")!==part)throw Error("Malformed token");
  const v:unknown=JSON.parse(b.toString("utf8"));
  if(!obj(v))throw Error("Malformed token");return v;
}
async function resolveKeys(issuer:string,fetcher:FetchFn,now:number,isolatedCache:Map<string,ResolvedKeys>){
  const hit=isolatedCache.get(issuer);
  if(hit&&hit.until>now)return hit.keys;
  const signal=AbortSignal.timeout(5000);
  const metadata=await boundedJson(issuer+"/.well-known/openid-configuration",fetcher,signal);
  if(!obj(metadata)||metadata.issuer!==issuer||typeof metadata.jwks_uri!=="string")throw Error("Untrusted issuer metadata");
  const jwks=new URL(metadata.jwks_uri);
  if(jwks.origin!==GLOBAL_ISSUER||jwks.username||jwks.password||jwks.search||jwks.hash||
     !jwks.pathname.startsWith("/")||jwks.href!==metadata.jwks_uri)throw Error("Untrusted JWK location");
  const result=await boundedJson(jwks.href,fetcher,signal);
  if(!obj(result)||!Array.isArray(result.keys)||!result.keys.length||result.keys.length>50||!result.keys.every(obj))throw Error("Invalid issuer JWKs");
  isolatedCache.set(issuer,{keys:result.keys,until:now+FRESH_MS});
  return result.keys;
}

/** Verify the exact production Katie workload identity from the platform's
 * request-scoped x-vercel-oidc-token header. No request body/query, owner
 * bearer/cookie, arbitrary trusted-source header, env-token fallback or custom
 * audience is accepted. Vercel independently verifies the outbound token and
 * the target deployment rule. Local verification also rejects spoofed headers
 * before outbound authorization. Token bytes are never logged/returned. */
export async function verifiedVercelWorkload(
  request:Request,
  env:NodeJS.ProcessEnv=process.env,
  fetcher:FetchFn=fetch,
  now:number=Date.now(),
  keysCache:Map<string,ResolvedKeys>=cache
):Promise<string|null>{
  if(env.VERCEL!=="1"||env.VERCEL_ENV!=="production")return null;
  if(env.VERCEL_PROJECT_ID && env.VERCEL_PROJECT_ID!==PROJECT_ID)return null;
  const token=request.headers.get("x-vercel-oidc-token");
  if(!token||token.length>16000||!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token))return null;
  try{
    const [encodedHeader,encodedClaims,signature]=token.split(".");
    const header=tokenObject(encodedHeader),claims=tokenObject(encodedClaims);
    const seconds=Math.floor(now/1000);
    if(header.typ!=="JWT"||header.alg!=="RS256"||typeof header.kid!=="string"||! /^[A-Za-z0-9_-]{1,200}$/.test(header.kid)||
       (claims.iss!==TEAM_ISSUER&&claims.iss!==GLOBAL_ISSUER)||claims.aud!==AUDIENCE||claims.sub!==SUBJECT||
       claims.owner_id!==TEAM_ID||claims.owner!==TEAM_SLUG||claims.project_id!==PROJECT_ID||claims.project!=="katie"||claims.environment!=="production"||
       typeof claims.deployment_id!=="string"||!/^dpl_[A-Za-z0-9]+$/.test(claims.deployment_id)||
       (!!env.VERCEL_DEPLOYMENT_ID&&env.VERCEL_DEPLOYMENT_ID!==claims.deployment_id)||
       typeof claims.iat!=="number"||typeof claims.nbf!=="number"||typeof claims.exp!=="number"||
       !Number.isSafeInteger(claims.iat)||!Number.isSafeInteger(claims.nbf)||!Number.isSafeInteger(claims.exp)||
       claims.iat>seconds+30||claims.nbf>seconds+30||claims.exp<=seconds||claims.exp<=claims.iat||
       claims.exp-claims.iat>7260||claims.exp-claims.nbf>7260)return null;
    const keys=await resolveKeys(claims.iss,fetcher,now,keysCache);
    const matching=keys.filter(key=>key.kid===header.kid&&key.kty==="RSA"&&(key.use===undefined||key.use==="sig")&&(key.alg===undefined||key.alg==="RS256"));
    if(matching.length!==1)return null;
    const {n,e}=matching[0];
    if(typeof n!=="string"||typeof e!=="string"||!/^[A-Za-z0-9_-]{256,2048}$/.test(n)||!/^[A-Za-z0-9_-]{1,16}$/.test(e))return null;
    const key=createPublicKey({key:{kty:"RSA",n,e},format:"jwk"});
    const sig=Buffer.from(signature,"base64url");
    if(sig.toString("base64url")!==signature||!verify("RSA-SHA256",Buffer.from(encodedHeader+"."+encodedClaims),key,sig))return null;
    return token;
  }catch{return null;}
}
