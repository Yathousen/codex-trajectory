"use client";

import { useEffect, useMemo, useState } from "react";
import { fetchRecord } from "@codex-trajectory/shared/range-reader";
import {
  asObject,
  cleanErrorMessage,
  displayJson,
  formatBytes,
  formatDuration,
  formatTimestamp,
  schemaSummary,
} from "@codex-trajectory/shared/text";
import type {
  DisplayTrajectoryEvent,
  EventLink,
  InspectorTab,
  RawCodexRecord,
} from "@codex-trajectory/shared/types";

const DETAIL_LIMIT = 180_000;
const TABS: readonly InspectorTab[] = ["summary", "input", "output", "schema", "usage", "timing", "raw"];

interface TrajectoryInspectorProps {
  browserCapability: string;
  endpoint: string | null;
  event: DisplayTrajectoryEvent | null;
  link: EventLink | null;
  onClose: () => void;
}

function limitedText(value: unknown): string {
  return displayJson(value, DETAIL_LIMIT);
}

function inputValue(record: RawCodexRecord | null): unknown {
  const payload = asObject(record?.payload);
  return payload.arguments ?? payload.input ?? payload.content ?? payload.message ?? "No input is attached to this record.";
}

function outputValue(record: RawCodexRecord | null, linkedOutput: RawCodexRecord | null): unknown {
  const linkedPayload = asObject(linkedOutput?.payload);
  if (linkedOutput) return linkedPayload.output ?? linkedPayload.result ?? linkedPayload;
  const payload = asObject(record?.payload);
  return payload.output ?? payload.result ?? "No output is attached to this record.";
}

export function TrajectoryInspector({ browserCapability, endpoint, event, link, onClose }: TrajectoryInspectorProps) {
  const [tab, setTab] = useState<InspectorTab>("summary");
  const [record, setRecord] = useState<RawCodexRecord | null>(null);
  const [linkedOutput, setLinkedOutput] = useState<RawCodexRecord | null>(null);
  const [loading, setLoading] = useState(Boolean(endpoint && event));
  const [error, setError] = useState<string | null>(null);
  const eventStart = event?.ref.start;
  const eventEnd = event?.ref.end;
  const outputStart = link?.outputRef?.start;
  const outputEnd = link?.outputRef?.end;

  useEffect(() => {
    if (!endpoint || eventStart === undefined || eventEnd === undefined) return;
    let cancelled = false;

    Promise.all([
      fetchRecord(browserCapability, endpoint, { start: eventStart, end: eventEnd }),
      outputStart !== undefined && outputEnd !== undefined
        ? fetchRecord(browserCapability, endpoint, { start: outputStart, end: outputEnd })
        : Promise.resolve(null),
    ]).then(([nextRecord, nextOutput]) => {
      if (cancelled) return;
      setRecord(nextRecord);
      setLinkedOutput(nextOutput);
    }).catch(cause => {
      if (!cancelled) setError(cleanErrorMessage(cause));
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });

    return () => { cancelled = true; };
  }, [browserCapability, endpoint, eventEnd, eventStart, outputEnd, outputStart]);

  const detail = useMemo(() => {
    if (!event) return null;
    const payload = asObject(record?.payload);
    switch (tab) {
      case "input": return { title: "Input", value: inputValue(record) };
      case "output": return { title: "Output", value: outputValue(record, linkedOutput) };
      case "schema": return { title: "Schema", value: { record: schemaSummary(record), payload: schemaSummary(payload) } };
      case "usage": return { title: "Token usage", value: payload.usage ?? payload.info ?? payload.token_usage ?? "No token usage is attached to this record." };
      case "timing": return {
        title: "Timing",
        value: {
          timestamp: event.timestamp,
          localTime: event.timestamp ? new Date(event.timestamp).toLocaleString() : null,
          duration: link?.durationMs ?? event.explicitDurationMs,
          byteRange: [event.ref.start, event.ref.end],
          recordBytes: event.ref.end - event.ref.start,
        },
      };
      case "raw": return { title: "Raw record", value: record };
      default: return null;
    }
  }, [event, link?.durationMs, linkedOutput, record, tab]);

  return (
    <aside className="detail-pane" data-open={Boolean(event)} aria-label="Trajectory record inspector">
      <header className="detail-header">
        <strong className={event ? `detail-kind ${event.kind}` : "detail-kind"}>{event?.label ?? "RECORD"}</strong>
        <span>{event ? `${event.title} · ${formatTimestamp(event.timestamp)}` : "Select a ledger record"}</span>
        {event ? <button type="button" className="detail-close" onClick={onClose} aria-label="Close inspector">×</button> : null}
      </header>
      <nav className="detail-tabs" aria-label="Record detail views">
        {TABS.map(item => (
          <button key={item} type="button" className={tab === item ? "active" : ""} disabled={!event} onClick={() => setTab(item)}>
            {item[0]?.toUpperCase()}{item.slice(1)}
          </button>
        ))}
      </nav>
      <div className="detail-body">
        {!event ? <div className="detail-empty">Choose a User, Assistant, Tool, or system record from the ledger.</div> : null}
        {loading ? <div className="detail-loading"><span className="loading-spinner" />Reading the selected byte range…</div> : null}
        {error ? <div className="detail-error">Unable to read this record: {error}</div> : null}
        {event && !loading && !error && tab === "summary" ? (
          <>
            <dl className="overview-list">
              <div><dt>Hierarchy</dt><dd>{event.kind} › {event.subtype}</dd></div>
              <div><dt>Status</dt><dd>{linkedOutput ? "Completed" : event.status ?? (event.isCall ? "No linked output" : "Recorded")}</dd></div>
              <div><dt>Turn / step</dt><dd>{`${event.turnNumber ?? "Between"} / ${event.step}`}</dd></div>
              <div><dt>Duration</dt><dd>{formatDuration(link?.durationMs ?? event.explicitDurationMs)}</dd></div>
              <div><dt>Record size</dt><dd>{formatBytes(event.ref.end - event.ref.start)}</dd></div>
            </dl>
            <section className="detail-section"><h2>Content</h2><pre>{limitedText(asObject(record?.payload))}</pre></section>
          </>
        ) : null}
        {event && !loading && !error && detail ? (
          <section className="detail-section"><h2>{detail.title}</h2><pre>{limitedText(detail.value)}</pre></section>
        ) : null}
      </div>
    </aside>
  );
}
