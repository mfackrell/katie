// The release phase verifies the live production page through the same
// protected-access handshake as a Preview, but only for the exact configured
// production origin. Kept in its own file: the Task 4A security matrix is a
// pinned qualification set and is not extended by release-phase cases.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';

const sha='a'.repeat(40);
const projectId=randomUUID();
const pattern='^katie-([a-z0-9]{9})-mark-fackrells-projects\\.vercel\\.app$';

async function withFixtureEnv(run){
 const keys=['GITHUB_TOKEN','PROJECT_PREVIEW_BYPASS_SECRET','PROJECT_PREVIEW_HOST_PATTERN'];
 const previous=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 process.env.GITHUB_TOKEN='fixture-only-github-token';
 process.env.PROJECT_PREVIEW_BYPASS_SECRET='fixture-only-edge-secret';
 process.env.PROJECT_PREVIEW_HOST_PATTERN=pattern;
 try{return await run();}
 finally{for(const key of keys)if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];}
}
const edgeResponse=(cookie='_vercel_jwt=fixture-cookie; Path=/; Secure; HttpOnly',location='/')=>
 new Response(null,{status:302,headers:{'set-cookie':cookie,location}});
const cookieRequest=async(_url,options)=>{
 assert.equal(options.redirect,'manual');
 assert.equal(options.headers['x-vercel-protection-bypass'],'fixture-only-edge-secret');
 return edgeResponse();
};

test('release: protected production acceptance admits only the exact configured production origin',async()=>{
 await withFixtureEnv(async()=>{
  const {previewCookies,verifyDeployedProduction}=modules()('@/lib/projects/preview');
  const production='https://widgets-live.vercel.app';
  // Without the release-phase origin the production alias stays refused as before (no host-pattern match).
  await assert.rejects(previewCookies(production,cookieRequest),/requires authentication/);
  const cookies=await previewCookies(production,cookieRequest,production);
  assert.equal(cookies[0].url,production+'/');
  // Any other origin, alias or path is refused before a credential is sent.
  for(const other of ['https://widgets-live.vercel.app.evil.test','https://other.vercel.app','https://widgets-live.vercel.app/x']){
   let requests=0;
   await assert.rejects(previewCookies(other,async()=>{requests++;return edgeResponse();},production),undefined,other);
   assert.equal(requests,0,other);
  }
  const contract={path:'/pilot',scenarios:[{name:'state',steps:[{action:'expectVisible',selector:'#state'}]}]};
  let requests=0;
  await assert.rejects(verifyDeployedProduction({origin:production+'/',headSha:sha},contract,projectId,async()=>{requests++;return edgeResponse();}),/Exact configured production origin/);
  assert.equal(requests,0);
 });
});
