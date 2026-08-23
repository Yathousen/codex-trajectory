import { asObject, numberValue } from "./text";
import type { TokenUsage, TrajectoryEvent } from "./types";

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

export function latestTotalTokenUsage(events: readonly TrajectoryEvent[]): TokenUsage | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const usage = events[index]?.totalTokenUsage;
    if (usage) return usage;
  }
  return null;
}
