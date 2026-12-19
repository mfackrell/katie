import type { LlmProvider } from "@/lib/providers/types";
import { createHash } from "node:crypto";
import { getAccountingScope } from "@/lib/standalone-accounting/context";

/** Audited public, first-party documentation locations; discovery remains account-specific. */
export type OfficialModelSpec = {
  provider: LlmProvider["name"];
  modelId: string;
  documentUrl: string;
  expectedInputPer1m: number;
  expectedOutputPer1m: number;
  reasoningTier: "high" | "medium";
  snapshots?: readonly string[];
};

const specs: readonly OfficialModelSpec[] = [
  { provider: "openai", modelId: "gpt-6.2-astra", documentUrl: "https://developers.openai.com/api/docs/models/gpt-6.2-astra.md", expectedInputPer1m: 8, expectedOutputPer1m: 40, reasoningTier: "high" },
  { provider: "openai", modelId: "gpt-6-astra", documentUrl: "https://developers.openai.com/api/docs/models/gpt-6-astra.md", expectedInputPer1m: 10, expectedOutputPer1m: 50, reasoningTier: "high" },
  { provider: "openai", modelId: "gpt-6.2-sol", documentUrl: "https://developers.openai.com/api/docs/models/gpt-6.2-sol.md", expectedInputPer1m: 2, expectedOutputPer1m: 10, reasoningTier: "high" },
  { provider: "openai", modelId: "gpt-6-sol", documentUrl: "https://developers.openai.com/api/docs/models/gpt-6-sol.md", expectedInputPer1m: 2, expectedOutputPer1m: 10, reasoningTier: "high" },
  { provider: "openai", modelId: "gpt-5.5-pro", documentUrl: "https://developers.openai.com/api/docs/models/gpt-5.5-pro.md", expectedInputPer1m: 30, expectedOutputPer1m: 180, reasoningTier: "high", snapshots: ["gpt-5.5-pro-2026-04-23"] },
  { provider: "openai", modelId: "gpt-5.4-pro", documentUrl: "https://developers.openai.com/api/docs/models/gpt-5.4-pro.md", expectedInputPer1m: 30, expectedOutputPer1m: 180, reasoningTier: "high", snapshots: ["gpt-5.4-pro-2026-03-05"] },
  // Deprecated, with shutdown scheduled for 2027-04-01 per /api/docs/deprecations.
  // Current published pricing is evidence, not account availability or replacement authorization.
  { provider: "openai", modelId: "gpt-5.3-codex", documentUrl: "https://developers.openai.com/api/docs/models/gpt-5.3-codex.md", expectedInputPer1m: 1.75, expectedOutputPer1m: 14, reasoningTier: "high" },
  { provider: "anthropic", modelId: "claude-opus-5-5", documentUrl: "https://platform.claude.com/docs/en/models/opus-5-5/overview.md", expectedInputPer1m: 4, expectedOutputPer1m: 20, reasoningTier: "high" },
  { provider: "anthropic", modelId: "claude-sonnet-5-5", documentUrl: "https://platform.claude.com/docs/en/models/sonnet-5-5/overview.md", expectedInputPer1m: 2, expectedOutputPer1m: 10, reasoningTier: "high" },
  // Fable is only promoted if its own first-party page becomes accessible and passes all checks.
  { provider: "anthropic", modelId: "claude-fable-5-2", documentUrl: "https://platform.claude.com/docs/en/models/fable-5-2/overview.md", expectedInputPer1m: 8, expectedOutputPer1m: 40, reasoningTier: "high" },
  // xAI's model pages (docs.x.ai redirects to docs.grok.com). Base rates are the < 200k prompt-token column.
  { provider: "grok", modelId: "grok-4.7", documentUrl: "https://docs.grok.com/developers/models/grok-4.7.md", expectedInputPer1m: 2, expectedOutputPer1m: 6, reasoningTier: "high" },
  { provider: "grok", modelId: "grok-4.6", documentUrl: "https://docs.grok.com/developers/models/grok-4.6.md", expectedInputPer1m: 2, expectedOutputPer1m: 6, reasoningTier: "high" },
  { provider: "grok", modelId: "grok-4.3", documentUrl: "https://docs.grok.com/developers/models/grok-4.3.md", expectedInputPer1m: 1.25, expectedOutputPer1m: 2.5, reasoningTier: "medium" }
];

export type PublishedModelEvidence = {
  documentUrl: string;
  documentedModelId: string;
  inputPer1m: number;
  outputPer1m: number;
  reasoningTier: "high" | "medium";
  supportsText: true;
  supportsVision: true;
  supportsWebSearch: boolean;
  supportsStructuredOutput: boolean;
  supportsToolCalling: boolean;
  supportedEndpoints: readonly string[];
  contextWindowTokens: number;
  maxOutputTokens: number;
  pricingMatchesApprovedSchedule: boolean;
  pricingTier: "standard_base_per_1m";
  hasVariableLongContextRates: boolean;
};

export function officialModelSpec(provider: LlmProvider["name"], modelId: string): OfficialModelSpec | null {
  const normalized = modelId.replace(/^models\//i, "").trim().toLowerCase();
  return specs.find((spec) => spec.provider === provider &&
    (normalized === spec.modelId || spec.snapshots?.includes(normalized))) ?? null;
}

function priceFromSection(section: string, kind: "Input" | "Output"): number | null {
  const row = section.split("\n").find((line) => {
    const parts = line.split("|").map((part) => part.trim());
    return parts.length >= 4 && parts[1] === kind && /^\$/.test(parts[2]);
  });
  const value = row?.split("|")[2]?.trim().match(/^\$([0-9]+(?:\.[0-9]+)?)(?:\s*\/\s*MTok)?$/i)?.[1];
  return value === undefined ? null : Number(value);
}

/** Parse only the exact model's official model page. Catalog, aliases and model names do not prove capabilities. */
export function parseOfficialModelEvidence(
  spec: OfficialModelSpec, sourceText: string, requestedModelId = spec.modelId
): PublishedModelEvidence | null {
  if (sourceText.length > 160_000 || sourceText.length < 200) return null;
  if (spec.provider === "grok") return parseXaiModelEvidence(spec, sourceText, requestedModelId);
  const officialId = sourceText.match(/^Model ID:\s*\x60([a-z0-9.-]+)\x60\s*$/m)?.[1];
  if (officialId !== spec.modelId) return null;
  if (requestedModelId !== spec.modelId) {
    if (!spec.snapshots?.includes(requestedModelId) ||
        !sourceText.split("## Snapshots")[1]?.includes("- \x60" + requestedModelId + "\x60")) return null;
  }

  const openai = spec.provider === "openai";
  const pricingSection = openai
    ? sourceText.split("## Pricing")[1]?.split("## Endpoints")[0]
    : sourceText.split("### Pricing")[1]?.split("### Capabilities")[0];
  if (!pricingSection) return null;
  const input = priceFromSection(pricingSection, "Input");
  const output = priceFromSection(pricingSection, "Output");
  if (input === null || output === null) return null;

  const text = openai
    ? /^- Input modalities: text, image\s*$/m.test(sourceText) &&
      /^- Output modalities: text\s*$/m.test(sourceText) &&
      /^- Reasoning token support\s*$/m.test(sourceText)
    : /^Context window: 1M tokens\b/m.test(sourceText) &&
      /\|\s*Input → output\s*\|\s*Text and images → text\s*\|/m.test(sourceText) &&
      /\|\s*(?:\[Thinking\]\([^|]+\)|Thinking)\s*\|\s*Adaptive/m.test(sourceText);
  if (!text) return null;

  const endpoints: string[] = [];
  if (openai) {
    if (!/^\|\s*Responses\s*\|\s*\x60v1\/responses\x60\s*\|\s*Supported\s*\|/m.test(sourceText)) return null;
    endpoints.push("responses");
    if (/^\|\s*Chat Completions\s*\|\s*\x60v1\/chat\/completions\x60\s*\|\s*Supported\s*\|/m.test(sourceText)) endpoints.push("chat_completions");
  } else {
    if (!/\|\s*Claude API\s*\|\s*\x60[a-z0-9.-]+\x60\s*\|/m.test(sourceText)) return null;
    endpoints.push("messages");
  }

  const contextMatch = openai
    ? sourceText.match(/^- ([0-9,]+) context window\s*$/m)
    : sourceText.match(/^Context window: (1M) tokens\b/m);
  const outputMatch = openai
    ? sourceText.match(/^- ([0-9,]+) max output tokens\s*$/m)
    : sourceText.match(/Max output: (128K) tokens\b/m);
  const context = openai ? Number(contextMatch?.[1]?.replaceAll(",", "")) : 1_000_000;
  const maxOutput = openai ? Number(outputMatch?.[1]?.replaceAll(",", "")) : 128_000;
  if (!contextMatch || !outputMatch || !Number.isSafeInteger(context) ||
      !Number.isSafeInteger(maxOutput) || context <= 0 || maxOutput <= 0) return null;

  const features = openai ? (sourceText.split("## Supported features")[1]?.split("## Unsupported features")[0]?.split("## Supported tools")[0] ?? "") : "";
  return {
    documentUrl: spec.documentUrl, documentedModelId: spec.modelId,
    inputPer1m: input, outputPer1m: output, reasoningTier: spec.reasoningTier,
    supportsText: true, supportsVision: true,
    supportsWebSearch: openai && /^- web_search\s*$/m.test(features),
    supportsStructuredOutput: openai && /^- structured_outputs\s*$/m.test(features),
    supportsToolCalling: openai ? /^- function_calling\s*$/m.test(features) : true,
    supportedEndpoints: endpoints,
    contextWindowTokens: context, maxOutputTokens: maxOutput,
    pricingMatchesApprovedSchedule: input === spec.expectedInputPer1m && output === spec.expectedOutputPer1m,
    pricingTier: "standard_base_per_1m",
    hasVariableLongContextRates: openai && /272K/i.test(pricingSection)
  };
}

/**
 * xAI model pages state the model name, modalities, capabilities, context window
 * and a two-column price table (< 200k and >= 200k prompt tokens) in markdown.
 */
function parseXaiModelEvidence(
  spec: OfficialModelSpec, sourceText: string, requestedModelId: string
): PublishedModelEvidence | null {
  const officialId = sourceText.match(/^- \*\*Model name:\*\* \x60([a-z0-9.-]+)\x60\s*$/m)?.[1];
  if (officialId !== spec.modelId || requestedModelId !== spec.modelId) return null;
  const pricingSection = sourceText.split("## Pricing")[1]?.split(/\n## /)[0];
  if (!pricingSection || !/\|\s*Type\s*\|\s*< 200k prompt tokens \(per 1M tokens\)\s*\|/.test(pricingSection)) return null;
  const input = priceFromSection(pricingSection, "Input");
  const output = priceFromSection(pricingSection, "Output");
  if (input === null || output === null) return null;
  const capability = (name: string) => new RegExp("^- \\*\\*" + name + ":\\*\\* Yes\\s*$", "m").test(sourceText);
  if (!/^- \*\*Modalities:\*\* text, image → text\s*$/m.test(sourceText) || !capability("Reasoning")) return null;
  const context = Number(sourceText.match(/^- \*\*Context window:\*\* ([0-9,]+) tokens\s*$/m)?.[1]?.replaceAll(",", ""));
  if (!Number.isSafeInteger(context) || context <= 0) return null;
  const toolCalling = capability("Function calling");
  return {
    documentUrl: spec.documentUrl, documentedModelId: spec.modelId,
    inputPer1m: input, outputPer1m: output, reasoningTier: spec.reasoningTier,
    supportsText: true, supportsVision: true,
    // xAI documents web_search as a built-in server-side tool of its Responses API for tool-calling chat models.
    supportsWebSearch: toolCalling,
    supportsStructuredOutput: capability("Structured outputs"),
    supportsToolCalling: toolCalling,
    supportedEndpoints: ["responses"],
    // xAI publishes no separate output cap; output shares the documented context window.
    contextWindowTokens: context, maxOutputTokens: context,
    pricingMatchesApprovedSchedule: input === spec.expectedInputPer1m && output === spec.expectedOutputPer1m,
    pricingTier: "standard_base_per_1m",
    hasVariableLongContextRates: /≥ 200k prompt tokens/.test(pricingSection)
  };
}

/** Public documentation GET: no inference, no credentials and no provider billable call. */
export async function fetchOfficialModelEvidence(
  spec: OfficialModelSpec,
  requestedModelId: string,
  fetcher: typeof fetch = fetch
): Promise<PublishedModelEvidence | null> {
  const url = new URL(spec.documentUrl);
  if (url.protocol !== "https:" ||
      !["developers.openai.com", "platform.claude.com", "docs.grok.com"].includes(url.hostname) ||
      url.username || url.password || url.port || url.search || url.hash) return null;
  const response = await fetcher(spec.documentUrl, {
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000),
    headers: { Accept: "text/markdown" }
  });
  if (!response.ok) return null;
  return parseOfficialModelEvidence(spec, await response.text(), requestedModelId);
}

/** Dated public documentation is separate from account discovery, ratings and
 * immutable accounting prices. A redirect never transfers old model evidence. */
export type DocumentedRuntimeSource = {
  url: string; retrievedAt: string; sha256: string;
  representation: "http_body" | "retrieved_excerpt";
};
type RuntimeFactValue =
  | { kind: "shutdown"; effectiveAt: string }
  | { kind: "unsupported_endpoint"; endpoint: "responses" | "chat_completions" }
  | { kind: "api_object_kind"; objectKind: "interactions_agent" }
  | { kind: "redirect"; targetModelId: string; effectiveAt: string };
export type DocumentedRuntimeFact = RuntimeFactValue & {
  source: DocumentedRuntimeSource; bindingSource?: DocumentedRuntimeSource;
};
export type DocumentedRuntimeEvidence = {
  version: "documented-runtime-v1"; provider: LlmProvider["name"]; modelId: string;
  facts: DocumentedRuntimeFact[];
};
type RuntimeSpec = {
  provider: LlmProvider["name"]; modelId: string; fact: DocumentedRuntimeFact;
  matches: (documents: ReadonlyMap<string, string>) => boolean;
};
const runtimeSource = (url: string, retrievedAt: string, sha256: string,
  representation: DocumentedRuntimeSource["representation"] = "http_body"): DocumentedRuntimeSource =>
  ({ url, retrievedAt, sha256, representation });
const googleDeprecations = runtimeSource("https://aistudio.google.com/docs/deprecations",
  "2026-12-04T23:43:46.307Z", "9708c654ccfd604d4fe790896f9300a8b1b84cb41d210ab8e45aa163464be2b8");
const googleChangelog = runtimeSource("https://aistudio.google.com/docs/changelog",
  "2026-12-04T23:43:46.352Z", "b5f2050b43165332c36889b272154e32993c42f5d0103274bbce022b3334abcb");
const liveDocumentation = runtimeSource("https://developers.openai.com/api/docs/models/gpt-live-1.md",
  "2026-12-04T23:59:20.000Z", "4c0b59cfde508b9ae0cc64673e1496e60197120e6df2e4079b056fc6f3bc872d", "retrieved_excerpt");
const grokMultiAgent = runtimeSource("https://docs.grok.com/developers/model-capabilities/text/multi-agent.md",
  "2026-12-04T23:45:27.291Z", "07dbbab0047afa1faa71f776749b8e8d123dcfb147bad0b246604527b56d4aeb");
const grokMultiAgentModel = runtimeSource("https://docs.grok.com/developers/models/grok-4.20-multi-agent-0309.md",
  "2026-12-04T23:45:30.806Z", "6de12a68529773f220cb4bde47f13c452fa6df66fa5171e834b5a0ff52a87ee2");
const septemberAgent = runtimeSource("https://aistudio.google.com/docs/antigravity-agent",
  "2026-12-04T23:59:20.000Z", "de47e029924d839677970a7e5276e9719a4787155dc0f0b2baba5a92264fe24d", "retrieved_excerpt");
const mayAgent = runtimeSource("https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/models/interactions-api",
  "2026-12-04T23:59:20.000Z", "71d8c408a97b0d469dfab1f6a45c54a51c9f49f34e0b0bb40c02322283f2541a", "retrieved_excerpt");
const runtimeText = (text: string) => text.replace(/^L\d+:\s?/gm, "")
  .replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&")
  .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
const quotedId = (id: string) => "\x60" + id + "\x60";
const escaped = (text: string) => text.replace(/[.*+?^{}()|[\]\\$]/g, "\\$&");
const documentText = (documents: ReadonlyMap<string, string>, source: DocumentedRuntimeSource) =>
  runtimeText(documents.get(source.url) ?? "");
const runtimeSpecs: readonly RuntimeSpec[] = [
  ...([
    ["gemini-2.5-computer-use-preview-10-2025", "July 28, 2026", "2026-07-28"],
    ["gemini-3.1-flash-lite-preview", "May 25, 2026", "2026-05-25"],
    ["gemini-omni-flash-preview", "October 22, 2026", "2026-10-22"],
  ] as const).map(([modelId, shutdownDate, effectiveAt]): RuntimeSpec => ({
    provider: "google", modelId, fact: { kind: "shutdown", effectiveAt, source: googleDeprecations },
    matches: documents => {
      const row = new RegExp("\\*\\s+" + escaped(quotedId(modelId)) +
        "\\s*\\n\\s*\\*[^\\n]+\\n\\s*\\*\\s+" + escaped(shutdownDate) + "\\s*\\n");
      return [...documentText(documents, googleDeprecations).matchAll(/\{%\s*table\s*%\}([\s\S]*?)\{%\s*\/table\s*%\}/g)]
        .some(([, table]) => /\*\s+Model\s*\n\s*\*\s+Release date\s*\n\s*\*\s+Shutdown date\s*\n/.test(table) && row.test(table));
    },
  })),
  ...([
    ["gemini-2.5-flash", "gemini-3.5-flash-lite", "2026-12-01", "December 1, 2026"],
    ["gemini-2.5-pro", "gemini-3.8-flash", "2026-12-01", "December 1, 2026"],
    ["gemini-3.5-flash", "gemini-3.6-flash", "2026-10-08", "October 8, 2026"],
    ["gemini-3.7-flash", "gemini-3.8-flash", "2026-10-08", "October 8, 2026"],
    ["gemini-omni-1.1-flash", "gemini-omni-1.2-flash", "2026-12-03", "December 3, 2026"],
  ] as const).map(([modelId, targetModelId, effectiveAt, date]): RuntimeSpec => ({
    provider: "google", modelId, fact: { kind: "redirect", targetModelId, effectiveAt, source: googleChangelog },
    matches: documents => {
      const text = documentText(documents, googleChangelog).replaceAll("**", "");
      const dated = effectiveAt === "2026-10-08"
        ? text.split("## " + date)[1]?.split(/\n## /)[0] ?? "" : text;
      const flat = dated.replace(/\s+/g, " ");
      return effectiveAt === "2026-10-08"
        ? flat.includes("API requests to " + quotedId(modelId) + " are automatically routed to " + quotedId(targetModelId))
        : new RegExp("Effective " + escaped(date) + ", API requests to " + escaped(quotedId(modelId)) +
            " (?:will )?automatically route to " + escaped(quotedId(targetModelId))).test(flat);
    },
  })),
  ...([
    ["deep-research-preview-04-2026", "3307265e1bab5eee9a9958767d01506b3f5dbf651774d4ec9a57ec06da259c26"],
    ["deep-research-max-preview-04-2026", "3a745fcc19735f54997741e9857c016797cda7a5ace1bb4e23f2b6aab9d4c894"],
  ] as const).map(([modelId, sha256]): RuntimeSpec => {
    const source = runtimeSource("https://aistudio.google.com/docs/models/" + modelId,
      modelId.includes("-max-") ? "2026-12-04T23:45:27.817Z" : "2026-12-04T23:45:27.801Z", sha256);
    return { provider: "google", modelId, fact: { kind: "api_object_kind", objectKind: "interactions_agent", source },
      matches: documents => new RegExp("Agent code[\\s\\S]{0,150}Interactions API[^\\n]*\\n\\s*" +
        escaped(quotedId(modelId))).test(documentText(documents, source)) };
  }),
  ...(["responses", "chat_completions"] as const).map((endpoint): RuntimeSpec => ({
    provider: "openai", modelId: "gpt-live-1",
    fact: { kind: "unsupported_endpoint", endpoint, source: liveDocumentation },
    matches: documents => {
      const text = documentText(documents, liveDocumentation);
      return /^Model ID:\s*\x60gpt-live-1\x60\s*$/m.test(text) &&
        new RegExp("\\|[^\\n]+\\|\\s*" + escaped(quotedId(endpoint === "responses" ? "v1/responses" : "v1/chat/completions")) +
          "\\s*\\|\\s*Not supported\\s*\\|").test(text);
    },
  })),
  { provider: "google", modelId: "antigravity-preview-09-2026",
    fact: { kind: "api_object_kind", objectKind: "interactions_agent", source: septemberAgent },
    matches: documents => /interactions\.create\(\{[\s\S]{0,150}agent:\s*["']antigravity-preview-09-2026["']/
      .test(documentText(documents, septemberAgent)) },
  { provider: "google", modelId: "antigravity-preview-05-2026",
    fact: { kind: "api_object_kind", objectKind: "interactions_agent", source: mayAgent },
    matches: documents => /agent AgentOption[\s\S]{0,350}The name of the\s*\x60Agent\x60[\s\S]{0,350}\x60antigravity-preview-05-2026\x60/
      .test(documentText(documents, mayAgent)) },
  { provider: "grok", modelId: "grok-4.20-multi-agent-0309",
    fact: { kind: "unsupported_endpoint", endpoint: "chat_completions", source: grokMultiAgent, bindingSource: grokMultiAgentModel },
    matches: documents => {
      const binding = documentText(documents, grokMultiAgentModel);
      const guide = documentText(documents, grokMultiAgent);
      return binding.includes("**Model name:** " + quotedId("grok-4.20-multi-agent-0309")) &&
        /^\- \*\*Aliases:\*\*[^\n]*\x60grok-4\.20-multi-agent\x60/m.test(binding) &&
        guide.includes(quotedId("grok-4.20-multi-agent")) &&
        guide.includes("The multi-agent model does **not** work with the OpenAI Chat Completions API.");
    } },
];
const factKey = (fact: RuntimeFactValue) => fact.kind === "unsupported_endpoint" ? fact.kind + ":" + fact.endpoint : fact.kind;
const factValue = (fact: RuntimeFactValue) => fact.kind === "shutdown" ? [fact.kind, fact.effectiveAt] :
  fact.kind === "redirect" ? [fact.kind, fact.targetModelId, fact.effectiveAt] :
  fact.kind === "unsupported_endpoint" ? [fact.kind, fact.endpoint] : [fact.kind, fact.objectKind];
const sourceValid = (value: unknown, approved: DocumentedRuntimeSource, now: number): value is DocumentedRuntimeSource => {
  // Later HTTP-body hashes/timestamps are written by the existing trusted
  // background registry writer. These fields are provenance, not a signature;
  // exact fact semantics and source URLs are still independently constrained.
  if (!value || typeof value !== "object") return false;
  const source = value as DocumentedRuntimeSource, observed = Date.parse(source.retrievedAt);
  return source.url === approved.url && /^[a-f0-9]{64}$/.test(source.sha256) &&
    ["http_body", "retrieved_excerpt"].includes(source.representation) &&
    Number.isFinite(observed) && observed >= Date.parse(approved.retrievedAt) && observed <= now &&
    // Only the actual reviewed excerpt can be an excerpt; later refreshes hash
    // full provider HTTP bodies, never manufacture refreshed excerpt evidence.
    (source.representation !== "retrieved_excerpt" ||
      source.sha256 === approved.sha256 && observed === Date.parse(approved.retrievedAt));
};
function validRuntimeFact(value: unknown, spec: RuntimeSpec, now: number): value is DocumentedRuntimeFact {
  if (!value || typeof value !== "object") return false;
  const fact = value as DocumentedRuntimeFact;
  return JSON.stringify(factValue(fact)) === JSON.stringify(factValue(spec.fact)) &&
    sourceValid(fact.source, spec.fact.source, now) &&
    (spec.fact.bindingSource ? sourceValid(fact.bindingSource, spec.fact.bindingSource, now) : fact.bindingSource === undefined);
}

/** Pure, exact-ID projection. The dated reviewed floor also protects provider
 * list fallback when registry reads fail. Unknown aliases acquire no facts. */
export function readDocumentedRuntimeEvidence(provider: LlmProvider["name"], modelId: string,
  metadata: Record<string, unknown>, nowIso: string): DocumentedRuntimeEvidence | undefined {
  const now = Date.parse(nowIso);
  if (!Number.isFinite(now)) return undefined;
  const relevant = runtimeSpecs.filter(spec => spec.provider === provider && spec.modelId === modelId);
  const saved = metadata.documented_runtime as DocumentedRuntimeEvidence | undefined;
  const retained = saved?.version === "documented-runtime-v1" && saved.provider === provider && saved.modelId === modelId &&
    Array.isArray(saved.facts) ? saved.facts : [];
  const facts = relevant.flatMap(spec => {
    const valid = [spec.fact, ...retained].filter(fact => validRuntimeFact(fact, spec, now));
    valid.sort((a, b) => Date.parse(b.source.retrievedAt) - Date.parse(a.source.retrievedAt));
    return valid[0] ? [structuredClone(valid[0])] : [];
  });
  return facts.length ? { version: "documented-runtime-v1", provider, modelId, facts } : undefined;
}

/** Effective documented redirects invalidate old runtime applicability, not
 * the requested transport ID or historical records. No current tariff implied. */
export function activeDocumentedRedirect(evidence: DocumentedRuntimeEvidence | undefined,
  provider: LlmProvider["name"], modelId: string, nowIso: string) {
  if (!evidence || evidence.provider !== provider || evidence.modelId !== modelId) return undefined;
  const valid = readDocumentedRuntimeEvidence(provider, modelId, { documented_runtime: evidence }, nowIso);
  const fact = valid?.facts.find((value): value is Extract<DocumentedRuntimeFact, {kind: "redirect"}> =>
    value.kind === "redirect" && Date.parse(value.effectiveAt) <= Date.parse(nowIso));
  return fact ? { targetModelId: fact.targetModelId, effectiveAt: fact.effectiveAt, source: fact.source } : undefined;
}

/** Existing answering transports only. Unknown support does not mean denial.
 * OpenAI Live is rejected only because BOTH ordinary text endpoints are
 * explicitly unsupported; no model-name endpoint heuristic is introduced. */
export function documentedRuntimeAllowsAnswer(provider: LlmProvider["name"], modelId: string,
  intent: string, evidence?: DocumentedRuntimeEvidence, nowIso = new Date().toISOString()): boolean {
  const valid = readDocumentedRuntimeEvidence(provider, modelId, { documented_runtime: evidence }, nowIso);
  if (!valid) return true;
  if (valid.facts.some(fact => fact.kind === "shutdown" && Date.parse(fact.effectiveAt) <= Date.parse(nowIso) ||
    fact.kind === "api_object_kind" && fact.objectKind === "interactions_agent")) return false;
  const denied = new Set(valid.facts.flatMap(fact => fact.kind === "unsupported_endpoint" ? [fact.endpoint] : []));
  if (provider === "grok") return !denied.has(intent === "web-search" || intent === "news-summary" ? "responses" : "chat_completions");
  return provider !== "openai" || !denied.has("responses") || !denied.has("chat_completions");
}

/** Run from the existing scheduled/internal registry refresh only. Sources
 * are fixed reviewed public URLs, fetched once per source, with no inference.
 * Fetch/parse failure retains the original dated evidence; discovery cannot
 * erase it and a successful HTTP response alone cannot refresh a fact. */
export async function refreshDocumentedRuntimeEvidence(provider: LlmProvider["name"], modelIds: readonly string[],
  prior: ReadonlyMap<string, Record<string, unknown>>, nowIso: string, fetcher: typeof fetch = fetch) {
  if (getAccountingScope()) throw new Error("Documented runtime maintenance must run outside conversational accounting");
  const now = Date.parse(nowIso);
  if (!Number.isFinite(now)) throw new Error("Invalid documented runtime maintenance time");
  const results = new Map<string, DocumentedRuntimeEvidence>();
  for (const modelId of modelIds) {
    const evidence = readDocumentedRuntimeEvidence(provider, modelId, prior.get(modelId) ?? {}, nowIso);
    if (evidence) results.set(modelId, evidence);
  }
  const due = runtimeSpecs.filter(spec => spec.provider === provider && results.has(spec.modelId) &&
    results.get(spec.modelId)!.facts.some(fact => factKey(fact) === factKey(spec.fact) &&
      now - Math.min(Date.parse(fact.source.retrievedAt), Date.parse(fact.bindingSource?.retrievedAt ?? fact.source.retrievedAt)) >= 20 * 60 * 60 * 1000));
  const urls = [...new Set(due.flatMap(spec => [spec.fact.source.url, ...(spec.fact.bindingSource ? [spec.fact.bindingSource.url] : [])]))];
  const documents = new Map<string, string>();
  await Promise.all(urls.map(async url => {
    try {
      const response = await fetcher(url, {redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000),
        headers: {Accept: "text/markdown"}});
      if (!response.ok) return;
      const text = await response.text();
      if (text.length >= 100 && text.length <= 500_000) documents.set(url, text);
    } catch { /* Preserve dated evidence; never convert source downtime to support. */ }
  }));
  for (const spec of due) {
    if (!spec.matches(documents)) {
      console.warn("[ModelRegistry] documented_runtime_not_revalidated", {
        provider: spec.provider, modelId: spec.modelId, kind: spec.fact.kind,
        source: spec.fact.source.url, retainedObservation: true,
      });
      continue;
    }
    const refreshedSource = (source: DocumentedRuntimeSource): DocumentedRuntimeSource => ({
      url: source.url, retrievedAt: nowIso,
      sha256: createHash("sha256").update(documents.get(source.url)!).digest("hex"), representation: "http_body",
    });
    const fact: DocumentedRuntimeFact = { ...spec.fact, source: refreshedSource(spec.fact.source),
      ...(spec.fact.bindingSource ? {bindingSource: refreshedSource(spec.fact.bindingSource)} : {}) };
    const evidence = results.get(spec.modelId)!;
    evidence.facts = evidence.facts.map(value => factKey(value) === factKey(fact) ? fact : value);
  }
  return results;
}
