import { formatSelectedMemory, type MemoryInventory } from "@/lib/memory/select-long-term-memory";
import type { ChatGenerateParams, LlmProvider, ProviderResponse, ProviderStreamHandlers } from "@/lib/providers/types";

export const MEMORY_RECALL_PREFIX = "KATIE_MEMORY_RECALL:";

const RECALL_INSTRUCTION = [
  "KATIE_SAVED_MEMORY_ACCESS",
  "The long-term memories above were preselected for this conversation. Usually they are enough: answer normally.",
  "If a correct or complete answer depends on what a memory under SAVED_NOT_SHOWN actually says, do not guess, do not say you do not remember, and do not ask the user to repeat it. Request it first by outputting exactly one line and nothing else:",
  `${MEMORY_RECALL_PREFIX} {"ids":["M12","history.farm"],"all":false}`,
  "Use the listed identifiers or topic names. Use all=true only when the request needs everything saved about the user. The memories are then supplied and you answer the original message.",
  "Never mention this mechanism, the identifiers or the coverage note to the user.",
].join("\n");

const MARKER = "KATIE_MEMORY_RECALL";
// Models sometimes decorate the marker (bold, list item, escaped underscores) or put prose before it.
const RECALL = /KATIE\\?_MEMORY\\?_RECALL[^\n{]*(\{[^\n}]*\}?)?[^\n]*/i;

/** Any use of the marker. `bare` means nothing else was written, so it cannot be an answer. */
export function recallRequest(text: string): { json: string; bare: boolean } | null {
  const match = RECALL.exec(text);
  if (!match) return null;
  const rest = text.slice(0, match.index) + text.slice(match.index + match[0].length);
  return { json: match[1] ?? "", bare: !/[\p{L}\p{N}]/u.test(rest) };
}

/** How much of a live stream can be shown: everything before a marker, or before text that may become one. */
export function releasable(text: string): number {
  const match = RECALL.exec(text);
  if (match) return match.index;
  for (let length = Math.min(MARKER.length + 2, text.length); length > 0; length -= 1) {
    if (MARKER.startsWith(text.slice(-length).replace(/\\/g, "").toUpperCase())) return text.length - length;
  }
  return text.length;
}

export type MemoryRecallEvent = { requested: number; matched: number; total: number; outcome: "expanded" | "full" };

/** The memories one request is using. Starts with the selection and only ever grows. */
export class SelectedMemoryContext {
  private ids: Set<string>;
  private block: string;
  /** Earlier versions of the block that already-built prompts may still contain. */
  private readonly superseded: string[] = [];
  private recalls = 0;

  constructor(readonly inventory: MemoryInventory, ids: string[], private readonly onRecall?: (event: MemoryRecallEvent) => void) {
    this.ids = new Set(ids);
    this.block = formatSelectedMemory(inventory, this.ids);
  }

  /** Swap the full block for the selection. Null when it is not present exactly once. */
  static apply(persona: string, fullBlock: string, selectedBlock: string): string | null {
    const at = persona.indexOf(fullBlock);
    if (at < 0 || persona.indexOf(fullBlock, at + 1) >= 0) return null;
    return persona.slice(0, at) + selectedBlock + persona.slice(at + fullBlock.length);
  }

  get currentBlock(): string { return this.block; }

  /** Later calls (reviewers, fallbacks, helpers) see everything already recalled. */
  refresh(persona: string): string {
    return this.replace(persona, this.superseded, this.block);
  }

  /** Everything saved, for checks that judge an answer rather than write one. */
  complete(persona: string): string {
    return this.replace(persona, [...this.superseded, this.block], this.inventory.fullBlock);
  }

  private replace(persona: string, blocks: string[], replacement: string): string {
    for (const block of blocks) {
      const updated = SelectedMemoryContext.apply(persona, block, replacement);
      if (updated !== null) return updated;
    }
    return persona;
  }

  private expand(json: string) {
    const known = this.inventory.items;
    let requested: string[] = [], all = false;
    try {
      const value = JSON.parse(json) as { ids?: unknown; all?: unknown };
      requested = Array.isArray(value.ids) ? value.ids.filter((id): id is string => typeof id === "string" && Boolean(id.trim())) : [];
      all = value.all === true;
    } catch { all = true; }
    const matched = new Set<string>();
    let unresolved = false;
    for (const name of requested) {
      const wanted = name.trim().toLowerCase().replace(/\.\*$/, "");
      const hits = known.filter(item => item.id.toLowerCase() === wanted || item.entry.key.toLowerCase() === wanted ||
        `.${item.entry.key.toLowerCase()}.`.includes(`.${wanted}.`));
      if (hits.length) hits.forEach(item => matched.add(item.id)); else unresolved = true;
    }
    // A second request, or one that cannot be resolved exactly, gets everything.
    this.recalls += 1;
    const everything = all || unresolved || !matched.size || this.recalls > 1;
    this.ids = new Set(everything ? known.map(item => item.id) : [...this.ids, ...matched]);
    this.superseded.push(this.block);
    this.block = formatSelectedMemory(this.inventory, this.ids);
    this.onRecall?.({ requested: requested.length, matched: matched.size, total: known.length, outcome: everything ? "full" : "expanded" });
  }

  /** Recall stays available until everything is in the prompt, so it is always bounded. */
  private prepare(params: ChatGenerateParams): { params: ChatGenerateParams; offered: boolean } {
    const persona = this.refresh(params.persona);
    const offered = this.block !== this.inventory.fullBlock && persona.includes(this.block);
    return { offered, params: { ...params, persona: offered ? `${persona}\n\n${RECALL_INSTRUCTION}` : persona } };
  }

  /**
   * The same provider, able to ask for more memory before it answers. Callers
   * never see a recall line. By default text is handed over once it is known to
   * be an answer; `live` streams it, holding back only text that may be a recall.
   */
  wrap(provider: LlmProvider, live?: { onRestart: () => void }): LlmProvider {
    const wrapped = Object.create(provider) as LlmProvider;
    const complete = async (run: (prepared: ChatGenerateParams) => Promise<{ result: ProviderResponse; text: string }>,
      params: ChatGenerateParams): Promise<{ result: ProviderResponse; text: string }> => {
      for (;;) {
        const { offered, params: prepared } = this.prepare(params);
        const output = await run(prepared);
        const request = [output.result.text, output.text].map(text => recallRequest(text ?? "")).find(Boolean);
        if (offered && request) { this.expand(request.json); continue; }
        // With everything supplied, an answer may quote the marker; a bare control line is not an answer.
        if (request?.bare) throw new Error("The model returned a memory request instead of an answer.");
        return output;
      }
    };
    wrapped.generate = async params => (await complete(async prepared => {
      const result = await provider.generate(prepared);
      return { result, text: result.text };
    }, params)).result;
    if (provider.generateStream) {
      wrapped.generateStream = async (params: ChatGenerateParams, handlers: ProviderStreamHandlers) => {
        let sent = "";
        const { result, text } = await complete(async prepared => {
          if (sent) { sent = ""; live?.onRestart(); }
          let text = "";
          const result = await provider.generateStream!(prepared, { ...handlers, onTextDelta: async delta => {
            text += delta;
            const safe = live ? releasable(text) : 0;
            if (safe > sent.length) {
              const next = text.slice(sent.length, safe);
              sent += next;
              await handlers.onTextDelta?.(next);
            }
          } });
          return { result, text: text || result.text };
        }, params);
        if (text.length > sent.length && text.startsWith(sent)) await handlers.onTextDelta?.(text.slice(sent.length));
        return result.text ? result : { ...result, text };
      };
    }
    return wrapped;
  }
}
