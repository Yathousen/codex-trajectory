export type JsonObject = Record<string, unknown>;

export interface RawCodexRecord {
  timestamp?: string;
  type?: string;
  payload?: unknown;
}

export interface ByteRange {
  start: number;
  end: number;
}

export type TrajectoryKind =
  | "system"
  | "user"
  | "context"
  | "compacted"
  | "assistant"
  | "tool"
  | "subtool";

export type TrajectoryLane = "user" | "assistant" | "tools";
export type TurnBoundary = "start" | "end" | null;

export interface TokenUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

export interface TokenUsageSummary {
  total: TokenUsage;
  currentCachedInputTokens: number | null;
}

export interface TrajectoryEvent {
  id: string;
  ref: ByteRange;
  timestamp: string | null;
  timeMs: number | null;
  topType: string;
  subtype: string;
  kind: TrajectoryKind;
  lane: TrajectoryLane;
  label: string;
  title: string;
  preview: string;
  searchText: string;
  callId: string | null;
  turnId: string | null;
  turnBoundary: TurnBoundary;
  status: string | null;
  isCall: boolean;
  isOutput: boolean;
  explicitDurationMs: number | null;
  incrementalTokenUsage: TokenUsage | null;
  totalTokenUsage: TokenUsage | null;
  parseError: boolean;
}

export interface DisplayTrajectoryEvent extends TrajectoryEvent {
  turnKey: string;
  turnNumber: number | null;
  step: number;
}

export interface TrajectoryTurn {
  key: string;
  number: number | null;
  title: string;
  events: DisplayTrajectoryEvent[];
}

export interface SourceMetadata {
  endpoint: string;
  name: string;
  initialSize: number;
  currentSize: number;
}

export interface EventLink {
  outputRef: ByteRange | null;
  durationMs: number | null;
}

export type InspectorTab = "summary" | "input" | "output" | "schema" | "usage" | "timing" | "raw";
