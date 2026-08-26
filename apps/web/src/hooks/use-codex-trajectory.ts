"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  chronologicalOlderPage,
  CodexRangeReader,
  DEFAULT_PAGE_SIZE,
  fetchSourceMetadata,
  SOURCE_ENDPOINT,
} from "@codex-trajectory/shared/range-reader";
import { mergeTrajectoryEventWindow } from "@codex-trajectory/shared/trajectory-model";
import type { SourceMetadata, TrajectoryEvent } from "@codex-trajectory/shared/types";

const LIVE_POLL_INTERVAL_MS = 2_000;

interface CodexTrajectoryState {
  source: SourceMetadata | null;
  events: TrajectoryEvent[];
  loadingInitial: boolean;
  loadingOlder: boolean;
  hasOlder: boolean;
  bytesRead: number;
  error: string | null;
  loadOlder: () => Promise<boolean>;
  retry: () => void;
}

export function useCodexTrajectory(browserCapability: string): CodexTrajectoryState {
  const readerRef = useRef<CodexRangeReader | null>(null);
  const loadingOlderRef = useRef(false);
  const mountedRef = useRef(true);
  const [source, setSource] = useState<SourceMetadata | null>(null);
  const [events, setEvents] = useState<TrajectoryEvent[]>([]);
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasOlder, setHasOlder] = useState(false);
  const [bytesRead, setBytesRead] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);

  const retry = useCallback(() => setRetryKey(key => key + 1), []);

  const loadOlder = useCallback(async (): Promise<boolean> => {
    const reader = readerRef.current;
    if (!reader || !reader.hasOlder || loadingOlderRef.current) return false;
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    try {
      const page = chronologicalOlderPage(
        await reader.readOlderPage(DEFAULT_PAGE_SIZE),
      );
      if (!mountedRef.current) return false;
      if (page.length) {
        setEvents(current => mergeTrajectoryEventWindow(current, page, "prepend"));
      }
      setHasOlder(reader.hasOlder);
      setBytesRead(reader.bytesReadFromInitialTail);
      return page.length > 0;
    } catch (cause) {
      if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause));
      return false;
    } finally {
      loadingOlderRef.current = false;
      if (mountedRef.current) setLoadingOlder(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;
    let polling = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    async function initialize() {
      setLoadingInitial(true);
      setError(null);
      setEvents([]);
      try {
        const metadata = await fetchSourceMetadata(browserCapability, SOURCE_ENDPOINT);
        if (cancelled) return;
        const reader = new CodexRangeReader(metadata, { browserCapability });
        readerRef.current = reader;
        const page = chronologicalOlderPage(
          await reader.readOlderPage(DEFAULT_PAGE_SIZE),
        );
        if (cancelled) return;
        setSource(metadata);
        setEvents(page);
        setHasOlder(reader.hasOlder);
        setBytesRead(reader.bytesReadFromInitialTail);

        pollTimer = setInterval(async () => {
          if (polling) return;
          polling = true;
          try {
            const latest = await fetchSourceMetadata(browserCapability, SOURCE_ENDPOINT);
            const activeReader = readerRef.current;
            if (!activeReader || latest.currentSize <= activeReader.knownTailOffset) return;
            const appended = await activeReader.readAppended(latest.currentSize);
            if (cancelled) return;
            if (appended.length) {
              setEvents(current => mergeTrajectoryEventWindow(current, appended, "append"));
            }
            setSource(current => current ? { ...current, currentSize: latest.currentSize } : latest);
          } catch {
            // A transient polling failure should not replace a successfully loaded ledger.
          } finally {
            polling = false;
          }
        }, LIVE_POLL_INTERVAL_MS);
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (!cancelled) setLoadingInitial(false);
      }
    }

    void initialize();
    return () => {
      cancelled = true;
      mountedRef.current = false;
      readerRef.current = null;
      if (pollTimer !== null) clearInterval(pollTimer);
    };
  }, [browserCapability, retryKey]);

  return { source, events, loadingInitial, loadingOlder, hasOlder, bytesRead, error, loadOlder, retry };
}
