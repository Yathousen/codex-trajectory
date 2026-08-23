"use client";

import { useMemo } from "react";
import { formatDuration, formatTimestamp } from "@codex-trajectory/shared/text";
import type { DisplayTrajectoryEvent, EventLink } from "@codex-trajectory/shared/types";

const MAX_SPANS = 800;

interface TimelineSpan {
  event: DisplayTrajectoryEvent;
  left: number;
  width: number;
  durationMs: number | null;
}

interface TrajectoryOverviewProps {
  events: readonly DisplayTrajectoryEvent[];
  links: ReadonlyMap<string, EventLink>;
  actualDuration: boolean;
  actualTime: boolean;
  selectedId: string | null;
  query: string;
  hasOlder: boolean;
  loadingOlder: boolean;
  onLoadOlder: () => Promise<boolean>;
  onSelect: (event: DisplayTrajectoryEvent) => void;
}

function sampledEvents(events: readonly DisplayTrajectoryEvent[]): DisplayTrajectoryEvent[] {
  if (events.length <= MAX_SPANS) return [...events];
  return Array.from({ length: MAX_SPANS }, (_, index) => {
    const sourceIndex = Math.round((index * (events.length - 1)) / (MAX_SPANS - 1));
    return events[sourceIndex] as DisplayTrajectoryEvent;
  });
}

function buildSpans(
  events: readonly DisplayTrajectoryEvent[],
  links: ReadonlyMap<string, EventLink>,
  actualDuration: boolean,
  actualTime: boolean,
): TimelineSpan[] {
  const sampled = sampledEvents(events);
  if (!sampled.length) return [];
  const durations = sampled.map(event => Math.max(1, links.get(event.id)?.durationMs ?? event.explicitDurationMs ?? 1));

  if (!actualTime && actualDuration) {
    const total = durations.reduce((sum, duration) => sum + duration, 0);
    let cursor = 0;
    return sampled.map((event, index) => {
      const duration = durations[index] ?? 1;
      const left = (cursor / total) * 100;
      cursor += duration;
      return { event, left, width: Math.max(0.18, (duration / total) * 100), durationMs: links.get(event.id)?.durationMs ?? null };
    });
  }

  if (actualTime) {
    const validTimes = sampled.map(event => event.timeMs).filter((time): time is number => time !== null);
    const start = validTimes.length ? Math.min(...validTimes) : 0;
    const end = validTimes.length
      ? Math.max(...sampled.map((event, index) => (event.timeMs ?? start) + (actualDuration ? (durations[index] ?? 1) : 1)))
      : sampled.length;
    const domain = Math.max(1, end - start);
    return sampled.map((event, index) => ({
      event,
      left: (((event.timeMs ?? start) - start) / domain) * 100,
      width: actualDuration ? Math.max(0.18, ((durations[index] ?? 1) / domain) * 100) : Math.max(0.18, 72 / sampled.length),
      durationMs: links.get(event.id)?.durationMs ?? null,
    }));
  }

  return sampled.map((event, index) => ({
    event,
    left: (index / sampled.length) * 100,
    width: Math.max(0.18, 72 / sampled.length),
    durationMs: links.get(event.id)?.durationMs ?? null,
  }));
}

export function TrajectoryOverview({
  events,
  links,
  actualDuration,
  actualTime,
  selectedId,
  query,
  hasOlder,
  loadingOlder,
  onLoadOlder,
  onSelect,
}: TrajectoryOverviewProps) {
  const spans = useMemo(
    () => buildSpans(events, links, actualDuration, actualTime),
    [actualDuration, actualTime, events, links],
  );
  const normalizedQuery = query.trim().toLowerCase();

  return (
    <section className="timeline-overview" aria-label="Loaded trajectory timing overview">
      <div className="timeline-labels"><span>User</span><span>Assistant</span><span>Tools</span></div>
      <div className="timeline-track">
        {hasOlder ? (
          <button
            type="button"
            className="earlier-history"
            aria-label="Load earlier Codex records"
            disabled={loadingOlder}
            onClick={() => void onLoadOlder()}
          >{loadingOlder ? "…" : "⋯"}</button>
        ) : null}
        <div className="timeline-lanes">
          {spans.map(span => {
            const matches = !normalizedQuery || span.event.searchText.includes(normalizedQuery);
            return (
              <button
                type="button"
                key={span.event.id}
                className={`timeline-span ${span.event.lane}`}
                data-selected={span.event.id === selectedId}
                data-search-match={matches}
                style={{ left: `${span.left}%`, width: `${span.width}%` }}
                title={`${span.event.label} · ${formatTimestamp(span.event.timestamp)} · ${formatDuration(span.durationMs)}`}
                aria-label={`${span.event.label}: ${span.event.title}`}
                onClick={() => onSelect(span.event)}
              />
            );
          })}
        </div>
      </div>
    </section>
  );
}
