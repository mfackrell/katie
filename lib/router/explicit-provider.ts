import type { LlmProvider } from "@/lib/providers/types";

type ProviderName = LlmProvider["name"];

/**
 * Names that unambiguously mean a provider. Words that are also ordinary
 * English or actions ("haiku", "sonnet", "fable", "google it") are excluded.
 */
const PROVIDER_NAMES: Array<{ provider: ProviderName; pattern: string }> = [
  { provider: "grok", pattern: "grok|xai|x\\.ai" },
  { provider: "anthropic", pattern: "claude|anthropic" },
  { provider: "google", pattern: "gemini" },
  { provider: "openai", pattern: "chat\\s?gpt|gpt(?:-[\\w.]+)?|openai" },
];

const ANY_NAME = PROVIDER_NAMES.map(entry => entry.pattern).join("|");

// A style comparison is a tone request, never a routing instruction.
const STYLE_REFERENCE = new RegExp(
  `\\b(?:${ANY_NAME})[\\s-]*(?:style|like|esque|ish)\\b|\\blike\\s+(?:${ANY_NAME})\\b|\\b(?:sound|talk|write|act)\\s+like\\s+(?:${ANY_NAME})\\b`,
  "i",
);

function explicitForms(name: string): RegExp[] {
  return [
    // Addressed directly at the start: "Grok. What do you think?", "Claude, ...", "Gemini:"
    new RegExp(`^\\s*(?:hey\\s+|ok\\s+|okay\\s+)?(?:${name})\\s*[.,:;!?—-]`, "i"),
    // The whole message is just the name: "Grok" / "Grok please"
    new RegExp(`^\\s*(?:${name})(?:\\s+please)?\\s*[.!?]*\\s*$`, "i"),
    // Imperatives: "use Grok", "ask Claude", "let Gemini answer", "switch to GPT"
    new RegExp(`\\b(?:use|ask|let|have|switch\\s+to|route\\s+(?:this\\s+|it\\s+)?to|send\\s+(?:this|it)\\s+to|give\\s+(?:this|it)\\s+to|hand\\s+(?:this|it)\\s+to)\\s+(?:${name})\\b`, "i"),
    // "Grok please", "Claude, please"
    new RegExp(`\\b(?:${name})\\s*,?\\s+please\\b`, "i"),
    // Asking for that model's view: "Claude's opinion", "Grok's take"
    new RegExp(`\\b(?:${name})['’]s\\s+(?:opinion|take|view|views|thoughts|answer|perspective|response)\\b`, "i"),
    // "what does Grok think", "what would Claude say"
    new RegExp(`\\bwhat\\s+(?:does|would|do)\\s+(?:${name})\\s+(?:think|say)\\b`, "i"),
  ];
}

/**
 * Returns the provider the user explicitly asked to answer, or null.
 * Deterministic and conservative: a message naming more than one provider,
 * or only referring to a provider's style, is never treated as a request.
 */
export function detectExplicitProviderRequest(message: string): ProviderName | null {
  const text = (message ?? "").trim();
  if (!text) return null;
  const named = PROVIDER_NAMES.filter(entry => new RegExp(`\\b(?:${entry.pattern})\\b`, "i").test(text));
  if (named.length !== 1) return null;
  if (STYLE_REFERENCE.test(text)) return null;
  const [{ provider, pattern }] = named;
  return explicitForms(pattern).some(form => form.test(text)) ? provider : null;
}
