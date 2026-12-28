import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

const source=readFileSync("lib/developer/project-conversation.ts","utf8");
const from=source.indexOf("export function selfCodeChangeIntent");
const start=source.indexOf("export function startProjectIntent",from);
const game=source.indexOf("export function gameProjectIntent",start);
assert.ok(from >= 0 && start > from && game > start);
const declaration=source.slice(from,start)
  .replace("export function selfCodeChangeIntent(text: string): boolean", "function selfCodeChangeIntent(text)");
const startDeclaration=source.slice(start,game)
  .replace("export function startProjectIntent(text: string)", "function startProjectIntent(text)");
const intents=runInNewContext(declaration+"\n"+startDeclaration+"\n({selfCodeChangeIntent,startProjectIntent})",{});
const matches=intents.selfCodeChangeIntent;
const startProjectIntent=intents.startProjectIntent;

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

test("semantic software-build intent accepts varied actionable paraphrases",()=>{
 for(const message of [
  "Commission a new Developer Orchestrator project to build a browser app for compliance triage.",
  "Could you put together a web app that tracks supplier onboarding tasks?",
  "I want you to ship a software dashboard and API for release readiness.",
  "There needs to be an internal tool that automates incident follow-up."
 ]) assert.equal(startProjectIntent(message),true,message);
});

test("non-action, hypothetical, quoted and negated software wording does not start projects",()=>{
 for(const message of [
  "Can you explain how you would build a browser app for this workflow?",
  "If we wanted to ship a web app, what stack would you choose?",
  "Do not build a software project yet.",
  "Please quote \"Commission a new web app\" in the report.",
  "I want a summary of this app architecture."
 ]) assert.equal(startProjectIntent(message),false,message);
});

test("launch path still requires durable tracking and request-scoped identity",()=>{
 assert.match(source,/Durable chat request tracking is required before launching background projects/);
 assert.match(source,/p_id:projectId\(requestId\)/);
 assert.match(source,/could not confirm a durable project record/);
});
