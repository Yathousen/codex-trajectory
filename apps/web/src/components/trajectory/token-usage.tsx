import { formatTokenCount } from "@codex-trajectory/shared/text";
import type { TokenUsage, TokenUsageSummary } from "@codex-trajectory/shared/types";

interface IncrementalTokenUsageProps {
  usage: TokenUsage;
}

interface TotalTokenUsageProps {
  usage: TokenUsageSummary;
}

function uncachedInputTokens(usage: TokenUsage) {
  return Math.max(0, usage.inputTokens - usage.cachedInputTokens);
}

const INCREMENTAL_TOKEN_PARTS = [
  { key: "input", label: "Uncached input", shortLabel: "IN", value: uncachedInputTokens },
  { key: "output", label: "Output", shortLabel: "OUT", value: (usage: TokenUsage) => usage.outputTokens },
] as const;

export function TotalTokenUsage({ usage }: TotalTokenUsageProps) {
  const uncachedTokens = uncachedInputTokens(usage.total);
  const description = [
    `uncached input ${formatTokenCount(uncachedTokens)}`,
    `output ${formatTokenCount(usage.total.outputTokens)}`,
    usage.currentCachedInputTokens === null
      ? null
      : `current cache ${formatTokenCount(usage.currentCachedInputTokens)}`,
  ].filter(part => part !== null).join(", ");

  return (
    <span className="total-token-usage" aria-label={`Total token usage: ${description}`}>
      <span className="total-token-label">Tokens</span>
      <span className="total-token-part" data-token-kind="input">
        <b>Input</b> {formatTokenCount(uncachedTokens)}
      </span>
      <span className="total-token-part" data-token-kind="output">
        <i aria-hidden="true">/</i>
        <b>Output</b> {formatTokenCount(usage.total.outputTokens)}
      </span>
      {usage.currentCachedInputTokens === null ? null : (
        <span className="total-token-part" data-token-kind="cache">
          <i aria-hidden="true">/</i>
          <b>Current Cache</b> {formatTokenCount(usage.currentCachedInputTokens)}
        </span>
      )}
    </span>
  );
}

export function IncrementalTokenUsageBadges({ usage }: IncrementalTokenUsageProps) {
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
