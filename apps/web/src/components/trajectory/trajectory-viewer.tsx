"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useCodexTrajectory } from "@/hooks/use-codex-trajectory";
import {
  buildEventLinks,
  deriveDisplayEvents,
  groupTrajectoryTurns,
} from "@codex-trajectory/shared/trajectory-model";
import { latestTokenUsageSummary } from "@codex-trajectory/shared/token-usage";
import type { DisplayTrajectoryEvent } from "@codex-trajectory/shared/types";
import { TrajectoryInspector } from "./trajectory-inspector";
import { TrajectoryLedger } from "./trajectory-ledger";
import { TrajectoryOverview } from "./trajectory-overview";
import { TrajectoryToolbar } from "./trajectory-toolbar";

interface TrajectoryViewerProps {
  browserCapability: string;
}

export function TrajectoryViewer({ browserCapability }: TrajectoryViewerProps) {
  const { source, events, loadingInitial, loadingOlder, hasOlder, bytesRead, error, loadOlder, retry } = useCodexTrajectory(browserCapability);
  const [actualDuration, setActualDuration] = useState(true);
  const [actualTime, setActualTime] = useState(false);
  const [query, setQuery] = useState("");
  const [assistantsCollapsed, setAssistantsCollapsed] = useState(false);
  const [collapsedTurns, setCollapsedTurns] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focusEventId, setFocusEventId] = useState<string | null>(null);
  const initialSelectionRef = useRef(false);

  const displayEvents = useMemo(() => deriveDisplayEvents(events), [events]);
  const turns = useMemo(() => groupTrajectoryTurns(displayEvents), [displayEvents]);
  const links = useMemo(() => buildEventLinks(events), [events]);
  const tokenUsage = useMemo(() => latestTokenUsageSummary(events), [events]);
  const selectedEvent = useMemo(
    () => displayEvents.find(event => event.id === selectedId) ?? null,
    [displayEvents, selectedId],
  );
  const selectedLink = selectedEvent ? links.get(selectedEvent.id) ?? null : null;
  const collapsibleTurnKeys = useMemo(
    () => turns.filter(turn => turn.events.length > 1).map(turn => turn.key),
    [turns],
  );
  const allTurnsCollapsed = collapsibleTurnKeys.length > 0
    && collapsibleTurnKeys.every(key => collapsedTurns.has(key));

  useEffect(() => {
    if (!displayEvents.length) {
      initialSelectionRef.current = false;
      return;
    }
    if (initialSelectionRef.current) return;
    initialSelectionRef.current = true;
    setSelectedId(displayEvents.at(-1)?.id ?? null);
  }, [displayEvents]);

  function selectFromTimeline(event: DisplayTrajectoryEvent) {
    setSelectedId(event.id);
    setFocusEventId(event.id);
  }

  function selectFromLedger(event: DisplayTrajectoryEvent) {
    setSelectedId(event.id);
    setFocusEventId(null);
  }

  function toggleTurn(key: string) {
    setCollapsedTurns(current => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleAllTurns() {
    setCollapsedTurns(current => {
      const next = new Set(current);
      if (allTurnsCollapsed) collapsibleTurnKeys.forEach(key => next.delete(key));
      else collapsibleTurnKeys.forEach(key => next.add(key));
      return next;
    });
  }

  return (
    <main className="trajectory-shell">
      <TrajectoryToolbar
        actualDuration={actualDuration}
        actualTime={actualTime}
        allTurnsCollapsed={allTurnsCollapsed}
        assistantsCollapsed={assistantsCollapsed}
        query={query}
        source={source}
        eventCount={displayEvents.length}
        bytesRead={bytesRead}
        tokenUsage={tokenUsage}
        onActualDurationChange={setActualDuration}
        onActualTimeChange={setActualTime}
        onToggleTurns={toggleAllTurns}
        onToggleAssistants={() => setAssistantsCollapsed(value => !value)}
        onQueryChange={setQuery}
      />

      <TrajectoryOverview
        events={displayEvents}
        links={links}
        actualDuration={actualDuration}
        actualTime={actualTime}
        selectedId={selectedId}
        query={query}
        hasOlder={hasOlder}
        loadingOlder={loadingOlder}
        onLoadOlder={loadOlder}
        onSelect={selectFromTimeline}
      />

      <section className="trajectory-workspace">
        {error ? (
          <div className="source-error">
            <strong>Unable to read the Codex rollout</strong>
            <span>{error}</span>
            <button type="button" onClick={retry}>Retry connection</button>
          </div>
        ) : (
          <TrajectoryLedger
            turns={turns}
            allEvents={displayEvents}
            query={query}
            collapsedTurns={collapsedTurns}
            assistantsCollapsed={assistantsCollapsed}
            selectedId={selectedId}
            focusEventId={focusEventId}
            loadingInitial={loadingInitial}
            loadingOlder={loadingOlder}
            hasOlder={hasOlder}
            onLoadOlder={loadOlder}
            onToggleTurn={toggleTurn}
            onSelect={selectFromLedger}
          />
        )}

        <TrajectoryInspector
          key={`${source?.endpoint ?? "none"}:${selectedEvent?.id ?? "none"}:${selectedEvent?.ref.end ?? "none"}:${selectedLink?.outputRef?.end ?? "none"}`}
          browserCapability={browserCapability}
          endpoint={source?.endpoint ?? null}
          event={selectedEvent}
          link={selectedLink}
          onClose={() => setSelectedId(null)}
        />
      </section>
    </main>
  );
}
