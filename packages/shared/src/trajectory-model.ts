import type { DisplayTrajectoryEvent, EventLink, TrajectoryEvent, TrajectoryTurn } from "./types";

export const DEFAULT_EVENT_WINDOW_SIZE = 10_000;

export function mergeTrajectoryEventWindow(
  current: readonly TrajectoryEvent[],
  incoming: readonly TrajectoryEvent[],
  side: "prepend" | "append",
  maxEvents = DEFAULT_EVENT_WINDOW_SIZE,
): TrajectoryEvent[] {
  if (!Number.isSafeInteger(maxEvents) || maxEvents < 1) {
    throw new Error("maxEvents must be a positive safe integer");
  }
  const known = new Set(current.map(event => event.id));
  const uniqueIncoming = incoming.filter(event => !known.has(event.id));
  const incomingById = new Map(incoming.map(event => [event.id, event]));
  const merged = side === "prepend"
    ? [...uniqueIncoming, ...current]
    : [...current.map(event => incomingById.get(event.id) ?? event), ...uniqueIncoming];
  return side === "prepend"
    ? merged.slice(0, maxEvents)
    : merged.slice(-maxEvents);
}

function startsImplicitTurn(event: TrajectoryEvent): boolean {
  return event.kind === "user"
    || event.kind === "assistant"
    || event.kind === "tool"
    || event.kind === "subtool"
    || event.kind === "context";
}

export function deriveDisplayEvents(events: readonly TrajectoryEvent[]): DisplayTrajectoryEvent[] {
  const callKinds = new Map<string, TrajectoryEvent["kind"]>();
  for (const event of events) {
    if (
      event.isCall
      && event.callId
      && (event.kind === "tool" || event.kind === "subtool")
    ) {
      callKinds.set(event.callId, event.kind);
    }
  }

  let turnNumber = 0;
  let currentTurn: { key: string; number: number } | null = null;
  let step = 0;

  return events.map(originalEvent => {
    const matchedCallKind = originalEvent.isOutput && originalEvent.callId
      ? callKinds.get(originalEvent.callId)
      : undefined;
    const event = matchedCallKind && matchedCallKind !== originalEvent.kind
      ? { ...originalEvent, kind: matchedCallKind }
      : originalEvent;
    if (event.turnBoundary === "start") {
      turnNumber += 1;
      currentTurn = { key: event.turnId ?? `turn-${event.id}`, number: turnNumber };
      step = 0;
    } else if (currentTurn === null && startsImplicitTurn(event)) {
      turnNumber += 1;
      currentTurn = { key: `partial-${event.id}`, number: turnNumber };
      step = 0;
    }

    if (event.topType === "response_item" && event.subtype === "reasoning") step += 1;
    const assignedTurn = currentTurn;
    const displayEvent: DisplayTrajectoryEvent = {
      ...event,
      turnKey: assignedTurn?.key ?? `between-${event.id}`,
      turnNumber: assignedTurn?.number ?? null,
      step,
    };

    if (event.turnBoundary === "end") {
      currentTurn = null;
      step = 0;
    }
    return displayEvent;
  });
}

export function groupTrajectoryTurns(events: readonly DisplayTrajectoryEvent[]): TrajectoryTurn[] {
  const turns: TrajectoryTurn[] = [];
  for (const event of events) {
    const previous = turns.at(-1);
    if (previous?.key === event.turnKey) {
      previous.events.push(event);
      continue;
    }
    turns.push({
      key: event.turnKey,
      number: event.turnNumber,
      title: event.turnNumber === null ? "Between turns" : `Turn ${event.turnNumber}`,
      events: [event],
    });
  }
  return turns;
}

export function buildEventLinks(events: readonly TrajectoryEvent[]): Map<string, EventLink> {
  const links = new Map<string, EventLink>();
  const calls = new Map<string, TrajectoryEvent>();
  const outputs = new Map<string, TrajectoryEvent>();

  for (const event of events) {
    if (!event.callId) continue;
    if (event.isCall) calls.set(event.callId, event);
    if (event.isOutput) outputs.set(event.callId, event);
  }

  for (const event of events) {
    const output = event.callId ? outputs.get(event.callId) : undefined;
    const call = event.callId ? calls.get(event.callId) : undefined;
    let durationMs = event.explicitDurationMs;
    if (durationMs === null && call?.timeMs !== null && output?.timeMs !== null && call?.timeMs !== undefined && output?.timeMs !== undefined) {
      durationMs = Math.max(0, output.timeMs - call.timeMs);
    }
    links.set(event.id, {
      outputRef: event.isCall && output ? output.ref : null,
      durationMs,
    });
  }
  return links;
}
