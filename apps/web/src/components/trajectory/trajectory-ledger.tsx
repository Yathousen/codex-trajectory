"use client";

import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { DisplayTrajectoryEvent, TrajectoryTurn } from "@codex-trajectory/shared/types";
import { IncrementalTokenUsageBadges } from "./token-usage";

type LedgerRow =
  | { key: string; type: "load" }
  | { key: string; type: "turn"; turn: TrajectoryTurn; visibleCount: number; collapsed: boolean }
  | { key: string; type: "summary"; turn: TrajectoryTurn; text: string }
  | { key: string; type: "event"; event: DisplayTrajectoryEvent; index: number };

interface TrajectoryLedgerProps {
  turns: readonly TrajectoryTurn[];
  allEvents: readonly DisplayTrajectoryEvent[];
  query: string;
  collapsedTurns: ReadonlySet<string>;
  assistantsCollapsed: boolean;
  selectedId: string | null;
  focusEventId: string | null;
  loadingInitial: boolean;
  loadingOlder: boolean;
  hasOlder: boolean;
  onLoadOlder: () => Promise<boolean>;
  onToggleTurn: (key: string) => void;
  onSelect: (event: DisplayTrajectoryEvent) => void;
}

function buildRows(
  turns: readonly TrajectoryTurn[],
  allEvents: readonly DisplayTrajectoryEvent[],
  query: string,
  collapsedTurns: ReadonlySet<string>,
  assistantsCollapsed: boolean,
  hasOlder: boolean,
): LedgerRow[] {
  const rows: LedgerRow[] = hasOlder ? [{ key: "load-older", type: "load" }] : [];
  const normalizedQuery = query.trim().toLowerCase();
  const eventIndexes = new Map(allEvents.map((event, index) => [event.id, index + 1]));

  for (const turn of turns) {
    const visibleEvents = turn.events.filter(event => {
      if (assistantsCollapsed && event.kind === "assistant" && event.label === "THINKING") return false;
      return !normalizedQuery || event.searchText.includes(normalizedQuery);
    });
    if (!visibleEvents.length && normalizedQuery) continue;

    const collapsed = collapsedTurns.has(turn.key);
    rows.push({ key: `turn-${turn.key}`, type: "turn", turn, visibleCount: visibleEvents.length, collapsed });
    if (collapsed) {
      rows.push({
        key: `summary-${turn.key}`,
        type: "summary",
        turn,
        text: `${turn.events.length.toLocaleString()} records · ${turn.events.filter(event => event.kind === "tool" || event.kind === "subtool").length.toLocaleString()} tool events`,
      });
      continue;
    }
    for (const event of visibleEvents) {
      rows.push({ key: event.id, type: "event", event, index: eventIndexes.get(event.id) ?? 0 });
    }
  }
  return rows;
}

export function TrajectoryLedger({
  turns,
  allEvents,
  query,
  collapsedTurns,
  assistantsCollapsed,
  selectedId,
  focusEventId,
  loadingInitial,
  loadingOlder,
  hasOlder,
  onLoadOlder,
  onToggleTurn,
  onSelect,
}: TrajectoryLedgerProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const positionedRef = useRef(false);
  const loadingFromScrollRef = useRef(false);
  const followTailRef = useRef(true);
  const previousLastEventIdRef = useRef<string | null>(null);
  const rows = useMemo(
    () => buildRows(turns, allEvents, query, collapsedTurns, assistantsCollapsed, hasOlder),
    [allEvents, assistantsCollapsed, collapsedTurns, hasOlder, query, turns],
  );
  // TanStack Virtual returns stateful callbacks that React Compiler must not memoize.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: index => rows[index]?.type === "turn" || rows[index]?.type === "summary" ? 24 : 30,
    getItemKey: index => rows[index]?.key ?? index,
    overscan: 12,
  });

  useLayoutEffect(() => {
    if (positionedRef.current || rows.length === 0 || loadingInitial) return;
    positionedRef.current = true;
    virtualizer.scrollToIndex(rows.length - 1, { align: "end" });
  }, [loadingInitial, rows.length, virtualizer]);

  useEffect(() => {
    if (!focusEventId) return;
    const index = rows.findIndex(row => row.type === "event" && row.event.id === focusEventId);
    if (index >= 0) virtualizer.scrollToIndex(index, { align: "center" });
  }, [focusEventId, rows, virtualizer]);

  useEffect(() => {
    const lastEventId = allEvents.at(-1)?.id ?? null;
    const appended = previousLastEventIdRef.current !== null
      && previousLastEventIdRef.current !== lastEventId;
    previousLastEventIdRef.current = lastEventId;
    if (!appended || !followTailRef.current || !rows.length) return;
    requestAnimationFrame(() => virtualizer.scrollToIndex(rows.length - 1, { align: "end" }));
  }, [allEvents, rows.length, virtualizer]);

  async function loadEarlierPreservingPosition() {
    const element = scrollRef.current;
    if (!element || loadingOlder) return;
    const previousHeight = element.scrollHeight;
    const previousTop = element.scrollTop;
    const loaded = await onLoadOlder();
    if (!loaded) return;
    requestAnimationFrame(() => {
      const current = scrollRef.current;
      if (current) current.scrollTop = previousTop + current.scrollHeight - previousHeight;
    });
  }

  function handleScroll() {
    const element = scrollRef.current;
    if (!element) return;
    followTailRef.current = element.scrollHeight - element.clientHeight - element.scrollTop <= 2;
    if (element.scrollTop > 48 || !hasOlder || loadingOlder || loadingFromScrollRef.current) return;
    loadingFromScrollRef.current = true;
    void loadEarlierPreservingPosition().finally(() => {
      loadingFromScrollRef.current = false;
    });
  }

  return (
    <section className="ledger-pane" aria-label="Codex trajectory event ledger">
      <div ref={scrollRef} className="ledger-scroll" onScroll={handleScroll}>
        <div className="ledger-header" role="row">
          <span role="columnheader">#</span><span role="columnheader">Event</span><span role="columnheader">Content</span>
        </div>

        {loadingInitial ? <div className="ledger-status"><span className="loading-spinner" />Reading the current tail…</div> : null}
        {!loadingInitial && rows.length === 0 ? <div className="ledger-empty">No loaded records match this search.</div> : null}

        <div className="virtual-ledger" style={{ height: virtualizer.getTotalSize() }} role="rowgroup">
          {virtualizer.getVirtualItems().map(item => {
            const row = rows[item.index];
            if (!row) return null;
            const style = { height: item.size, transform: `translateY(${item.start}px)` };

            if (row.type === "load") {
              return (
                <div key={row.key} className="virtual-row history-load-row" style={style}>
                  <button type="button" disabled={loadingOlder} onClick={() => void loadEarlierPreservingPosition()}>
                    {loadingOlder ? <><span className="loading-spinner" />Loading earlier records…</> : "Load earlier records"}
                  </button>
                </div>
              );
            }

            if (row.type === "turn") {
              const stepCount = Math.max(0, ...row.turn.events.map(event => event.step));
              return (
                <button
                  type="button"
                  key={row.key}
                  className="virtual-row turn-row"
                  style={style}
                  aria-expanded={!row.collapsed}
                  onClick={() => onToggleTurn(row.turn.key)}
                >
                  <span>{row.collapsed ? "▸" : "▾"}</span>
                  <strong>{row.turn.title}</strong>
                  <span>{row.visibleCount.toLocaleString()} records{stepCount ? ` · ${stepCount} steps` : ""}</span>
                </button>
              );
            }

            if (row.type === "summary") {
              return <div key={row.key} className="virtual-row collapsed-summary" style={style}>{row.text}</div>;
            }

            const event = row.event;
            return (
              <div
                key={row.key}
                role="row"
                tabIndex={0}
                className="virtual-row ledger-event-row"
                data-kind={event.kind}
                data-selected={event.id === selectedId}
                data-error={event.parseError || event.label === "ERROR"}
                style={style}
                onClick={() => onSelect(event)}
                onKeyDown={keyboardEvent => {
                  if (keyboardEvent.key === "Enter" || keyboardEvent.key === " ") {
                    keyboardEvent.preventDefault();
                    onSelect(event);
                  }
                }}
              >
                <span className="ledger-index" role="cell"><i className="turn-rail" />{String(row.index).padStart(3, "0")}</span>
                <span className="ledger-event" role="cell">
                  {event.step > 0 ? <i className="step-marker" title={`Step ${event.step}`}>{event.step}</i> : null}
                  <span className={`kind-tag ${event.kind}`}>{event.label}</span>
                </span>
                <span className="ledger-content" role="cell">
                  <strong>{event.title}</strong>
                  <span className="ledger-preview">{event.preview}</span>
                  {event.incrementalTokenUsage ? <IncrementalTokenUsageBadges usage={event.incrementalTokenUsage} /> : null}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
