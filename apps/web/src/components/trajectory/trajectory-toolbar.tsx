"use client";

import { formatBytes } from "@codex-trajectory/shared/text";
import type { SourceMetadata, TokenUsageSummary } from "@codex-trajectory/shared/types";
import { TotalTokenUsage } from "./token-usage";

interface TrajectoryToolbarProps {
  actualDuration: boolean;
  actualTime: boolean;
  allTurnsCollapsed: boolean;
  assistantsCollapsed: boolean;
  query: string;
  source: SourceMetadata | null;
  eventCount: number;
  bytesRead: number;
  tokenUsage: TokenUsageSummary | null;
  onActualDurationChange: (value: boolean) => void;
  onActualTimeChange: (value: boolean) => void;
  onToggleTurns: () => void;
  onToggleAssistants: () => void;
  onQueryChange: (value: string) => void;
}

export function TrajectoryToolbar({
  actualDuration,
  actualTime,
  allTurnsCollapsed,
  assistantsCollapsed,
  query,
  source,
  eventCount,
  bytesRead,
  tokenUsage,
  onActualDurationChange,
  onActualTimeChange,
  onToggleTurns,
  onToggleAssistants,
  onQueryChange,
}: TrajectoryToolbarProps) {
  return (
    <header className="trajectory-toolbar">
      <div className="toolbar-actions">
        <button type="button" className="toolbar-toggle" aria-pressed={actualDuration} onClick={() => onActualDurationChange(!actualDuration)}>
          <span aria-hidden="true">◷</span> Duration
        </button>
        <button type="button" className="toolbar-toggle" aria-pressed={actualTime} onClick={() => onActualTimeChange(!actualTime)}>
          <span aria-hidden="true">⌁</span> Time
        </button>
        <button type="button" className="toolbar-toggle" aria-pressed={allTurnsCollapsed} onClick={onToggleTurns}>
          <span aria-hidden="true">{allTurnsCollapsed ? "⊞" : "⊟"}</span> Turns
        </button>
        <button type="button" className="toolbar-toggle" aria-pressed={assistantsCollapsed} onClick={onToggleAssistants}>
          <span aria-hidden="true">{assistantsCollapsed ? "⊞" : "⊟"}</span> Assistants
        </button>
      </div>

      <div className="source-summary" title={source?.name}>
        <span className="source-dot" />
        {source ? <span className="source-name">{source.name}</span> : null}
        <span>{eventCount.toLocaleString()} loaded</span>
        {source ? <span>· {formatBytes(bytesRead)} / {formatBytes(source.initialSize)}</span> : null}
        {tokenUsage ? <TotalTokenUsage usage={tokenUsage} /> : null}
      </div>

      <label className="trajectory-search">
        <span aria-hidden="true">⌕</span>
        <input
          type="search"
          value={query}
          placeholder="Search loaded records"
          aria-label="Search loaded records"
          onChange={event => onQueryChange(event.target.value)}
        />
      </label>
    </header>
  );
}
