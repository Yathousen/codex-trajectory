import { formatTokenCount } from "@codex-trajectory/shared/text";
import type { TokenUsage } from "@codex-trajectory/shared/types";

interface TokenUsageProps {
  usage: TokenUsage;
}

function uncachedInputTokens(usage: TokenUsage) {
  return Math.max(0, usage.inputTokens - usage.cachedInputTokens);
}

const INCREMENTAL_TOKEN_PARTS = [
  { key: "input", label: "Uncached input", shortLabel: "IN", value: uncachedInputTokens },
  { key: "output", label: "Output", shortLabel: "OUT", value: (usage: TokenUsage) => usage.outputTokens },
] as const;

export function TotalTokenUsage({ usage }: TokenUsageProps) {
  const uncachedTokens = uncachedInputTokens(usage);
  const description = [
    `uncached input ${formatTokenCount(uncachedTokens)}`,
    `output ${formatTokenCount(usage.outputTokens)}`,
    `current cache ${formatTokenCount(usage.cachedInputTokens)}`,
  ].join(", ");

  return (
    <span className="total-token-usage" aria-label={`Total token usage: ${description}`}>
      <span className="total-token-label">Tokens</span>
      <span className="total-token-part" data-token-kind="input">
        <b>Input</b> {formatTokenCount(uncachedTokens)}
      </span>
      <span className="total-token-part" data-token-kind="output">
        <i aria-hidden="true">/</i>
        <b>Output</b> {formatTokenCount(usage.outputTokens)}
      </span>
      <span className="total-token-part" data-token-kind="cache">
        <i aria-hidden="true">/</i>
        <b>Current Cache</b> {formatTokenCount(usage.cachedInputTokens)}
      </span>
    </span>
  );
}

export function IncrementalTokenUsageBadges({ usage }: TokenUsageProps) {
  const description = [
    `incremental uncached input ${formatTokenCount(uncachedInputTokens(usage))}`,
    `incremental output ${formatTokenCount(usage.outputTokens)}`,
  ].join(", ");

  return (
    <span className="token-usage-badges" aria-label={description}>
      {INCREMENTAL_TOKEN_PARTS.map(part => (
        <span
          className="token-usage-badge"
          data-token-kind={part.key}
          key={part.key}
          title={`Incremental ${part.label.toLowerCase()} tokens`}
        >
          <b>{part.shortLabel}</b>
          <span>+{formatTokenCount(part.value(usage))}</span>
        </span>
      ))}
    </span>
  );
}
