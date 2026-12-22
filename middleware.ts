import { NextRequest, NextResponse } from 'next/server';
const SESSION_ACCESS_COOKIE='katie_session_access';

const noStore = {'Cache-Control':'no-store, private'};
const guestPaths=[
  '/api/actors','/api/chats','/api/messages','/api/chat','/api/chat/status',
  '/api/long-term-memory','/api/standalone-accounting/',
  '/api/models','/api/version','/api/upload/'
];
function guestAllowed(path:string):boolean{
  return guestPaths.some(prefix=>path===prefix||prefix.endsWith('/')&&path.startsWith(prefix));
}
// Vercel may start another tick while a previous worker is still waiting on
// PostgREST. Check only scheduled GETs, before they fan out or claim any work.
// An anonymous HEAD is a transport check, never a grant of access. The actual
// route still authenticates and checks its own authorities on every invocation.
const scheduledPaths=new Set([
  "/api/internal/runpod-results/reconcile",
  "/api/internal/runpod-results/grok-fallback",
  "/api/internal/video-handoffs/reconcile",
  "/api/internal/missions/run",
  "/api/internal/reaction-replies/reconcile",
  "/api/internal/model-registry/refresh",
  "/api/internal/conversation-grading",
  "/api/internal/memory-selection-evaluation",
  "/api/internal/standalone-pricing/refresh",
  "/api/internal/runpod-still/reconcile",
  "/api/internal/itm-stage2-recovery"
]);
async function scheduledDatabaseUnavailable():Promise<boolean>{
  const url=process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key=process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if(!url||!key)return true;
  try{
    const res=await fetch(url.replace(/\/$/,'')+'/rest/v1/model_registry?limit=0',{
      method:'HEAD',headers:{apikey:key},cache:'no-store',redirect:'error',
      signal:AbortSignal.timeout(2500)
    });
    // A public role can legitimately be denied access to the table.
    return res.status===408||res.status===429||res.status>=500;
  }catch{return true;}
}
export async function middleware(request:NextRequest){
  const path=request.nextUrl.pathname;
  const cronSecret=process.env.CRON_SECRET;
  if(request.method==='GET'&&scheduledPaths.has(path)&&process.env.VERCEL_ENV==='production'&&
    cronSecret&&request.headers.get('authorization')==='Bearer '+cronSecret&&
    await scheduledDatabaseUnavailable()){
    return NextResponse.json({error:'Scheduled work deferred while the database is unavailable.'},
      {status:503,headers:noStore});
  }
  if(path==='/api/session'||path.startsWith('/api/internal/')||
    path.startsWith('/api/health/'))return NextResponse.next();
  // Canonical mission79 alias proof is a *read-only* server-to-server GET.
  // The normal Supabase session gate remains mandatory for all other calls,
  // including owner authorization. Never grant access on a query alone.
  if(path==='/api/version'&&request.method==='GET'&&
    process.env.VERCEL_ENV==='production'&&
    typeof cronSecret==='string'&&cronSecret.length>=16&&
    /^[a-f0-9]{40}$/.test(process.env.VERCEL_GIT_COMMIT_SHA??'')&&
    request.nextUrl.searchParams.get('mission79_verify')===process.env.VERCEL_GIT_COMMIT_SHA&&
    request.headers.get('authorization')==='Bearer '+cronSecret)
    return NextResponse.next();
  const url=process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key=process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if(!url||!key)return NextResponse.json({error:'Session verification unavailable.'},{status:503,headers:noStore});
  const bearer=request.headers.get('authorization');
  const token=bearer?.startsWith('Bearer ')?bearer.slice(7):request.cookies.get(SESSION_ACCESS_COOKIE)?.value;
  // Never forward a scheduler secret to Auth. A failed machine probe may
  // still present an owner JWT, which requires normal session verification.
  // For ordinary requests Auth remains authoritative for opaque sessions too.
  const machineProbe=path==='/api/version'&&request.nextUrl.searchParams.has('mission79_verify')&&bearer?.startsWith('Bearer ');
  if(!token||token===cronSecret||token.length>8192||!/^[A-Za-z0-9._~-]+$/.test(token)||
    (machineProbe&&!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)))
    return NextResponse.json({error:'Katie session required.'},{status:401,headers:noStore});
  let principal:{id?:unknown;is_anonymous?:unknown};
  try{
    const response=await fetch(url.replace(/\/$/,'')+'/auth/v1/user',{
      headers:{Authorization:'Bearer '+token,apikey:key},
      signal:AbortSignal.timeout(5000),cache:'no-store',redirect:'error'
    });
    if(!response.ok){
      await response.body?.cancel();
      if(response.status===401||response.status===403)
        return NextResponse.json({error:'Katie session expired. Reload to renew it.'},{status:401,headers:noStore});
      throw Error('Session verification unavailable');
    }
    principal=await response.json();
  }catch{return NextResponse.json({error:'Session verification unavailable. Access is paused.'},{status:503,headers:noStore});}
  if(typeof principal.id!=='string')return NextResponse.json({error:'Session invalid.'},{status:401,headers:noStore});
  if(principal.is_anonymous===true){
    if(!guestAllowed(path))return NextResponse.json({error:'Owner access required for this feature.'},{status:403,headers:noStore});
  } else if(principal.id!==process.env.KATIE_OWNER_AUTH_USER_ID) {
    return NextResponse.json({error:'Owner access denied.'},{status:403,headers:noStore});
  }
  return NextResponse.next();
}
export const config={matcher:['/api/:path*']};

