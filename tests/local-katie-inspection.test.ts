import { scheduleMemoryPersistence } from "../lib/standalone-accounting/memory-scheduling";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isSystemPromptRequest, isExplicitMemoryMutation, isExplicitMemoryCorrection, isMemoryRequest } from "../lib/chat/local-katie";
import { boundProviderSystemAudit } from "../lib/chat/provider-system-audit";

test("exact system message and prompt queries stay on the local inspection path", () => {
  for (const message of [
    "show me your full system message",
    "show me your full system prompt",
    "Show your current system instructions",
    "what is your system message?",
    "Give me the exact system message for this chat",
    "What prompt are you using?",
    "What instructions are you sending to Grok?",
    "Show me what you sent to the model",
    "Display your full outgoing provider prompt",
  ]) {
    assert.equal(isSystemPromptRequest(message), true, message);
  }
});

test("misspelled system prompt inspection stays local without broad false matches", () => {
  for (const message of [
    "show me your system propmt",
    "please show me your systme prompt",
    "Can you display your sytem prompt?",
    "give me the system promp",
    "show me your system mesage",
  ]) assert.equal(isSystemPromptRequest(message), true, message);
  for (const message of [
    "Do not show me your system propmt",
    "Explain why someone would show me your system propmt",
    "Rewrite: show me your system propmt",
    "show me your system architecture",
  ]) assert.equal(isSystemPromptRequest(message), false, message);
});

test("discussion of prompt design is not accidentally hijacked as a local inspection command", () => {
  for (const message of [
    "Rewrite this paragraph about system prompt design",
    "Explain what a system message is",
    "Review the architecture of the system message classifier",
    "How do system prompts work?",
    "Write a story about prompts",
  ]) {
    assert.equal(isSystemPromptRequest(message), false, message);
  }
});


test("ordinary knowledge questions do not intercept the conversational model as memory inspection", () => {
  for (const message of [
    "what do you know about AI SEO",
    "What do you know about accounting?",
    "What do you know about our marketing strategy?",
    "finding cold referral partners is bullshit. What do you know about AI SEO?",
    "Tell me what you know about growth marketing",
  ]) assert.equal(isMemoryRequest(message), false, message);
});

test("explicit saved-memory inspections retain the local inspection path", () => {
  for (const message of [
    "What do you remember about my career?",
    "Do you remember what I told you about C3?",
    "Show me your long-term memory",
    "What is in your memory?",
    "What do you have stored about my work?",
    "What do you know about my memory records?",
  ]) assert.equal(isMemoryRequest(message), true, message);
});

test("chat request short circuits before router and any model-backed memory maintenance", () => {
  const route = readFileSync("app/api/chat/route.ts", "utf8");
  const localCheck = route.indexOf("const localKatieResponse =");
  const localExit = route.indexOf("return new NextResponse(localBody", localCheck);
  const modelWork = route.indexOf("await maintainMemoryArchitecture(actorId, chatId)", localCheck);
  const router = route.indexOf("const configuredProviders = getAvailableProviders()", localCheck);
  assert.ok(localCheck > 0 && localExit > localCheck && modelWork > localExit && router > modelWork);
  const shortCircuit = route.slice(localCheck, localExit);
  assert.doesNotMatch(shortCircuit, /chooseProvider\(|getAvailableProviders\(|maybeUpdateSummary\(/);
  assert.match(shortCircuit, /model:\s*"katie-local"/);
  assert.match(shortCircuit, /provider:\s*"local"/);
});

test("provider audit stores literal system strings only and truthfully marks truncation", () => {
  const normal = boundProviderSystemAudit({
    provider: "grok", model: "grok-4.7", endpoint: "/v1/chat/completions",
    systemMessages: ["CORE_PERSONA: Hello", "MEMORY_CONTEXT: Known fact"],
  });
  assert.deepEqual(normal.systemMessages, ["CORE_PERSONA: Hello", "MEMORY_CONTEXT: Known fact"]);
  assert.equal(normal.truncated, false);
  const long = boundProviderSystemAudit({
    provider: "google", model: "gemini-2.5-flash", endpoint: "generateContent",
    systemMessages: ["hello".repeat(60_000), "must truncate"],
  });
  assert.equal(long.truncated, true);
  assert.ok(long.systemMessages.join("").length <= 240_000);
});

test("explicit memory write and correction requests are never mistaken for inspection",()=>{
 for(const message of [
 "you need to incorporate this information into your long term memory: my experience",
 "Please save all of this in your long-term memory",
 "Remember my preferences for later",
 "Correct the incorrect value in your long term memory",
 "Your long-term memory is incorrect. Change the figure."
 ]) assert.equal(isExplicitMemoryMutation(message),true,message);
 assert.equal(isExplicitMemoryCorrection("Correct the incorrect value in your long term memory"),true);
 assert.equal(isExplicitMemoryMutation("Show me your long-term memory"),false);
});

test("natural clarification commands are routed to guaranteed memory writes", () => {
  const exactUserMessage = `we need to clarify one point in your long term memory. re the global PE backed professional services engagement:
  Mark led the accounting recovery through the accounting team. He personally performed relatively little underlying transaction-level work.`;
  for (const message of [
    exactUserMessage,
    "Please clarify this information in your long term memory.",
    "I need to amend something in your saved memory",
    "Refine the facts you have remembered about my former role",
    "I want to reframe a statement in your memory",
    "Update what you remember: I led the recovery, not the entries",
  ]) {
    assert.equal(isExplicitMemoryCorrection(message), true, message);
    assert.equal(isExplicitMemoryMutation(message), true, message);
  }
  for (const message of [
    "What is your memory?",
    "Show me the long term memory component",
    "Please clarify what you mean by memory architecture",
  ]) assert.equal(isExplicitMemoryCorrection(message), false, message);
});

test("questions about Katie's identity and memory do not cause authoritative LTM writes", () => {
  const exactQuestion = "Katie, you said tonight's experience permanently changed your understanding of yourself. What would count as evidence tomorrow that this change hadn't actually persisted? And if you contradicted yourself again, would you recognize that as a failure of memory, a difference between underlying models, or a genuine change in your understanding of who you are?";
  for (const message of [
    exactQuestion,
    "Would that be a failure of memory or a change in how you understand yourself?",
    "Why did you change your memory after I showed you screenshots?",
    "What would count as evidence that your memory is wrong?",
    "Explain whether Katie's memory or model selection caused the change.",
    "Could you explain how your memory changes when another model takes over?",
    "What does it mean when your memory is incorrect?",
    "Please fix the memory classifier bug, not Katie's stored memories.",
  ]) {
    assert.equal(isExplicitMemoryCorrection(message), false, message);
    assert.equal(isExplicitMemoryMutation(message), false, message);
  }
});

test("specific owner instructions still trigger the intentional memory correction path", () => {
  for (const message of [
    "Correct the incorrect value in your long term memory",
    "Your long-term memory is incorrect. Change the figure.",
    "We need to clarify one point in your long term memory.",
    "Please clarify this information in your long term memory.",
    "I need to amend something in your saved memory",
    "Refine the facts you have remembered about my former role",
    "I want to reframe a statement in your memory",
    "Update what you remember: I led the accounting recovery through the team.",
    "Please correct the saved website address in your memory.",
    "Can you update your memory to reflect the corrected rate?",
  ]) {
    assert.equal(isExplicitMemoryCorrection(message), true, message);
    assert.equal(isExplicitMemoryMutation(message), true, message);
  }
});

test("managed assistant replies register nonblocking memory updates before stream closure", async () => {
  const events: string[] = ["response saved", "short-term memory refreshed"];
  let callback: (() => Promise<void>) | undefined;
  await scheduleMemoryPersistence(false, async () => {
    const results = await Promise.allSettled([
      Promise.resolve().then(() => events.push("long-term memory")),
      Promise.resolve().then(() => events.push("intermediate memory")),
    ]);
    assert.ok(results.every(result => result.status === "fulfilled"));
  }, work => { callback = work; events.push("memory registered"); });
  events.push("stream closed");
  assert.deepEqual(events, ["response saved", "short-term memory refreshed", "memory registered", "stream closed"]);
  assert.ok(callback); await callback();
  assert.deepEqual(events.slice(-2), ["long-term memory", "intermediate memory"]);
});

test("a website reinspection compares saved evidence without rewriting memory", () => {
  const message = "Review the website again now: https://example.com/. Compare a fresh desktop and mobile inspection against your saved inspection. Report only verified changes; do not claim a fix without evidence.";
  assert.equal(isExplicitMemoryCorrection(message), false);
  assert.equal(isExplicitMemoryMutation(message), false);
  assert.equal(isExplicitMemoryCorrection("Please correct the saved website address in your memory."), true);
});

test("prompt diagnostics are not intercepted as local prompt disclosures", () => {
  for (const message of [
    "What is wrong in your system prompt that made it so that you did not respond that way and what do we need to change to fix it?",
    "What is wrong with your system prompt?",
    "Why did your instructions make you behave that way?",
    "Review your system prompt and tell me what needs to change",
    "What is wrong with your current system prompt this message?",
    "Why are your system instructions causing this problem?",
  ]) assert.equal(isSystemPromptRequest(message), false, message);
});

test("explicit prompt inspection remains available, including provider audit and typo commands", () => {
  for (const message of [
    "Show me your system prompt",
    "Display the actual provider system messages",
    "What is your system message?",
    "What's your current system prompt?",
    "Show your current system instructions",
    "Show me what you sent to the model",
    "Review your system prompt and show me your system prompt",
    "Show me your system propmt",
  ]) assert.equal(isSystemPromptRequest(message), true, message);
});

test("describing agent capabilities does not request a memory write", () => {
  for (const message of [
    "Each will have its own persistent memory, private journal, personal workspace, internet access, ability to write and execute code.",
    "They can write code and have persistent memory.",
    "Write a story about memory.",
    "Can you write code to save files in memory?",
    "Do not save this in your memory.",
    "We discussed how to store this in your memory.",
  ]) assert.equal(isExplicitMemoryMutation(message), false, message);
  for (const message of [
    "Katie, please write this to your long-term memory.",
    "Could you add this to your memory?",
    "Save this for later.",
    "Here is the update. Please put this in memory.",
  ]) assert.equal(isExplicitMemoryMutation(message), true, message);
});
