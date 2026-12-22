import test from "node:test";
import assert from "node:assert/strict";
import {createHash,createHmac} from "node:crypto";
import {validConfig,parseCommand,parseSnapshot,parseRecords,parseReceipt,parseUsd,parseDraftSetup,parseApprovedDraftSetup,draftSetupFields,isApprovedDraftConfig,isIncorrectRescheduleDraft,canTerminateIncorrectRescheduleDraft} from "../lib/independent-time/owner-contract.ts";
import {bridgeConfig,signOwnerRequest} from "../lib/independent-time/owner-signing.ts";
const uuid="22222222-2222-4222-8222-222222222222",trialId="11111111-1111-4111-8111-111111111111",digest="9".repeat(64);
const config={startsAt:"2027-01-01T00:00:00Z",expiresAt:"2027-01-29T00:00:00Z",scheduledAt:["2027-01-02T00:00:00Z","2027-01-04T00:00:00Z"],budgetMicrousd:100000000,sessionBudgetMicrousd:8000000,maxDurationSeconds:3600,maxScheduledSessions:12,maxTrialTokens:100000, maxSessionTokens:10000,maxSessionToolCalls:20,maxArtifactBytes:200000,maxContextBytes:20000,maxStepSeconds:40};
const snapshot={version:1,observedAt:"2026-12-21T12:00:00Z",trial:{id:trialId,state:"draft",revision:"rev1",configSha256:digest,config,approvedBudgetMicrousd:null,postedMicrousd:0,reservedMicrousd:0,unresolvedMicrousd:0,remainingMicrousd:0,activeSessionId:null,activePersonalityVersionId:null}};
test("strict config: no overspend, overflow, overlap, >3/week, invalid date, or 60m violation",()=>{
  assert(validConfig(config));
  for(const bad of [
    {...config,sessionBudgetMicrousd:100000001},{...config,maxDurationSeconds:3601},
    {...config,maxSessionTokens:100001},{...config,maxStepSeconds:56},
    {...config,scheduledAt:["2027-01-02T00:00:00Z","2027-01-02T00:10:00Z"]},
    {...config,scheduledAt:["2027-01-02T00:00:00Z","2027-01-03T00:00:00Z","2027-01-04T00:00:00Z","2027-01-05T00:00:00Z"]},
    {...config,expiresAt:"2027-02-31T00:00:00Z"},{...config,budgetMicrousd:Infinity},
    {...config,ownerId:trialId}
  ]) assert.equal(validConfig(bad),false);
});
test("draft requires self-authored personality shape and reference; locked roles not writable",()=>{
  const cmd={action:"configure_trial",commandId:uuid,config,charter:"owner charter",personality:"# Katie, sandbox personality layer, v1\n\nSynthetic fixture only.\n",selfAuthoredEvidenceRef:"verified:test"};
  assert(parseCommand(cmd));assert.equal(parseCommand({...cmd,personality:'{"charter":"rewrite"}'}),null);
  assert.equal(parseCommand({...cmd,personality:'{"voice":"candor"}'}),null);
  assert.equal(parseCommand({...cmd,personality:"# Katie, sandbox personality layer, v1\n\n  \n"}),null);
  assert.equal(parseCommand({...cmd,personality:'{"voice":["new"]}'}),null);
  assert.equal(parseCommand({...cmd,selfAuthoredEvidenceRef:""}),null);
  assert.equal(parseCommand({...cmd,productionCredential:"not allowed"}),null);
});
test("exact Markdown v1 raw UTF-8 and final LF survive owner command and wire serialization unchanged",()=>{
  // Synthetic fixture: never substitute this text for Katie-authored content,
  // or embed the actual private source conversation in production Git.
  const md="# Katie, sandbox personality layer, v1\n\n## Synthetic byte test\nÉ and 🧪; trailing spaces  \n";
  const charter="# Synthetic proof-bound charter\n\nPreserve trailing spaces  \n";
  const cmd={action:"configure_trial",commandId:uuid,config,charter,personality:md,selfAuthoredEvidenceRef:"fixture:byte-test"};
  const accepted=parseCommand(JSON.parse(JSON.stringify(cmd)));
  assert(accepted);assert.equal(accepted.personality,md);assert.equal(accepted.charter,charter);
  assert.deepEqual(Buffer.from(accepted.personality),Buffer.from(md));
  assert.deepEqual(Buffer.from(accepted.charter),Buffer.from(charter));
  assert.equal(createHash("sha256").update(accepted.personality).digest("hex"),createHash("sha256").update(md).digest("hex"));
  for(const invalidCharter of ["", "  ", charter.replaceAll("\n","\r\n"),charter+"\0",charter+"\uD800","é".repeat(12001)])assert.equal(parseCommand({...cmd,charter:invalidCharter}),null);
  for(const bad of [md.trimEnd(),md.replaceAll("\n","\r\n"),md+"\u0000\n",md+"\uD800\n",md+"é".repeat(6001)+"\n","# Katie, sandbox personality layer, v1\n"+"\n".repeat(7000)+"Text\n","plain arbitrary text\n"])assert.equal(parseCommand({...cmd,personality:bad}),null);
});
test("activation must bind exact budget and configuration digest plus explicit approval; no arbitrary actions",()=>{
  const cmd={commandId:uuid,trialId,expectedRevision:"rev1",action:"activate_trial",approvedBudgetMicrousd:100000000,configSha256:digest,authorization:"APPROVE TRIAL"};
  assert(parseCommand(cmd));assert.equal(parseCommand({...cmd,authorization:""}),null);
  assert.equal(parseCommand({...cmd,configSha256:""}),null);assert.equal(parseCommand({...cmd,action:"deploy"}),null);
});
test("snapshot and receipt exact, malformed data rejected; no extra credential fields passed through",()=>{
  assert(parseSnapshot(snapshot));assert.equal(parseSnapshot({...snapshot,credential:"fake"}),null);
  const command={action:"pause",commandId:uuid,trialId,expectedRevision:"rev1",reason:"owner pause"};
  const receipt={version:1,commandId:uuid,accepted:true,observedAt:"2026-12-21T12:00:00Z",trialId,revision:"rev2"};
  assert(parseReceipt(receipt,command));assert.equal(parseReceipt({...receipt,commandId:trialId},command),null);
});
test("record projections are bounded exact plain data, cursor and section are constrained",()=>{
  const page={version:1,section:"journal",entries:[{id:"j:1",observedAt:"2027-01-02T00:00:00Z",title:"Entry",content:"<script>not executed</script>"}],nextCursor:null};
  assert(parseRecords(page,"journal"));assert.equal(parseRecords({...page,nextCursor:"https://evil.example"},"journal"),null);
  assert.equal(parseRecords(page,"evidence"),null);assert.equal(parseRecords({...page,entries:[{...page.entries[0],token:"x"}]},"journal"),null);
});
test("money text is converted exactly to integer microdollars",()=>{
  assert.equal(parseUsd("100.000001"),100000001);assert.equal(parseUsd("0.01"),10000);
  for(const s of ["1.0000001","-1","0","Infinity","1e3",""])assert.equal(parseUsd(s),null);
});
test("feature and configuration fail closed; HMAC binds origin, time, nonce, endpoint, method, body",()=>{
  const key=Buffer.alloc(32,7).toString("base64url");
  const env={VERCEL:"1",VERCEL_ENV:"production",KATIE_INDEPENDENT_TIME_ENABLED:"true",KATIE_OWNER_AUTH_USER_ID:trialId,KATIE_IT_CONTROL_ORIGIN:"https://katie-independent-time-control.vercel.app",KATIE_IT_OWNER_BRIDGE_KEY:key};
  const c=bridgeConfig(env);assert(c);
  for (const changes of [{VERCEL:"0"},{VERCEL_ENV:"preview"},{KATIE_INDEPENDENT_TIME_ENABLED:"false"},{KATIE_IT_OWNER_BRIDGE_KEY:"weak"},{KATIE_IT_CONTROL_ORIGIN:"http://it.example.com"},{KATIE_IT_CONTROL_ORIGIN:"https://it.example.com/path"},{KATIE_IT_CONTROL_ORIGIN:"https://127.0.0.1"},{KATIE_IT_CONTROL_ORIGIN:"https://katie-independent-time-control.vercel.app.evil.example"},{KATIE_OWNER_AUTH_USER_ID:""}])assert.equal(bridgeConfig({...env,...changes}),null);
  const path="/v1/owner/command",body='{"x":1}',time=1797854400000,nonce=uuid;
  const h=signOwnerRequest(c,"POST",path,body,time,nonce),digest=createHash("sha256").update(body).digest("hex");
  const expected=createHmac("sha256",Buffer.from(key,"base64url")).update(["katie-independent-time-owner-v1",c.origin,"POST",path,String(time/1000),nonce,digest].join("\n")).digest("hex");
  assert.equal(h["x-it-owner-signature"],expected);
  assert.notEqual(h["x-it-owner-signature"],signOwnerRequest(c,"POST",path,'{"x":2}',time,nonce)["x-it-owner-signature"]);
});

test("new debit is distinct from actual posted and unresolved, both fields required and remaining verified exactly",()=>{
 const trial={...snapshot.trial,state:"active",approvedBudgetMicrousd:100000000,postedMicrousd:84,reservedMicrousd:920,unresolvedMicrousd:44,budgetDebitedMicrousd:2842,invoicePendingCount:1,remainingMicrousd:99996110};
 const accepted=parseSnapshot({...snapshot,trial});assert(accepted);assert.equal(accepted.trial.postedMicrousd,84);assert.equal(accepted.trial.budgetDebitedMicrousd,2842);assert.equal(accepted.trial.invoicePendingCount,1);
 for(const change of [{budgetDebitedMicrousd:null},{invoicePendingCount:null},{invoicePendingCount:-1},{budgetDebitedMicrousd:-1},{invoicePendingCount:1.5},{remainingMicrousd:99998952},{postedMicrousd:2926},{budgetDebitedMicrousd:Infinity}])assert.equal(parseSnapshot({...snapshot,trial:{...trial,...change}}),null);
 for(const field of ["budgetDebitedMicrousd","invoicePendingCount"]){const incomplete={...trial};delete incomplete[field];assert.equal(parseSnapshot({...snapshot,trial:incomplete}),null);}
 const legacy=parseSnapshot(snapshot);assert(legacy);assert.equal(legacy.trial.budgetDebitedMicrousd,undefined);assert.equal(legacy.trial.invoicePendingCount,undefined);
 const zero={...trial,postedMicrousd:Number.MAX_SAFE_INTEGER,reservedMicrousd:Number.MAX_SAFE_INTEGER,unresolvedMicrousd:Number.MAX_SAFE_INTEGER,remainingMicrousd:0};assert(parseSnapshot({...snapshot,trial:zero}));
});

test("offline setup parser accepts only exact data shape and fills visible form values, never a command",async()=>{
  const charter="# Synthetic charter\n\nAccented é and trailing spaces  \n",personality="# Katie, sandbox personality layer, v1\n\nSynthetic private-free fixture 🧪.\n";
  const setup={version:1,config:{...config,sessionBudgetMicrousd:8330001},charter,personality,selfAuthoredEvidenceRef:"fixture:offline"};
  const parsed=parseDraftSetup(JSON.stringify(setup));assert.deepEqual(parsed,setup);
  const fields=draftSetupFields(parsed);assert.equal(fields.startsAt,config.startsAt);assert.equal(fields.schedule,config.scheduledAt.join("\n"));
  assert.equal(fields.budget,"100.000000");assert.equal(fields.sessionBudget,"8.330001");assert.equal(parseUsd(fields.sessionBudget),8330001);
  assert.equal(fields.charter,charter);assert.equal(fields.personality,personality);assert.equal(fields.provenance,setup.selfAuthoredEvidenceRef);
  assert.equal(Object.keys(fields).length,16);assert(!("action" in fields));assert(!("commandId" in fields));assert(!("authorization" in fields));
  const rebuilt=parseCommand({action:"configure_trial",commandId:uuid,config:parsed.config,charter:fields.charter,personality:fields.personality,selfAuthoredEvidenceRef:fields.provenance});assert(rebuilt);
  const malformed=[{...setup,version:2},{...setup,action:"activate_trial"},{...setup,commandId:uuid},{...setup,authorization:"APPROVE TRIAL"},{...setup,credential:"x"},{...setup,config:{...setup.config,ownerId:uuid}},{...setup,charter:charter+"\0"},{...setup,personality:personality.trimEnd()},{...setup,config:{...setup.config,scheduledAt:["2027-01-02T00:00:00Z","2027-01-02T00:00:00Z"]}}];
  for(const bad of malformed)assert.equal(parseDraftSetup(JSON.stringify(bad)),null);
  for(const raw of ["", "{", "[]", "\uFEFF"+JSON.stringify(setup)," ".repeat(65537)])assert.equal(parseDraftSetup(raw),null);
  assert.equal(await parseApprovedDraftSetup(JSON.stringify(setup)),null);
  // The actual private-free Git fixture is deliberately not the approved source.
  // Even an exact evidence label cannot spoof the three independently pinned byte digests.
  assert.equal(await parseApprovedDraftSetup(JSON.stringify({...setup,selfAuthoredEvidenceRef:"katie-independent-time-bootstrap:e3ec132c-c944-55a7-a0a0-a4ca8950cdaa"})),null);
});


test("offline importer admits only the exact replacement configuration digest; original schedule is superseded and source proof remains required",async()=>{
  const approved={...config,startsAt:"2026-12-28T20:00:00Z",expiresAt:"2027-01-25T20:00:00Z",scheduledAt:["2026-12-28","2026-12-30","2027-01-01","2027-01-04","2027-01-06","2027-01-08","2027-01-11","2027-01-13","2027-01-15","2027-01-18","2027-01-20","2027-01-22"].map(x=>x+"T20:00:00Z"),sessionBudgetMicrousd:8330000,maxTrialTokens:24000000,maxSessionTokens:2000000,maxSessionToolCalls:30,maxArtifactBytes:5000000,maxContextBytes:65536,maxStepSeconds:55};
  const successor={...approved,startsAt:"2026-12-22T20:00:00Z",expiresAt:"2027-01-19T20:00:00Z",scheduledAt:["2026-12-22","2026-12-24","2026-12-26","2026-12-29","2026-12-31","2027-01-02","2027-01-05","2027-01-07","2027-01-09","2027-01-12","2027-01-14","2027-01-16"].map(x=>x+"T20:00:00Z")};
  assert.equal(await isApprovedDraftConfig(approved),false);assert(await isApprovedDraftConfig(successor));
  for(const bad of [null,config,{...successor,sessionBudgetMicrousd:8329999},{...successor,scheduledAt:successor.scheduledAt.slice(1)},{...successor,expiresAt:approved.expiresAt},{...successor,extra:true},{...successor,startsAt:approved.startsAt}])assert.equal(await isApprovedDraftConfig(bad),false);
  for(const c of [approved,successor])assert.equal(await parseApprovedDraftSetup(JSON.stringify({version:1,config:c,charter:"synthetic charter",personality:"# Katie, sandbox personality layer, v1\nSynthetic fixture only.\n",selfAuthoredEvidenceRef:"katie-independent-time-bootstrap:e3ec132c-c944-55a7-a0a0-a4ca8950cdaa"})),null);
});

test("wrong-dated draft shortcut only permits its exact unactivated verified zero-use snapshot",()=>{
  const wrong={...snapshot.trial,id:"f72feca1-4c08-45bf-8303-1e4b65909126",configSha256:"ccc054b56831e98c6233354b118ee22ddf550c86ac4aeebb1e518178cc8c7823",activePersonalityVersionId:"53c189f5-0437-4246-9344-e6d79728baf4",budgetDebitedMicrousd:0,invoicePendingCount:0};
  assert(isIncorrectRescheduleDraft(wrong));assert(canTerminateIncorrectRescheduleDraft(wrong));
  assert.equal(isIncorrectRescheduleDraft(null),false);assert.equal(isIncorrectRescheduleDraft({...wrong,id:trialId}),false);assert.equal(isIncorrectRescheduleDraft({...wrong,state:"terminated"}),false);
  for(const change of [{id:trialId},{state:"active"},{configSha256:digest},{activePersonalityVersionId:null},{approvedBudgetMicrousd:0},{activeSessionId:uuid},{postedMicrousd:1},{reservedMicrousd:1},{unresolvedMicrousd:1},{budgetDebitedMicrousd:1},{invoicePendingCount:1},{budgetDebitedMicrousd:undefined},{invoicePendingCount:undefined}])assert.equal(canTerminateIncorrectRescheduleDraft({...wrong,...change}),false);
  const command=parseCommand({action:"terminate",commandId:uuid,trialId:wrong.id,expectedRevision:wrong.revision,reason:"Replace incorrectly dated inactive draft"});assert(command);assert.equal(command.action,"terminate");assert.equal(command.trialId,wrong.id);
});
