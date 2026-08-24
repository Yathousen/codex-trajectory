import { asObject, numberValue } from "./text";
import type { TokenUsage, TokenUsageSummary, TrajectoryEvent } from "./types";

export function readTokenUsage(value: unknown): TokenUsage | null {
  const usage = asObject(value);
  const inputTokens = numberValue(usage.input_tokens);
  const cachedInputTokens = numberValue(usage.cached_input_tokens);
  const outputTokens = numberValue(usage.output_tokens);

  if (inputTokens === null && cachedInputTokens === null && outputTokens === null) return null;

  return {
    inputTokens: inputTokens ?? 0,
    cachedInputTokens: cachedInputTokens ?? 0,
    outputTokens: outputTokens ?? 0,
  };
}

export function latestTokenUsageSummary(events: readonly TrajectoryEvent[]): TokenUsageSummary | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (!event?.totalTokenUsage) continue;
    return {
      total: event.totalTokenUsage,
      currentCachedInputTokens: event.incrementalTokenUsage?.cachedInputTokens ?? null,
    };
  }
  return null;
}
