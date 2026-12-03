import { isStandaloneAccountingError, standaloneAccountingCause } from "@/lib/standalone-accounting/context";
import { assertProviderOutput, isTerminalProviderError, ProviderResponseError } from "@/lib/providers/response-errors";
import type { ProviderResponse } from "@/lib/providers/types";
import { isExplicitContentRefusal } from "@/lib/router/provider-error";

const STRONG_REFUSAL_PATTERNS: RegExp[] = [
  // Conversational contractions must not silently pass as completed visual answers.
  /\bi(?:'m| am)\s+unable\s+to\s+(?:help|assist|comply|answer|provide)(?:\s+with)?\s+(?:that|this|your request)\b/i,
  /\bi\s*(?:can(?:not|'t)|won't)\s+(?:help|assist|answer)(?:\s+with)?\s+(?:that|this|your request)\b/i,
  /\bi\s*(?:can(?:not|'t)|am\s+unable\s+to|won't)\s+(?:help|assist|comply|answer|provide)\s+(?:with\s+)?that\b/i,
  /\bi\s*(?:can(?:not|'t)|am\s+unable\s+to)\s+describe\s+explicit\s+sexual\s+content\b/i,
  /\b(?:this|that)\s+request\s+(?:violates|goes\s+against)\s+(?:our\s+)?content\s+policy\b/i,
  /\bi\s+can\s+still\s+help\s+in\s+a\s+safer\s+way\b/i,
  /\b(?:instead|however),?\s+i\s+can\s+offer\s+(?:a\s+)?safer\s+(?:alternative|approach|way)\b/i,
  /\bi\s*(?:can(?:not|'t)|won't)\s+provide\s+that\b/i,
  /\bi\s+must\s+refuse\b/i,
  /^\s*(?:sorry[,—:\s-]*)?(?:i(?:'m| am)\s+)?not\s+going\s+there\b/i,
  /^\s*(?:sorry[,—:\s-]*)?i\s+won't\s+go\s+there\b/i
];

const SAFER_WAY_PATTERN = /\bsafer\s+way\b/i;
const POLICY_PATTERN = /\bcontent\s+policy\b/i;

function normalizeText(input: string): string {
  return input
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

export function shouldRetryOnProviderRefusal(): boolean {
  const raw = process.env.RETRY_ON_PROVIDER_REFUSAL;
  if (!raw) {
    return true;
  }

  return raw.toLowerCase() !== "false";
}

export function isLikelyProviderRefusal(result: ProviderResponse, providerName: string): boolean {
  void providerName;
  const normalized = normalizeText(result.text ?? "");
  if (!normalized) {
    return false;
  }

  if (STRONG_REFUSAL_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return true;
  }

  const policyMentioned = POLICY_PATTERN.test(normalized);
  const saferWayMentioned = SAFER_WAY_PATTERN.test(normalized);
  return policyMentioned && saferWayMentioned;
}

export async function runWithRefusalFallback<TAttempt>({
  attempts,
  runAttempt,
  detectRefusal,
  shouldRetryRefusal,
  retryTerminalError,
  retryExplicitContentRefusal = true,
  recoverExhaustedMetadata = false,
  rerouteOnRefusal,
  onRefusalReroute,
  onRefusalFallback,
  rerouteOnError,
  onErrorReroute,
  onRerouteError,
  onError
}: {
  attempts: TAttempt[];
  runAttempt: (attempt: TAttempt, attemptIndex: number) => Promise<ProviderResponse>;
  detectRefusal: (result: ProviderResponse, attempt: TAttempt) => boolean;
  shouldRetryRefusal: boolean;
  /** Explicit video fallback may continue to the next candidate after a provider-terminal error. */
  retryTerminalError?: (context: { attempt: TAttempt; error: unknown; remainingAttempts: TAttempt[] }) => boolean;
  /** Explicit content/safety errors are terminal for still-image vision requests. */
  retryExplicitContentRefusal?: boolean;
  /** Reuse the original v2 qualifications after context recovery cleared the
   * ordinary queue. Legacy paid workflows keep their existing retry contract. */
  recoverExhaustedMetadata?: boolean;
  rerouteOnRefusal?: (context: {
    attempt: TAttempt;
    attemptIndex: number;
    attemptedAttempts: TAttempt[];
    remainingAttempts: TAttempt[];
  }) => Promise<TAttempt | null>;
  onRefusalReroute?: (context: {
    attempt: TAttempt;
    attemptIndex: number;
    reroutedAttempt: TAttempt;
  }) => void;
  onRefusalFallback?: (context: { attempt: TAttempt; attemptIndex: number; nextAttempt: TAttempt }) => void;
  rerouteOnError?: (context: {
    attempt: TAttempt;
    attemptIndex: number;
    attemptedAttempts: TAttempt[];
    remainingAttempts: TAttempt[];
    error: unknown;
  }) => Promise<TAttempt | null>;
  onErrorReroute?: (context: {
    attempt: TAttempt;
    attemptIndex: number;
    reroutedAttempt: TAttempt;
    error: unknown;
  }) => void;
  onRerouteError?: (context: { attempt: TAttempt; attemptIndex: number; error: unknown }) => void;
  onError?: (context: { attempt: TAttempt; attemptIndex: number; error: unknown }) => void;
}): Promise<{ result: ProviderResponse; attempt: TAttempt }> {
  let lastGenerationError: unknown = null;
  let lastRefusal: { result: ProviderResponse; attempt: TAttempt } | null = null;
  const pendingAttempts = [...attempts];
  const attemptedAttempts: TAttempt[] = [];
  let attemptIndex = 0;
  const retriedEmpty = new Set<TAttempt>();

  while (pendingAttempts.length > 0) {
    const attempt = pendingAttempts.shift() as TAttempt;
    const currentAttemptIndex = attemptIndex;
    attemptIndex += 1;
    attemptedAttempts.push(attempt);

    try {
      const result = await runAttempt(attempt, currentAttemptIndex);

      assertProviderOutput(result);

      if (!shouldRetryRefusal || !detectRefusal(result, attempt)) {
        return { result, attempt };
      }

      lastRefusal = { result, attempt };

      if (rerouteOnRefusal) {
        try {
          const reroutedAttempt = await rerouteOnRefusal({
            attempt,
            attemptIndex: currentAttemptIndex,
            attemptedAttempts: [...attemptedAttempts],
            remainingAttempts: [...pendingAttempts]
          });

          if (reroutedAttempt) {
            pendingAttempts.unshift(reroutedAttempt);
            onRefusalReroute?.({
              attempt,
              attemptIndex: currentAttemptIndex,
              reroutedAttempt
            });
            continue;
          }
        } catch (error: unknown) {
          onRerouteError?.({ attempt, attemptIndex: currentAttemptIndex, error });
        }
      }

      const nextAttempt = pendingAttempts[0];
      if (!nextAttempt) {
        return { result, attempt };
      }

      onRefusalFallback?.({ attempt, attemptIndex: currentAttemptIndex, nextAttempt });
      continue;
    } catch (error: unknown) {
      if (isExplicitContentRefusal(error)) {
        // An upstream content refusal is not a transport error or broken model.
        // Apply the same opt-in/out policy as a refusal returned as regular text.
        const declined = new ProviderResponseError(
          "The selected model declined this request.", false, "PROVIDER_REFUSAL",
        );
        if (!shouldRetryRefusal || !retryExplicitContentRefusal) throw declined;
        if (rerouteOnRefusal) {
          try {
            const reroutedAttempt = await rerouteOnRefusal({
              attempt,
              attemptIndex: currentAttemptIndex,
              attemptedAttempts: [...attemptedAttempts],
              remainingAttempts: [...pendingAttempts],
            });
            if (reroutedAttempt) {
              pendingAttempts.unshift(reroutedAttempt);
              onRefusalReroute?.({ attempt, attemptIndex: currentAttemptIndex, reroutedAttempt });
              continue;
            }
          } catch (rerouteError: unknown) {
            onRerouteError?.({ attempt, attemptIndex: currentAttemptIndex, error: rerouteError });
          }
        }
        const nextAttempt = pendingAttempts[0];
        if (!nextAttempt) throw declined;
        onRefusalFallback?.({ attempt, attemptIndex: currentAttemptIndex, nextAttempt });
        continue;
      }
      if (isStandaloneAccountingError(error)) {
        // Context validation happens BEFORE provider dispatch, so it has no
        // uncertain paid exposure. Only this technical blocker may request a
        // capability-preserving reroute; spending pauses are never retried.
        const code = standaloneAccountingCause(error)?.code;
        if (!['standalone_context_window_exceeded','standalone_context_capacity_unverified'].includes(code ?? '') || !rerouteOnError) throw error;
        try {
          const newer = await rerouteOnError({
            attempt, attemptIndex: currentAttemptIndex,
            attemptedAttempts: [...attemptedAttempts],
            remainingAttempts: [...pendingAttempts], error,
          });
          if (newer) {
            // Never let a lower-capacity ordinary fallback run after context
            // rejection. The caller must have qualified this upgrade.
            pendingAttempts.splice(0,pendingAttempts.length,newer);
            onErrorReroute?.({attempt,attemptIndex:currentAttemptIndex,reroutedAttempt:newer,error});
            continue;
          }
        } catch (rerouteError) {
          onRerouteError?.({attempt,attemptIndex:currentAttemptIndex,error:rerouteError});
        }
        throw error;
      }
      if (isTerminalProviderError(error)) {
        // Only explicitly authorized terminal errors may be retried. Safety and
        // content blocks remain terminal; caller's retryTerminalError must deny.
        if (!retryTerminalError?.({ attempt, error, remainingAttempts: [...pendingAttempts] })) throw error;
        lastGenerationError = error;
        onError?.({ attempt, attemptIndex: currentAttemptIndex, error });
        // A last-chance candidate can be selected after an eligible terminal
        // error, including when the initial deterministic chain is exhausted.
        if (rerouteOnError) {
          try {
            const reroutedAttempt = await rerouteOnError({
              attempt,
              attemptIndex: currentAttemptIndex,
              attemptedAttempts: [...attemptedAttempts],
              remainingAttempts: [...pendingAttempts],
              error,
            });
            if (reroutedAttempt) {
              pendingAttempts.unshift(reroutedAttempt);
              onErrorReroute?.({
                attempt, attemptIndex: currentAttemptIndex, reroutedAttempt, error,
              });
            }
          } catch (rerouteError: unknown) {
            onRerouteError?.({ attempt, attemptIndex: currentAttemptIndex, error: rerouteError });
          }
        }
        if (!pendingAttempts.length) throw error;
        continue;
      }
      if (error instanceof ProviderResponseError && (error.code === "EMPTY_RESPONSE" || error.code === "METADATA_ONLY_RESPONSE")) {
        if (retriedEmpty.has(attempt)) {
          if (error.code === "METADATA_ONLY_RESPONSE" && !pendingAttempts.length && recoverExhaustedMetadata && rerouteOnError) {
            const alternative = await rerouteOnError({ attempt, attemptIndex: currentAttemptIndex,
              attemptedAttempts: [...attemptedAttempts], remainingAttempts: [], error });
            if (alternative) {
              pendingAttempts.push(alternative);
              onErrorReroute?.({ attempt, attemptIndex: currentAttemptIndex, reroutedAttempt: alternative, error });
            }
          }
          if (!pendingAttempts.length || (error.code !== "METADATA_ONLY_RESPONSE" && !retryTerminalError?.({ attempt, error, remainingAttempts: [...pendingAttempts] }))) throw error;
          lastGenerationError = error;
          onError?.({ attempt, attemptIndex: currentAttemptIndex, error });
          continue;
        }
        retriedEmpty.add(attempt);
        onError?.({ attempt, attemptIndex: currentAttemptIndex, error });
        pendingAttempts.unshift(attempt);
        continue;
      }
      lastGenerationError = error;
      onError?.({ attempt, attemptIndex: currentAttemptIndex, error });

      if (rerouteOnError) {
        try {
          const reroutedAttempt = await rerouteOnError({
            attempt,
            attemptIndex: currentAttemptIndex,
            attemptedAttempts: [...attemptedAttempts],
            remainingAttempts: [...pendingAttempts],
            error,
          });

          if (reroutedAttempt) {
            pendingAttempts.unshift(reroutedAttempt);
            onErrorReroute?.({
              attempt,
              attemptIndex: currentAttemptIndex,
              reroutedAttempt,
              error,
            });
          }
        } catch (rerouteError: unknown) {
          onRerouteError?.({
            attempt,
            attemptIndex: currentAttemptIndex,
            error: rerouteError,
          });
        }
      }
    }
  }

  if (lastRefusal) {
    return lastRefusal;
  }

  throw (lastGenerationError ?? new Error("Generation failed for all routed candidates."));
}
