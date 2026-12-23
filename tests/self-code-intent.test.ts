import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

const source=readFileSync("lib/developer/project-conversation.ts","utf8");
const selfFrom=source.indexOf("export function selfCodeChangeIntent");
const startFrom=source.indexOf("export function startProjectIntent",selfFrom);
const startTo=source.indexOf("export function gameProjectIntent",startFrom);
assert.ok(selfFrom >= 0 && startFrom > selfFrom && startTo > startFrom);
const declaration=source.slice(selfFrom,startTo)
  .replace("export function selfCodeChangeIntent(text: string): boolean", "function selfCodeChangeIntent(text)")
  .replace("export function startProjectIntent(text: string)", "function startProjectIntent(text)");
const intents=runInNewContext(declaration+"\n({selfCodeChangeIntent,startProjectIntent})",{});
const matches=intents.selfCodeChangeIntent;
const starts=intents.startProjectIntent;

test("clear instructions to edit Katie source are eligible for managed development",()=>{
 for(const message of ["Fix your GitHub repository routing code", "Please modify Katie's source code to restore self-inspection", "Update your codebase to fix the bug"]){
  assert.equal(matches(message),true,message);
 }
 assert.match(source,/export function startProjectIntent\(text: string\) \{\s*if\(selfCodeChangeIntent\(text\)\)return true/);
});
test("questions and prohibitions do not activate self-code write intent",()=>{
 for(const message of ["Why can't you inspect your repository?", "Show me your GitHub code", "Review your backend code read-only", "Do not modify your repository", "Fix this proposal", "it"]){
  assert.equal(matches(message),false,message);
 }
});

test("startProjectIntent remains lexical and leaves semantic paraphrases to classifier routing",()=>{
 assert.equal(starts("Build a browser dashboard for support analytics"),true);
 assert.equal(starts("Commission a NEW Developer Orchestrator project for a browser dashboard"),false);
 assert.equal(starts("Could you put together a web app for support analytics?"),false);
 assert.equal(starts("I want you to ship a support dashboard web app"),true);
 assert.equal(starts("Do not build a web app, just explain the architecture"),false);
});
