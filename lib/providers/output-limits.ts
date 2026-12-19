/**
 * Default output allowance for every answering and control-plane model call.
 * A request may never exceed the model's own published maximum output.
 */
export const DEFAULT_OUTPUT_TOKENS = 16_384;

export function boundedOutputTokens(modelMaximum?: number | null): number {
  return Number.isSafeInteger(modelMaximum) && Number(modelMaximum) > 0
    ? Math.min(DEFAULT_OUTPUT_TOKENS, Number(modelMaximum))
    : DEFAULT_OUTPUT_TOKENS;
}
