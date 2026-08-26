import { asObject, numberValue, stringValue } from "./text";
import type { JsonObject, RawCodexRecord } from "./types";

const MILLISECONDS_PER_SECOND = 1_000;
const NANOSECONDS_PER_MILLISECOND = 1_000_000;

function firstPresent(...values: unknown[]): unknown | undefined {
  return values.find(value => value !== null && value !== undefined);
}

export function completedItem(payload: JsonObject): JsonObject {
  return asObject(payload.item);
}

export function recordStatus(payload: JsonObject): string | null {
  const item = completedItem(payload);
  const status = stringValue(payload.status) ?? stringValue(item.status);
  if (status) return status;
  if (item.success === true) return "completed";
  if (item.success === false) return "failed";
  return null;
}

export function recordDurationMs(payload: JsonObject): number | null {
  const directDuration = numberValue(payload.duration_ms) ?? numberValue(payload.duration);
  if (directDuration !== null) return Math.max(0, directDuration);

  const itemDuration = asObject(completedItem(payload).duration);
  const seconds = numberValue(itemDuration.secs);
  const nanoseconds = numberValue(itemDuration.nanos);
  if (seconds !== null || nanoseconds !== null) {
    return Math.max(
      0,
      (seconds ?? 0) * MILLISECONDS_PER_SECOND
        + (nanoseconds ?? 0) / NANOSECONDS_PER_MILLISECOND,
    );
  }

  const startedAt = numberValue(payload.started_at_ms);
  const completedAt = numberValue(payload.completed_at_ms);
  return startedAt !== null && completedAt !== null
    ? Math.max(0, completedAt - startedAt)
    : null;
}

export function recordInputValue(record: RawCodexRecord | null): unknown | undefined {
  const payload = asObject(record?.payload);
  const directInput = firstPresent(
    payload.arguments,
    payload.input,
    payload.content,
    payload.message,
  );
  if (directInput !== undefined) return directInput;

  const item = completedItem(payload);
  switch (item.type) {
    case "UserMessage":
      return item.content;
    case "Reasoning":
      return firstPresent(item.raw_content, item.summary_text);
    case "CommandExecution":
      return firstPresent(item.command, item.parsed_cmd);
    case "McpToolCall":
    case "DynamicToolCall":
      return item.arguments;
    default:
      return firstPresent(item.arguments, item.input, item.content, item.message, item.command);
  }
}

export function recordOutputValue(record: RawCodexRecord | null): unknown | undefined {
  const payload = asObject(record?.payload);
  const directOutput = firstPresent(payload.output, payload.result);
  if (directOutput !== undefined) return directOutput;

  const item = completedItem(payload);
  switch (item.type) {
    case "AgentMessage":
      return item.content;
    case "Reasoning":
      return firstPresent(item.summary_text, item.raw_content);
    case "CommandExecution":
      return firstPresent(item.formatted_output, item.aggregated_output, item.stdout, item.stderr);
    case "McpToolCall":
      return item.result;
    case "DynamicToolCall":
      return firstPresent(item.content_items, item.result);
    default:
      return firstPresent(item.output, item.result);
  }
}
