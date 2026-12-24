// Normalize only values supplied by the runner. Provider accounting of cached
// input differs, so never invent a total cost from a model alias.
export function usage(raw, cost) {
  const fields = {
    input: raw?.input_tokens ?? raw?.inputTokens,
    output: raw?.output_tokens ?? raw?.outputTokens,
    cached: raw?.cache_read_input_tokens ?? raw?.cached_input_tokens ?? raw?.cachedInputTokens,
    cacheWrite: raw?.cache_creation_input_tokens,
    reasoning: raw?.reasoningOutputTokens,
    usd: cost
  };
  const valid = Object.entries(fields).filter(([, value]) => Number.isFinite(value) && value >= 0);
  return valid.length ? Object.fromEntries(valid) : undefined;
}
