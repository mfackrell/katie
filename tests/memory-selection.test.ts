import test from "node:test";
import assert from "node:assert/strict";
import { formatLongTermMemoryForPrompt } from "../lib/memory/assemble-context";
import {
  buildSelectorPrompt, formatSelectedMemory, indexLongTermMemory, isCoreMemory,
  memorySelectionMode, namedMemories, parseSelection, selectLongTermMemory, startMemorySelection, type MemoryInventory,
} from "../lib/memory/select-long-term-memory";
import { MEMORY_RECALL_PREFIX, SelectedMemoryContext, recallRequest, releasable } from "../lib/memory/memory-recall";
import type { ChatGenerateParams, LlmProvider, ProviderResponse } from "../lib/providers/types";

// Synthetic person only: this repository is public.
const pad = " Recorded in the synthetic fixture with enough surrounding detail to resemble a stored memory.".repeat(3);
const entry = (key: string, value: string, category = "fact", source = "user-stated") =>
  ({ key, value, category, source, confidence: "high", evidenceMessageIds: ["x"], lastConfirmedAt: "2026-01-01" });
const memory = (extra = 0) => ({ version: 3, purpose: "Synthetic durable memory.", entries: [
  entry("preference.tone", "Prefers short direct answers.", "preference"),
  entry("constraint.travel", "Cannot travel in March.", "constraint"),
  entry("correction.1", "The boat is called Marlin, not Merlin."),
  entry("residence.city", "Lives in Exampleville."),
  entry("history.boat.purchase", "Bought a sailboat from a neighbour named Quillon." + pad),
  entry("history.boat.storm", "Rode out a storm near the lighthouse." + pad),
  entry("project.bakery.launch", "Planned a bakery launch with Odalys." + pad),
  entry("reference.11111111-2222-3333-4444-555555555555.7.career.audit", "Led an audit practice." + pad, "fact", "assistant-inference"),
  ...Array.from({ length: 30 + extra }, (_, n) => entry(`archive.topic${n % 5}.item${n}`, `Unrelated archived detail number ${n}.` + pad)),
] });
const inventory = (extra = 0) => indexLongTermMemory(memory(extra)) as MemoryInventory;
const idOf = (value: MemoryInventory, key: string) => value.items.find(item => item.entry.key === key)!.id;
const reply = (text: string): ProviderResponse => ({ text, model: "fixture", provider: "anthropic" });
const provider = (generate: (params: ChatGenerateParams) => Promise<ProviderResponse>, name: LlmProvider["name"] = "anthropic"): LlmProvider =>
  ({ name, listModels: async () => ["fixture"], generate });
const turn = { message: "How did we end up with the boat?", history: [], summary: "" };
const params = (persona: string): ChatGenerateParams => ({ name: "Katie", persona, summary: "", user: "Question", history: [] });

test("selection is on by default and can be switched off or to measuring only", () => {
  assert.equal(memorySelectionMode({}), "on");
  assert.equal(memorySelectionMode({ KATIE_MEMORY_SELECTION: "" }), "on");
  assert.equal(memorySelectionMode({ KATIE_MEMORY_SELECTION: " Shadow" }), "shadow");
  for (const value of ["false", "0", "disabled", '"off"', "none"]) assert.equal(memorySelectionMode({ KATIE_MEMORY_SELECTION: value }), "off", value);
  assert.equal(memorySelectionMode({ KATIE_MEMORY_SELECTION: "on" }), "on");
  assert.equal(memorySelectionMode({ KATIE_MEMORY_SELECTION: " OFF " }), "off");
});

test("standing guidance, corrections, goals, patterns and identity are core; history and projects are contextual", () => {
  const items = inventory().items;
  assert.deepEqual(items.filter(item => item.core).map(item => item.entry.key),
    ["preference.tone", "constraint.travel", "correction.1", "residence.city"]);
  for (const category of ["preference", "constraint", "pattern", "goal"]) assert.equal(isCoreMemory({ key: "any.topic", value: "v", category }), true);
  for (const category of ["fact", "relationship", "decision", undefined]) assert.equal(isCoreMemory({ key: "any.topic", value: "v", category }), false);
});

test("the reduced block keeps core and chosen memories verbatim with attribution, and indexes every other one", () => {
  const value = inventory(), before = JSON.stringify(value.memory), id = idOf(value, "history.boat.purchase");
  const block = formatSelectedMemory(value, [id]);
  for (const item of value.items) {
    const line = `${item.entry.key} [${item.entry.source}|${item.entry.category}|high]: ${item.entry.value}`;
    assert.ok(value.fullBlock.includes(line));
    if (item.core || item.id === id) assert.ok(block.includes(line), item.entry.key);
    else { assert.ok(!block.includes(item.entry.value), item.entry.key); assert.ok(block.includes(`${item.id} `), item.id); }
  }
  assert.match(block, /5 of 38 saved memories/);
  assert.ok(block.startsWith("LONG_TERM_MEMORY:\n") && block.endsWith("\nEND_LONG_TERM_MEMORY"));
  assert.ok(block.length < value.fullBlock.length / 2);
  assert.ok(!block.includes("11111111-2222"), "source identifiers are not spent on the index");
  assert.equal(JSON.stringify(value.memory), before, "stored memory is never modified");
  assert.equal(formatSelectedMemory(value, value.items.map(item => item.id)), value.fullBlock);
});

test("unusual stored shapes keep every field of a shown entry, or keep the full block", () => {
  const extended = { ...memory(), _calibration: { revision: 4 } };
  const value = indexLongTermMemory(extended)!;
  const block = formatSelectedMemory(value, []);
  assert.ok(block.includes('"_calibration":{"revision":4}') && block.includes('"evidenceMessageIds":["x"]'));
  assert.equal(indexLongTermMemory({ notes: "free text" }), null);
  assert.equal(indexLongTermMemory({ entries: [{ key: "a" }] }), null);
  assert.equal(indexLongTermMemory({ entries: [] }), null);
});

test("large inventories stay discoverable through a bounded index", () => {
  const block = formatSelectedMemory(inventory(1500), []);
  const index = block.split("SAVED_NOT_SHOWN (topic keys only): ")[1];
  assert.ok(index.length < 9_200, String(index.length));
  assert.match(index, /archive\.topic0\.\* \(\d+\)/);
});

test("selector sees meaning-bearing context and only optional memories", () => {
  const value = inventory();
  const { system, user } = buildSelectorPrompt({ inventory: value, message: "and then what happened with her?",
    history: [{ role: "user", content: "Odalys called" }], summary: "They discussed a launch.", activeProject: "Bakery", attachments: ["plan.pdf"] });
  assert.ok(system.includes("Planned a bakery launch") && !system.includes("Prefers short direct answers"));
  for (const part of ["Odalys called", "They discussed a launch.", "Bakery", "plan.pdf", "and then what happened with her?"]) assert.ok(user.includes(part), part);
});

test("selector output is trusted only when complete and exact", () => {
  const value = inventory();
  assert.deepEqual(parseSelection('```json\n{"ids":["m5","M5","M6"],"uses_record":false,"need_all":false,"certainty":"high"}\n```', value),
    { ids: ["M5", "M6"], usesRecord: false, needAll: false, certainty: "high" });
  for (const bad of ["", "none", '{"ids":["M5"]}', '{"ids":["M5"],"need_all":false,"certainty":"high"}', '{"ids":[5],"uses_record":false,"need_all":false,"certainty":"high"}', '{"ids":["M5"],"uses_record":false,"need_all":false,"certainty":"sure"}'])
    assert.throws(() => parseSelection(bad, value), /selector_output_invalid/, bad);
  for (const everything of ['{"uses_record":true,"ids":["M999"]}', '{"uses_record":true}', '{"need_all":true,"ids":"all"}']) {
    const parsed = parseSelection(everything, value);
    assert.ok(parsed.usesRecord || parsed.needAll, everything);
  }
  assert.throws(() => parseSelection('{"ids":["M5","M999"],"uses_record":false,"need_all":false,"certainty":"high"}', value), /selector_unknown_id/);
});

test("a typed name backs up the selector; ordinary words never add a memory", () => {
  const value = inventory(), boat = idOf(value, "history.boat.purchase");
  for (const form of ["Did Quillon ever call back?", "quillon's price?", "QUILLON\u2019S number"]) assert.deepEqual(namedMemories(form, value), [boat], form);
  const named = indexLongTermMemory({ version: 3, entries: [...memory().entries,
    entry("people.ana", "The stall was run by Ana and Zo\u00eb, who were always saying it would close." + pad),
    entry("pets.rook", "Rook slept on the bed. VERY loud dog, says the user, and Rook knew it." + pad)] })!;
  const ana = idOf(named, "people.ana"), rook = idOf(named, "pets.rook");
  assert.deepEqual(namedMemories("Heard from Ana?", named), [ana]);
  assert.deepEqual(namedMemories("what about Zo\u00eb", named), [ana]);
  assert.deepEqual(namedMemories("what about zo\u00eb", named), [], "three lower-case letters are too ambiguous");
  assert.deepEqual(namedMemories("rook would have loved this", named), [rook]);
  // Production, 2026-12-22: "saying", "around" and "walk" pulled ten unrelated memories into a joke.
  for (const ordinary of ["i'm just saying, if a van is driving around, walk the other way", "a very loud storm near the lighthouse",
    "bought a sailboat", "The archived detail about the launch"]) assert.deepEqual(namedMemories(ordinary, named), [], ordinary);
});

test("selection falls back to full memory on doubt, failure and small inventories", async () => {
  const value = inventory();
  const run = (text: string | Error, extra = {}) => selectLongTermMemory({ inventory: value, ...turn,
    providers: [provider(async () => { if (text instanceof Error) throw text; return reply(text); })], ...extra });
  const good = await run('{"ids":["M6"],"uses_record":false,"need_all":false,"certainty":"medium"}');
  assert.deepEqual([good.outcome, good.ids, good.selector], ["selected", ["M6"], "anthropic:claude-haiku-5-5"]);
  assert.equal((await run('{"ids":[],"uses_record":false,"need_all":true,"certainty":"high"}')).reason, "all_memory_requested");
  assert.equal((await run('{"uses_record":true,"ids":["M6"],"need_all":false,"certainty":"high"}')).reason, "user_record_needed");
  assert.equal((await run('{"ids":[],"uses_record":false,"need_all":false,"certainty":"low"}')).reason, "selector_uncertain");
  assert.equal((await run("I would pick M6")).reason, "selector_output_invalid");
  assert.equal((await run(new Error("HTTP 429 private detail"))).reason, "selector_failed");
  assert.equal((await run("{}", { providers: [] })).reason, "selector_unavailable");
  const small = indexLongTermMemory({ version: 3, entries: memory().entries.slice(0, 5) })!;
  assert.equal((await selectLongTermMemory({ inventory: small, ...turn, providers: [] })).reason, "inventory_small");
});

test("a second existing provider covers an overloaded selector", async () => {
  const used: string[] = [];
  const decision = await selectLongTermMemory({ inventory: inventory(), ...turn, providers: [
    provider(async p => { used.push(p.modelId!); throw new Error("at capacity"); }),
    provider(async p => { used.push(p.modelId!); return reply('{"ids":["M5"],"uses_record":false,"need_all":false,"certainty":"high"}'); }, "google"),
  ] });
  assert.deepEqual(used, ["claude-haiku-5-5", "gemini-2.5-flash"]);
  assert.deepEqual([decision.outcome, decision.selector], ["selected", "google:gemini-2.5-flash"]);
});

test("the answer never waits longer than the grace period, and a late failure is contained", async () => {
  let fail!: (error: Error) => void, sawExpired = false;
  const pending = startMemorySelection(expired => new Promise((_, reject) => { fail = error => { sawExpired = expired(); reject(error); }; }));
  const startedAt = Date.now();
  const decision = await pending.settle(20);
  assert.deepEqual([decision.outcome, decision.reason], ["full", "selector_late"]);
  assert.ok(Date.now() - startedAt < 500);
  fail(new Error("late"));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sawExpired, true);
  const rejected = await startMemorySelection(async () => { throw new Error("selector_output_invalid"); }).settle(1000);
  assert.equal(rejected.reason, "selector_output_invalid");
});

test("replacement requires the exact full block once; anything else leaves the prompt alone", () => {
  assert.equal(SelectedMemoryContext.apply("a FULL b", "FULL", "less"), "a less b");
  assert.equal(SelectedMemoryContext.apply("a b", "FULL", "less"), null);
  assert.equal(SelectedMemoryContext.apply("FULL FULL", "FULL", "less"), null);
  assert.ok(formatLongTermMemoryForPrompt(memory()).length > 0);
});

function recallFixture(outputs: string[], streamed = false) {
  const value = inventory(), prompts: string[] = [], events: unknown[] = [], shown: string[] = [];
  let restarts = 0;
  const context = new SelectedMemoryContext(value, [], event => events.push(event));
  const next = async (p: ChatGenerateParams) => { prompts.push(p.persona); return reply(outputs[prompts.length - 1]); };
  const base: LlmProvider = { ...provider(next), ...(streamed ? { generateStream: async (p, handlers) => {
    const result = await next(p);
    for (const character of result.text) await handlers.onTextDelta?.(character);
    return result;
  } } : {}) };
  const persona = `Persona\n\n${context.currentBlock}\n\nAfter`;
  const wrapped = context.wrap(base, streamed ? { onRestart: () => { restarts += 1; shown.length = 0; } } : undefined);
  const run = () => streamed ? wrapped.generateStream!(params(persona), { onTextDelta: delta => { shown.push(delta); } }) : wrapped.generate(params(persona));
  return { value, context, base, prompts, events, shown, persona, run, restarts: () => restarts };
}

test("an answering model can pull back a listed memory, and later calls keep it", async () => {
  const f = recallFixture([`${MEMORY_RECALL_PREFIX} {"ids":["M5","history.boat.storm"],"all":false}`, "You bought it from Quillon."]);
  assert.equal((await f.run()).text, "You bought it from Quillon.");
  assert.ok(f.prompts[0].includes("KATIE_SAVED_MEMORY_ACCESS") && !f.prompts[0].includes("neighbour named Quillon"));
  assert.ok(f.prompts[1].includes("neighbour named Quillon") && f.prompts[1].includes("near the lighthouse"));
  assert.ok(f.prompts[1].includes("KATIE_SAVED_MEMORY_ACCESS"), "a later model can still ask for something else");
  assert.deepEqual(f.events, [{ requested: 2, matched: 2, total: 38, outcome: "expanded" }]);
  assert.ok(f.context.refresh(f.persona).includes("neighbour named Quillon"));
  for (const persona of [f.persona, f.prompts[1]]) assert.ok(f.context.complete(persona).includes(f.value.fullBlock));
});

test("unresolvable, malformed or repeated recalls supply everything, and recall is bounded", async () => {
  for (const request of ['{"ids":["M999"],"all":false}', "{broken", '{"ids":[],"all":true}']) {
    const f = recallFixture([`${MEMORY_RECALL_PREFIX} ${request}`, "Answer."]);
    assert.equal((await f.run()).text, "Answer.");
    assert.ok(f.prompts[1].includes(f.value.fullBlock), request);
  }
  const again = `${MEMORY_RECALL_PREFIX} {"ids":["M5"],"all":false}`;
  const twice = recallFixture([again, again, "Answer."]);
  assert.equal((await twice.run()).text, "Answer.");
  assert.ok(twice.prompts[2].includes(twice.value.fullBlock));
  assert.ok(!twice.prompts[2].includes("KATIE_SAVED_MEMORY_ACCESS"), "nothing is left to ask for");
  await assert.rejects(recallFixture([again, again, again]).run(), /instead of an answer/);
});

test("streaming shows ordinary text unchanged and never shows the recall line", async () => {
  const plain = recallFixture(["KATIE is here. KATIE_MEMORY is a phrase, 3 < 4."], true);
  await plain.run();
  assert.equal(plain.shown.join(""), "KATIE is here. KATIE_MEMORY is a phrase, 3 < 4.");
  assert.equal(plain.restarts(), 0);
  const direct = recallFixture([`${MEMORY_RECALL_PREFIX} {"ids":["M5"],"all":false}`, "From Quillon."], true);
  assert.equal((await direct.run()).text, "From Quillon.");
  assert.deepEqual([direct.shown.join(""), direct.restarts()], ["From Quillon.", 0]);
  const preamble = recallFixture([`Let me think.\n${MEMORY_RECALL_PREFIX} {"ids":["M5"],"all":false}`, "From Quillon."], true);
  await preamble.run();
  assert.deepEqual([preamble.shown.join(""), preamble.restarts()], ["From Quillon.", 1]);
});

test("any use of the marker is a recall while something can be recalled, however it is written", async () => {
  const M = MEMORY_RECALL_PREFIX;
  for (const line of [`Let me check. ${M} {"ids":["M5"],"all":false}`, `- ${M} {"ids":["M5"]}`, `"${M} {"ids":["M5"]}"`, `**KATIE_MEMORY_RECALL**: {"ids":["M5"]}`,
    `KATIE\\_MEMORY\\_RECALL: {"ids":["M5"]}`, `katie_memory_recall {"ids":["M5"]}`, `${M} M5, M6`, `${M} ["M5"]`, `KATIE_MEMORY_RECALL = {"ids":["M5"]}`, M]) {
    const f = recallFixture([line, "From Quillon."], true);
    assert.equal((await f.run()).text, "From Quillon.", line);
    assert.equal(f.shown.join(""), "From Quillon.", line);
    assert.ok(f.prompts[1].includes("neighbour named Quillon"), line);
  }
});

test("with everything supplied an answer may quote the marker; a bare marker is never an answer", async () => {
  const quote = `It looks like this:\n${MEMORY_RECALL_PREFIX} {"ids":["M1"]}\nand then I answer.`;
  const f = recallFixture([quote, quote, quote], true);
  assert.equal((await f.run()).text, quote);
  assert.equal(f.shown.join(""), quote);
  assert.equal(f.prompts.length, 3);
  assert.equal(recallRequest(`**${MEMORY_RECALL_PREFIX}** {"all":true}`)?.bare, true);
  assert.equal(recallRequest(quote)?.bare, false);
});

test("live text is released up to, never into, something that may be a recall", () => {
  assert.equal(releasable("Hello there"), 11);
  assert.equal(releasable("Hello KATIE_ME"), 6);
  assert.equal(releasable("Hello KATIE\\_ME"), 6);
  assert.equal(releasable("Hello Katie is"), 14);
  assert.equal(releasable(`Hello ${MEMORY_RECALL_PREFIX} {`), 6);
});

test("the selector is never given an abort signal, because the ledger would cancel the whole request", async () => {
  let signal: unknown = "unset";
  await selectLongTermMemory({ inventory: inventory(), ...turn, providers: [provider(async p => { signal = p.signal; return reply("{}"); })] });
  assert.equal(signal, undefined);
});

test("buffering callers receive only the finished answer, so no other control line survives a recall", async () => {
  const f = recallFixture([`KATIE_CAPABILITY_REQUEST: {"task":"x"}\n${MEMORY_RECALL_PREFIX} {"ids":["M5"]}`, "Final."], true);
  const received: string[] = [];
  const result = await f.context.wrap(f.base).generateStream!(params(f.persona), { onTextDelta: delta => { received.push(delta); } });
  assert.deepEqual([result.text, received], ["Final.", ["Final."]]);
});

test("a different model can recall after an earlier partial recall, starting from an older prompt", async () => {
  const f = recallFixture([`${MEMORY_RECALL_PREFIX} {"ids":["M5"]}`, "First.", `${MEMORY_RECALL_PREFIX} {"ids":["M6"]}`, "Second."]);
  await f.run();
  assert.equal((await f.run()).text, "Second.");
  assert.ok(f.prompts[2].includes("neighbour named Quillon"), "earlier recall is kept");
  assert.ok(f.prompts[3].includes("near the lighthouse"));
});
