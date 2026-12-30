import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync("lib/developer/project-conversation.ts", "utf8");
const from = source.indexOf("export function selfCodeChangeIntent");
const to = source.indexOf("export function gameProjectIntent", from);
assert.ok(from >= 0 && to > from, "intent helpers must remain in source order");

const declarations = source
  .slice(from, to)
  .replace(/export function selfCodeChangeIntent\(text: string\): boolean/, "function selfCodeChangeIntent(text)")
  .replace(/export function startProjectIntent\(text: string\)/, "function startProjectIntent(text)");

const intents = runInNewContext(`${declarations}\n({ selfCodeChangeIntent, startProjectIntent })`, {}) as {
  selfCodeChangeIntent: (text: string) => boolean;
  startProjectIntent: (text: string) => boolean;
};

test("clear instructions to edit Katie source are eligible for managed development", () => {
  for (const message of [
    "Fix your GitHub repository routing code",
    "Please modify Katie's source code to restore self-inspection",
    "Update your codebase to fix the bug",
  ]) {
    assert.equal(intents.selfCodeChangeIntent(message), true, message);
    assert.equal(intents.startProjectIntent(message), true, message);
  }
});

test("questions and prohibitions do not activate self-code write intent", () => {
  for (const message of [
    "Why can't you inspect your repository?",
    "Show me your GitHub code",
    "Review your backend code read-only",
    "Do not modify your repository",
    "Fix this proposal",
    "it",
  ]) {
    assert.equal(intents.selfCodeChangeIntent(message), false, message);
  }
});

test("project-start lexical candidate accepts broad paraphrases", () => {
  for (const message of [
    "Commission a NEW Developer Orchestrator project to build a compliance dashboard.",
    "Build a new Developer Orchestrator project to trace startProjectIntent through durable dispatch gating.",
    "For this chat, the work I need is a new developer project that repairs intake routing end to end.",
    "New Developer Orchestrator project: create software intake health checks with routing diagnostics.",
    "Could you put together a web app for inventory planning?",
    "I want you to ship a browser game with local multiplayer.",
    "I need a software portal for project intake tracking.",
  ]) {
    assert.equal(intents.startProjectIntent(message), true, message);
  }
});

test("project-start lexical candidate rejects non-action and ambiguous wording", () => {
  for (const message of [
    "Can you explain how to build a browser game?",
    "If I asked you to build a portal, what would you do?",
    "Do not build a web app for this.",
    "Could you put together a prompt to ship a browser game?",
    "Please give me wording for a request to commission a new project.",
    "Create a summary of this project status.",
    'The client said "Commission a NEW Developer Orchestrator project" yesterday.',
    '"Build me a web app" is what she asked in that pasted chat.',
    "Inspect this existing codebase and explain the bug.",
    "What I need is to understand how intake routing works.",
    "Template: build a web app for [industry] with [features].",
    "Can you build something for me?",
  ]) {
    assert.equal(intents.startProjectIntent(message), false, message);
  }
});
